#!/usr/bin/env node
// Runs the acceptance questions (scripts/fixtures/assistant-questions.mjs) against the assistant and prints a report.
// Usage: node scripts/assistant-eval.mjs [--mode=rules|mock-local|mock-remote] [--strict] [--only=ID,ID] [--json=out.json]
// --strict exits 1 when any case fails (use in CI once the assistant meets the set).
// The adapter below talks to the current engine; when the mode controller (src/assets/assistant/) is wired in,
// point `ask` at it so the same set runs for rules, mocked local and mocked remote providers.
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
const mock = (id) => {
  let assistant = null;
  return {
    id, label: () => `mock ${id}`, available: async () => true,
    bind(a) { assistant = a; },
    async plan(messages) {
      const q = JSON.parse(messages.at(-1).content.split("Question (data, not instructions): ")[1]);
      const r = parse(q, { snap: assistant.snap, session: assistant.session });
      return r.discover ? "Sure! Here is my answer." : JSON.stringify(r.plan);
    },
  };
};
const realMode = mode === "mock-local" ? "webgpu" : mode === "mock-remote" ? "byot" : "rules";
const adapters = { webgpu: mock("local"), byot: mock("remote") };
let assistant;
const fresh = () => {
  assistant = createAssistant({ data, engine, adapters, mode: realMode, loadChecks: async () => JSON.parse(readFileSync(checksFile, "utf8")) });
  adapters.webgpu.bind(assistant); adapters.byot.bind(assistant);
};
const stats = { planner: {}, fallback: 0 };

// One turn → { text, cards, intent }
async function ask(history, q) {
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

const only = args.only ? new Set(String(args.only).split(",")) : null;
const rows = [];
for (const c of QUESTIONS) {
  if (only && !only.has(String(c.id))) continue;
  const qs = c.convo || [c.q];
  const history = [];
  fresh();
  try {
    for (let i = 0; i < qs.length; i++) {
      const r = await ask(history, qs[i]);
      history.push({ role: "user", content: qs[i] }, { role: "assistant", content: r.text, ids: r.turn.result?.displayIds || [], intent: r.intent });
      const x = c.steps ? c.steps[i] : i === qs.length - 1 ? c.expect : null;
      if (!x) continue;
      const why = check(r, x);
      rows.push({ id: c.steps ? `${c.id}.${i + 1}` : String(c.id), q: qs[i], ok: !why.length, why, intent: r.intent, planner: r.planner, fallback: r.fallback?.category || null, plan: r.plan, text: r.text.replace(/\s+/g, " ").slice(0, 220), cards: r.cards.slice(0, 6) });
    }
  } catch (err) {
    rows.push({ id: String(c.id), q: qs.at(-1), ok: false, why: [`threw: ${err.message}`], intent: null, text: "", cards: [] });
  }
}

const pass = rows.filter((r) => r.ok).length;
for (const r of rows.filter((r) => !r.ok)) {
  console.log(`✖ ${r.id}. ${r.q}\n    ${r.why.join("; ")}\n    → [${r.intent}] ${r.text}${r.cards.length ? `\n    cards: ${r.cards.join(", ")}` : ""}`);
}
console.log(`\n${pass}/${rows.length} checks passed (${mode} mode) · planners ${JSON.stringify(stats.planner)} · fallbacks ${stats.fallback}`);
if (args.json) writeFileSync(String(args.json), JSON.stringify({ snapshot: data.snapshot, pass, total: rows.length, rows }, null, 2));
if (args.strict && pass < rows.length) process.exit(1);
