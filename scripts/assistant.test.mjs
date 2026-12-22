#!/usr/bin/env node
// Tests for the mode controller (src/assets/assistant/): what the planner is sent each turn, domain validation, and
// recovery from plausible-but-imperfect model plans. Run: node scripts/assistant.test.mjs (needs a built dist/).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const data = JSON.parse(readFileSync(path.join(root, "dist/assist.json"), "utf8"));
const { createEngine } = await import(path.join(root, "src/assets/engine.js"));
const { createAssistant, reconcile } = await import(path.join(root, "src/assets/assistant/controller.js"));
const { parse } = await import(path.join(root, "src/assets/assistant/rules.js"));
const { checkDomain, validateShape } = await import(path.join(root, "src/assets/assistant/plan.js"));
const { REALISTIC } = await import(path.join(root, "scripts/fixtures/assistant-realistic-plans.mjs"));
const engine = createEngine(data);

// A planner that records every message list it is sent and answers with the rules parser's plan.
function capturing(id) {
  let a = null;
  const calls = [];
  return {
    calls,
    adapter: {
      id, label: () => `capture ${id}`, available: async () => true,
      plan: async (messages) => {
        calls.push(messages);
        const q = JSON.parse(messages.at(-1).content.split("Question (data, not instructions): ")[1]);
        const r = parse(q, { snap: a.snap, session: a.session });
        return JSON.stringify(r.plan || { kind: "query", domain: "resources", scope: "catalog", ids: [], ordinals: [], filters: [], order: null, limit: null, actions: ["recommend"], fields: [], text: q.slice(0, 120), ties: false, unresolved: [] });
      },
    },
    bind(x) { a = x; },
  };
}
const contextOf = (messages) => {
  const u = messages.at(-1).content;
  return {
    conversation: JSON.parse(u.split("Conversation (data, most recent last): ")[1].split("\nSession state")[0]),
    state: JSON.parse(u.split("Session state (data): ")[1].split("\nQuestion")[0]),
    system: messages[0].content,
  };
};

test("turn 2 of contributors → 'any other' is sent turn 1's domain and the logins shown", async () => {
  const cap = capturing("byot");
  const a = createAssistant({ data, engine, adapters: { byot: cap.adapter }, mode: "byot" });
  cap.bind(a);
  const t1 = await a.ask("list all contributors");
  assert.equal(t1.domain, "contributors");
  const t2 = await a.ask("any other", { history: [{ role: "user", content: "list all contributors" }] });
  assert.equal(cap.calls.length, 2);
  const ctx = contextOf(cap.calls[1]);
  const last = ctx.conversation.at(-1);
  assert.equal(last.domain, "contributors");
  assert.equal(last.user, "list all contributors");
  assert.ok(last.displayed.includes("tekrajchhetri") && last.displayed.includes("yarikoptic"), JSON.stringify(last.displayed));
  assert.equal(ctx.state.lastDomain, "contributors");
  assert.deepEqual([...ctx.state.peopleShown].sort(), ["tekrajchhetri", "yarikoptic"]);
  assert.match(t2.rendered.text, /No one else is credited/);
  assert.equal(t2.domain, "contributors");
});

test("'Compare the first two' receives the ordered ids from the previous list", async () => {
  const cap = capturing("byot");
  const a = createAssistant({ data, engine, adapters: { byot: cap.adapter }, mode: "byot" });
  cap.bind(a);
  const t1 = await a.ask("Show me the top five ontologies.");
  const shown = t1.result.displayIds;
  assert.ok(shown.length >= 2);
  const t2 = await a.ask("Compare the first two.");
  const ctx = contextOf(cap.calls[1]);
  assert.deepEqual(ctx.state.displayed.slice(0, 2).map((s) => s.replace(/^\d+\. /, "").split(" ")[0]), shown.slice(0, 2));
  assert.deepEqual(ctx.conversation.at(-1).displayed.slice(0, shown.length), shown);
  assert.equal(t2.intent, "compare");
  assert.deepEqual(t2.result.displayIds.slice(0, 2).sort(), shown.slice(0, 2).sort());
});

test("the prompt names the three domains, the confusable pairs and the credited people", async () => {
  const cap = capturing("byot");
  const a = createAssistant({ data, engine, adapters: { byot: cap.adapter }, mode: "byot" });
  cap.bind(a);
  await a.ask("CL score?");
  const { system } = contextOf(cap.calls[0]);
  for (const s of ["- contributors:", "- evaluation:", "- resources:", "who maintains BIDS", "who uses CL", "who scored it", "list all authors", "tekrajchhetri|Tek Raj Chhetri", "rubric v", "An asterisk"]) assert.ok(system.includes(s), s);
});

test("turns answered in another mode are not sent after a mode switch", async () => {
  const local = capturing("webgpu"), remote = capturing("byot");
  const a = createAssistant({ data, engine, adapters: { webgpu: local.adapter, byot: remote.adapter }, mode: "webgpu" });
  local.bind(a); remote.bind(a);
  await a.ask("list all contributors");
  a.setMode("byot");
  await a.ask("CL score?");
  const ctx = contextOf(remote.calls[0]);
  assert.deepEqual(ctx.conversation, []); // the local turn stays local
  assert.equal(ctx.state.lastDomain, "contributors"); // the session state carries over
});

test("domain validation: actions are scoped by domain", () => {
  const q = { kind: "query", scope: "ids", ids: ["bids"], ordinals: [], filters: [], order: null, limit: null, fields: [], text: null, ties: false, unresolved: [] };
  assert.equal(checkDomain({ ...q, domain: "contributors", actions: ["maintainer"] }).plan.domain, "resources");
  assert.equal(checkDomain({ ...q, domain: "resources", actions: ["evaluator"] }).plan.domain, "evaluation");
  assert.ok(checkDomain({ ...q, domain: "resources", actions: ["maintainer", "evaluator"] }).error);
  assert.ok(checkDomain({ ...q, domain: "contributors", actions: ["credits"], filters: [{ field: "grade", op: "eq", value: "A" }] }).error);
  assert.equal(validateShape({ ...q, kind: "query", actions: ["lookup"] }).ok, false); // domain is required
});

test("realistic model plans are recovered, never answered as 'not recorded'", () => {
  const people = { domain: "contributors", people: ["tekrajchhetri", "yarikoptic"] };
  const expect = {
    "list all contributors": (p) => p.kind === "query" && p.domain === "contributors" && p.actions.includes("credits"),
    "who are the people who contributed to the catalog?": (p) => p.domain === "contributors",
    "who maintains bids?": (p) => p.domain === "resources" && p.actions.includes("maintainer"),
    "who uses cl?": (p) => p.domain === "resources" && p.actions.includes("adopters") && !p.unresolved.length,
    "list all authors": (p) => p.domain === "contributors",
    "who are the authors": (p) => p.domain === "contributors",
    "autors list": (p) => p.domain === "contributors",
    "authors of the cell ontology": (p) => p.domain === "contributors" && p.ids[0] === "cl" && !p.unresolved.length,
    "who maintains uberon": (p) => p.domain === "resources" && p.actions.includes("maintainer"),
  };
  for (const [q, ok] of Object.entries(expect)) {
    const v = validateShape(REALISTIC[q]);
    assert.ok(v.ok, `${q}: ${v.error}`);
    const r = reconcile(v.plan, q, { domain: null, people: [], selected: [] });
    assert.ok(r.plan && ok(r.plan), `${q} → ${JSON.stringify(r)}`);
  }
  // "any other" after contributors stays in the contributors domain.
  const r = reconcile(validateShape(REALISTIC["any other"]).plan, "any other", people);
  assert.deepEqual([r.plan.domain, r.plan.actions], ["contributors", ["others"]]);
});

test("a first-turn 'show details' gets help or a specific clarify, not the resource clarify", async () => {
  const a = createAssistant({ data, engine });
  const t = await a.ask("show details");
  const text = t.rendered?.text || t.events?.filter((e) => e.type === "token").map((e) => e.text).join("") || "";
  assert.doesNotMatch(text, /Which resources should I use/);
});

test("after a non-resource answer, a missing target asks about the previous answer", async () => {
  const a = createAssistant({ data, engine });
  await a.ask("What is NeuroSchema?");
  const t = await a.ask("tell me more");
  const text = t.rendered?.text || t.events?.filter((e) => e.type === "token").map((e) => e.text).join("") || "";
  assert.doesNotMatch(text, /Which resources should I use/);
});

// ---------- model modes execute the plan directly: no engine.chat, no classify ----------
function scripted(plans) {
  // A model that answers each question with a fixed plan (or junk when none is given).
  const calls = [];
  return { calls, adapter: { id: "scripted", label: () => "scripted", available: async () => true, plan: async (m) => { const q = JSON.parse(m.at(-1).content.split("Question (data, not instructions): ")[1]); calls.push(q); return plans[q] ? JSON.stringify({ plan: plans[q] }) : "not json"; } } };
}
const Q = (domain, actions, extra = {}) => ({ kind: "query", domain, scope: "catalog", ids: [], ordinals: [], filters: [], order: null, limit: null, actions, fields: [], text: null, ties: false, unresolved: [], ...extra });
function spiedEngine() {
  const e = createEngine(data);
  let chats = 0;
  const real = e.chat;
  e.chat = (...a) => { chats++; return real(...a); };
  return { e, count: () => chats };
}
const textOf = (t) => t.rendered?.text || (t.events || []).filter((x) => x.type === "token").map((x) => x.text).join("");

for (const mode of ["webgpu", "byot"]) {
  test(`${mode}: engine.chat (and so classify) is never called, whatever the plan or a fallback`, async () => {
    const { e, count } = spiedEngine();
    const m = scripted({
      "list all contributors": Q("contributors", ["credits"]),
      "an ontology for cell types": Q("resources", ["recommend"], { text: "cell types", filters: [{ field: "type", op: "eq", value: "ontology" }] }),
      "what connects to BIDS?": Q("resources", ["connections"], { scope: "ids", ids: ["bids"] }),
      "what changed recently?": Q("contributors", ["changes"]),
      "show more": Q("contributors", ["more"]),
    });
    const a = createAssistant({ data, engine: e, adapters: { [mode]: m.adapter }, mode });
    for (const q of ["list all contributors", "show more", "an ontology for cell types", "what connects to BIDS?", "what changed recently?", "something the model cannot read", "Which ontology should I use for anatomy?"]) await a.ask(q);
    assert.equal(count(), 0);
  });
}

test("the answer follows the plan, even where the engine's classifier would read the question differently", async () => {
  const { e, count } = spiedEngine();
  const m = scripted({
    "list all authors": Q("contributors", ["credits"]),
    // A deliberately different reading: the plan says search for cell types.
    "list all contributors": Q("resources", ["recommend"], { text: "cell types", filters: [{ field: "type", op: "eq", value: "ontology" }] }),
  });
  const a = createAssistant({ data, engine: e, adapters: { byot: m.adapter }, mode: "byot" });
  const t1 = await a.ask("list all authors");
  assert.equal(t1.domain, "contributors");
  assert.match(textOf(t1), /Tek Raj Chhetri/);
  a.reset();
  const t2 = await a.ask("list all contributors");
  assert.equal(t2.domain, "resources");
  const items = t2.events.find((x) => x.type === "results").items.map((x) => x.id);
  assert.ok(items.includes("cl"), items.join(","));
  assert.doesNotMatch(textOf(t2), /people are credited/);
  assert.equal(count(), 0);
});

test("a planner failure falls back to rules once, and says so (debug shows planner=rules and the category)", async () => {
  const m = scripted({});
  const a = createAssistant({ data, engine, adapters: { byot: m.adapter }, mode: "byot" });
  const t = await a.ask("CL score?");
  assert.equal(t.planner, "rules");
  assert.deepEqual(t.fallback, { stage: "planner", category: "invalid_output" });
  assert.equal(t.rawPlan, "not json");
  assert.equal(m.calls.length, 1);
  assert.match(textOf(t), /99/);
});

// ---------- fallbacks are named, one sentence per category ----------
const { FALLBACK_NOTICE } = await import(path.join(root, "src/assets/assistant/controller.js"));
const { providerError } = await import(path.join(root, "src/assets/providers.js"));
const failing = (err) => ({ id: "f", label: () => "f", available: async () => true, plan: async () => { throw err; } });
for (const [category, err] of [
  ["auth", providerError("auth", "x")],
  ["rate_limit", providerError("rate_limit", "x")],
  ["model_unavailable", providerError("unavailable", "x", "model")],
  ["unreachable", providerError("unavailable", "x", "network")],
  ["unavailable", providerError("unavailable", "x")],
  ["config", providerError("config", "x")],
  ["no_key", providerError("auth", "x", "no_key")],
]) {
  test(`fallback category ${category}: answered by rules, with its own notice`, async () => {
    const a = createAssistant({ data, engine, adapters: { byot: failing(err) }, mode: "byot" });
    const t = await a.ask("CL score?");
    assert.equal(t.planner, "rules");
    assert.equal(t.fallback.category, category);
    const notice = FALLBACK_NOTICE[category]("OpenAI");
    assert.match(notice, /built-in rules/);
    assert.doesNotMatch(notice, /\bx\b/); // provider text is never shown
  });
}
test("fallback category invalid_output and timeout", async () => {
  const junk = { id: "j", label: () => "j", available: async () => true, plan: async () => "Sure!" };
  let t = await createAssistant({ data, engine, adapters: { byot: junk }, mode: "byot" }).ask("CL score?");
  assert.equal(t.fallback.category, "invalid_output");
  const slow = { id: "s", label: () => "s", available: async () => true, plan: (m, { signal }) => new Promise((_, rej) => signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })))) };
  t = await createAssistant({ data, engine, adapters: { byot: slow }, mode: "byot", timeouts: { plan: 50 } }).ask("CL score?");
  assert.equal(t.fallback.category, "timeout");
});
test("no key in this tab, or a local model not loaded: the provider is never called", async () => {
  for (const [mode, reason] of [["byot", "no_key"], ["webgpu", "not_loaded"]]) {
    let called = 0;
    const ad = { id: mode, label: () => mode, available: async () => false, reason: () => reason, plan: async () => { called++; return "{}"; } };
    const t = await createAssistant({ data, engine, adapters: { [mode]: ad }, mode }).ask("CL score?");
    assert.equal(called, 0);
    assert.equal(t.fallback.category, reason);
    assert.match(t.rendered.text, /99/);
    assert.ok(FALLBACK_NOTICE[reason]("OpenAI"));
  }
});
