// The planner: when an AI writer is on, a first model call reads the question and returns a search plan as JSON
// (intent, resources, filters, topic, follow-up). It never answers and never sees more than the catalog's vocabulary;
// engine.js checks every field, runs the search itself, and falls back to its rules when the plan isn't usable.

// A JSON schema that works with strict structured output: every property required, optional ones nullable.
export function planSchema(v) {
  const nullable = (type) => ({ type: [type, "null"] });
  const choice = (values) => ({ type: ["string", "null"], enum: [...values, null] });
  return {
    type: "object", additionalProperties: false,
    required: ["intent", "resources", "filters", "topic", "follow_up", "exclude_shown", "clarify"],
    properties: {
      intent: { type: "string", enum: v.intents },
      resources: { type: "array", items: { type: "string" } },
      filters: {
        type: "object", additionalProperties: false,
        required: ["kind", "category", "species", "format", "open_license", "maintained", "used", "min_grade"],
        properties: {
          kind: choice(v.kinds), category: choice(v.categories.map((c) => c.id)), species: nullable("string"), format: choice(v.formats),
          open_license: nullable("boolean"), maintained: nullable("boolean"), used: nullable("boolean"), min_grade: choice(v.grades),
        },
      },
      topic: { type: "array", items: { type: "string" } },
      follow_up: { type: "boolean" }, exclude_shown: { type: "boolean" }, clarify: nullable("string"),
    },
  };
}

const INTENT_HELP = `help: how to use this site or what it can do · greeting: hello, thanks, bye · stats: how many, counts, grades ·
list: list or show all resources of a kind or area · lookup: one named resource · compare: two named resources ·
recommend: find a resource for a need or task · connections: how resources link, what works with X ·
changes: what is new or recently changed · credits: who added or contributed · expand: "tell me more" about the previous answer ·
clarify: too vague to act on (put the question to ask in "clarify") · off_topic: clearly not about research data or this catalog`;

// The vocabulary the planner may use. Small on-device models get acronyms only, to save context.
export function vocabText(v, small = false) {
  const lines = [
    `KINDS: ${v.kinds.map((k) => `${k} (${v.kindLabels[k] || k})`).join(", ")}`,
    `CATEGORIES: ${v.categories.map((c) => `${c.id} (${c.name})`).join(", ")}`,
    `FORMATS: ${v.formats.join(", ")}`,
    `TAGS: ${v.tags.join(", ")}`,
    small ? `RESOURCES: ${v.resources.map((r) => r.acronym || r.name).join(", ")}`
      : `RESOURCES:\n${v.resources.map((r) => (r.acronym && r.acronym !== r.name ? `${r.acronym} — ${r.name}` : r.name)).join("\n")}`,
  ];
  return lines.join("\n");
}

export function planMessages(question, turns, v, { small = false, brand = "the catalog" } = {}) {
  const system = `You read questions sent to ${brand}'s chat, a catalog of research ontologies, schemas and standards, and turn each into a ` +
    "search plan. Never answer the question. Reply with one JSON object only, with these fields: intent, resources (names or acronyms the " +
    "user means, including ones they refer back to such as \"it\" or \"the second one\", using the recent turns), filters (kind, category, " +
    "species, format, open_license, maintained, used, min_grade; null when not asked for), topic (content words for the search, expanded with " +
    "synonyms from the vocabulary below; no filler words), follow_up (true when the question depends on earlier turns), exclude_shown (true " +
    "when the user wants other results than those already shown), clarify (a short question to ask when intent is clarify, else null).\n" +
    `INTENTS: ${INTENT_HELP}\n"Standards" means the data-standard kind; only "resources", "everything" or "the catalog" mean all kinds.\n\n${vocabText(v, small)}`;
  const recent = turns.length ? turns.map((t, i) => `${i + 1}. Q: ${t.question}\n   plan: ${t.plan ? JSON.stringify(t.plan) : "none"}\n   shown: ${t.ids.join(", ") || "none"}\n   answer: ${t.answer}`).join("\n") : "none";
  return [{ role: "system", content: system }, { role: "user", content: `RECENT TURNS:\n${recent}\n\nQUESTION: ${question}` }];
}

// The first JSON object in a model's reply (tolerates code fences and stray text).
export function parseJson(text) {
  const t = String(text || "").replace(/```(?:json)?/gi, "");
  const start = t.indexOf("{");
  if (start < 0) throw new Error("the plan wasn't JSON");
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return JSON.parse(t.slice(start, i + 1));
  }
  throw new Error("the plan was cut off");
}

// A planner for engine.chat({ planner }): (question, turns, vocabulary, { signal }) → the model's plan object.
export function makePlanner(generate, { small = false, brand = "the catalog", maxTokens = 300 } = {}) {
  return async (question, turns, v, { signal } = {}) => {
    const schema = planSchema(v);
    let out = "";
    for await (const piece of generate(planMessages(question, turns, v, { small, brand }), { maxTokens, temperature: 0, json: { name: "plan", schema }, signal })) {
      out += piece || "";
      if (out.length > 4000) break;
    }
    return parseJson(out);
  };
}
