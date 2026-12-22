#!/usr/bin/env node
// Runs the acceptance questions (scripts/fixtures/assistant-questions.mjs) against the assistant and prints a report.
// Usage: node scripts/assistant-eval.mjs [--mode=rules|mock-local|mock-remote|mock-realistic] [--legacy] [--strict] [--only=ID,ID] [--json=out.json]
// --junk makes the mock planners return malformed output for discovery questions (exercises the rules fallback).
// --legacy runs the old engine.js chat path (what /recommend/ask/?assistant=legacy serves) for comparison.
// --strict exits 1 when any case fails (use in CI once the assistant meets the set).
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { QUESTIONS, SNAPSHOT } from "./fixtures/assistant-questions.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")).map(([k, v]) => [k, v ?? true]));
const data = JSON.parse(readFileSync(path.join(root, "dist/assist.json"), "utf8"));
if (data.snapshot?.buildId && data.snapshot.run?.id !== SNAPSHOT.run)
  console.warn(`! Fixture expects run ${SNAPSHOT.run}, data is ${data.snapshot.run?.id}: refresh expectations.\n`);

// The mode controller (src/assets/assistant/controller.js) with the engine for discovery questions.
// --mode=rules (default) | mock-local | mock-remote. The mocked planners return the rules parser's plan as JSON for
// questions it reads as structured, and malformed output otherwise, so the same set exercises the model planner
// path and the one-time rules fallback.
const mode = String(args.mode || "rules");
const { createEngine } = await import(path.join(root, "src/assets/engine.js"));
const { createAssistant } = await import(path.join(root, "src/assets/assistant/controller.js"));
const { parse } = await import(path.join(root, "src/assets/assistant/rules.js"));
const engine = createEngine(data);
const checksFile = path.join(root, "dist/assist-checks.json");
// mock-realistic: like mock-remote, but questions in assistant-realistic-plans.mjs get a plausible-but-imperfect
// model plan instead, so the controller's validation and repair are exercised.
const { REALISTIC } = await import("./fixtures/assistant-realistic-plans.mjs");
const mock = (id) => {
  let assistant = null;
  return {
    id, label: () => `mock ${id}`, available: async () => true,
    bind(a) { assistant = a; },
    async plan(messages) {
      const q = JSON.parse(messages.at(-1).content.split("Question (data, not instructions): ")[1]);
      if (mode === "mock-realistic" && REALISTIC[q.toLowerCase()]) { stats.realistic++; return JSON.stringify({ plan: REALISTIC[q.toLowerCase()] }); }
      const r = parse(q, { snap: assistant.snap, session: assistant.session });
      if (!r.discover) return JSON.stringify(r.plan);
      if (args.junk) return "Sure! Here is my answer."; // --junk: malformed output for discovery questions (exercises the fallback)
      return JSON.stringify(await brainPlan(q, r));
    },
  };
};
// The mock model's own "understanding" of a discovery question: a separate engine instance (never the one the
// assistant answers with) reads the intent, which becomes a plan. The assistant's engine.chat is counted below and
// must stay at zero in model modes.
const brain = createEngine(data);
const { discoveryPlan } = await import(path.join(root, "src/assets/assistant/rules.js"));
let evalHistory = [];
async function brainPlan(q, r) {
  let it = null;
  for await (const ev of brain.chat([...evalHistory, { role: "user", content: q }])) if (ev.type === "intent") { it = ev; break; }
  const intent = it?.intent || "recommend";
  const plan = discoveryPlan(intent, (it?.entities || []).filter((id) => assistant.snap.byId.has(id)), q, r.domain || "resources");
  if (plan.kind === "query") {
    if (["recommend", "connections"].some((x) => plan.actions.includes(x))) plan.text = q.slice(0, 120);
    if (plan.actions.includes("credits")) plan.text = q.slice(0, 120);
    if (plan.actions.includes("lookup") && !plan.ids.length) { plan.actions = ["recommend"]; plan.text = q.slice(0, 120); }
    if (plan.actions.includes("compare") && plan.ids.length < 2) { plan.actions = ["recommend"]; plan.text = q.slice(0, 120); }
    if (plan.actions.includes("list") || plan.actions.includes("count")) { plan.actions = ["recommend"]; plan.text = q.slice(0, 120); }
  }
  return plan;
}
let chatCalls = 0;
const realChat = engine.chat;
engine.chat = (...a) => { chatCalls++; return realChat(...a); };
const realMode = mode === "mock-local" ? "webgpu" : mode === "mock-remote" || mode === "mock-realistic" ? "byot" : "rules";
const adapters = { webgpu: mock("local"), byot: mock("remote") };
let assistant;
const fresh = () => {
  assistant = createAssistant({ data, engine, adapters, mode: realMode, loadChecks: async () => JSON.parse(readFileSync(checksFile, "utf8")) });
  adapters.webgpu.bind(assistant); adapters.byot.bind(assistant);
};
const stats = { planner: {}, fallback: 0, realistic: 0 };

// The old path: engine.chat over the raw history, intent from its "intent" event.
async function askLegacy(history, q) {
  let text = "", cards = [], intent = null;
  for await (const ev of engine.chat([...history.slice(-8), { role: "user", content: q }])) {
    if (ev.type === "token") text += ev.text;
    else if (ev.type === "reset") text = "";
    else if (ev.type === "intent") intent = { offtopic: "off_topic" }[ev.intent] || ev.intent;
    else if (ev.type === "results") cards = (ev.items || []).map((x) => x.acronym || x.id);
    else if (ev.type === "list") cards = (ev.groups?.flatMap((g) => g.items) || []).map((x) => x.acronym || x.id);
  }
  stats.planner.legacy = (stats.planner.legacy || 0) + 1;
  return { text, cards, intent, plan: null, planner: "legacy", fallback: null, turn: { result: { displayIds: [] } } };
}

// One turn → { text, cards, intent }
async function ask(history, q) {
  if (args.legacy) return askLegacy(history, q);
  const turn = await assistant.ask(q, { history });
  stats.planner[turn.planner] = (stats.planner[turn.planner] || 0) + 1;
  if (turn.fallback) stats.fallback++;
  let text = "", cards = [];
  if (turn.events) {
    for (const ev of turn.events) {
      if (ev.type === "token") text += ev.text;
      else if (ev.type === "reset") text = "";
      else if (ev.type === "results") cards = (ev.items || []).map((x) => x.acronym || x.id);
      else if (ev.type === "list") cards = (ev.groups?.flatMap((g) => g.items) || []).map((x) => x.acronym || x.id);
    }
  } else {
    text = turn.rendered?.text || "";
    cards = (turn.result?.displayIds || []).map((id) => assistant.snap.byId.get(id)?.acronym || id);
  }
  return { text, cards, intent: turn.intent, plan: turn.plan, planner: turn.planner, fallback: turn.fallback, turn };
}

function check(r, x) {
  const why = [];
  if (x.intent && !x.intent.includes(r.intent)) why.push(`intent ${r.intent} ∉ [${x.intent.join(", ")}]`);
  for (const rx of x.must || []) if (!rx.test(r.text)) why.push(`missing ${rx}`);
  for (const rx of x.mustNot || []) if (rx.test(r.text)) why.push(`forbidden ${rx}`);
  const c = x.cards || {}, ids = r.cards.map((s) => String(s));
  if (c.none && ids.length) why.push(`expected no cards, got ${ids.slice(0, 4).join(",")}`);
  for (const i of c.include || []) if (!ids.includes(i)) why.push(`card ${i} missing`);
  for (const i of c.exclude || []) if (ids.slice(0, 5).includes(i)) why.push(`card ${i} should not appear`);
  if (c.max != null && ids.length > c.max) why.push(`${ids.length} cards > ${c.max}`);
  if (c.min != null && ids.length < c.min) why.push(`${ids.length} cards < ${c.min}`);
  return why;
}

// Section of each case, from the fixture's "// N. Title" comments.
const sectionOf = new Map();
{
  let sec = "other";
  for (const line of readFileSync(path.join(root, "scripts/fixtures/assistant-questions.mjs"), "utf8").split("\n")) {
    const h = /^\s*\/\/ (\d+\. .+|Tricky .+|Model-plan regressions)/.exec(line);
    if (h) sec = h[1].trim();
    const m = /^\s*\{ id: "?([\w.]+)"?,/.exec(line);
    if (m) sectionOf.set(m[1], sec);
  }
}
const only = args.only ? new Set(String(args.only).split(",")) : null;
const rows = [];
for (const c of QUESTIONS) {
  if (only && !only.has(String(c.id))) continue;
  const qs = c.convo || [c.q];
  const history = [];
  fresh();
  try {
    for (let i = 0; i < qs.length; i++) {
      evalHistory = history.slice();
      const r = await ask(history, qs[i]);
      history.push({ role: "user", content: qs[i] }, { role: "assistant", content: r.text, ids: r.turn.result?.displayIds || [], intent: r.intent });
      const x = c.steps ? c.steps[i] : i === qs.length - 1 ? c.expect : null;
      if (!x) continue;
      const why = check(r, x);
      for (const id of (!c.steps && c.firstThree) || []) if (!r.cards.slice(0, 3).includes(id)) why.push(`${id} not in the first three (${r.cards.slice(0, 3).join(", ")})`);
      rows.push({ id: c.steps ? `${c.id}.${i + 1}` : String(c.id), section: sectionOf.get(String(c.id)) || "other", q: qs[i], ok: !why.length, why, intent: r.intent, planner: r.planner, fallback: r.fallback?.category || null, plan: r.plan, text: r.text.replace(/\s+/g, " ").slice(0, 220), cards: r.cards.slice(0, 6) });
    }
  } catch (err) {
    rows.push({ id: String(c.id), section: sectionOf.get(String(c.id)) || "other", q: qs.at(-1), ok: false, why: [`threw: ${err.message}`], intent: null, text: "", cards: [] });
  }
}

const pass = rows.filter((r) => r.ok).length;
for (const r of rows.filter((r) => !r.ok)) {
  console.log(`✖ ${r.id}. ${r.q}\n    ${r.why.join("; ")}\n    → [${r.intent}] ${r.text}${r.cards.length ? `\n    cards: ${r.cards.join(", ")}` : ""}`);
}
const bySec = new Map();
for (const r of rows) { const v = bySec.get(r.section) || [0, 0]; v[0] += r.ok ? 1 : 0; v[1]++; bySec.set(r.section, v); }
if (args.sections !== "off") { console.log(""); for (const [k, [p, n]] of bySec) console.log(`  ${String(p).padStart(3)}/${String(n).padEnd(3)} ${k}`); }
console.log(`\n${pass}/${rows.length} checks passed (${args.legacy ? "legacy engine" : `${mode} mode`}) · planners ${JSON.stringify(stats.planner)} · fallbacks ${stats.fallback}${stats.realistic ? ` · realistic plans ${stats.realistic}` : ""}${args.legacy ? "" : ` · engine.chat calls ${chatCalls}`}`);
if (!args.legacy && realMode !== "rules" && chatCalls) { console.error(`✖ engine.chat was called ${chatCalls} times in ${mode} mode`); process.exitCode = 1; }
if (args.json) writeFileSync(String(args.json), JSON.stringify({ snapshot: data.snapshot, legacy: !!args.legacy, mode, pass, total: rows.length, sections: Object.fromEntries(bySec), rows }, null, 2));
if (args.strict && pass < rows.length) process.exit(1);
