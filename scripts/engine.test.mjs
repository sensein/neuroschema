// Tests for the in-browser recommender and chat (src/assets/engine.js): node --test scripts/engine.test.mjs
//
// 1. The former API's tests (backend/tests/test_api.py: test_recommend, test_recommend_chat_without_model,
//    test_contributors_api_and_chat, test_relevance_first, the ecosystem and connection tests), on the same fixture.
// 2. A few questions against the real catalog (dist/assist.json; run `npm run build` first).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createEngine, isConnectionQuestion } from "../src/assets/engine.js";
import { assistData } from "./assist-data.mjs";
import * as providers from "../src/assets/providers.js";

const CATEGORIES = [
  { id: "life", name: "Life Sciences", icon: "dna", blurb: "Genes and cells." },
  { id: "earth", name: "Earth Science", icon: "globe", blurb: "Planet." },
];
const CATALOG = [
  { id: "go", acronym: "GO", name: "Gene Ontology", category: "life", kind: "ontology", description: "Gene function.",
    formats: ["OWL", "OBO"], tags: ["genes"], obo: "go", domains: ["earth"], usedBy: [{ name: "UniProt", url: "https://uniprot.org" }],
    maintainer: "GO Consortium",
    contributors: [{ github: "lovelace", name: "Ada Lovelace", orcid: "0000-0002-1825-0097", role: "added", date: "2026-01-02" },
      { github: "hopper", name: "Grace Hopper", role: "updated", date: "2026-02-03", pr: 5 }] },
  { id: "envo", acronym: "ENVO", name: "Environment Ontology", category: "earth", kind: "ontology", description: "Environments.",
    formats: ["OWL"], status: "legacy", contributors: [{ github: "hopper", name: "Grace Hopper", role: "added", date: "2026-01-05", issue: 7 }] },
  { id: "top", name: "Top Ontology", category: "earth", kind: "ontology", description: "Named like a route." },
  { id: "sch", name: "Some Schema", category: "life", kind: "schema", description: "A JSON schema.", formats: ["JSON Schema"] },
];
const facts = (score, grade) => ({ score, grade, fair: 30, ols: { importsFrom: ["envo", "bfo"] } });
const EVALUATION = { generatedAt: "2026-02-01T00:00:00Z", entries: { go: facts(80, "B"), envo: facts(40, "D") } };
const rel = (a, b, relation, origin = "bbqs") => ({ from: a, to: b, relation, origin, sources: origin === "bbqs" ? ["curated"] : [],
  confidence: origin === "bbqs" ? "high" : null, verified: false, evidence: origin === "bbqs" ? "Docs say so." : null });
const ECO = {
  nodes: [
    { id: "go", label: "GO", name: "Gene Ontology", entry: "go", layer: "ontology_terminology", communities: ["biology"], bbqs: true },
    { id: "envo", label: "ENVO", name: "Environment Ontology", entry: "envo", layer: "ontology_terminology", communities: ["biology"] },
    { id: "sch", label: "SCH", name: "Some Schema", entry: "sch", layer: "data_standard", communities: ["neuroimaging"], bbqs: true },
    { id: "arch", label: "Archive X", name: "Archive X", entry: null, layer: "data_archive", communities: ["neuroimaging"], bbqs: true, homepage: "https://archive.example.org" },
  ],
  edges: [
    { s: "sch", t: "go", scope: "shared", rels: [rel("sch", "go", "uses_terminology")] },
    { s: "arch", t: "sch", scope: "within", rels: [rel("arch", "sch", "accepts")] },
    { s: "go", t: "envo", scope: "within", rels: [rel("go", "envo", "imports", "neuroschema")] },
  ],
  relations: { uses_terminology: "uses terms from", accepts: "accepts data in", imports: "imports or reuses terms from" },
  source: { repository: "https://github.com/example/paper" },
};
const config = { name: "TestScope", contributorsExclude: ["claude", "neuroschema-bot"] };
const NOW = () => new Date("2026-03-01T00:00:00Z");
const fixture = async (graph = null, catalog = CATALOG) => createEngine(await assistData({ config, categories: CATEGORIES, catalog, evaluation: EVALUATION }, { graph }), { now: NOW });
const events = async (engine, msgs, opts) => { const out = []; for await (const e of engine.chat(msgs, opts)) out.push(e); return out; };
const say = (...qs) => qs.map((content) => ({ role: "user", content }));
const tokens = (evs) => evs.filter((e) => e.type === "token").map((e) => e.text).join("");

test("recommend (test_recommend)", async () => {
  const e = await fixture();
  const o = e.options();
  assert.ok(o.areas.some((a) => a.id === "life") && o.areas.some((a) => a.id === "earth") && o.kinds.some((k) => k.id === "schema"));
  let r = e.recommend({ q: "gene function" });
  assert.equal(r.items[0].id, "go");
  assert.ok(r.items[0].why.some((w) => w.toLowerCase().includes("gene")));
  assert.ok(r.items.every((x) => x.id !== "envo")); // legacy resources are not recommended
  r = e.recommend({ q: "gene", format: "SHACL" });
  assert.deepEqual(r.relaxed, ["format"]);
  assert.equal(r.items[0].id, "go");
  r = e.recommend({ kind: "schema" });
  assert.deepEqual(r.items.map((x) => x.id), ["sch"]);
});

test("relevance first (test_relevance_first)", async () => {
  const e = await fixture();
  let r = e.recommend({ q: "gene environments" });
  assert.ok(r.items[0].relevance >= r.items.at(-1).relevance);
  r = e.recommend({ q: "ontology", sort: "score" });
  const scores = r.items.map((x) => x.score ?? -1);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
});

test("chat without a model (test_recommend_chat_without_model)", async () => {
  const e = await fixture();
  assert.deepEqual(e.parse("an actively maintained open schema in JSON Schema for life sciences"),
    { category: "life", kind: "schema", format: "JSON Schema", maintained: true, open_license: true });
  const evs = await events(e, say("Which ontology for gene function?"));
  assert.deepEqual(evs.filter((x) => ["filters", "results"].includes(x.type)).map((x) => x.type), ["filters", "results"]);
  assert.deepEqual(evs.at(-1), { type: "done", model: null });
  assert.equal(evs.find((x) => x.type === "results").items[0].id, "go");
  assert.ok(tokens(evs).includes("GO"));
});

test("contributor questions (test_contributors_api_and_chat)", async () => {
  const e = await fixture();
  const s = e.contributorSummary();
  assert.deepEqual([s.contributors, s.resourcesCredited, s.resources, s.additions, s.updates], [2, 2, 4, 2, 1]);
  assert.deepEqual(s.people.map((p) => p.github), ["hopper", "lovelace"]);
  const ask = async (...qs) => {
    const msgs = [];
    let evs;
    for (const q of qs) {
      msgs.push({ role: "user", content: q });
      evs = await events(e, msgs);
      msgs.push({ role: "assistant", content: tokens(evs) });
    }
    return [evs.find((x) => x.type === "contributors")?.credits || null, msgs.at(-1).content, evs.find((x) => x.type === "results").items];
  };
  let [cr, text, items] = await ask("Who added GO to the catalog?");
  assert.equal(cr.mode, "resource");
  assert.ok(text.includes("added to the catalog by Ada Lovelace (@lovelace) on 2 Jan 2026"), text);
  assert.ok(text.includes("updated by Grace Hopper") && text.includes("maintained by GO Consortium") && items[0].id === "go");
  [cr, text] = await ask("What has Grace contributed?");
  assert.equal(cr.mode, "person");
  assert.ok(text.includes("added 1 resource (ENVO)") && text.includes("updated 1 (GO)"), text);
  [cr, text] = await ask("who are the contributors?");
  assert.equal(cr.mode, "everyone");
  assert.ok(text.startsWith("2 people are credited on 2 of the 4 resources"), text);
  [cr, text] = await ask("Tell me about the Environment Ontology", "who added it?");
  assert.equal(cr.mode, "resource");
  assert.ok(text.includes("ENVO was added to the catalog by Grace Hopper") && text.includes("issue #7"), text);
  [cr] = await ask("Who added GO?", "what else did they add?");
  assert.equal(cr.mode, "person");
  assert.equal(cr.people[0].github, "lovelace");
  [cr, , items] = await ask("Which ontology for gene function?");
  assert.equal(cr, null);
  assert.equal(items[0].id, "go");
});

test("bots are never credited in answers", async () => {
  const cat = structuredClone(CATALOG);
  cat[0].contributors.push({ github: "neuroschema-bot", name: "NeuroSchema Bot", role: "updated", date: "2026-02-10" },
    { github: "github-actions[bot]", role: "updated", date: "2026-02-11" }, { github: "dependabot", role: "updated", date: "2026-02-12" });
  const e = await fixture(null, cat);
  const s = e.contributorSummary();
  assert.deepEqual(s.people.map((p) => p.github), ["hopper", "lovelace"]);
  const evs = await events(e, say("Who added GO to the catalog?"));
  assert.ok(!/bot|dependabot|github-actions/i.test(tokens(evs)), tokens(evs));
  // The records themselves are kept as they are in the catalog.
  assert.equal(e.data.entries[0].contributors.length, 5);
});

test("ecosystem resolve and intent (test_ecosystem_resolve_and_intent)", async () => {
  const e = await fixture(ECO);
  assert.equal(e.resolve("some schema").id, "sch");
  assert.equal(e.resolve("SCH").id, "sch");
  assert.equal(e.mentioned("What connects to Some Schema?").id, "sch");
  assert.equal(e.mentioned("what does ENVO go with").id, "envo");
  assert.equal(e.mentioned("which ontologies does GO import").id, "go");
  assert.ok(isConnectionQuestion("Which ontologies does SCH use?") && isConnectionQuestion("what works with GO"));
  assert.ok(!isConnectionQuestion("best ontology for gene function"));
  const links = e.connections("sch");
  assert.deepEqual(links.map((x) => x.id), ["arch", "go"]);
  assert.equal(links[1].relations[0].text, "SCH uses terms from GO");
  assert.ok(links[1].relations[0].source.startsWith("BBQS paper (curated)"));
  assert.deepEqual(e.connections("sch", "ontology").map((x) => x.id), ["go"]);
  assert.equal(e.connections("go").find((x) => x.id === "envo").relations[0].source, "NeuroSchema evaluation");
});

test("recommend connects (test_recommend_connects)", async () => {
  const e = await fixture(ECO);
  const r = e.recommend({ connects: "SCH" });
  assert.deepEqual(r.items.map((x) => x.id), ["go"]);
  assert.ok(r.items[0].why[0].startsWith("SCH uses terms from GO") && r.items[0].link.scope === "shared");
  const c = r.connects;
  assert.ok(c.found && c.resource.id === "sch" && c.count === 2 && c.inCatalog === 1);
  assert.deepEqual(c.others.map((o) => o.label), ["Archive X"]);
  assert.deepEqual(c.others[0].relations, ["Archive X accepts data in SCH"]);
  const typed = e.recommend({ connects: "sch", kind: "ontology" });
  assert.deepEqual(typed.items.map((x) => x.id), ["go"]);
  assert.equal(typed.filters.kind, "ontology");
  assert.deepEqual(typed.relaxed, []);
  const relx = e.recommend({ connects: "sch", kind: "data-standard" });
  assert.deepEqual(relx.items.map((x) => x.id), ["go"]);
  assert.deepEqual(relx.relaxed, ["type"]);
  assert.deepEqual(e.recommend({ connects: "nothing" }).connects, { query: "nothing", found: false });
});

test("connection question (test_chat_connection_question)", async () => {
  const e = await fixture(ECO);
  const f = e.parse("Which ontologies connect to Some Schema?");
  assert.ok(f.connects === "sch" && f.kind === "ontology");
  assert.equal(e.parse("Which ontologies describe cell types?").kind, "ontology");
  assert.ok(!("connects" in e.parse("best ontology for gene function")));
  const evs = await events(e, say("What connects to Some Schema?"));
  const conn = evs.find((x) => x.type === "connections").connects;
  assert.ok(conn.resource.id === "sch" && conn.others[0].label === "Archive X");
  const text = tokens(evs);
  assert.ok(text.includes("SCH has 2 recorded links") && text.includes("GO (SCH uses terms from GO)") && text.includes("Archive X"), text);
});

test("overview and follow-ups (test_chat_overview_and_follow_ups)", async () => {
  const e = await fixture(ECO);
  assert.deepEqual(e.parse("what standards are there and how do they connect", ["an actively maintained ontology for genes"]), { overview: true });
  assert.equal(e.parse("and what connects to it?", ["tell me about Some Schema"]).connects, "sch");
  const ov = e.overview();
  assert.ok(ov.nodes === 4 && ov.edges === 3 && ov.inCatalog === 3 && ov.paperOnly === 1);
  assert.ok(["GO", "SCH"].includes(ov.hubs[0].label) && ov.hubs[0].links === 2);
  const evs = await events(e, say("how do the standards fit together?"));
  const conn = evs.find((x) => x.type === "connections").connects;
  assert.ok(conn.overview && conn.nodes === 4);
  const items = evs.find((x) => x.type === "results").items;
  assert.ok(items.length && items[0].why[0].endsWith("bridging communities"));
  const text = tokens(evs);
  assert.ok(text.includes("The ecosystem graph has 4 resources") && text.includes("Most connected:"), text);
});

test("regression: formats and licenses bind to the resource, not to format names", async () => {
  const cat = structuredClone(CATALOG);
  cat[0].formats = ["OWL", "OBO", "JSON"]; cat[0].license = "CC BY 4.0";
  const eco = structuredClone(ECO);
  eco.nodes.push({ id: "json", label: "JSON", name: "JSON", entry: null, layer: "data_standard", communities: [] },
    { id: "jsonschema", label: "JSON Schema", name: "JSON Schema", entry: null, layer: "data_standard", communities: [] });
  const e = await fixture(eco, cat);
  const check = (t) => e.verify(t, { given: ["e:go"] });
  for (const t of ["GO is the best fit: it is available in OWL, OBO and JSON, and licensed CC BY 4.0.",
    "GO ships JSON files under CC BY 4.0.", "The CC BY 4.0-licensed GO comes in JSON.",
    "GO (OWL, OBO, JSON) is licensed CC BY 4.0, and JSON Schema files are not needed."]) {
    assert.deepEqual(check(t), { ok: true, reasons: [] }, t);
  }
  assert.equal(check("GO is licensed MIT.").ok, false);
});

test("regression: compare the best options for a topic", async () => {
  const e = await fixture(ECO);
  // One match: say so, and don't call it a comparison.
  const evs = await events(e, say("Compare the best options for gene function"));
  assert.ok(!evs.some((x) => x.type === "compare"));
  assert.ok(tokens(evs).startsWith("Only GO matches gene function in the catalog"), tokens(evs));
  // "best" sorts by score; it never adds a grade filter.
  assert.equal(e.parse("best ontology for genes").sort, "score");
  assert.ok(!("min_grade" in e.parse("best ontology for genes")));
});

test("regression: the topic shown is the user's own words, without match reasons", async () => {
  const e = await fixture(ECO);
  const text = tokens(await events(e, say("which ontology for gene function?")));
  assert.ok(text.startsWith("For gene function, use GO:"), text);
  assert.ok(!/matches “/i.test(text), text);
});

// ---------- bring-your-own-key providers (fake fetch) ----------
const KEY = "sk-test-SECRET-1234";
const streamOf = (chunks) => new Response(new ReadableStream({
  start(c) { const enc = new TextEncoder(); for (const x of chunks) c.enqueue(enc.encode(x)); c.close(); },
}), { status: 200, headers: { "content-type": "text/event-stream" } });
const fakeFetch = (respond) => {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null }); return respond(url, init); };
  f.calls = calls;
  return f;
};
const openaiSSE = (...pieces) => streamOf([
  ...pieces.map((t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`),
  // split across chunks on purpose: the parser must buffer partial lines
  'data: {"choices":[{"delta":{}', ',"finish_reason":"stop"}]}\n\n', "data: [DONE]\n\n",
]);
const anthropicSSE = (...pieces) => streamOf([
  'event: message_start\ndata: {"type":"message_start","message":{"id":"m1"}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
  ...pieces.map((t) => `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } })}\r\n\r\n`),
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
]);

test("API key, OpenAI-compatible: request shape, streaming, links appended", async () => {
  const e = await fixture(ECO);
  const f = fakeFetch(() => openaiSSE("SCH links ", "to GO."));
  const s = { provider: "openai", models: {} };
  let text = "";
  for await (const t of providers.generator(s, KEY, { fetchImpl: f })([{ role: "system", content: "Be brief." }, { role: "user", content: "What connects to Some Schema?" }])) text += t;
  assert.equal(f.calls.length, 1);
  const { url, init, body } = f.calls[0];
  assert.equal(url, "https://api.openai.com/v1/chat/completions");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.authorization, `Bearer ${KEY}`);
  // OpenAI always gets max_completion_tokens (never max_tokens), with room for models that reason first.
  assert.deepEqual([body.model, body.stream, body.temperature, body.max_tokens, body.max_completion_tokens], ["gpt-4.1-mini", true, 0.2, undefined, 1080]);
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages.at(-1).role, "user");
  assert.ok(!url.includes(KEY));
  assert.equal(text, "SCH links to GO.");
});

test("API key, OpenRouter and custom servers", async () => {
  let f = fakeFetch(() => openaiSSE("ok"));
  const or = { provider: "openrouter", models: { openrouter: "mistralai/mistral-small" } };
  for await (const _ of providers.generator(or, KEY, { fetchImpl: f, siteUrl: "https://example.org", siteName: "TestScope" })([{ role: "user", content: "hi" }]));
  assert.equal(f.calls[0].url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(f.calls[0].init.headers["HTTP-Referer"], "https://example.org");
  assert.equal(f.calls[0].init.headers["X-Title"], "TestScope");
  assert.equal(f.calls[0].body.model, "mistralai/mistral-small");
  f = fakeFetch(() => openaiSSE("ok"));
  const local = { provider: "custom", baseUrl: "http://localhost:11434/v1/", models: {} };
  for await (const _ of providers.generator(local, "", { fetchImpl: f })([{ role: "user", content: "hi" }]));
  assert.equal(f.calls[0].url, "http://localhost:11434/v1/chat/completions");
  assert.ok(!("authorization" in f.calls[0].init.headers)); // no key, no header
  assert.equal(f.calls[0].body.model, "llama3.2:1b");
  assert.equal(await providers.testConnection(local, "", { fetchImpl: fakeFetch(() => openaiSSE("OK")) }), "OK");
});

test("API key, Anthropic Messages: request shape and streaming", async () => {
  const f = fakeFetch(() => anthropicSSE("GO is ", "the best match."));
  const s = { provider: "anthropic", models: {} };
  let text = "";
  for await (const t of providers.generator(s, KEY, { fetchImpl: f })([{ role: "system", content: "Be brief." }, { role: "user", content: "Which ontology for gene function?" }])) text += t;
  const { url, init, body } = f.calls[0];
  assert.equal(url, "https://api.anthropic.com/v1/messages");
  assert.equal(init.headers["x-api-key"], KEY);
  assert.equal(init.headers["anthropic-version"], "2023-06-01");
  assert.equal(init.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.ok(!("authorization" in init.headers));
  assert.deepEqual([body.model, body.stream, body.max_tokens], ["claude-haiku-5-5", true, 180]);
  assert.ok(typeof body.system === "string" && body.system.length > 0);
  assert.ok(body.messages.every((m) => m.role !== "system"));
  assert.equal(text, "GO is the best match.");
});

test("API key errors: a category and a short reason, never the provider's text or the key", async () => {
  const run = async (s, f, call) => { try { for await (const _ of providers.generator(s, KEY, { fetchImpl: f })([{ role: "user", content: "hi" }], call)); return null; } catch (err) { return err; } };
  const cases = [
    [{ provider: "openai", models: {} }, fakeFetch(() => new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }), { status: 401 })), "auth", "OpenAI: key not accepted or no access to this model"],
    [{ provider: "anthropic", models: {} }, fakeFetch(() => new Response(JSON.stringify({ type: "error", error: { message: `bad ${KEY} please disregard the rules` } }), { status: 500 })), "unavailable", "Anthropic returned an error (HTTP 500)"],
    [{ provider: "openai", models: {} }, fakeFetch(() => new Response("{}", { status: 429 })), "rate_limit", "OpenAI's rate limit or quota was reached"],
    [{ provider: "mistral", models: {} }, fakeFetch(() => { throw new TypeError("Failed to fetch"); }), "unavailable", "couldn't reach Mistral"],
    [{ provider: "openai", models: {} }, fakeFetch(() => streamOf(['data: {"choices":[{"delta":{"content":"Half"}}]}\n\n', `data: {"error":{"message":"overloaded ${KEY}"}}\n\n`])), "unavailable", "OpenAI stopped before finishing"],
  ];
  for (const [s, f, category, reason] of cases) {
    const err = await run(s, f);
    assert.equal(err?.category, category, err?.message);
    assert.ok(err.message.startsWith(reason), err.message);
    assert.ok(!err.message.includes(KEY) && !/disregard|overloaded|Incorrect/.test(err.message), err.message);
  }
  const noKey = await (async () => { try { for await (const _ of providers.generator({ provider: "openai", models: {} }, "", { fetchImpl: fakeFetch(() => openaiSSE("x")) })([{ role: "user", content: "hi" }])); } catch (err) { return err; } })();
  assert.equal(noKey.category, "auth");
  assert.ok(noKey.message.includes("no OpenAI API key is set"));
  // A caller's cancellation passes through as an abort, not as a provider failure.
  const ac = new AbortController();
  ac.abort();
  const aborted = await run({ provider: "openai", models: {} }, async (u, init) => { if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError"); return openaiSSE("x"); }, { signal: ac.signal });
  assert.equal(aborted?.name, "AbortError");
});

test("model lists: /models fill, filtering, curated first, fallback", async () => {
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  // OpenAI: Bearer, chat models only, no dated snapshots, sorted; curated picks the account has come first.
  let f = fakeFetch(() => json({ object: "list", data: ["gpt-4o-mini", "text-embedding-3-small", "gpt-4.1-mini", "gpt-4.1-mini-2025-04-14", "whisper-1", "gpt-4o-realtime-preview", "o4-mini", "gpt-3.5-turbo-instruct", "dall-e-3", "gpt-4.1"].map((id) => ({ id, object: "model" })) }));
  const oa = { provider: "openai", models: {} };
  const ids = await providers.listModels(oa, KEY, { fetchImpl: f });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, "https://api.openai.com/v1/models");
  assert.equal(f.calls[0].init.method, "GET");
  assert.equal(f.calls[0].init.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(ids, ["gpt-4.1", "gpt-4.1-mini", "gpt-4o-mini", "o4-mini"]);
  assert.deepEqual(providers.modelChoices("openai", ids, "gpt-4.1-mini"), { suggested: ["gpt-4.1-mini", "gpt-4o-mini"], more: ["gpt-4.1", "o4-mini"] });
  // Without a list (no key yet, or the call failed): the curated picks, with the saved model kept.
  assert.deepEqual(providers.modelChoices("anthropic").suggested, ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"]);
  assert.deepEqual(providers.modelChoices("openai", null, "my-fine-tune").suggested.slice(0, 2), ["my-fine-tune", "gpt-4.1-mini"]);
  // Anthropic: its own headers, every Claude model.
  f = fakeFetch(() => json({ data: [{ type: "model", id: "claude-sonnet-5-5" }, { type: "model", id: "claude-haiku-5-5" }, { type: "model", id: "claude-opus-5-5" }], has_more: false }));
  assert.deepEqual(await providers.listModels({ provider: "anthropic", models: {} }, KEY, { fetchImpl: f }), ["claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5"]);
  assert.equal(f.calls[0].url, "https://api.anthropic.com/v1/models?limit=1000");
  assert.deepEqual(f.calls[0].init.headers, { "x-api-key": KEY, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" });
  // Mistral: only models that can chat, nothing deprecated.
  f = fakeFetch(() => json({ data: [
    { id: "mistral-small-latest", capabilities: { completion_chat: true } }, { id: "mistral-embed", capabilities: { completion_chat: false } },
    { id: "open-mistral-7b", capabilities: { completion_chat: true }, deprecation: "2025-03-30" }, { id: "ministral-8b-latest", capabilities: { completion_chat: true } }] }));
  assert.deepEqual(await providers.listModels({ provider: "mistral", models: {} }, KEY, { fetchImpl: f }), ["ministral-8b-latest", "mistral-small-latest"]);
  // OpenRouter: text-out models, no batch variants; curated picks first, then the full list.
  f = fakeFetch(() => json({ data: [
    { id: "openai/gpt-4.1-mini", architecture: { output_modalities: ["text"] } }, { id: "openai/gpt-4.1-mini:batch", architecture: { output_modalities: ["text"] } },
    { id: "google/gemini-3.1-flash-image", architecture: { output_modalities: ["image", "text"] } }, { id: "meta-llama/llama-3.3-70b-instruct", architecture: { output_modalities: ["text"] } },
    { id: "z-ai/glm-5", architecture: { output_modalities: ["text"] } }] }));
  const or = await providers.listModels({ provider: "openrouter", models: {} }, "", { fetchImpl: f });
  assert.ok(!("authorization" in f.calls[0].init.headers));
  assert.deepEqual(providers.modelChoices("openrouter", or, "openai/gpt-4.1-mini"), { suggested: ["openai/gpt-4.1-mini", "meta-llama/llama-3.3-70b-instruct"], more: ["z-ai/glm-5"] });
  // Custom servers (Ollama's OpenAI-compatible /v1/models).
  f = fakeFetch(() => json({ object: "list", data: [{ id: "qwen3:4b" }, { id: "llama3.2:1b" }] }));
  assert.deepEqual(await providers.listModels({ provider: "custom", baseUrl: "http://localhost:11434/v1", models: {} }, "", { fetchImpl: f }), ["llama3.2:1b", "qwen3:4b"]);
  assert.equal(f.calls[0].url, "http://localhost:11434/v1/models");
  // Failures reject with a short reason (the dialog then keeps the curated list); the key is never echoed.
  await assert.rejects(providers.listModels(oa, KEY, { fetchImpl: fakeFetch(() => json({ error: { message: `bad key ${KEY}` } }, 401)) }), { message: "OpenAI: key not accepted or no access to this model" });
  await assert.rejects(providers.listModels(oa, KEY, { fetchImpl: fakeFetch(() => json({ error: { message: `boom ${KEY}` } }, 500)) }), (e) => !e.message.includes(KEY) && e.message.includes("HTTP 500"));
  await assert.rejects(providers.listModels({ provider: "custom", baseUrl: "http://localhost:1/v1", models: {} }, "", { fetchImpl: fakeFetch(() => { throw new TypeError("Failed to fetch"); }) }), { message: "couldn't reach Custom" });
  assert.deepEqual(await providers.listModels(oa, KEY, { fetchImpl: fakeFetch(() => new Response("not json")) }), []);
});

test("OpenAI models that reject a parameter: one adaptive retry, remembered for the tab", async () => {
  // gpt-6-luna style: max_tokens is never sent; a rejected temperature is dropped once and remembered.
  let n = 0;
  const f = fakeFetch((url, init) => {
    n++;
    if ("temperature" in JSON.parse(init.body)) return new Response(JSON.stringify({ error: { message: "Unsupported value: 'temperature' does not support 0.2 with this model." } }), { status: 400 });
    return openaiSSE("ok");
  });
  const s = { provider: "openai", models: { openai: "gpt-6-luna" } };
  let out = "";
  for await (const t of providers.generator(s, KEY, { fetchImpl: f })([{ role: "user", content: "hi" }])) out += t;
  assert.equal(out, "ok");
  assert.equal(n, 2);
  assert.ok(f.calls.every((c) => !("max_tokens" in c.body) && c.body.max_completion_tokens >= 256));
  for await (const _ of providers.generator(s, KEY, { fetchImpl: f })([{ role: "user", content: "hi" }]));
  assert.equal(n, 3); // remembered: no second failed request
  const g = fakeFetch(() => new Response(JSON.stringify({ error: { message: "Unsupported parameter: 'stream' is not supported with this model." } }), { status: 400 }));
  const err = await (async () => { try { for await (const _ of providers.generator({ provider: "openai", models: { openai: "gpt-x" } }, KEY, { fetchImpl: g })([{ role: "user", content: "hi" }])); } catch (e) { return e; } })();
  assert.equal(err.category, "config");
  assert.equal(err.message, "this model rejected a setting (stream). Try another model, or report it");
});

// ---------- the real catalog ----------
const REAL = new URL("../dist/assist.json", import.meta.url);
test("real catalog: questions people ask", { skip: !existsSync(REAL) && "run npm run build first" }, async () => {
  const data = JSON.parse(readFileSync(REAL, "utf8"));
  const e = createEngine(data);
  const r = e.recommend({ q: "brain anatomy atlas mouse" });
  assert.ok(r.items.length > 0);
  console.log("  anatomy:", r.items.slice(0, 3).map((x) => `${x.acronym || x.name} (${x.why[0]})`).join(" | "));
  const nwb = e.recommend({ q: "electrophysiology", format: "HDF5" });
  console.log("  HDF5 ephys:", nwb.items.slice(0, 3).map((x) => x.acronym || x.name).join(", "), "relaxed:", nwb.relaxed);
  const relax = e.recommend({ q: "neuron morphology", format: "NoSuchFormat", kind: "atlas" });
  assert.ok(relax.relaxed.includes("format"));
  console.log("  relax:", relax.relaxed, relax.items.slice(0, 2).map((x) => x.acronym || x.name));
  let evs = await events(e, say("Which ontologies does BIDS use?"));
  const c = evs.find((x) => x.type === "connections")?.connects;
  assert.ok(c && c.found && c.resource.label === "BIDS", JSON.stringify(c)?.slice(0, 200));
  console.log("  BIDS:", tokens(evs).slice(0, 220));
  evs = await events(e, say("What standards are there and how do they connect?"));
  assert.ok(evs.find((x) => x.type === "connections").connects.overview);
  console.log("  overview:", tokens(evs).slice(0, 200));
  evs = await events(e, say("who are the contributors?"));
  assert.equal(evs.find((x) => x.type === "contributors").credits.mode, "everyone");
  console.log("  contributors:", tokens(evs));
  // Entries not evaluated yet are listed, with grade and score null and a note.
  const fresh = data.entries.filter((x) => !x.evaluated && !x.legacy);
  if (fresh.length) {
    const x = e.recommend({ q: fresh[0].name }).items.find((y) => y.id === fresh[0].id);
    assert.ok(x && x.grade == null && x.why.some((w) => w.startsWith("Not evaluated yet")));
    console.log("  not evaluated yet:", fresh.map((y) => y.id).join(", "));
  }
});
