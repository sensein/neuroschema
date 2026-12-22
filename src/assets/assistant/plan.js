// The query plan contract, defined once. The JSON Schema sent to providers (structured output), the compact
// description in the planner prompt, and the runtime validator are all generated from PLAN below, so they cannot
// drift. The same contract is used in every mode: rules, Local AI and bring-your-own-token.
//
// A plan describes a bounded query against the snapshot. It never carries executable expressions, paths, URLs or
// provider settings: every value is a listed id, a known enum member, a number or a short mention string.

export const KINDS = ["ontology", "schema", "vocabulary", "atlas", "data-standard", "knowledge-base"];
export const GRADE_ORDER = ["A", "B", "C", "D", "E"];
export const COMPONENTS = ["findable", "accessible", "interoperable", "reusable", "quality", "maintenance", "adoption"];

// Filterable fields: their value type and allowed operators.
const NUM_OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "between"];
export const FIELDS = {
  id: { type: "id", ops: ["ne", "nin", "eq", "in"] }, // "anatomy ontologies but not UBERON", "exclude the Cell Ontology"
  type: { type: "enum", values: KINDS, ops: ["eq", "ne", "in", "nin"] },
  category: { type: "category", ops: ["eq", "ne", "in", "nin"] },
  grade: { type: "enum", values: GRADE_ORDER, ops: ["eq", "ne", "in", "nin", "gt", "gte", "lt", "lte"] }, // gt/gte = better
  overall: { type: "number", min: 0, max: 100, ops: NUM_OPS },
  fair: { type: "number", min: 0, max: 48, ops: NUM_OPS },
  adopters: { type: "number", min: 0, max: 10000, ops: NUM_OPS },
  penalty: { type: "number", min: 0, max: 50, ops: NUM_OPS },
  format: { type: "format", ops: ["eq", "ne", "in", "nin"] },
  license: { type: "string", ops: ["eq", "ne"] },
  species: { type: "string", ops: ["eq", "ne"] },
  status: { type: "enum", values: ["active", "legacy"], ops: ["eq", "ne"] },
  evaluated: { type: "boolean", ops: ["eq"] },
  ...Object.fromEntries(COMPONENTS.map((c) => [c, { type: "number", min: 0, max: c === "quality" ? 20 : c === "maintenance" || c === "adoption" ? 16 : 12, ops: NUM_OPS }])),
};
export const ORDER_FIELDS = ["overall", "fair", "adopters", "penalty", "grade", "name", "lastActivity", ...COMPONENTS];
export const SHOW_FIELDS = ["overall", "fair", "grade", "adopters", "penalty", "type", "category", "license", "formats", "lastActivity", "version", ...COMPONENTS];
export const ACTIONS = ["lookup", "list", "rank", "count", "aggregate", "group", "compare", "explain", "methodology", "connections", "credits", "others", "changes", "recommend", "search", "adopters", "maintainer", "publications", "evaluator", "similar", "more", "improve"];
// People can ask about exactly three things. Every query plan names its domain first; the operation is scoped by it.
//   contributors  who added or updated entries in the catalog (names, GitHub, ORCID, dates, pull requests)
//   evaluation    scores, grades, FAIR subtotal, components, penalties, partial (*), runs, rubric, methodology,
//                 and who or what scored a resource (the automated run)
//   resources     the entries themselves: lookup, search, list, compare, rank, counts, and their own facts
//                 (maintainer, adopters, publications, license, formats, species, links, ecosystem connections)
export const DOMAINS = ["contributors", "evaluation", "resources"];
const SHARED = ["lookup", "list", "rank", "count", "aggregate", "group", "compare", "more", "changes"];
export const DOMAIN_ACTIONS = {
  contributors: ["credits", "others", "more", "changes", "count", "list"],
  evaluation: [...SHARED, "explain", "improve", "methodology", "evaluator"],
  resources: [...SHARED, "connections", "recommend", "search", "adopters", "maintainer", "publications", "similar"],
};
export const DOMAIN_TEXT = {
  contributors: "who added or updated entries in NeuroSchema: names, GitHub, ORCID, dates and pull requests",
  evaluation: "scores, grades, FAIR subtotal, components, penalties, partial assessment (*), runs, rubric and methodology, and who or what scored a resource (the automated run)",
  resources: "the catalog entries themselves (lookup, search, list, compare, rank, counts) and their own facts: maintainer, adopters, publications, license, formats, species, links, ecosystem connections",
};
// Actions that belong to one domain only decide it; shared actions take the domain the plan names.
const ONLY = Object.fromEntries(ACTIONS.map((a) => [a, DOMAINS.filter((d) => DOMAIN_ACTIONS[d].includes(a))]));
export const EVALUATION_FIELDS = new Set(["overall", "fair", "grade", "penalty", "evaluated", ...COMPONENTS]);
// The domain a query plan's actions and fields imply, or null when they disagree (an invalid plan).
export function domainOf(plan) {
  if (!plan || plan.kind !== "query") return null;
  const forced = new Set();
  for (const a of plan.actions) if (ONLY[a].length === 1) forced.add(ONLY[a][0]);
  if (forced.size > 1) return null;
  if (forced.size === 1) return [...forced][0];
  if (plan.domain === "contributors" && plan.actions.every((a) => DOMAIN_ACTIONS.contributors.includes(a))) return "contributors";
  if (DOMAINS.includes(plan.domain) && plan.domain !== "contributors") return plan.domain;
  const evalUse = plan.filters.some((f) => EVALUATION_FIELDS.has(f.field)) || EVALUATION_FIELDS.has(plan.order?.field) || plan.fields.some((f) => EVALUATION_FIELDS.has(f));
  return evalUse ? "evaluation" : "resources";
}
// Checks each action against the plan's domain. Returns the plan with its domain settled, or { error }.
export function checkDomain(plan) {
  if (plan.kind !== "query") return { plan };
  const d = domainOf(plan);
  if (!d) return { error: `actions from different domains: ${plan.actions.join(", ")}` };
  const bad = plan.actions.filter((a) => !DOMAIN_ACTIONS[d].includes(a));
  if (bad.length) return { error: `${bad.join(", ")} not allowed in ${d}` };
  if (d === "contributors" && (plan.filters.some((f) => f.field !== "id") || plan.order || plan.fields.length)) return { error: "contributors plans take no resource filters" };
  return { plan: plan.domain === d ? plan : { ...plan, domain: d } };
}
// Questions about the site itself, answered from its published pages.
export const SITE_TOPICS = ["about", "identity", "contribute", "submit", "contact", "cite", "open_source", "false_premise", "people"];
export const SCOPES = ["catalog", "visible", "previous", "displayed", "ids"];
export const CLARIFY_REASONS = ["ambiguous_entity", "missing_target", "unclear_metric", "unknown_id", "unsupported_filter", "conflict", "impossible_range", "unresolved_clause", "empty_selection", "ordinal_out_of_range", "follow_up"];
export const UNSUPPORTED_REASONS = ["capability", "missing_data", "hypothetical", "external", "write", "private_data", "instructions", "not_recorded"];
export const LIMITS = { question: 500, ids: 10, filters: 8, actions: 4, fields: 8, limit: 50, mention: 80, candidates: 5, ordinals: 10 };

// The single definition. `nullable` fields must be present (strict structured output) but may be null;
// `optional` fields may be omitted (they default) so hand-written plans like the spec's example stay valid.
const str = (max) => ({ t: "string", max });
export const PLAN = {
  query: {
    domain: { t: "enum", values: DOMAINS },
    scope: { t: "enum", values: SCOPES },
    ids: { t: "array", items: str(60), max: LIMITS.ids, unique: true },
    ordinals: { t: "array", items: { t: "integer", min: 1, max: 50 }, max: LIMITS.ordinals, unique: true, optional: true },
    filters: {
      t: "array", max: LIMITS.filters, items: {
        t: "object", props: {
          field: { t: "enum", values: Object.keys(FIELDS) },
          op: { t: "enum", values: ["eq", "ne", "gt", "gte", "lt", "lte", "between", "in", "nin"] },
          value: { t: "value" },
        },
      },
    },
    order: { t: "object", nullable: true, props: { field: { t: "enum", values: ORDER_FIELDS }, direction: { t: "enum", values: ["asc", "desc"] } } },
    limit: { t: "integer", min: 1, max: LIMITS.limit, nullable: true },
    actions: { t: "array", items: { t: "enum", values: ACTIONS }, min: 1, max: LIMITS.actions, unique: true },
    fields: { t: "array", items: { t: "enum", values: SHOW_FIELDS }, max: LIMITS.fields, unique: true },
    text: { ...str(120), nullable: true, optional: true },
    ties: { t: "boolean", optional: true },
    unresolved: { t: "array", items: str(LIMITS.mention), max: 4, optional: true },
  },
  clarify: {
    reason: { t: "enum", values: CLARIFY_REASONS },
    mention: { ...str(LIMITS.mention), nullable: true },
    candidates: { t: "array", items: str(60), max: LIMITS.candidates, unique: true },
    kept: { t: "array", items: str(60), max: LIMITS.ids, unique: true, optional: true },
  },
  site: { topic: { t: "enum", values: SITE_TOPICS }, mention: { ...str(LIMITS.mention), nullable: true, optional: true } },
  help: {},
  unsupported: { reason: { t: "enum", values: UNSUPPORTED_REASONS }, mention: { ...str(LIMITS.mention), nullable: true, optional: true } },
  off_topic: {},
};
export const PLAN_KINDS = Object.keys(PLAN);

// ---------- JSON Schema (for providers' structured output) ----------
function schemaOf(f) {
  let s;
  if (f.t === "enum") s = { type: "string", enum: f.values };
  else if (f.t === "string") s = { type: "string", maxLength: f.max };
  else if (f.t === "integer") s = { type: "integer", minimum: f.min, maximum: f.max };
  else if (f.t === "boolean") s = { type: "boolean" };
  else if (f.t === "value") s = { anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "array", items: { anyOf: [{ type: "string" }, { type: "number" }] } }] };
  else if (f.t === "array") s = { type: "array", items: schemaOf(f.items), ...(f.max ? { maxItems: f.max } : {}), ...(f.min ? { minItems: f.min } : {}) };
  else if (f.t === "object") s = objectSchema(f.props);
  if (f.nullable) s = s.anyOf ? { anyOf: [...s.anyOf, { type: "null" }] } : { anyOf: [s, { type: "null" }] };
  return s;
}
function objectSchema(props, kind) {
  const properties = kind ? { kind: { type: "string", enum: [kind] } } : {};
  for (const [k, f] of Object.entries(props)) properties[k] = schemaOf(f);
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
}
// One object schema whose `kind` discriminates; strict providers (OpenAI) need every key required, so the union is
// expressed with anyOf over the kinds.
export function planJsonSchema() {
  return { anyOf: PLAN_KINDS.map((k) => objectSchema(PLAN[k], k)) };
}
// Providers that take one flat object schema only (OpenAI strict requires an object at the root).
export function planJsonSchemaRoot() {
  return { type: "object", properties: { plan: planJsonSchema() }, required: ["plan"], additionalProperties: false };
}

// ---------- prompt description ----------
function describe(f) {
  if (f.t === "enum") return f.values.map((v) => JSON.stringify(v)).join("|");
  if (f.t === "string") return `string(≤${f.max})`;
  if (f.t === "integer") return `integer ${f.min}–${f.max}`;
  if (f.t === "boolean") return "boolean";
  if (f.t === "value") return "string|number|boolean|[a,b]";
  if (f.t === "array") return `[${describe(f.items)}]`;
  if (f.t === "object") return `{${Object.entries(f.props).map(([k, v]) => `${k}: ${describe(v)}`).join(", ")}}`;
  return "?";
}
export function planPromptSpec() {
  return PLAN_KINDS.map((k) => {
    const props = Object.entries(PLAN[k]).map(([p, f]) => `${p}: ${describe(f)}${f.nullable ? "|null" : ""}${f.optional ? " (optional)" : ""}`);
    return `{"kind":"${k}"${props.length ? ", " + props.join(", ") : ""}}`;
  }).join("\n");
}
export function fieldsPromptSpec() {
  return Object.entries(FIELDS).map(([k, f]) => `${k} (${f.type}${f.values ? `: ${f.values.join("|")}` : ""}${f.max != null ? `, ${f.min}–${f.max}` : ""}; ops ${f.ops.join(",")})`).join("\n");
}

// ---------- structural validation ----------
// Returns { ok: true, plan } with optional keys filled in, or { ok: false, error } (malformed: a planner failure).
export function validateShape(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "not an object" };
  // Some providers wrap the plan (structured output needs an object root).
  if (raw.plan && Object.keys(raw).length === 1) raw = raw.plan;
  const kind = raw.kind;
  if (!PLAN_KINDS.includes(kind)) return { ok: false, error: `unknown kind ${JSON.stringify(kind)}` };
  const def = PLAN[kind];
  const out = { kind };
  for (const k of Object.keys(raw)) if (k !== "kind" && !(k in def)) return { ok: false, error: `unexpected key ${k}` };
  for (const [k, f] of Object.entries(def)) {
    if (!(k in raw) || raw[k] === undefined) {
      if (f.optional) { out[k] = defaultOf(f); continue; }
      return { ok: false, error: `missing ${k}` };
    }
    const err = check(raw[k], f, k);
    if (err) return { ok: false, error: err };
    out[k] = raw[k];
  }
  return { ok: true, plan: out };
}
const defaultOf = (f) => (f.t === "array" ? [] : f.t === "boolean" ? false : null);
function check(v, f, path) {
  if (v === null) return f.nullable ? null : `${path} is null`;
  if (f.t === "enum") return f.values.includes(v) ? null : `${path}: ${JSON.stringify(v)} is not allowed`;
  if (f.t === "string") return typeof v === "string" && v.length <= f.max ? null : `${path}: not a short string`;
  if (f.t === "integer") return Number.isInteger(v) && v >= f.min && v <= f.max ? null : `${path}: integer out of range`;
  if (f.t === "boolean") return typeof v === "boolean" ? null : `${path}: not a boolean`;
  if (f.t === "value") {
    if (["string", "number", "boolean"].includes(typeof v)) return typeof v === "string" && v.length > 80 ? `${path}: too long` : null;
    if (Array.isArray(v) && v.length <= 10 && v.every((x) => ["string", "number"].includes(typeof x))) return null;
    return `${path}: bad value`;
  }
  if (f.t === "array") {
    if (!Array.isArray(v)) return `${path}: not an array`;
    if (f.max != null && v.length > f.max) return `${path}: too many`;
    if (f.min != null && v.length < f.min) return `${path}: too few`;
    if (f.unique && new Set(v.map((x) => JSON.stringify(x))).size !== v.length) return `${path}: duplicates`;
    for (let i = 0; i < v.length; i++) { const e = check(v[i], f.items, `${path}[${i}]`); if (e) return e; }
    return null;
  }
  if (f.t === "object") {
    if (typeof v !== "object" || Array.isArray(v)) return `${path}: not an object`;
    for (const k of Object.keys(v)) if (!(k in f.props)) return `${path}: unexpected key ${k}`;
    for (const [k, p] of Object.entries(f.props)) {
      if (!(k in v)) return `${path}: missing ${k}`;
      const e = check(v[k], p, `${path}.${k}`); if (e) return e;
    }
    return null;
  }
  return `${path}: unknown type`;
}

// Parse model output: the first JSON object in the text (models sometimes wrap it in a code fence).
export function parseJson(text) {
  if (typeof text !== "string") return null;
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  return null;
}
