// The recommender and chat, in the browser: a port of the former API's recommend.py, chat.py, ecosystem.py and
// contributors.py, working from /assist.json (scripts/assist-data.mjs). Nothing is sent anywhere.
//
//   const engine = await loadEngine();             // fetches /assist.json once
//   engine.recommend({ q, category, kind, … })     // guided recommendations (same shape the former API returned)
//   for await (const ev of engine.chat(messages, { generate })) …   // chat events: filters, results, connections,
//                                                                    // contributors, token…, done
// `generate(messages)` is optional: an async iterator of text pieces from an on-device model (llm.js). Without it,
// or when it fails, answers are the deterministic ones the server gave without a model.

// ---------- small helpers ----------
const escRx = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tokens = (s) => String(s || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const round3 = (x) => Math.round(x * 1000) / 1000;
// Python's round(): halves go to the even neighbor.
const pyRound = (x) => {
  const f = Math.floor(x), d = x - f;
  if (Math.abs(d - 0.5) < 1e-9) return f % 2 === 0 ? f : f + 1;
  return d > 0.5 ? f + 1 : f;
};
const lower = (s) => String(s || "").toLowerCase();
// Stable sort by a key tuple, like Python's sorted(key=…).
const cmp = (a, b) => {
  for (let i = 0; i < a.length; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
};
const sortBy = (xs, key, reverse = false) => xs.map((x, i) => [key(x), i, x]).sort((p, q) => (reverse ? cmp(q[0], p[0]) : cmp(p[0], q[0])) || p[1] - q[1]).map((p) => p[2]);

// ---------- recommend.py ----------
const OPEN_LICENSE = /\b(CC0|CC[- ]BY(?![- ]?NC)(?![- ]?ND)|MIT|Apache|BSD|GPL|LGPL|MPL|ODbL|ODC|PDDL|public domain|Unlicense)\b/i;
const STOPWORDS = new Set(`a an and are as at be best but by can do does for from good have i if in into is it its looking me my need
needs of on or our please recommend recommendation should some something suggest that the their them there these this to
use used using want we what which with would you your ontology ontologies schema schemas vocabulary vocabularies standard
standards resource resources find show give they how who why where when was were has had any all about other others
each between together tell know exist exists available here also just than then will could may might many much very one
ones did way ways list kind kinds there's what's it they're`.split(/\s+/));
export const GRADES = ["A", "B", "C", "D", "E"];
const MAINTAINED_YEARS = 2;
const RELAX_ORDER = [["format", "format"], ["used", "used by other projects"], ["open_license", "open license"],
  ["maintained", "actively maintained"], ["min_grade", "minimum grade"], ["kind", "type"], ["category", "area"]];
export const words = (q) => (lower(q).match(/[a-z0-9]+/g) || []).filter((w) => w.length > 1 && !STOPWORDS.has(w)).slice(0, 10);

// ---------- ecosystem.py ----------
const SCOPE_LABEL = { bridge: "bridge between communities", within: "within the same community", shared: "shared infrastructure" };
export const SCOPE_ORDER = { bridge: 0, within: 1, shared: 2 };
const SOURCE_LABEL = { curated: "curated", rrid: "RRID", fairsharing: "FAIRsharing" };
export const KIND_LAYERS = {
  ontology: new Set(["ontology_terminology"]), vocabulary: new Set(["ontology_terminology"]), atlas: new Set(["ontology_terminology"]),
  "knowledge-base": new Set(["ontology_terminology"]), schema: new Set(["data_standard", "dataset_organization", "schema_language"]),
  "data-standard": new Set(["data_standard", "dataset_organization"]),
};
const INTENT = new RegExp(
  String.raw`\b(connect\w*|link\w*|works? (with|together)|compatib\w*|interoperat\w*|integrat\w*|bridg\w*|related to|relationship\w*|` +
  String.raw`relations?|depend\w*|imports?|import(s|ed|ing)|reus\w*|used (by|with|in|together)|uses|use[sd]? with|use[sd]? by|alongside|` +
  String.raw`pair\w* with|go(es)? with|fits? with|fit together|relate|interact\w*|landscape|ecosystem|neighbou?rs?)\b` +
  String.raw`|\b(does|do|can)\b[^?.!]*\b(use|support|accept|organi[sz]e|annotate|extend|store|reference)\b`,
);
const COMMON = new Set(["go", "cl", "hed", "mf", "nd", "json", "yaml", "tiff", "mp4", "gin", "bil", "sparc", "ember", "pro", "cas", "nix", "cdes"]);
export const isConnectionQuestion = (text) => INTENT.test(text || "");

// ---------- retrieval vocabulary ----------
// A light stemmer: plurals, -ing, -ed, -tion. The same on both sides, so "datasets" meets "dataset", "describes" meets "describe".
const kindWord = (q) => /\b(ontolog|schema|vocabular|atlas|knowledge base|standard)/i.test(q || "");
export const stemW = (w) => {
  w = String(w || "").toLowerCase();
  if (w.length <= 3) return w;
  w = w.replace(/ies$/, "y").replace(/([^su])s$/, "$1");
  if (w.length > 5) w = w.replace(/(ing|ed)$/, "");
  w = w.replace(/ations?$/, "at").replace(/tions?$/, "t");
  if (w.length > 7) w = w.replace(/ive$/, "");
  if (w.length > 5) w = w.replace(/e$/, "");
  return w;
};
// Words too generic to steer a search (they appear in most descriptions): kept, but with a very low weight.
const GENERIC_Q = new Set(["describ", "use", "used", "provid", "standard", "data", "information", "research", "resourc", "ontology", "schema",
  "format", "file", "tool", "support", "common", "includ", "allow", "help", "work", "type"].map((w) => w));
// Concepts from the catalog's own areas and tags: a query word pulls in that area's vocabulary and category.
const CONCEPTS = [
  { when: ["dataset", "datasets", "metadata", "curation", "dcat", "datacite"], terms: ["dataset", "metadata", "datacite", "curation", "organization", "structure", "archive"], cats: ["metadata"], kinds: ["schema", "data-standard"] },
  { when: ["cell", "cells", "celltype", "transcriptomic"], terms: ["cell"], cats: ["cells"] },
  { when: ["region", "regions", "anatomy", "anatomical", "atlas", "atlases", "parcellation", "brain-region"], terms: ["anatomy", "region", "parcellation"], cats: ["anatomy", "atlases"] },
  { when: ["eeg", "meg", "ieeg", "ecog", "ephys", "electrophysiology", "spike", "spikes", "lfp", "neurophysiology", "recording", "recordings"], terms: ["electrophysiology", "neurophysiology", "eeg", "meg", "ieeg", "ephys"], cats: ["neurodata"] },
  { when: ["mri", "fmri", "neuroimaging", "imaging", "pet", "dmri", "volumetric"], terms: ["mri", "fmri", "neuroimaging", "imaging"], cats: ["neurodata"] },
  { when: ["disease", "diseases", "disorder", "disorders", "phenotype", "clinical", "neurodegenerative", "neurodegeneration", "psychiatric", "psychiatry"], terms: ["disease", "disorder", "neurodegeneration", "psychiatry", "phenotype"], cats: ["disease"] },
  { when: ["behavior", "behaviour", "behavioral", "cognition", "cognitive", "task", "tasks", "paradigm"], terms: ["behavior", "cognition", "task", "paradigm"], cats: ["behavior"] },
  { when: ["gene", "genes", "protein", "synapse", "synaptic", "molecular", "neurotransmitter", "neurotransmitters"], terms: ["gene", "synapse", "molecular"], cats: ["molecular"] },
  { when: ["model", "models", "simulation", "computational", "modeling", "modelling"], terms: ["model", "simulation"], cats: ["modeling"] },
  { when: ["questionnaire", "questionnaires", "assessment", "assessments", "survey"], terms: ["questionnaire", "assessment"] },
];

// ---------- answer check (verify) ----------
// Names too generic to count as naming a resource.
const NAME_GENERIC = new Set(["data", "model", "models", "schema", "schemas", "ontology", "ontologies", "standard", "standards", "format", "formats",
  "atlas", "brain", "cell", "cells", "neuron", "neurons", "archive", "archives", "behavior", "metadata", "imaging", "image", "vocabulary", "core",
  "common", "open", "neuroscience", "anatomy", "genes", "gene", "disease", "mouse", "human", "events"]);
// Two-letter capitals that are ordinary words, not acronyms.
const SHORT_CAPS = new Set(["IT", "OR", "AN", "AS", "AT", "BE", "BY", "DO", "IF", "IN", "IS", "NO", "OF", "ON", "SO", "TO", "UP", "US", "WE", "ME", "MY", "OK", "ID", "AI"]);
// Capitalized terms that are never "an unknown resource".
export const VERIFY_ALLOW = new Set(`NeuroSchema FAIR JSON JSON-LD RDF RDFS OWL SKOS SHACL SPARQL OBO API APIs REST DOI DOIs URL URLs URI IRI HTTP HTTPS HTML
CSV TSV XML YAML TTL SQL PDF PNG TIFF ORCID RRID NIH NSF BRAIN BBQS MRI FMRI EEG MEG ECOG IEEG LFP EPHYS PET CT DNA RNA CNS GPU CPU LLM AI
MIT BSD GPL LGPL MPL CC CC0 CC-BY ODBL APACHE
AND THE FOR NOT BUT ALL ANY YES USE NEW ONE TWO TOP KEY NOTE ONLY BEST ALSO NONE III`.split(/\s+/));
// Words that can start "<Name> Ontology" without being part of the name.
const LEADING = new Set(["the", "a", "an", "this", "that", "its", "their", "each", "any", "your", "our", "open", "common", "which", "what", "both", "either", "or", "and", "for", "use", "try"]);
const FOLLOW_UP = /\b(it|its|this|that|they|them|those|these|one|ones|first|second|third|last|other|more|else|instead|why|how about|what about|which)\b/i;
export const OFF_TOPIC = "I only answer questions about the resources in NeuroSchema's catalog. Try asking about a type of data, a standard or a task.";
// ---------- intent features ----------
export const PLAN_INTENTS = ["help", "greeting", "stats", "list", "lookup", "compare", "recommend", "connections", "changes", "credits", "expand", "clarify", "off_topic"];
export const INTENTS = ["help", "greeting", "list", "stats", "changes", "credits", "lookup", "compare", "connections", "recommend", "offtopic"];
const stem = (w) => (w.length > 4 ? w.replace(/ies$/, "y").replace(/(ing|ed|es|s)$/, "") : w);
// Typos and shorthand people type, plus a few domain synonyms (used for intent features, not for search).
const SYNONYMS = { wat: "what", wht: "what", waht: "what", whats: "what", hw: "how", u: "you", ur: "your", pls: "please", plz: "please",
  thx: "thanks", thanx: "thanks", ty: "thanks", tnx: "thanks", hey: "hi", hii: "hi", heya: "hi", helo: "hello", hallo: "hello",
  versus: "vs", v: "vs", diff: "difference", atlas: "anatomy", atlases: "anatomy", spikes: "electrophysiology", spike: "electrophysiology",
  ephys: "electrophysiology", mri: "neuroimaging", fmri: "neuroimaging", mice: "mouse", rats: "rat", humans: "human" };
const DOMAIN_WORDS = `eeg meg ecog ieeg lfp electrophysiology neuroimaging imaging microscopy calcium behavior behaviour cognition cognitive
cell neuron gene protein synapse synaptic disease phenotype anatomy region connectivity connectome annotation annotate metadata dataset
data share sharing store archive model modeling simulation ontology schema standard vocabulary format file terminology terms mouse rat human
zebrafish fly worm primate brain spike recording recordings experiment experiments tracking pose video omics transcriptomics knowledge graph`.split(/\s+/);
const VAGUE = new Set(["data", "information", "info", "stuff", "thing", "things", "anything", "neuroscience", "science", "research", "brain",
  "work", "project", "projects", "question", "questions"]);
const GREET_CORE = new Set(["hi", "hello", "thanks", "thank", "bye", "goodbye", "ok", "okay", "cool", "great", "nice", "cheers", "morning",
  "afternoon", "evening", "awesome", "perfect", "yo"]);
const GREET = new Set([...GREET_CORE, "you", "so", "much", "a", "lot", "there", "good", "see", "ya", "got", "it", "very", "all", "again", "bot", "neuroschema", "and", "for", "the", "help"]);
const META_PHRASES = ["what can i do", "what can you do", "what can i ask", "what should i ask", "what do you do", "how does this work",
  "how does it work", "how this works", "how do i use", "how can i use", "how to use", "how do i start", "what is this", "what s this",
  "what is this site", "what is neuroschema", "what is here", "what s here", "who are you", "what are you", "getting started", "help me",
  "what is this place", "what is this tool", "how do you work", "can you help", "can i do", "can you do", "can i ask", "else can i",
  "else can you", "anything else", "what else", "what more can i", "other things can i", "how do i ask"];
const META_WORDS = new Set(["here", "site", "website", "page", "tool", "app", "chat", "bot", "you", "neuroschema", "help", "use", "work"]);
const STATS_PHRASES = ["how many", "number of", "grade distribution", "statistics", "stats", "total number", "how big",
  "which categories", "what categories", "which areas", "what areas", "what grades", "which grades", "how is it evaluated", "evaluation method"];
const STATS_WORDS = new Set(["categories", "category", "areas", "grades", "evaluated", "evaluation", "graded", "scored", "scoring", "rated", "method", "criteria", "total", "count", "counts"]);
const TIME_PHRASES = ["what is new", "what s new", "what changed", "what has changed", "recent changes", "recently added", "recently updated",
  "latest additions", "latest changes", "latest updates", "new resources", "changelog", "this month", "this week", "this year", "lately"];
const TIME_WORDS = new Set(["new", "recent", "recently", "changed", "changes", "latest", "lately", "updates", "newest"]);
const PEOPLE_WORDS = new Set(["who", "contributed", "contributor", "contributors", "credited", "author", "authors", "curated", "curator"]);
const COMPARE_WORDS = new Set(["vs", "compare", "compared", "comparing", "comparison", "difference", "differences", "differ", "between", "better"]);
const LOOKUP_PHRASES = ["what is", "what are", "what s", "tell me about", "tell me more", "describe", "explain", "info on", "information about",
  "information on", "details on", "details about", "more about", "who maintains", "show me", "look up", "lookup", "overview of", "what does"];
const ATTR = [
  { id: "license", rx: /\blicen[cs]e[ds]?\b/ }, { id: "grade", rx: /\b(grade|graded|score|scored|rating)\b/ },
  { id: "adopters", rx: /\b(adopters?|used by|how many projects|who uses|usage)\b/ }, { id: "updated", rx: /\b(updated?|maintained|last activity|active)\b/ },
  { id: "formats", rx: /\bformats?\b/ }, { id: "species", rx: /\bspecies\b/ }, { id: "homepage", rx: /\b(homepage|website|url|link to)\b/ },
  { id: "maintainer", rx: /\b(maintainer|maintains|who runs)\b/ },
];
const MORE_LIKE = /\b(others?|other ones|other options?|alternatives?|anything else like|something else like|more like (this|that|these|those|it)|similar ones?|anything similar|something similar)\b/;
const LIST_PHRASES = ["list", "show all", "show me all", "enumerate", "all the ontologies", "all the schemas", "all the standards",
  "all the resources", "all resources", "full list", "complete list", "everything you have", "what do you have"];
const EXPAND = /^(tell me more|more|go on|go ahead|elaborate|more details|more detail|more info|explain|explain more|continue|keep going|details|and|and then|what else about it|say more|(show|give|tell|list)( me)?( the| all| some)? (more|details?|all|everything|full( list| details)?|rest|others)|(more|details?|full) (please|pls)|expand|expand (it|that|this)|in detail|go deeper)$/;
// Words that make up "show more"-style follow-ups, for typo-tolerant matching ("show moer", "detials", "mroe").
const EXPAND_VOCAB = ["show", "give", "tell", "list", "me", "more", "details", "detail", "all", "everything", "full", "rest", "others",
  "please", "expand", "continue", "elaborate", "explain", "go", "on", "ahead", "deeper", "keep", "going", "info", "say", "and", "the", "some"];
// Damerau–Levenshtein (adjacent transpositions count as one edit).
function typoDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
// Correct a token to the nearest follow-up word when it is a likely typo of one.
function fixFollowupTypo(t) {
  if (EXPAND_VOCAB.includes(t) || t.length < 3) return t;
  let best = t, bd = t.length >= 6 ? 2 : 1;
  for (const w of EXPAND_VOCAB) { if (w.length < 3) continue; const d = typoDistance(t, w); if (d <= bd) { best = w; bd = d - 0.5; } }
  return best;
}
export const isExpandPhrase = (toks) => {
  const t = toks.filter((x) => x !== "please" && x !== "pls" && x !== "plz");
  if (!t.length || t.length > 6) return false;
  return EXPAND.test(t.join(" ")) || EXPAND.test(t.map(fixFollowupTypo).filter((x) => x !== "please").join(" "));
};
// Clearly not about research data: food, weather, sports, entertainment, trivia.
const OFF_WORDS = new Set(`pizza food restaurant restaurants recipe recipes cook cooking cake dinner lunch breakfast coffee beer wine weather
forecast rain temperature sunny sport sports football soccer basketball baseball game games score movie movies film films song songs music
lyrics celebrity actor actress joke jokes poem poems capital president election politics stock stocks crypto bitcoin price prices hotel
flight flights travel vacation holiday horoscope dating girlfriend boyfriend car cars shopping fashion`.split(/\s+/));
// Words that can never be the topic of a recommendation.
const FILLER = new Set(["open", "license", "licence", "licensed", "free", "maintained", "actively", "active", "popular", "widely", "available", "alternatives", "alternative", "similar", "there", "else", "things", "thing", "stuff", "something", "anything", "everything", "other", "others", "else", "do", "can", "more",
  "show", "give", "list", "get", "see", "some", "lot", "lots", "tell", "ask", "go", "try", "like", "really", "maybe", "options", "option", "ideas"]);
const BARE = new Set(["the", "a", "an", "about", "info", "please", "and", "its"]);
const ATTR_WORDS = new Set(["license", "licence", "grade", "score", "formats", "format", "species", "homepage", "maintainer", "adopters", "updated"]);
const NEED_WORDS = new Set(["need", "want", "looking", "recommend", "suggest", "best", "good", "should", "which", "find", "store", "annotate",
  "share", "organize", "organise", "choose", "pick", "for", "using", "use", "standardize", "describe"]);
const FEATURE_WORDS = new Set([...META_WORDS, ...STATS_WORDS, ...TIME_WORDS, ...PEOPLE_WORDS, ...COMPARE_WORDS, ...NEED_WORDS, ...GREET, ...ATTR_WORDS]);
const PLURAL_KIND = { ontology: "ontologies", schema: "schemas", vocabulary: "vocabularies", atlas: "atlases", "data-standard": "data standards", "knowledge-base": "knowledge bases" };
export const VERIFY_NOTICE ="The AI answer included something not in NeuroSchema's data, so the answer below is built directly from the catalog.";

// ---------- chat.py ----------
const NEEDS = {
  maintained: /\b(maintained|active(ly)?|up[- ]to[- ]date|recent(ly)?|current|alive|updated)\b/,
  open_license: /\b(open[- ]?(licen[cs]e|source|access)?|free(ly)? (to )?(use|reuse)|cc0|cc[- ]by|permissive|reusable)\b/,
  used: /\b(widely used|popular|adopted|community|used by|established|well[- ]known|standard choice)\b/,
};
const GRADE_WORDS = /\b(high[- ]quality|high[- ]grade|grade [ab]|well[- ]evaluated)\b/;
// "best" sorts by overall score; it never filters by grade.
const SORT_WORDS = /\b(best|top[- ]rated|highest[- ](rated|scor\w*|grade\w*)|by (score|grade))\b/;
const STRICT_KINDS = new Set(["ontology", "schema", "atlas", "knowledge-base"]);
const KIND_PLURAL = { ontology: "ontologies and vocabularies", vocabulary: "ontologies and vocabularies", atlas: "ontologies and atlases",
  "knowledge-base": "knowledge bases and ontologies", schema: "schemas and standards", "data-standard": "data standards" };

// ---------- contributors.py ----------
const CREDIT_WORDS = String.raw`(add(ed|s)?|creat\w*|contribut\w*|submitt?\w*|curat\w*|credit\w*|put|enter\w*|includ\w*|updat\w*|edit\w*|correct\w*|made|done)`;
const WHO_DID = new RegExp(String.raw`\bwho\b.{0,40}\b${CREDIT_WORDS}\b|\b(contributors?|credits?|credited)\b.{0,12}\b(of|for|to|on|behind)\b|\b${CREDIT_WORDS}\s+by\s+(whom|who)\b`, "i");
const PERSON_DID = new RegExp(String.raw`\b${CREDIT_WORDS}\b|\bcontributions?\b|\bwork(ed)?\b|\bresources?\b|\bentries\b`, "i");
const EVERYONE = /\b(contributors?|who contribut\w*|top contribut\w*|most active|who (is|are) behind|who (added|adds|submitted) (the )?most|how many (people|contributors|persons))\b/i;
const PRONOUN_THING = /\b(it|its|this|that|this one|that one)\b/i;
const PRONOUN_PERSON = /\b(they|them|their|he|him|his|she|her|that person|this person)\b/i;
const KIND_WORDS = { ontology: "ontolog(y|ies)", schema: "schemas?", vocabulary: "vocabular(y|ies)", atlas: "atlas(es)?",
  "data-standard": "(data )?standards?", "knowledge-base": "knowledge[- ]bases?" };
const KIND_GROUP = { ontology: ["ontology", "vocabulary"], vocabulary: ["vocabulary", "ontology"], schema: ["schema", "data-standard"],
  "data-standard": ["data-standard", "schema"], atlas: ["atlas"], "knowledge-base": ["knowledge-base"] };
const KIND_WORD = { ontology: "ontologies and vocabularies", vocabulary: "ontologies and vocabularies", schema: "schemas and data standards",
  "data-standard": "schemas and data standards", atlas: "atlases", "knowledge-base": "knowledge bases" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const fmtDate = (d) => {
  const m = String(d || "").slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m || +m[2] < 1 || +m[2] > 12) return "";
  return `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}`;
};

export function createEngine(data, { now = () => new Date() } = {}) {
  const brand = data.brand || "the catalog";
  const KIND_LABEL = data.kindLabels || {};
  const cats = Object.fromEntries((data.categories || []).map((c) => [c.id, c]));
  const exclude = new Set(data.contributorsExclude || []);
  const isBot = (c) => {
    const gh = lower(c.github);
    return (!!gh && (gh.endsWith("[bot]") || exclude.has(gh))) || (!c.github && exclude.has(lower(c.name)));
  };
  const rows = (data.entries || []).map((e) => {
    const tA = tokens(e.acronym || "");
    const kc = [KIND_LABEL[e.kind] || e.kind, ...[e.category, ...(e.domains || [])].map((c) => cats[c]?.name || c)].join(" ");
    const field = (x) => tokens(x).map(stemW);
    const f = { name: field(`${e.acronym || ""} ${e.name}`), tags: field((e.tags || []).join(" ")), kc: field(kc), formats: field((e.formats || []).join(" ")),
      desc: field(e.description), extra: field(e.searchC) };
    return { ...e, _tA: tA, _tAll: [...tA, ...tokens(e.name), ...tokens(e.description), ...tokens(e.searchC)], _f: f };
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const active = rows.filter((r) => !r.legacy);
  const has = (toks, w) => toks.some((t) => t.startsWith(w));

  // ----- summaries (store._summary) -----
  function summary(r) {
    const desc = r.description || "";
    return {
      id: r.id, acronym: r.acronym, name: r.name,
      description: desc.length <= 180 ? desc : desc.slice(0, 177) + "…",
      category: r.category, categoryName: cats[r.category]?.name ?? null, domains: r.domains || [],
      kind: r.kind, kindLabel: KIND_LABEL[r.kind] || r.kind,
      formats: (r.formats || []).slice(0, 4), tags: (r.tags || []).slice(0, 6), species: (r.species || []).slice(0, 2),
      legacy: r.legacy, grade: r.grade, score: r.score, fair: r.fair, lastActivity: r.lastActivity, adopters: r.adopters,
      version: r.version, penalty: r.penalty, qualityPartial: r.qualityPartial, qualityNotAssessed: r.qualityNotAssessed,
      evaluated: r.evaluated,
    };
  }
  const summaries = (ids) => ids.filter((i) => byId.has(i)).map((i) => summary(byId.get(i)));

  function options() {
    const tally = (xs) => { const m = new Map(); for (const x of xs) if (x) m.set(x, (m.get(x) || 0) + 1); return [...m]; };
    const kinds = sortBy(tally(active.map((r) => r.kind)), ([, n]) => [-n]);
    const formats = sortBy(tally(active.flatMap((r) => [...new Set(r.formats || [])])), ([, n]) => [-n]).slice(0, 16);
    return {
      areas: (data.categories || []).map((c) => ({ id: c.id, name: c.name, blurb: c.blurb, count: c.reach || c.count })),
      kinds: kinds.map(([k, n]) => ({ id: k, name: KIND_LABEL[k] || k, count: n })),
      formats: formats.map(([k, n]) => ({ id: k, count: n })),
      needs: [
        { id: "maintained", name: "Actively maintained", help: `Updated in the last ${MAINTAINED_YEARS} years` },
        { id: "open_license", name: "Open license", help: "CC0, CC BY, MIT, Apache, BSD, GPL and similar" },
        { id: "used", name: "Used by other projects", help: "At least one known adopter" },
      ],
      grades: GRADES,
    };
  }

  // ----- retrieval: BM25F over weighted fields, a light stemmer and a few catalog concepts -----
  // Exact stem matches only (no prefix matching). A query with no content words and no filters finds nothing, unless
  // the caller asks to browse (the guided recommender and the catalog do; the chat never does).
  const FIELD_W = { name: 3, tags: 2.5, kc: 2, formats: 2, desc: 1, extra: 1 };
  const K1 = 1.2, B = 0.75;
  const avgLen = Object.fromEntries(Object.keys(FIELD_W).map((k) => [k, (active.reduce((a, r) => a + r._f[k].length, 0) / (active.length || 1)) || 1]));
  const dfCache = new Map();
  const df = (t) => {
    if (!dfCache.has(t)) dfCache.set(t, active.filter((r) => Object.keys(FIELD_W).some((k) => r._f[k].includes(t))).length);
    return dfCache.get(t);
  };
  const idf = (t) => Math.log(1 + (active.length - df(t) + 0.5) / (df(t) + 0.5));
  function bm25(r, t) {
    let tf = 0;
    for (const [k, w] of Object.entries(FIELD_W)) {
      const toks = r._f[k];
      let n = 0;
      for (const x of toks) if (x === t) n++;
      if (n) tf += (w * n) / (1 - B + (B * toks.length) / avgLen[k]);
    }
    return tf ? (idf(t) * tf * (K1 + 1)) / (K1 + tf) : 0;
  }
  // Concepts: a query word that names a research area pulls in that area's vocabulary and category. Only categories
  // that exist in this catalog are used.
  const conceptsFor = (stems) => {
    const out = [];
    for (const c of CONCEPTS) {
      if (!c.when.some((w) => stems.includes(stemW(w)))) continue;
      const catsOk = (c.cats || []).filter((id) => cats[id]);
      out.push({ terms: (c.terms || []).map(stemW), cats: catsOk, kinds: (c.kinds || []).filter((k) => KIND_LABEL[k]) });
    }
    return out;
  };
  // The query: content words (stemmed, filler dropped, generic words down-weighted) plus concept terms.
  function buildQuery(ws) {
    const orig = [];
    for (const w of ws) {
      if (FILLER.has(w)) continue;
      const t = stemW(w);
      if (orig.some((x) => x.t === t)) continue;
      orig.push({ t, word: w, qw: GENERIC_Q.has(t) ? 0.15 : 1 });
    }
    const known = orig.filter((x) => df(x.t) > 0);
    const concepts = conceptsFor(orig.map((x) => x.t));
    const extra = [];
    for (const c of concepts) for (const t of c.terms) if (!orig.some((x) => x.t === t) && !extra.some((x) => x.t === t) && df(t) > 0) extra.push({ t, word: null, qw: 0.35 });
    return { orig, known, extra, concepts, display: Object.fromEntries(known.map((x) => [x.word, idf(x.t)])) };
  }
  function candidates(query, f, limit = 200) {
    const terms = [...query.known, ...query.extra];
    const total = query.known.reduce((a, x) => a + x.qw * idf(x.t), 0);
    const ideal = query.known.reduce((a, x) => a + x.qw * idf(x.t) * (K1 + 1) * 3 / (K1 + 3), 0) || 1;
    const conceptCats = new Set(query.concepts.flatMap((c) => c.cats));
    const conceptKinds = new Set(query.concepts.flatMap((c) => c.kinds));
    const hasQuery = query.orig.length > 0;
    const filtered = ["category", "kind", "format", "min_grade", "maintained", "open_license", "used"].some((k) => f[k]) || f._ids != null;
    if (!hasQuery && !filtered && !f._browse) return [];
    let since = null;
    if (f.maintained) since = new Date(now().getTime() - 365 * MAINTAINED_YEARS * 864e5).toISOString().slice(0, 10);
    const ids = f._ids != null ? new Set(f._ids) : null;
    const exclude = new Set(f._exclude || []);
    let out = [];
    for (const r of active) {
      if (exclude.has(r.id)) continue;
      if (f.category && ![r.category, ...(r.domains || [])].includes(f.category)) continue;
      if (f.kind && r.kind !== f.kind) continue;
      if (f.format && !(r.formats || []).some((x) => lower(x) === lower(f.format))) continue;
      if (GRADES.includes(f.min_grade) && !(r.grade && r.grade <= f.min_grade)) continue;
      if (since && !(r.lastActivity && r.lastActivity >= since)) continue;
      if (f.used && !(r.adopters > 0)) continue;
      if (ids && !ids.has(r.id)) continue;
      let raw = 0, matched = 0;
      const hits = [];
      for (const x of terms) {
        const sc = bm25(r, x.t);
        if (!sc) continue;
        raw += x.qw * sc;
        if (x.word) { matched += x.qw * idf(x.t); hits.push(x.word); }
      }
      const inConcept = conceptCats.has(r.category) || (r.domains || []).some((d) => conceptCats.has(d));
      if (inConcept) raw += 0.8;
      if (conceptKinds.has(r.kind) && (raw > 0)) raw += 0.3;
      if (hasQuery) {
        if (!raw) continue; // the topic must match: no popular fill-ins
        const enough = query.known.length >= 2 ? matched >= 0.5 * total : matched > 0;
        if (!enough && !inConcept) continue;
      }
      out.push({ r, rel: hasQuery ? Math.min(1, raw / ideal) : 0, hits });
    }
    out = sortBy(out, (x) => [-x.rel, x.r.position]).slice(0, limit);
    if (f.open_license) out = out.filter((x) => OPEN_LICENSE.test(String(x.r.license || "")));
    return out;
  }

  function quality(r) {
    const score = (r.score || 0) / 100;
    const adopt = Math.min(r.adopters || 0, 20) / 20;
    let recent = 0;
    if (r.lastActivity) {
      const t = Date.parse(r.lastActivity);
      if (!Number.isNaN(t)) recent = Math.max(0, 1 - (now().getTime() - t) / 864e5 / 365 / 5);
    }
    return 0.6 * score + 0.25 * adopt + 0.15 * recent;
  }

  function reasons(s, hits) {
    const why = [];
    if (hits.length) why.push("Matches " + hits.slice(0, 4).map((w) => `“${w}”`).join(", "));
    if (s.grade) why.push(`Grade ${s.grade} (${s.score}/100)`);
    else why.push("Not evaluated yet: scored in the next evaluation run");
    if (s.adopters) why.push(`Used by ${s.adopters} project${s.adopters !== 1 ? "s" : ""}`);
    if (s.lastActivity) why.push(`Last updated ${s.lastActivity.slice(0, 7)}`);
    if (s.license) why.push(`${OPEN_LICENSE.test(String(s.license)) ? "Open license" : "License"}: ${s.license}`);
    if (s.formats?.length) why.push("Formats: " + s.formats.slice(0, 3).join(", "));
    return why;
  }

  function rank(cands, wts, sort) {
    if (!cands.length) return [];
    const ws = Object.keys(wts);
    let out = cands.map(({ r, rel, hits }) => {
      const q = quality(r);
      const s = summary(r);
      s.license = r.license;
      s.homepage = r.homepage;
      s.relevance = round3(rel);
      s.match = ws.length ? round3(0.85 * rel + 0.15 * q) : round3(q);
      s.why = reasons(s, hits);
      return s;
    });
    out = sortBy(out, (x) => [-x.match]);
    if (sort === "score" && ws.length) {
      const top = Math.max(...out.map((x) => x.relevance));
      const relevant = sortBy(out.filter((x) => x.relevance >= 0.6 * top), (x) => [-(x.score ?? -1), -x.relevance]);
      out = [...relevant, ...out.filter((x) => x.relevance < 0.6 * top)];
    }
    return out;
  }

  // ----- ecosystem -----
  const g = data.ecosystem;
  let _idx = null;
  const index = () => {
    if (_idx) return _idx;
    _idx = new Map();
    for (const n of g?.nodes || []) for (let k of [n.id, n.label, n.name, n.id.replace(/-/g, " ")]) { k = norm(k); if (k && !_idx.has(k)) _idx.set(k, n); }
    return _idx;
  };
  const resolve = (text) => (g && text ? index().get(norm(text)) || null : null);
  function mentioned(text) {
    if (!g || !text) return null;
    const t = ` ${norm(text)} `;
    let best = null;
    for (const [key, n] of index()) {
      if (key.length < 2 || !t.includes(` ${key} `)) continue;
      if (COMMON.has(key) && !new RegExp(`\\b${escRx(n.label)}\\b`).test(text)) continue;
      if (!best || key.length > best[0].length) best = [key, n];
    }
    return best ? best[1] : null;
  }
  const relationText = (r, names) => `${names[r.from]} ${(g.relations || {})[r.relation] || r.relation.replace(/_/g, " ")} ${names[r.to]}`;
  function sourceText(r) {
    if (r.origin === "neuroschema") return "NeuroSchema evaluation";
    const s = (r.sources || []).map((x) => SOURCE_LABEL[x] || x).join(", ");
    const v = (r.sources || []).includes("curated") ? (r.verified ? " · verified" : " · not yet verified") : "";
    const conf = r.confidence ? ` · ${r.confidence} confidence` : "";
    return `BBQS paper (${s})${conf}${v}`;
  }
  const nodeSummary = (n) => ({ id: n.id, label: n.label, name: n.name, entry: n.entry ?? null, layer: n.layer, communities: n.communities, bbqs: n.bbqs || false, homepage: n.homepage ?? null });
  function connections(nodeId, kind = null) {
    const names = Object.fromEntries(g.nodes.map((n) => [n.id, n.label]));
    const nodes = new Map(g.nodes.map((n) => [n.id, n]));
    const layers = KIND_LAYERS[kind || ""];
    const out = [];
    for (const e of g.edges) {
      if (e.s !== nodeId && e.t !== nodeId) continue;
      const other = nodes.get(e.s === nodeId ? e.t : e.s);
      if (layers && !layers.has(other.layer)) continue;
      out.push({
        id: other.id, label: other.label, name: other.name, entry: other.entry ?? null, homepage: other.homepage ?? null,
        layer: other.layer, community: other.communities[0], bbqs: other.bbqs || false,
        scope: e.scope, scopeLabel: SCOPE_LABEL[e.scope],
        relations: e.rels.map((r) => ({ text: relationText(r, names), relation: r.relation, origin: r.origin, source: sourceText(r), evidence: r.origin === "bbqs" ? r.evidence ?? null : null })),
      });
    }
    return sortBy(out, (x) => [SCOPE_ORDER[x.scope], lower(x.label)]);
  }
  function overview(kind = null) {
    const layers = KIND_LAYERS[kind || ""];
    const nodes = new Map(g.nodes.map((n) => [n.id, n]));
    const comm = Object.fromEntries((g.communities || []).map((c) => [c.id, c.label]));
    const layer = Object.fromEntries((g.layers || []).map((l) => [l.id, l.label]));
    const deg = Object.fromEntries(g.nodes.map((n) => [n.id, [0, 0]]));
    for (const e of g.edges) for (const x of [e.s, e.t]) { deg[x][0] += 1; deg[x][1] += e.scope === "bridge" ? 1 : 0; }
    const pool = g.nodes.filter((n) => !layers || layers.has(n.layer));
    const hubs = sortBy(pool, (n) => [-deg[n.id][0], -deg[n.id][1], lower(n.label)]).slice(0, 8);
    const names = Object.fromEntries(g.nodes.map((n) => [n.id, n.label]));
    const bridges = sortBy(g.edges.filter((e) => e.scope === "bridge"), (e) => [-(deg[e.s][0] + deg[e.t][0])]);
    const count = (key, labels) => {
      const m = new Map();
      for (const n of g.nodes) m.set(key(n), (m.get(key(n)) || 0) + 1);
      return sortBy([...m], ([, v]) => [-v]).map(([k, v]) => ({ label: labels[k] ?? k, count: v }));
    };
    return {
      found: true, overview: true,
      nodes: g.nodes.length, edges: g.edges.length, bridges: bridges.length,
      inCatalog: g.nodes.filter((n) => n.entry).length, paperOnly: g.nodes.filter((n) => !n.entry).length,
      layers: count((n) => n.layer, layer), communities: count((n) => n.communities[0], comm),
      hubs: hubs.map((n) => ({ ...nodeSummary(n), links: deg[n.id][0], bridgeLinks: deg[n.id][1], communityLabel: comm[n.communities[0]] ?? n.communities[0] })),
      topBridges: bridges.slice(0, 6).map((e) => ({ text: relationText(e.rels[0], names), between: [comm[nodes.get(e.s).communities[0]] ?? null, comm[nodes.get(e.t).communities[0]] ?? null] })),
    };
  }

  // ----- recommend() -----
  function connected(connectsQ, kind) {
    const n = resolve(connectsQ);
    if (!n) return null;
    const links = connections(n.id);
    const by_entry = {};
    for (const x of links) if (x.entry) by_entry[x.entry] = x;
    return { node: n, links, kind, by_entry };
  }
  const linkReasons = (link) => [...link.relations.slice(0, 2).map((r) => `${r.text} (${r.source})`), `Link: ${link.scopeLabel}`];
  function connectsSummary(conn, kind) {
    const layers = KIND_LAYERS[kind || ""];
    const others = conn.links.filter((x) => !x.entry && (!layers || layers.has(x.layer)));
    return {
      found: true, kind: kind ?? null, resource: nodeSummary(conn.node), count: conn.links.length, inCatalog: Object.keys(conn.by_entry).length,
      others: others.map((x) => ({ label: x.label, name: x.name, homepage: x.homepage, scope: x.scope, relations: x.relations.slice(0, 2).map((r) => r.text), source: x.relations[0].source })),
    };
  }

  function recommend({ q = null, limit = 8, page = 1, sort = null, connects = null, browse = false, exclude = null, topic = null, ...filters } = {}) {
    const f = Object.fromEntries(Object.entries(filters).filter(([, v]) => !(v === null || v === undefined || v === "" || v === false)));
    let ws = [...new Set([...words(q), ...(topic || []).flatMap((t) => words(String(t)))])].slice(0, 14);
    if (browse) f._browse = true;
    if (exclude?.length) f._exclude = exclude;
    const conn = connects && g ? connected(connects, f.kind) : null;
    if (conn) {
      f.connects = conn.node.id;
      const layers = KIND_LAYERS[f.kind || ""];
      f._ids = Object.entries(conn.by_entry).filter(([, x]) => !layers || layers.has(x.layer)).map(([i]) => i);
      if (layers) { f._kind = f.kind; delete f.kind; }
      const own = new Set(words(`${conn.node.label} ${conn.node.name} ${conn.node.id}`));
      const intent = ["connect", "link", "relat", "work", "compat", "interop", "integrat", "bridg", "import", "reus", "depend"];
      ws = ws.filter((w) => !own.has(w) && !intent.some((p) => w.startsWith(p)));
    }
    const query = buildQuery(ws);
    const wts = query.display;
    const relaxed = [];
    let cands = candidates(query, f);
    if (!cands.length && f._kind) {
      f._ids = Object.keys(conn.by_entry);
      delete f._kind;
      relaxed.push("type");
      cands = candidates(query, f);
    }
    for (const [key, label] of RELAX_ORDER) {
      if (cands.length) break;
      if (key in f) {
        delete f[key];
        relaxed.push(label);
        cands = candidates(query, f);
      }
    }
    const size = Math.max(1, Math.min(limit, 20));
    page = Math.max(1, page);
    let ranked = rank(cands, wts, sort);
    if (conn) {
      for (const x of ranked) {
        const link = conn.by_entry[x.id];
        if (link) { x.why = [...linkReasons(link), ...x.why]; x.link = { scope: link.scope, relations: link.relations }; }
      }
      if (!Object.keys(wts).length && sort !== "score") ranked = sortBy(ranked, (x) => [SCOPE_ORDER[x.link?.scope] ?? 9, -x.match]);
    }
    delete f._ids; delete f._browse; delete f._exclude;
    if (f._kind) { f.kind = f._kind; delete f._kind; }
    const items = ranked.slice((page - 1) * size, page * size);
    const out = {
      query: q || "", words: Object.keys(wts).length ? Object.keys(wts) : ws.filter((w) => !FILLER.has(w)), matched: Object.keys(wts).length, filters: f, relaxed, sort: sort || "relevance",
      total: ranked.length, page, size, pages: Math.max(1, Math.ceil(ranked.length / size)), capped: ranked.length >= 200, items,
    };
    if (connects) out.connects = conn ? connectsSummary(conn, f.kind) : { query: connects, found: false };
    return out;
  }

  // ----- chat: words → filters -----
  function parse(text, history = []) {
    const opts = options();
    const t = lower(text);
    const ctx = [...history.slice(-3), text].join(" ").toLowerCase();
    let f = {};
    for (const a of opts.areas) {
      const nm = lower(a.name);
      const names = new Set([lower(a.id), nm, nm.split(" & ")[0], nm.split(",")[0]]);
      if ([...names].some((n) => n && n.length > 3 && new RegExp(`\\b${escRx(n)}\\b`).test(ctx))) { f.category = a.id; break; }
    }
    for (const k of opts.kinds.filter((k) => STRICT_KINDS.has(k.id))) {
      let stem = k.id.split("-")[0];
      stem = stem.endsWith("y") ? stem.slice(0, -1) : stem;
      if (new RegExp(`\\b${escRx(lower(k.name))}s?\\b|\\b${escRx(stem)}(s|ies|y|es)?\\b`).test(t) && stem !== "data") { f.kind = k.id; break; }
    }
    for (const fm of opts.formats) {
      if (new RegExp(`(?<![\\w-])${escRx(lower(fm.id))}(?![\\w-])`).test(ctx)) { f.format = fm.id; break; }
    }
    for (const [key, rx] of Object.entries(NEEDS)) if (rx.test(ctx)) f[key] = true;
    if (GRADE_WORDS.test(t)) f.min_grade = "B";
    if (SORT_WORDS.test(t)) f.sort = "score";
    if (isConnectionQuestion(text) && g) {
      let n = mentioned(text);
      if (!n && /\b(it|its|this|that|them|those|these)\b/.test(t)) {
        for (const h of [...history].reverse()) { n = mentioned(h); if (n) break; }
      }
      // "Resources related to Alzheimer's disease" names a topic, not a resource: a search, not the ecosystem overview.
      if (!n && !/\b(ecosystem|landscape|fit together|connect\w*|link\w*|interoperat\w*|integrat\w*|work together|relate|bridg\w*)\b/.test(t)) return f;
      f = Object.fromEntries(Object.entries(f).filter(([k]) => k === "kind" || k === "sort"));
      for (const [key, rx] of Object.entries(NEEDS)) if (rx.test(t)) f[key] = true;
      if (n) f.connects = n.id;
      else f.overview = true;
    }
    return f;
  }

  // ----- chat: prompts and deterministic answers -----
  function connectionPrompt(question, items, conn) {
    const r = conn.resource;
    const lines = items.slice(0, 6).map((x, i) => {
      const rels = ((x.link || {}).relations || []).slice(0, 2).map((z) => `${z.text} [${z.source}]`).join("; ");
      return `${i + 1}. ${x.acronym || x.name} | grade ${x.grade || "not evaluated"}${x.score != null ? ` (${x.score}/100)` : ""} | ${rels}`;
    });
    const others = (conn.others || []).slice(0, 6).map((o) => `- ${o.label}: ${o.relations.join("; ")} [${o.source}]`);
    const system = `You explain how standards connect, using ${brand}'s ecosystem graph. Using only the LINKS given, write one ` +
      `or two sentences that sum up what kinds of resources ${r.label} connects to and how (for example: archives ` +
      "that accept its files, vocabularies it uses for annotation). Do not list the links one by one and do not " +
      "state who uses whom: the exact list is shown right after your text. Never invent links. At most 50 words, plain text.";
    const user = `QUESTION: ${question}\n\n${r.label} (${r.name}) has ${conn.count} links.\n\nLINKS (in the catalog):\n` +
      (lines.join("\n") || "(none)") + (others.length ? "\n\nOTHER (not in the catalog):\n" + others.join("\n") : "");
    return [{ role: "system", content: system }, { role: "user", content: user }];
  }
  function connectionAnswer(items, conn) {
    if (!conn.found) return `I couldn't find “${conn.query}” in the ecosystem graph. Try its acronym or full name.`;
    const r = conn.resource.label;
    if (!conn.count) return `No links to ${r} are recorded yet.`;
    const parts = [`${r} has ${conn.count} recorded link${conn.count !== 1 ? "s" : ""}` +
      (conn.kind ? `; these are the ${KIND_PLURAL[conn.kind] || conn.kind} among them.` : ".")];
    if (items.length) parts.push("In the catalog: " + items.slice(0, 5).map((x) => `${x.acronym || x.name} (${(((x.link || {}).relations || [{}])[0] || {}).text || "linked"})`).join("; ") + ".");
    if ((conn.others || []).length) parts.push("Also linked, not in the catalog: " + conn.others.slice(0, 8).map((o) => o.label).join(", ") + ".");
    return parts.join(" ");
  }
  function overviewPrompt(question, ov) {
    const hubs = ov.hubs.slice(0, 6).map((h) => `${h.label} (${h.links} links, ${h.bridgeLinks} bridges, ${h.communityLabel})`).join("; ");
    const system = `You explain the neuroscience data standards ecosystem, using ${brand}'s ecosystem graph. Using only the FACTS, ` +
      "write two or three sentences on how the ecosystem fits together: archives accept data in file and dataset " +
      "standards, which use ontologies and vocabularies for annotation; name the most connected resources. Do not " +
      "invent resources or links; the exact numbers are shown after your text. At most 70 words, plain text.";
    const tally = (xs) => xs.map((x) => `${x.label} (${x.count})`).join(", ");
    const user = `QUESTION: ${question}\n\nFACTS: ${ov.nodes} resources, ${ov.edges} links, ${ov.bridges} bridges between communities.\n` +
      `Layers: ${tally(ov.layers)}.\nCommunities: ${tally(ov.communities)}.\nMost connected: ${hubs}.`;
    return [{ role: "system", content: system }, { role: "user", content: user }];
  }
  function overviewAnswer(ov) {
    const parts = [`The ecosystem graph has ${ov.nodes} resources (${ov.inCatalog} in the catalog, ${ov.paperOnly} only in the BBQS ` +
      `standards paper) and ${ov.edges} links, ${ov.bridges} of them bridges between research communities.`,
    "By layer: " + ov.layers.map((x) => `${lower(x.label)} ${x.count}`).join(", ") + ".",
    "Most connected: " + ov.hubs.slice(0, 6).map((h) => `${h.label} (${h.links} links)`).join(", ") + "."];
    if (ov.topBridges.length) parts.push("Bridges include: " + ov.topBridges.slice(0, 3).map((b) => b.text).join("; ") + ".");
    return parts.join(" ");
  }
  function prompt(question, items, relaxed) {
    const lines = items.slice(0, 5).map((x, i) =>
      `${i + 1}. ${x.acronym || x.name} (${x.name}) | ${x.kindLabel || x.kind} | grade ${x.grade || "not evaluated"}` +
      `${x.score != null ? ` (${x.score}/100)` : ""} | used by ${x.adopters || 0} projects | ` +
      `updated ${(x.lastActivity || "unknown").slice(0, 7)} | license ${x.license || "unknown"} | area ${x.categoryName || x.category || "unknown"} | ` +
      `tags ${(x.tags || []).join(", ") || "none"} | formats ${(x.formats || []).join(", ") || "none"} | species ${(x.species || []).join(", ") || "none"} | ${x.description || ""}`);
    const note = relaxed.length ? `\nNote: no exact match, so these filters were relaxed: ${relaxed.join(", ")}.` : "";
    const system = `You help researchers choose resources from ${brand}, a catalog of evaluated ontologies, schemas and standards. ` +
      "Recommend only from the CANDIDATES list; never mention anything else. Pick the best one to three for the question. " +
      "For each, give one short sentence on why it fits, using the facts given (grade, use, updates, license). " +
      "Mention a trade-off if there is one. Only state facts that appear in the list; do not call a resource widely used " +
      "unless it is used by several projects. Be brief: at most 110 words, plain text, no headings, no lists of fields, " +
      "and do not mention the word CANDIDATES.";
    const user = `QUESTION: ${question}\n\nCANDIDATES:\n` + (lines.join("\n") || "(none)") + note;
    return [{ role: "system", content: system }, { role: "user", content: user }];
  }
  // The direct answer without a model: "For <topic>, use <best>: <reasons>." then the runners-up.
  const lowerFirst = (s) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
  // The topic shown to people is their own words, never the concept expansions used for retrieval.
  function userTopic(question) {
    // Kept as typed ("EEG", not "eeg").
    return (String(question || "").match(/[A-Za-z0-9]+/g) || []).filter((x) => { const w = lower(x); return w.length > 1 && !STOPWORDS.has(w) && !FILLER.has(w) && !["related", "relevant", "regarding", "concerning", "involving"].includes(w) && !COMPARE_WORDS.has(w) && !NEED_WORDS.has(w) && !/^\d+$/.test(w); }).slice(0, 10).join(" ");
  }
  function topicOf(rec, question = null) {
    if (question != null) { const t = userTopic(question); if (t) return t; }
    const w = (rec.words || []).filter((x) => !FILLER.has(x) && x !== (rec.filters || {}).connects);
    if (w.length && question == null) return w.join(" ");
    const f = rec.filters || {};
    const kind = f.kind ? KIND_PLURAL[f.kind] || f.kind : "resources";
    const cat = f.category ? (data.categories || []).find((c) => c.id === f.category)?.name : null;
    return cat ? `${kind} in ${cat}` : f.format ? `${kind} in ${f.format}` : f.kind ? kind : "your question";
  }
  function plainAnswer(items, relaxed, topic = "your question") {
    if (!items.length) return "I couldn't find a matching resource. Try fewer or different words, or browse the catalog.";
    const name = (x) => x.acronym || x.name;
    // "Matches “cell”, “types”" belongs on the card, not in the sentence.
    const why = (x, n) => x.why.filter((w) => !/^Matches /.test(w)).slice(0, n).map(lowerFirst).join("; ");
    const [a, ...rest] = items;
    const lead = relaxed.length ? `No resource matches everything you asked for (${relaxed.join(", ")} relaxed), so this is the closest: ` : `For ${topic}, use `;
    let text = `${lead}${name(a)}: ${why(a, 3)}.`;
    if (rest.length) text += ` Also worth a look: ${rest.slice(0, 2).map((x) => `${name(x)} (${why(x, 2)})`).join(" and ")}.`;
    return text;
  }

  // ----- checking AI answers against the catalog -----
  // Every model-written answer goes through verify() before it is shown. It fails when the text names a resource the
  // model wasn't given, names something resource-like that isn't in the catalog, or states a grade, score, number of
  // projects or license that doesn't match the catalog.
  const keyOf = (n) => (n.entry ? `e:${n.entry}` : `n:${norm(n.label)}`);
  let _terms = null;
  function terms() {
    if (_terms) return _terms;
    const out = [], seen = new Set();
    const add = (t, key, label) => {
      t = String(t || "").trim();
      if (t.length < 2 || NAME_GENERIC.has(norm(t)) || norm(t) === norm(brand) || SHORT_CAPS.has(t)) return;
      // Short or word-like names (GO, CL, NIX, HED) only count when written as the catalog writes them.
      const exact = t.length <= 4 || COMMON.has(lower(t)) || STOPWORDS.has(lower(t));
      const id = `${exact ? "" : "i"}${t}`;
      if (seen.has(id + key)) return;
      seen.add(id + key);
      out.push({ key, label, len: t.length, rx: new RegExp(`(?<![A-Za-z0-9])${escRx(t)}(?![A-Za-z0-9])`, exact ? "g" : "gi") });
    };
    for (const x of data.entries) for (const t of [x.acronym, x.name]) add(t, `e:${x.id}`, x.acronym || x.name);
    // Ecosystem nodes without a catalog entry whose name is also a format, kind or tag ("JSON", "JSON Schema", "XML")
    // are attributes, not resources: "CL is available in JSON" names a format.
    const attr = attributeWords();
    for (const n of g?.nodes || []) {
      if (!n.entry && [n.label, n.name].some((t) => attr.has(lower(t || "")))) continue;
      for (const t of [n.label, n.name]) add(t, keyOf(n), n.label);
    }
    _terms = out.sort((a, b) => b.len - a.len);
    return _terms;
  }
  // Formats, kinds and tags as the catalog writes them, plus common format names.
  const FORMAT_ALLOW = ["json", "json schema", "json-ld", "xml", "csv", "tsv", "owl", "obo", "rdf", "ttl", "turtle", "yaml", "hdf5", "nwb", "nifti", "bids", "linkml", "shacl", "xsd"];
  let _attr = null;
  function attributeWords() {
    if (_attr) return _attr;
    const v = new Set(FORMAT_ALLOW);
    for (const x of data.entries) for (const t of [...(x.formats || []), ...(x.tags || [])]) v.add(lower(t));
    for (const k of Object.values(data.kindLabels || {})) v.add(lower(k));
    return (_attr = v);
  }
  // Resource names in a text, longest first, without overlaps: [{start, end, key, label}].
  function mentionsIn(text) {
    const found = [], taken = [];
    for (const t of terms()) {
      for (const m of text.matchAll(t.rx)) {
        const start = m.index, end = start + m[0].length;
        if (taken.some(([a, b]) => start < b && end > a)) continue;
        taken.push([start, end]);
        found.push({ start, end, key: t.key, label: t.label });
      }
    }
    return found.sort((a, b) => a.start - b.start);
  }
  // Words the catalog itself uses for formats, tags, kinds and areas: never "unknown resources".
  let _vocab = null;
  function vocab() {
    if (_vocab) return _vocab;
    const v = new Set([...VERIFY_ALLOW].map(lower));
    v.add(lower(brand));
    const put = (s) => { for (const w of String(s || "").split(/[^A-Za-z0-9+.-]+/)) if (w) v.add(lower(w.replace(/[.,]+$/, ""))); };
    for (const x of data.entries) { (x.formats || []).forEach(put); (x.tags || []).forEach(put); (x.species || []).forEach(put); put(x.license); }
    Object.values(data.kindLabels || {}).forEach(put);
    (data.categories || []).forEach((c) => put(c.name));
    _vocab = v;
    return v;
  }
  const licenseKey = (s) => lower(s).replace(/\blicen[cs]e\b|\bversion\b/g, "").replace(/[^a-z0-9]/g, "");
  const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, no: 0, zero: 0 };
  function verify(text, { given = [], facts = "" } = {}) {
    const reasons = [];
    const allowed = new Set(given);
    const ms = mentionsIn(text);
    for (const m of ms) {
      if (!allowed.has(m.key)) reasons.push(`Named ${m.label}, which wasn't among the resources ${brand} found for this question.`);
    }
    // Resource-like names that aren't in the catalog. Anything given to the model in its facts may be repeated.
    const factWords = new Set((facts.match(/[A-Za-z0-9][A-Za-z0-9+.-]*/g) || []).map((w) => lower(w.replace(/[.]+$/, ""))));
    const covered = (i) => ms.some((m) => i >= m.start && i < m.end);
    const known = (w) => vocab().has(lower(w)) || factWords.has(lower(w));
    for (const m of text.matchAll(/(?<![A-Za-z0-9-])[A-Z][A-Z0-9-]*[A-Z0-9](?![A-Za-z0-9])/g)) {
      const w = m[0];
      if ((w.match(/[A-Z]/g) || []).length < 3 || covered(m.index) || known(w) || w.split("-").every(known)) continue;
      reasons.push(`Named “${w}”, which isn't in ${brand}'s catalog.`);
    }
    for (const m of text.matchAll(/\b((?:[A-Z][\w-]*\s+){1,4})(Ontology|Schema|Standard|Format)\b/g)) {
      const head = m[1].trim().split(/\s+/).filter((w) => !LEADING.has(lower(w)));
      if (!head.length || covered(m.index + m[0].length - 1) || covered(m.index + m[0].indexOf(head[0]))) continue;
      if (head.every(known)) continue;
      reasons.push(`Named “${head.join(" ")} ${m[2]}”, which isn't in ${brand}'s catalog.`);
    }
    // Facts bind to their subject: a resource named right after the claim ("CC BY-licensed CL"), else the
    // sentence's subject (its first catalog resource), else the last resource of the previous sentences. When a
    // sentence names several resources the claim is ambiguous: it fails only if it holds for none of them.
    const sentences = [];
    for (const s of text.matchAll(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)) sentences.push([s.index, s.index + s[0].length]);
    const owners = (i, len) => {
      const [a, b] = sentences.find(([x, y]) => i >= x && i < y) || [0, text.length];
      const inside = ms.filter((m) => m.start >= a && m.end <= b && m.key.startsWith("e:"));
      const after = inside.find((m) => m.start >= i + len && /^[\s-]*(licen[cs]ed|graded|scored)?[\s-]*$/i.test(text.slice(i + len, m.start)));
      if (after) return [after];
      if (inside.length) return inside;
      const prev = ms.filter((m) => m.end <= a && m.key.startsWith("e:")).at(-1);
      return prev ? [prev] : [];
    };
    const check = (i, what, test, len = 0) => {
      const cands = owners(i, len);
      if (!cands.length) return;
      const errs = cands.map((m) => { const e = byId.get(m.key.slice(2)); return test(e, e ? e.acronym || e.name : m.label); });
      if (errs.every(Boolean)) reasons.push(errs[0]);
    };
    const gradeAt = (i, letter) => check(i, "grade", (e, label) => {
      if (!e) return `Gave ${label} grade ${letter}, but ${label} isn't graded in the catalog.`;
      if (lower(e.grade || "") !== lower(letter)) return `Gave ${label} grade ${letter}; the catalog says ${e.grade ? `grade ${e.grade}` : "not evaluated yet"}.`;
    });
    for (const m of text.matchAll(/\b[Gg]rade[:\s]+(?:of\s+|is\s+)?([A-F][+-]?)(?![A-Za-z0-9+-])/g)) gradeAt(m.index, m[1]);
    for (const m of text.matchAll(/(?<![A-Za-z0-9])([A-F][+-]?)[\s-][Gg]rade\b/g)) {
      if (m[1] === "A" && /(^|[.!?]\s+)$/.test(text.slice(0, m.index))) continue; // "A grade of …" at a sentence start
      gradeAt(m.index, m[1]);
    }
    const scoreAt = (i, n) => check(i, "score", (e, label) => {
      if (!e) return `Gave ${label} a score of ${n}, but ${label} isn't scored in the catalog.`;
      if (e.score !== n) return `Gave ${label} a score of ${n}/100; the catalog says ${e.score != null ? `${e.score}/100` : "not evaluated yet"}.`;
    });
    for (const m of text.matchAll(/\b(\d{1,3})\s*\/\s*100\b/g)) scoreAt(m.index, Number(m[1]));
    for (const m of text.matchAll(/\bscor(?:e|es|ed|ing)\s+(?:of\s+|is\s+)?(\d{1,3})(?!\s*\/|\d)/gi)) scoreAt(m.index, Number(m[1]));
    for (const m of text.matchAll(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|no|zero)\s+(?:other\s+|different\s+|known\s+|recorded\s+)?projects?\b/gi)) {
      const n = /\d/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS[lower(m[1])];
      check(m.index, "projects", (e, label) => {
        if (!e) return `Said ${label} is used by ${n} projects, but the catalog has no use count for ${label}.`;
        if ((e.adopters || 0) !== n) return `Said ${label} is used by ${n} project${n === 1 ? "" : "s"}; the catalog says ${e.adopters || 0}.`;
      });
    }
    const LICENSES = /\b(CC[- ]?BY(?:[- ](?:SA|NC|ND))*(?:[- ]\d\.\d)?|CC0|MIT|Apache(?:[- ]2\.0)?|BSD(?:[- ]\d[- ]Clause)?|L?GPL(?:[- ]?v?\d(?:\.\d)?)?|MPL(?:[- ]2\.0)?|ODbL|Unlicense|public domain)(?![A-Za-z0-9])/gi;
    for (const m of text.matchAll(LICENSES)) {
      check(m.index, "license", (e, label) => {
        if (!e || !e.license) return `Gave ${label} the license ${m[0]}, but the catalog records no license for it.`;
        const a = licenseKey(m[0]), b = licenseKey(e.license);
        if (!(b.startsWith(a) || a.startsWith(b))) return `Gave ${label} the license ${m[0]}; the catalog says ${e.license}.`;
      }, m[0].length);
    }
    for (const m of text.matchAll(/\bopen[- ]licen[cs]e[ds]?\b|\bopenly licen[cs]ed\b/gi)) {
      check(m.index, "license", (e, label) => (e && OPEN_LICENSE.test(String(e.license || "")) ? null : `Called ${label} openly licensed; the catalog says ${e?.license || "no license recorded"}.`));
    }
    return { ok: !reasons.length, reasons: [...new Set(reasons)] };
  }
  // ----- contributors -----
  const slug =(p) => (p.github ? p.github.toLowerCase() : p.orcid ? `orcid-${p.orcid}` : lower(p.name).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""));
  const same = (a, b) => {
    if (a.github && b.github) return a.github.toLowerCase() === b.github.toLowerCase();
    if (a.orcid && b.orcid) return a.orcid === b.orcid;
    return slug(a) === slug(b);
  };
  const display = (p) => (p.name && p.github ? `${p.name} (@${p.github})` : p.name || `@${p.github}`);
  let _cix = null;
  function cindex() {
    if (_cix) return _cix;
    const entries = {}, people = [];
    for (const r of rows) {
      const credits = (r.contributors || []).filter((c) => !isBot(c));
      entries[r.id] = { id: r.id, label: r.acronym || r.name, name: r.name, acronym: r.acronym, kind: r.kind, category: r.category,
        maintainer: r.maintainer, score: r.score, grade: r.grade, contributors: credits };
      for (const c of credits) {
        let p = people.find((x) => same(x, c));
        if (!p) { p = { github: c.github ?? null, name: c.name ?? null, orcid: c.orcid ?? null, added: [], updated: [], first: null, last: null }; people.push(p); }
        for (const k of ["github", "name", "orcid"]) p[k] = p[k] || c[k] || null;
        const bucket = (c.role || "added") === "added" ? p.added : p.updated;
        if (!bucket.includes(r.id)) bucket.push(r.id);
        if (c.date) {
          p.first = p.first && p.first < c.date ? p.first : c.date;
          p.last = p.last && p.last > c.date ? p.last : c.date;
        }
      }
    }
    for (const p of people) {
      p.slug = slug(p);
      p.profile = `/contributors/#${p.slug}`;
      const scores = p.added.map((i) => entries[i].score).filter((s) => s != null);
      p.averageScoreOfAdded = scores.length ? pyRound(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
      p.categories = [...new Set([...p.added, ...p.updated].map((i) => entries[i].category))].sort();
    }
    _cix = { entries, people: sortBy(people, (p) => [-(p.added.length + p.updated.length), lower(p.name || p.github || "")]) };
    return _cix;
  }
  function csummary() {
    const ix = cindex(), ppl = ix.people;
    return {
      contributors: ppl.length,
      resourcesCredited: Object.values(ix.entries).filter((e) => e.contributors.length).length,
      resources: Object.keys(ix.entries).length,
      additions: ppl.reduce((a, p) => a + p.added.length, 0),
      updates: ppl.reduce((a, p) => a + p.updated.length, 0),
      people: ppl,
    };
  }
  function resourceIndex(ix) {
    const idx = new Map();
    for (const e of Object.values(ix.entries)) for (let k of [e.id, e.label, e.name, e.id.replace(/-/g, " ")]) { k = norm(k); if (k && !idx.has(k)) idx.set(k, e); }
    return idx;
  }
  function findResource(ix, text) {
    const t = ` ${norm(text)} `;
    let best = null;
    for (const [key, e] of resourceIndex(ix)) {
      if (key.length < 2 || !t.includes(` ${key} `)) continue;
      if (COMMON.has(key) && !new RegExp(`\\b${escRx(e.label)}\\b`).test(text)) continue;
      if (!best || key.length > best[0].length) best = [key, e];
    }
    return best ? best[1] : null;
  }
  function personKeys(ix) {
    const keys = [], owner = new Map();
    for (const p of ix.people) {
      for (const k of [p.github, p.name]) if (k) keys.push([norm(k), p]);
      for (const tok of norm(p.name || "").split(" ").filter(Boolean)) if (tok.length >= 4) { if (!owner.has(tok)) owner.set(tok, []); owner.get(tok).push(p); }
    }
    for (const [tok, ps] of owner) if (ps.length === 1) keys.push([tok, ps[0]]);
    return keys;
  }
  function findPerson(ix, text) {
    const t = " " + norm(String(text || "").replace(/'s\b/g, "")) + " ";
    let best = null;
    for (const [key, p] of personKeys(ix)) if (t.includes(` ${key} `) && (!best || key.length > best[0].length)) best = [key, p];
    if (best) return best[1];
    for (const word of t.split(" ").filter(Boolean)) {
      if (word.length >= 5) for (const p of ix.people) if (p.github && p.github.toLowerCase().startsWith(word)) return p;
    }
    return null;
  }
  function creditQuestion(text, history = []) {
    const ix = cindex();
    if (!ix.people.length) return null;
    const t = text || "";
    const hist = [...history].reverse().slice(0, 3);
    const person = findPerson(ix, t);
    const resource = findResource(ix, t);
    const kind = Object.entries(KIND_WORDS).find(([, rx]) => new RegExp(`\\b${rx}\\b`, "i").test(t))?.[0] || null;
    if (resource && WHO_DID.test(t) && !person) return { mode: "resource", resource };
    if (person && /\b(besides|other than|apart from|except|excluding|aside from)\b/i.test(t) && /\b(who|else|other|contribut\w*)\b/i.test(t)) return { mode: "everyone", exclude: person };
    if (person && PERSON_DID.test(t)) return { mode: "person", person, kind };
    if (!resource && !person) {
      if (PRONOUN_THING.test(t) && WHO_DID.test(t)) for (const h of hist) { const r = findResource(ix, h); if (r) return { mode: "resource", resource: r }; }
      if (PRONOUN_PERSON.test(t) && PERSON_DID.test(t) && /\b(what|which|else|other|more|list|show)\b/i.test(t)) {
        for (const h of hist) {
          const p = findPerson(ix, h);
          if (p) return { mode: "person", person: p, kind };
          const r = findResource(ix, h);
          if (r && r.contributors.length) {
            const first = ix.people.find((x) => same(x, r.contributors[0]));
            if (first) return { mode: "person", person: first, kind, via: r };
          }
        }
      }
      if (EVERYONE.test(t)) return { mode: "everyone" };
    }
    return null;
  }
  const names8 = (ids, ix, n = 8) => { const l = ids.map((i) => ix.entries[i].label); return l.slice(0, n).join(", ") + (l.length > n ? ` and ${l.length - n} more` : ""); };
  const ref = (c) => (c.pr ? ` in pull request #${c.pr}` : c.issue ? ` through issue #${c.issue}` : "");
  const creditLine = (c) => `${c.role === "updated" ? "Updated" : "Added"} by ${c.name || "@" + c.github}${c.date ? " · " + fmtDate(c.date) : ""}`;
  const brief = (e) => ({ id: e.id, label: e.label, name: e.name, kind: e.kind, category: e.category, score: e.score, grade: e.grade });
  function creditAnswer(q) {
    const ix = cindex();
    if (q.mode === "resource") {
      const e = q.resource, credits = e.contributors;
      let text;
      if (!credits.length) text = `No one is credited for ${e.label} in the catalog yet.`;
      else {
        const added = credits.filter((c) => (c.role || "added") === "added"), updated = credits.filter((c) => c.role === "updated");
        const parts = [];
        if (added.length) {
          const first = added[0], others = added.slice(1).map(display);
          parts.push(`${e.label} was added to the catalog by ${display(first)}${others.length ? " with " + others.join(", ") : ""}` +
            `${first.date ? " on " + fmtDate(first.date) : ""}${ref(first)}.`);
        }
        if (updated.length) parts.push("It was updated by " + updated.map((c) => `${display(c)}${c.date ? " on " + fmtDate(c.date) : ""}${ref(c)}`).join("; ") + ".");
        text = parts.join(" ");
      }
      if (e.maintainer) text += ` The resource itself is maintained by ${e.maintainer}.`;
      const ppl = ix.people.filter((p) => credits.some((c) => same(p, c)));
      return { text, ids: [e.id], people: ppl, resource: brief(e), why: { [e.id]: credits.map(creditLine).slice(0, 3) } };
    }
    if (q.mode === "person") {
      const p = q.person, kind = q.kind;
      const kinds = kind ? KIND_GROUP[kind] || [kind] : null;
      const added = p.added.filter((i) => !kinds || kinds.includes(ix.entries[i].kind));
      const updated = p.updated.filter((i) => !kinds || kinds.includes(ix.entries[i].kind));
      let lead = display(p);
      if (q.via) lead = `${q.via.label} was added by ${display(p)}, who`;
      let text;
      if (!added.length && !updated.length) {
        text = kind ? `${lead} has no contributions among the ${KIND_WORD[kind] || "resources"} in the catalog.` : `${lead} has no contributions in the catalog.`;
      } else {
        const bits = [];
        if (added.length) bits.push(`added ${added.length} ${kind ? KIND_WORD[kind] : `resource${added.length !== 1 ? "s" : ""}`} (${names8(added, ix)})`);
        if (updated.length) bits.push(`updated ${updated.length} (${names8(updated, ix)})`);
        text = `${lead} ${bits.join(" and ")}.`;
        const extra = [];
        if (p.first) extra.push(`contributing since ${fmtDate(p.first)}`);
        const scored = added.map((i) => ix.entries[i].score).filter((s) => s != null);
        if (scored.length && !kind) {
          const avg = pyRound(scored.reduce((a, b) => a + b, 0) / scored.length);
          extra.push(`the ${scored.length === 1 ? "one" : scored.length} they added that ${scored.length === 1 ? "is" : "are"} evaluated ${scored.length === 1 ? "scores" : "average"} ${avg}/100`);
        }
        if (p.categories.length && !kind) extra.push(`across ${p.categories.length} categor${p.categories.length !== 1 ? "ies" : "y"}`);
        if (extra.length) { const s = extra.join("; "); text += " " + s[0].toUpperCase() + s.slice(1) + "."; }
      }
      const byScore = (ids) => sortBy(ids, (i) => [-(ix.entries[i].score ?? -1)]);
      const ids = [...byScore(added), ...byScore(updated)];
      const why = Object.fromEntries(ids.map((i) => [i, [p.added.includes(i) ? "Added" : "Updated"]]));
      return { text, ids: ids.slice(0, 12), people: [p], why };
    }
    const s = csummary();
    if (q.exclude) {
      const rest = s.people.filter((p) => p !== q.exclude && !same(p, q.exclude));
      const text = rest.length
        ? `Besides ${display(q.exclude)}, ${rest.length} ${rest.length === 1 ? "person is" : "people are"} credited in the catalog: ` +
          rest.slice(0, 8).map((p) => `${display(p)}, ${p.added.length} added${p.updated.length ? `, ${p.updated.length} updated` : ""}`).join("; ") + (rest.length > 8 ? `; and ${rest.length - 8} more` : "") + "."
        : `No one besides ${display(q.exclude)} is credited in the catalog yet.`;
      return { text, ids: [], people: rest.slice(0, 8) };
    }
    const top = s.people.slice(0, 5);
    let text = `${s.contributors} ${s.contributors === 1 ? "person is" : "people are"} credited on ${s.resourcesCredited} of the ` +
      `${s.resources} resources in the catalog: ${s.additions} additions and ${s.updates} updates. ` +
      "Most contributions: " + top.map((p) => `${display(p)}, ${p.added.length} added${p.updated.length ? `, ${p.updated.length} updated` : ""}`).join("; ") + ".";
    const recent = sortBy(Object.values(ix.entries).flatMap((e) => e.contributors).filter((c) => c.date), (c) => [c.date], true).slice(0, 1);
    if (recent.length) text += ` Most recent: ${display(recent[0])}, ${fmtDate(recent[0].date)}.`;
    return { text, ids: [], people: s.people.slice(0, 8) };
  }
  const publicPerson = (p) => ({ github: p.github ?? null, name: p.name ?? null, orcid: p.orcid ?? null, slug: p.slug, profile: p.profile,
    first: p.first ?? null, averageScoreOfAdded: p.averageScoreOfAdded ?? null, added: p.added.length, updated: p.updated.length });

  // ----- intent: what is the question asking for? -----
  // Deterministic feature scoring, the same with or without a model. Each intent gets a score from several signals;
  // the highest wins and its margin over the runner-up is the confidence. A model, when one is on, may only re-route
  // a low-confidence question, and only to a valid intent whose entities resolve in the catalog.
  const nodeOf = (id) => (g?.nodes || []).find((n) => n.entry === id) || null;
  const catName = (id) => (data.categories || []).find((c) => c.id === id)?.name || null;
  const kindName = (k) => (data.kindLabels || {})[k] || k || "resource";
  const article = (w) => (/^[aeiou]/i.test(w) ? "an" : "a");
  const joinList = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const nameOf = (e) => e.acronym || e.name;
  // The first sentence of a description, without stopping at "e.g." or "i.e.".
  function firstSentence(d) {
    d = String(d || "").trim();
    for (const m of d.matchAll(/[.!?](?=\s+[A-Z(]|$)/g)) if (!/\b(e\.g|i\.e|etc|vs|approx|cf|al)\.$/i.test(d.slice(0, m.index + 1))) return d.slice(0, m.index + 1);
    return d;
  }
  // Optimal string alignment distance (a swap of two letters counts as one edit), stopping early above `max`.
  function osa(a, b, max = 1) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        const c = a[i - 1] === b[j - 1] ? 0 : 1;
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
    return d[a.length][b.length];
  }
  let _eidx = null;
  function entityIndex() {
    if (_eidx) return _eidx;
    const keys = new Map();
    const put = (k, id) => { k = norm(k); if (k && !keys.has(k) && !NAME_GENERIC.has(k) && !STOPWORDS.has(k)) keys.set(k, id); };
    for (const r of rows) { put(r.acronym, r.id); put(r.name, r.id); put(r.id.replace(/-/g, " "), r.id); }
    for (const r of rows) if (r.acronym) put(r.acronym.replace(/[^A-Za-z0-9]/g, ""), r.id);
    for (const n of g?.nodes || []) if (n.entry && byId.has(n.entry)) { put(n.label, n.entry); put(n.name, n.entry); }
    const words = new Set(rows.flatMap((r) => r._tAll));
    _eidx = { keys, words, single: [...keys].filter(([k]) => !k.includes(" ") && k.length >= 4), most: Math.max(1, ...[...keys.keys()].map((k) => k.split(" ").length)) };
    return _eidx;
  }
  // Catalog entries named in a text: exact names and acronyms (any case, but short or word-like acronyms such as GO only
  // in capitals), then one-typo matches for names of 4+ letters. Returns ids in order, and the words they used up.
  function entitiesIn(text) {
    const { keys, words, single, most } = entityIndex();
    const raw = String(text || "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const low = raw.map(lower);
    const used = raw.map(() => false), found = [];
    for (let n = Math.min(most, 8); n >= 1; n--) {
      for (let i = 0; i + n <= raw.length; i++) {
        if (used.slice(i, i + n).some(Boolean)) continue;
        const k = low.slice(i, i + n).join(" ");
        const id = keys.get(k);
        if (!id) continue;
        if (n === 1 && (COMMON.has(k) || k.length <= 2) && !(raw[i] === raw[i].toUpperCase() && /[A-Z]/.test(raw[i]))) continue;
        used.fill(true, i, i + n);
        found.push({ id, at: i });
      }
    }
    for (let i = 0; i < raw.length; i++) {
      const w = low[i];
      if (used[i] || w.length < 4 || /\d/.test(w) || STOPWORDS.has(w) || words.has(w) || FEATURE_WORDS.has(w) || SYNONYMS[w]) continue;
      const hit = single.find(([k]) => osa(w, k) <= 1);
      if (hit) { used[i] = true; found.push({ id: hit[1], at: i }); }
    }
    const ids = [];
    for (const f of found.sort((a, b) => a.at - b.at)) if (!ids.includes(f.id)) ids.push(f.id);
    return { ids, rest: low.filter((_, i) => !used[i]) };
  }
  let _voc = null;
  function vocabStems() {
    if (_voc) return _voc;
    const v = new Set(DOMAIN_WORDS.map(stem));
    const put = (s) => tokens(s).forEach((w) => w.length > 2 && !STOPWORDS.has(w) && v.add(stem(w)));
    for (const c of data.categories || []) put(c.name);
    for (const [k, l] of Object.entries(data.kindLabels || {})) { put(k); put(l); }
    for (const r of rows) { (r.formats || []).forEach(put); (r.species || []).forEach(put); (r.tags || []).forEach(put); }
    for (const w of ["ontology", "ontologies", "schema", "schemas", "standard", "standards", "vocabulary", "vocabularies"]) v.add(stem(w));
    return (_voc = v);
  }
  function features(question, earlier) {
    const toks = (lower(question).replace(/[’']/g, "'").match(/[\p{L}\p{N}]+/gu) || []).map((w) => SYNONYMS[w] || w);
    const L = ` ${toks.join(" ")} `;
    const say = (ps) => ps.some((p) => L.includes(` ${p} `));
    const count = (ws, cap) => Math.min(cap, toks.filter((t) => ws.has(t)).length);
    const ents = entitiesIn(question);
    const E = ents.ids.length;
    const filters = parse(question, earlier);
    const nFilters = Math.min(2, ["category", "kind", "format", "min_grade", "maintained", "open_license", "used"].filter((k) => filters[k]).length);
    const voc = vocabStems();
    const vocab = Math.min(4, new Set(toks.filter((t) => t.length > 2 && voc.has(stem(t))).map(stem)).size);
    const content = words(question).filter((w) => ents.rest.includes(w) && !FILLER.has(w));
    const hits = content.filter((w) => active.some((r) => has(r._tAll, w)));
    const coverage = content.length ? hits.length / content.length : 0;
    const vague = content.length > 0 && content.every((w) => VAGUE.has(w));
    return {
      toks, L, ents, E, filters, nFilters, vocab, content, coverage, vague,
      greetOnly: toks.length > 0 && toks.length <= 6 && toks.every((t) => GREET.has(t)) && toks.some((t) => GREET_CORE.has(t)),
      metaPhrase: say(META_PHRASES) || /^(help|menu|start|\?)$/.test(toks.join(" ")),
      meta: count(META_WORDS, 2),
      list: say(LIST_PHRASES) || /\b(what|which)\b.*\b(are|is) (there|available)\b|\bwhich\b.*\bdo you have\b|\b(all|every)( the)? (ontolog|schema|standard|vocabular|resource|atlas|knowledge)/.test(L),
      expand: isExpandPhrase(toks),
      offWords: toks.filter((t) => OFF_WORDS.has(stem(t)) || OFF_WORDS.has(t)).length,
      statsPhrase: say(STATS_PHRASES) || /\bhow (are|is|were|do you|does it) .*\b(evaluat|grad|scor|rat)/.test(L),
      stats: count(STATS_WORDS, 3),
      timePhrase: say(TIME_PHRASES),
      time: count(TIME_WORDS, 3),
      people: count(PEOPLE_WORDS, 2),
      credit: !!creditQuestion(question, earlier),
      compare: count(COMPARE_WORDS, 2) + (say(["better than", "pros and cons", "which is better", "similar to", "or"]) && E >= 2 ? 1 : 0),
      lookupForm: say(LOOKUP_PHRASES),
      attr: ATTR.find((a) => a.rx.test(L))?.id || null,
      connect: isConnectionQuestion(question),
      overviewWords: say(["ecosystem", "landscape", "fit together", "big picture"]),
      need: count(NEED_WORDS, 3),
      bare: E >= 1 && ents.rest.every((t) => BARE.has(t) || ATTR_WORDS.has(t)),
    };
  }
  function scoreIntents(f) {
    const s = {};
    s.help = (f.metaPhrase ? 4 : 0) + f.meta * 0.5 - (f.E ? 2 : 0) - f.nFilters;
    s.greeting = f.greetOnly ? 6 : 0;
    s.stats = (f.statsPhrase ? 3 : 0) + f.stats - (f.E ? 2.5 : 0) - (f.list ? 2 : 0);
    s.list = f.list ? 5 + f.nFilters * 1.5 - (f.E ? 4 : 0) - (f.statsPhrase ? 3 : 0) - (f.connect || f.overviewWords ? 4 : 0) : 0;
    s.changes = (f.timePhrase ? 3 : 0) + f.time - (f.E ? 2 : 0) - (f.credit ? 2 : 0);
    s.credits = f.credit ? 6 : f.people * 0.8;
    s.compare = f.E >= 2 ? 2 + 3 * f.compare : f.E === 1 && f.compare ? 1.5 : 0;
    s.lookup = f.E >= 1 ? 2.5 + (f.lookupForm ? 3.5 : 0) + (f.bare ? 3 : 0) + (f.attr ? 1.5 : 0) - (f.E >= 2 ? 2 : 0) - (f.connect && !f.lookupForm ? 1 : 0) : 0;
    s.connections = f.connect ? 3.5 + (f.E ? 1.5 : 0) + (f.overviewWords ? 1 : 0) : f.overviewWords ? 2.5 : 0;
    s.recommend = f.vocab * 1.2 + f.nFilters * 1.5 + f.need * 0.7 + (f.coverage > 0.5 ? 2.5 : 0) - (f.E ? 1.5 : 0) - (f.E >= 2 ? 1.5 : 0) - (f.list ? 4 : 0) - (f.statsPhrase ? 4 : 0);
    if (f.vague && !f.nFilters && !f.E) s.recommend = Math.min(s.recommend, 2);
    if (!f.content.length && !f.nFilters && !f.E) s.recommend = 0; // nothing left to search for
    // Off-topic only when the message is clearly about something else (food, weather, trivia); anything vague is clarified.
    s.offtopic = f.offWords && !f.E && !f.vocab && !f.nFilters && !f.metaPhrase && !f.greetOnly && !f.credit && !f.connect && !f.statsPhrase && !f.list && f.coverage <= 0.5 ? 4 + f.offWords : 0;
    return s;
  }
  const ORDINALS = { first: 0, "1st": 0, top: 0, second: 1, "2nd": 1, third: 2, "3rd": 2, fourth: 3, "4th": 3, fifth: 4, "5th": 4, last: -1 };
  function classify(question, earlier = [], lastIds = [], depth = 0) {
    const f = features(question, earlier);
    // "Tell me more", "go on", "explain": expand the previous answer (or explain the site when there is none).
    if (f.expand && !f.E) {
      if (!earlier.length || depth >= 3) return { intent: "help", confidence: 2, entities: [], source: "rules", long: !!earlier.length };
      const prev = classify(earlier.at(-1), earlier.slice(0, -1), lastIds, depth + 1);
      const base = { confidence: 2, source: "rules", followUp: true, expand: true };
      if (prev.intent === "help" || prev.intent === "greeting" || prev.intent === "clarify" || prev.intent === "offtopic") return { ...base, intent: "help", entities: [], long: true };
      if (prev.intent === "credits") return { ...base, intent: "credits", entities: [], creditsDetail: earlier.at(-1) };
      // After recommendations, "show more" / "go ahead" means more of the same search, without what was shown.
      if (prev.intent === "recommend") return { ...base, intent: "recommend", entities: [], more: true, query: prev.query || earlier.at(-1), exclude: lastIds.slice() };
      if (prev.intent === "list") return { ...base, intent: "list", entities: [], query: prev.query || earlier.at(-1), page: (prev.page || 0) + 1 };
      if (prev.intent === "lookup" && prev.entities.length) return { ...base, intent: "lookup", entities: prev.entities.slice(0, 1), long: true };
      if (prev.intent === "compare" && prev.entities.length > 1) return { ...base, intent: "compare", entities: prev.entities };
      if (lastIds.length) return { ...base, intent: "lookup", entities: [lastIds[0]], more: lastIds.slice(1), long: true };
      return { ...base, intent: "help", entities: [], long: true };
    }
    // "Are there others?", "alternatives", "more like this": more of the previous recommendation, without what was shown.
    if (earlier.length && !f.E && depth < 3 && MORE_LIKE.test(f.L) && !f.metaPhrase && !f.content.length && !kindWord(question)) {
      const prev = classify(earlier.at(-1), earlier.slice(0, -1), lastIds, depth + 1);
      if (["recommend", "connections", "lookup", "list"].includes(prev.intent)) {
        return { intent: "recommend", confidence: 2, entities: [], source: "rules", followUp: true, more: true, query: prev.query || earlier.at(-1), exclude: lastIds.slice() };
      }
    }
    // Follow-ups with no names of their own lean on the previous question.
    if (earlier.length && !f.E && depth < 3 && f.toks.length <= 7 && !f.greetOnly && !f.metaPhrase && !f.statsPhrase && !f.timePhrase && !f.credit) {
      const ord = f.toks.find((t) => t in ORDINALS && (f.L.includes(" one ") || f.toks.length <= 4 || f.lookupForm));
      if (ord && lastIds.length) {
        const i = ORDINALS[ord] < 0 ? lastIds.length - 1 : ORDINALS[ord];
        if (lastIds[i]) return { intent: "lookup", confidence: 2, entities: [lastIds[i]], source: "rules", followUp: true, focus: f.attr };
      }
      const starts = /^(and|also|what about|how about|but|only|just|same)\b/.test(f.toks.join(" "));
      const pronoun = /\b(it|its|this|that|they|them|their|those|these)\b/.test(f.L);
      const weak = !f.vocab && !f.nFilters && f.coverage <= 0.5;
      if (!f.credit && (starts || pronoun || f.attr || (weak && f.toks.length <= 4))) {
        const prev = classify(earlier.at(-1), earlier.slice(0, -1), lastIds, depth + 1);
        const base = { confidence: 2, source: "rules", followUp: true };
        if (prev.entities.length && f.connect) return { ...base, intent: "connections", entities: prev.entities.slice(0, 1) };
        if (["lookup", "compare"].includes(prev.intent) && prev.entities.length && (starts || pronoun || f.attr)) return { ...prev, ...base, focus: f.attr || null };
        if (["recommend", "connections"].includes(prev.intent) && !f.attr && (starts || weak)) return { ...base, intent: "recommend", entities: [], query: `${prev.query || earlier.at(-1)} ${question}` };
      }
    }
    const scores = scoreIntents(f);
    const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1] || INTENTS.indexOf(a[0]) - INTENTS.indexOf(b[0]));
    const [[top, best], [second, next]] = ranked;
    const confidence = Math.round((best - next) * 100) / 100;
    const out = { intent: top, confidence, entities: f.ents.ids, source: "rules", scores, focus: f.attr, filters: f.filters };
    if (top === "list") out.query = question;
    if (top === "greeting" || top === "credits") return out;
    if (best < 3 || confidence < 1) return { ...out, intent: "clarify", options: [top, second].filter((x) => x !== "offtopic") };
    return out;
  }
  // Optional: a model re-routes a low-confidence question. It must return a valid intent, and each entity must resolve
  // to a catalog entry (unknown ones are dropped). It never adds facts; anything invalid falls back to the rules.
  async function modelIntent(question, generate) {
    const msgs = [
      { role: "system", content: `Classify a question sent to ${brand}, a catalog of research ontologies, schemas and standards. Intents: ` +
        "help (how to use this site), greeting, stats (numbers about the catalog), changes (what is new), credits (who contributed), " +
        "lookup (one named resource), compare (two named resources), connections (how resources link), recommend (find a resource " +
        'for a need), offtopic. Reply with JSON only: {"intent": "<one intent>", "entities": ["<resource names in the question>"]}' },
      { role: "user", content: question },
    ];
    try {
      let out = "";
      for await (const p of generate(msgs, { maxTokens: 40, temperature: 0 })) { out += p || ""; if (out.length > 600) break; }
      const j = JSON.parse((out.match(/\{[\s\S]*\}/) || [""])[0]);
      if (!INTENTS.includes(j.intent)) return null;
      const entities = [];
      for (const s of Array.isArray(j.entities) ? j.entities.slice(0, 4) : []) {
        const id = entitiesIn(String(s)).ids[0];
        if (id && !entities.includes(id)) entities.push(id);
      }
      if (j.intent === "lookup" && !entities.length) return null;
      if (j.intent === "compare" && entities.length < 2) return null;
      return { intent: j.intent, confidence: null, entities, source: "model" };
    } catch {
      return null;
    }
  }

  // ----- answers for each intent -----
  function examples() {
    const pick = sortBy(active.filter((r) => r.acronym), (r) => [-(r.adopters || 0), -(r.score ?? 0), r.position]);
    const a = pick[0];
    const b = pick.find((r) => r !== a && r.kind === a?.kind && r.category === a?.category) || pick[1];
    const cat = sortBy(data.categories || [], (c) => [-(c.count || 0)])[0];
    const hub = g ? overview().hubs[0] : null;
    return {
      find: `Which ontology should I use for ${lower((cat?.name || "cell types").split(/ & | and /)[0])}?`,
      lookup: a ? `What is ${nameOf(a)}?` : null,
      compare: a && b ? `${nameOf(a)} vs ${nameOf(b)}` : null,
      connect: hub ? `What connects to ${hub.label}?` : null,
      changes: "What changed recently?",
      credits: "Who contributed to the catalog?",
    };
  }
  const SITE_LINKS = [{ href: "/recommend/guided/", label: "Guided recommender" }, { href: "/catalog/", label: "Browse the catalog" }];
  function helpAnswer() {
    const x = examples();
    return {
      text: `${brand} is a catalog of ${active.length} evaluated ontologies, schemas and standards. Here you can ask me to find ` +
        "a resource for a task or a type of data, look up one resource and its grade, compare two resources side by side, see how " +
        "standards connect in the ecosystem graph, check what changed recently, or find out who contributed. Every answer comes from " +
        `the catalog's own data. If you'd rather set filters yourself, use the guided recommender, or browse the whole catalog.`,
      examples: [x.find, x.lookup, x.compare, x.connect, x.changes, x.credits].filter(Boolean),
    };
  }
  function greetingAnswer(question) {
    const t = lower(question), x = examples();
    const text = /thank|thx|cheers/.test(t) ? "You're welcome! Ask me anything else about the catalog, for example:"
      : /\bbye|goodbye|see you/.test(t) ? "Goodbye! Come back any time. Next time you could ask:"
      : /^(ok|okay|cool|great|nice|awesome|perfect|got it)/.test(t) ? "Great. Anything else? For example:"
      : `Hi! I can help you find ontologies, schemas and standards in ${brand}. Try one of these:`;
    return { text, examples: [x.find, x.lookup, x.compare].filter(Boolean) };
  }
  function statsFacts() {
    const grades = GRADES.map((gr) => [gr, active.filter((r) => r.grade === gr).length]).filter(([, n]) => n);
    const notEvaluated = active.filter((r) => !r.grade).length;
    const kinds = sortBy(Object.entries(active.reduce((m, r) => ({ ...m, [r.kind]: (m[r.kind] || 0) + 1 }), {})), ([, n]) => [-n]);
    const cats = sortBy(data.categories || [], (c) => [-(c.count || 0)]);
    return { total: active.length, legacy: rows.length - active.length, grades, notEvaluated, kinds, cats, evaluated: data.evaluation?.rescoredAt || data.evaluation?.generatedAt || null };
  }
  function statsAnswer(question = "") {
    const s = statsFacts();
    const f = parse(question, []);
    f.kind = kindIn(question);
    let lead = "";
    if (f.kind || f.category) {
      const n = active.filter((r) => (!f.kind || r.kind === f.kind) && (!f.category || [r.category, ...(r.domains || [])].includes(f.category))).length;
      const noun = f.kind ? PLURAL_KIND[f.kind] || `${lower(kindName(f.kind))}s` : "resources";
      lead = `${brand} has ${n} ${n === 1 ? noun.replace(/ies$/, "y").replace(/s$/, "") : noun}${f.category ? ` in ${catName(f.category)}` : ""}. `;
    }
    const parts = [`${brand} lists ${plural(s.total, "resource")}${s.legacy ? ` (plus ${plural(s.legacy, "legacy entry", "legacy entries")} kept for reference)` : ""} ` +
      `in ${plural(s.cats.length, "area")}: ${joinList(s.cats.map((c) => `${c.name} (${c.count})`))}.`,
    `By type, there ${s.kinds[0]?.[1] === 1 ? "is" : "are"} ${joinList(s.kinds.map(([k, n]) => `${n} ${lower(n === 1 ? kindName(k) : PLURAL_KIND[k] || `${kindName(k)}s`)}`))}.`];
    if (s.grades.length) parts.push(`${s.evaluated ? `In the latest evaluation (${fmtDate(s.evaluated)})` : "In the latest evaluation"}, ` +
      `${joinList(s.grades.map(([gr, n]) => `${n} got grade ${gr}`))}${s.notEvaluated ? `, and ${s.notEvaluated} ${s.notEvaluated === 1 ? "is" : "are"} not evaluated yet` : ""}.`);
    parts.push("The evaluation page explains how resources are scored.");
    return lead + parts.join(" ");
  }
  function statsPrompt(question) {
    const s = statsFacts();
    const facts = [`Resources: ${s.total}${s.legacy ? ` (plus ${s.legacy} legacy entries)` : ""}`,
      `Areas: ${s.cats.map((c) => `${c.name} ${c.count}`).join("; ")}`, `Types: ${s.kinds.map(([k, n]) => `${kindName(k)} ${n}`).join("; ")}`,
      `Grades in the latest evaluation${s.evaluated ? ` (${fmtDate(s.evaluated)})` : ""}: ${s.grades.map(([gr, n]) => `${gr} ${n}`).join("; ")}; not evaluated yet ${s.notEvaluated}`];
    return [{ role: "system", content: `You answer questions about ${brand}'s catalog using only the FACTS. Answer the question directly in one to three sentences with the exact numbers. Do not name individual resources. Plain text, at most 80 words.` },
      { role: "user", content: `QUESTION: ${question}\n\nFACTS:\n${facts.join("\n")}` }];
  }
  function changesAnswer() {
    const ev = sortBy(rows.flatMap((r) => (r.contributors || []).filter((c) => c.date && !isBot(c)).map((c) => ({ r, c }))), (x) => [x.c.date], true).slice(0, 5);
    const ids = [...new Set(ev.map((x) => x.r.id))];
    let text = ev.length ? `The most recent changes in ${brand}: ${joinList(ev.map(({ r, c }) => `${nameOf(r)} was ${c.role === "updated" ? "updated" : "added"} by ${display(c)} on ${fmtDate(c.date)}`))}.`
      : `No dated changes are recorded in ${brand} yet.`;
    const evd = data.evaluation?.rescoredAt || data.evaluation?.generatedAt;
    if (evd) text += ` The latest evaluation ran on ${fmtDate(evd)}.`;
    return { text, ids };
  }
  function lookupFacts(e) {
    const node = nodeOf(e.id);
    const rec = node ? recommend({ connects: node.id, limit: 6 }) : null;
    return { e, node, rec, conn: rec?.connects?.found ? rec.connects : null };
  }
  const FOCUS = {
    license: (e) => (e.license ? `${nameOf(e)} is licensed ${e.license}.` : `The catalog records no license for ${nameOf(e)}.`),
    grade: (e) => (e.grade ? `${nameOf(e)} has grade ${e.grade} (${e.score}/100) in the latest evaluation.` : `${nameOf(e)} isn't evaluated yet; it will be scored in the next evaluation run.`),
    adopters: (e) => `${nameOf(e)} is used by ${plural(e.adopters || 0, "project")}, as far as the catalog records.`,
    updated: (e) => (e.lastActivity ? `${nameOf(e)} was last updated on ${fmtDate(e.lastActivity)}.` : `The catalog has no update date for ${nameOf(e)}.`),
    formats: (e) => ((e.formats || []).length ? `${nameOf(e)} is available as ${joinList(e.formats)}.` : `The catalog lists no formats for ${nameOf(e)}.`),
    species: (e) => ((e.species || []).length ? `${nameOf(e)} covers ${joinList(e.species)}.` : `The catalog lists no species for ${nameOf(e)}.`),
    homepage: (e) => (e.homepage ? `${nameOf(e)}'s homepage is ${e.homepage}.` : `The catalog has no homepage for ${nameOf(e)}.`),
    maintainer: (e) => (e.maintainer ? `${nameOf(e)} is maintained by ${e.maintainer}.` : `The catalog doesn't name a maintainer for ${nameOf(e)}.`),
  };
  function lookupAnswer({ e, conn, rec }, focus = null) {
    const kind = kindName(e.kind), cat = catName(e.category);
    const first = firstSentence(e.description);
    const s1 = `${nameOf(e)}${e.acronym && e.name !== e.acronym ? ` (${e.name})` : ""} is ${article(kind)} ${lower(kind)}${cat ? ` in the ${cat} area` : ""}` +
      `${e.legacy ? ", kept in the catalog as a legacy entry" : ""}.${first ? ` ${first}` : ""}`;
    const facts = [e.grade ? `has grade ${e.grade} (${e.score}/100)` : "isn't evaluated yet (it will be scored in the next evaluation run)",
      `is used by ${plural(e.adopters || 0, "project")}`, e.license ? `is licensed ${e.license}` : "has no license recorded",
      e.lastActivity ? `was last updated on ${fmtDate(e.lastActivity)}` : null].filter(Boolean);
    const parts = [s1, `It ${joinList(facts)}.`];
    if (conn && conn.count) {
      const rels = [...(rec.items || []).map((x) => x.link?.relations?.[0]?.text), ...(conn.others || []).map((o) => o.relations[0])].filter(Boolean).slice(0, 3);
      parts.push(`In the ecosystem graph it has ${plural(conn.count, "link")}${rels.length ? `, for example: ${rels.join("; ")}` : ""}.`);
    }
    if (focus && FOCUS[focus]) parts.unshift(FOCUS[focus](e));
    return parts.join(" ");
  }
  function lookupPrompt(question, { e, conn, rec }) {
    const links = conn ? [...(rec.items || []).map((x) => x.link?.relations?.[0]?.text), ...(conn.others || []).map((o) => o.relations[0])].filter(Boolean).slice(0, 5) : [];
    const facts = `RESOURCE: ${nameOf(e)} (${e.name}) | ${kindName(e.kind)} | area ${catName(e.category) || "unknown"} | grade ${e.grade || "not evaluated"}` +
      `${e.score != null ? ` (${e.score}/100)` : ""} | used by ${e.adopters || 0} projects | license ${e.license || "unknown"} | updated ${(e.lastActivity || "unknown").slice(0, 10)}` +
      ` | formats ${(e.formats || []).join(", ") || "none listed"} | species ${(e.species || []).join(", ") || "none listed"} | ${e.description || ""}` +
      (links.length ? `\nLINKS: ${links.join("; ")}` : "");
    return [{ role: "system", content: `You describe one resource from ${brand}'s catalog using only the FACTS. Answer the question directly in two or three sentences. Only state facts that appear in the FACTS. Plain text, at most 90 words.` },
      { role: "user", content: `QUESTION: ${question}\n\nFACTS:\n${facts}` }];
  }
  function linkBetween(a, b) {
    const na = nodeOf(a.id), nb = nodeOf(b.id);
    if (!na || !nb) return null;
    const hit = connections(na.id).find((x) => x.id === nb.id);
    return hit ? hit.relations[0]?.text || null : null;
  }
  function compareTable(a, b) {
    const grade = (e) => (e.grade ? `${e.grade} (${e.score}/100)` : "Not evaluated yet");
    const list = (xs) => (xs || []).join(", ") || "None listed";
    return [["Type", kindName(a.kind), kindName(b.kind)], ["Area", catName(a.category) || "", catName(b.category) || ""], ["Grade", grade(a), grade(b)],
      ["Used by", plural(a.adopters || 0, "project"), plural(b.adopters || 0, "project")], ["License", a.license || "Not recorded", b.license || "Not recorded"],
      ["Last updated", a.lastActivity ? fmtDate(a.lastActivity) : "Unknown", b.lastActivity ? fmtDate(b.lastActivity) : "Unknown"],
      ["Formats", list(a.formats), list(b.formats)], ["Species", list(a.species), list(b.species)]];
  }
  // The same table for any number of resources: one row per fact, one column per resource.
  function compareRows(es) {
    const grade = (e) => (e.grade ? `${e.grade} (${e.score}/100)` : "Not evaluated yet");
    const list = (xs) => (xs || []).join(", ") || "None listed";
    return [["Type", ...es.map((e) => kindName(e.kind))], ["Grade", ...es.map(grade)], ["FAIR", ...es.map((e) => (e.fair != null ? `${e.fair}/48` : "Not evaluated yet"))],
      ["Used by", ...es.map((e) => plural(e.adopters || 0, "project"))], ["License", ...es.map((e) => e.license || "Not recorded")],
      ["Last updated", ...es.map((e) => (e.lastActivity ? fmtDate(e.lastActivity) : "Unknown"))], ["Formats", ...es.map((e) => list(e.formats))]];
  }
  function compareManyAnswer(es, topic) {
    const scored = es.filter((e) => e.score != null);
    const lead = `The top ${es.length} matches for ${topic || "your question"} by overall score: ${joinList(es.map((e) => `${nameOf(e)} (${e.score != null ? `${e.score}/100, grade ${e.grade}` : "not evaluated yet"})`))}.`;
    const top = scored[0], tie = scored.filter((e) => e.score === top?.score);
    return top ? `${lead} ${tie.length > 1 ? `${joinList(tie.map(nameOf))} are tied for the highest score.` : `${nameOf(top)} has the highest score.`} The table compares them side by side.` : lead;
  }
  function compareAnswer(a, b, link) {
    const [A, B] = [nameOf(a), nameOf(b)];
    const rank = (e) => [e.score ?? -1, e.adopters || 0, e.lastActivity || ""];
    const [win, lose] = cmp(rank(b), rank(a)) > 0 ? [b, a] : [a, b];
    const why = win.score != null && (lose.score == null || win.score > lose.score)
      ? (lose.grade && lose.grade === win.grade ? `a higher score within grade ${win.grade}, ${win.score} against ${lose.score}/100` : `a higher grade, ${win.grade} against ${lose.grade || "not evaluated"}`)
      : (win.adopters || 0) > (lose.adopters || 0) ? `more use, ${win.adopters} projects against ${lose.adopters || 0}` : "more recent updates";
    const extra = (lose.species || []).filter((s) => !(win.species || []).includes(s));
    const otherwise = extra.length ? `you work with ${joinList(extra)}` : (lose.adopters || 0) > (win.adopters || 0) ? "you need what more projects already use"
      : lose.lastActivity && win.lastActivity && lose.lastActivity > win.lastActivity ? "you need something updated more recently" : "its scope matches your data better";
    const same = a.kind === b.kind ? `${A} and ${B} are both ${lower(PLURAL_KIND[a.kind] || `${kindName(a.kind)}s`)}` : `${A} is ${article(kindName(a.kind))} ${lower(kindName(a.kind))} and ${B} is ${article(kindName(b.kind))} ${lower(kindName(b.kind))}`;
    let text = `${same}. ${nameOf(win)} is the stronger pick overall, with ${why}; ${nameOf(lose)} still fits if ${otherwise}.`;
    if (link) text += ` In the ecosystem graph: ${link}.`;
    return text;
  }
  function comparePrompt(question, a, b, link) {
    const line = (e) => `${nameOf(e)} (${e.name}) | ${kindName(e.kind)} | grade ${e.grade || "not evaluated"}${e.score != null ? ` (${e.score}/100)` : ""} | used by ${e.adopters || 0} projects | ` +
      `license ${e.license || "unknown"} | updated ${(e.lastActivity || "unknown").slice(0, 10)} | species ${(e.species || []).join(", ") || "none listed"} | ${e.description || ""}`;
    return [{ role: "system", content: `You compare two resources from ${brand}'s catalog using only the FACTS. In two or three sentences, say which fits what and why. Only state facts that appear in the FACTS; a table with the details is shown after your text. Plain text, at most 90 words.` },
      { role: "user", content: `QUESTION: ${question}\n\nFACTS:\n1. ${line(a)}\n2. ${line(b)}${link ? `\nLINK: ${link}` : ""}` }];
  }
  // A list of resources: every active entry matching the kind, area, format or grade asked for, grouped by area.
  const LIST_PAGE = 25;
  // The kind a list or count asks for. Only "resources", "everything", "entries" or "the catalog" mean all kinds.
  const KIND_WORDS = [["knowledge-base", /\bknowledge[- ]?bases?\b/], ["data-standard", /\b(data )?standards?\b/], ["ontology", /\bontolog(y|ies)\b/],
    ["schema", /\bschemas?\b|\bschemata\b/], ["vocabulary", /\bvocabular(y|ies)\b/], ["atlas", /\batlas(es)?\b/]];
  function kindIn(text) {
    const t = lower(text);
    let best = null;
    for (const [k, rx] of KIND_WORDS) { const m = t.match(rx); if (m && (!best || m.index < best[1])) best = [k, m.index]; }
    return best && data.kindLabels?.[best[0]] ? best[0] : null;
  }
  function listAnswer(question, page = 0, override = null) {
    const f = override ? { ...override } : parse(question, []);
    if (!override) f.kind = kindIn(question);
    const cat = f.category, kind = f.kind;
    const items = active.filter((r) => (!cat || [r.category, ...(r.domains || [])].includes(cat)) && (!kind || r.kind === kind)
      && (!f.format || (r.formats || []).some((x) => lower(x) === lower(f.format))) && (!GRADES.includes(f.min_grade) || (r.grade && r.grade <= f.min_grade)));
    const order = (data.categories || []).map((c) => c.id);
    const sorted = sortBy(items, (r) => [cat ? kindName(r.kind) : order.indexOf(r.category), lower(nameOf(r))]);
    const noun = kind ? PLURAL_KIND[kind] || `${lower(kindName(kind))}s` : "resources";
    const where = [cat && `in ${catName(cat)}`, f.format && `available in ${f.format}`, GRADES.includes(f.min_grade) && `with grade ${f.min_grade} or better`].filter(Boolean).join(" ");
    const start = page * LIST_PAGE;
    const shown = sorted.slice(start);
    const groupBy = cat ? (r) => kindName(r.kind) : (r) => catName(r.category) || "Other";
    const groups = [];
    for (const r of shown) {
      const label = groupBy(r);
      let gr = groups.find((x) => x.label === label);
      if (!gr) groups.push((gr = { label, items: [] }));
      gr.items.push({ id: r.id, acronym: r.acronym || null, name: r.name, grade: r.grade || null, score: r.score ?? null, line: firstSentence(r.description) });
    }
    const params = new URLSearchParams(Object.entries({ kind, cat, format: f.format, grade: GRADES.includes(f.min_grade) ? f.min_grade : null }).filter(([, x]) => x));
    const n = sorted.length;
    let text;
    if (!n) text = `${brand} has no ${noun}${where ? ` ${where}` : ""} yet.`;
    else if (page && start >= n) text = `That's the whole list: ${brand} has ${n} ${n === 1 ? noun.replace(/ies$/, "y").replace(/s$/, "") : noun}${where ? ` ${where}` : ""}.`;
    else if (page) text = `Here are the next ones, ${start + 1} to ${n} of ${n} ${noun}${where ? ` ${where}` : ""}:`;
    else text = `${brand} lists ${n} ${n === 1 ? noun.replace(/ies$/, "y").replace(/s$/, "") : noun}${where ? ` ${where}` : ""}. Here they are, grouped by ${cat ? "type" : "area"}:`;
    let others = [];
    if (kind && !page) {
      const counts = Object.keys(data.kindLabels || {}).filter((k) => k !== kind).map((k) => [k, active.filter((r) => r.kind === k).length]).filter(([, c]) => c);
      others = sortBy(counts, ([, c]) => [-c]).map(([k, c]) => ({ kind: k, count: c, label: `${c} ${c === 1 ? lower(kindName(k)) : PLURAL_KIND[k] || `${lower(kindName(k))}s`}`, ask: `List all ${PLURAL_KIND[k] || `${lower(kindName(k))}s`}` }));
    }
    return { text, list: { total: n, start, limit: LIST_PAGE, groups: page && start >= n ? [] : groups, catalog: `/catalog/${params.size ? `?${params}` : ""}`, others } };
  }
  function helpLong() {
    const x = examples();
    return {
      text: `Here is what each kind of question gives you. Ask for a resource for a task or a type of data, and I rank the catalog's ` +
        "entries by how well they match and by their grade, use and upkeep, and say which to use and why. Name one resource to get its " +
        "description, grade, license, last update and links. Name two with “vs” for a side-by-side table. Ask what connects to a " +
        "standard to see its links in the ecosystem graph. Ask to list ontologies, schemas or a whole area. Ask how many resources there " +
        "are, what changed recently, or who contributed. One example for each:",
      examples: [x.find, x.lookup, x.compare, x.connect, "List all ontologies", "How many resources are there?", x.changes, x.credits].filter(Boolean),
    };
  }
  function similarTo(e, n = 3) {
    return sortBy(active.filter((r) => r.id !== e.id && r.kind === e.kind && (r.category === e.category || (r.domains || []).includes(e.category))), (r) => [-(r.score ?? -1), -(r.adopters || 0)]).slice(0, n).map((r) => r.id);
  }
  function lookupMore(e) {
    const bits = [];
    if ((e.formats || []).length) bits.push(`It is available as ${joinList(e.formats)}.`);
    if ((e.species || []).length) bits.push(`It covers ${joinList(e.species)}.`);
    if (e.maintainer) bits.push(`It is maintained by ${e.maintainer}.`);
    if (e.version) bits.push(`The latest recorded version is ${e.version}.`);
    const sim = similarTo(e).map((id) => nameOf(byId.get(id)));
    if (sim.length) bits.push(`Similar resources in the catalog: ${joinList(sim)}.`);
    return bits.join(" ");
  }
  const OPTION = {
    recommend: (f) => ({ say: "find a resource for a task or a type of data", ask: examples().find }),
    lookup: (f) => (f.entities[0] ? { say: `learn about ${nameOf(byId.get(f.entities[0]))}`, ask: `What is ${nameOf(byId.get(f.entities[0]))}?` } : null),
    compare: (f) => (f.entities.length > 1 ? { say: `compare ${nameOf(byId.get(f.entities[0]))} and ${nameOf(byId.get(f.entities[1]))}`, ask: `${nameOf(byId.get(f.entities[0]))} vs ${nameOf(byId.get(f.entities[1]))}` } : null),
    connections: (f) => (f.entities[0] ? { say: `see what connects to ${nameOf(byId.get(f.entities[0]))}`, ask: `What connects to ${nameOf(byId.get(f.entities[0]))}?` } : { say: "see how the standards connect", ask: "How do the standards fit together?" }),
    help: () => ({ say: "know what you can do here", ask: "What can I do here?" }),
    stats: () => ({ say: "see numbers about the catalog", ask: "How many resources are there?" }),
    changes: () => ({ say: "see what changed recently", ask: "What changed recently?" }),
    credits: () => ({ say: "see who contributed", ask: "Who contributed to the catalog?" }),
  };
  function clarifyAnswer(it) {
    if (it.focus && !it.entities.length) {
      const top = sortBy(active.filter((r) => r.acronym), (r) => [-(r.adopters || 0), r.position]).slice(0, 3);
      const what = { license: "license", grade: "grade", adopters: "number of users", updated: "last update", formats: "formats", species: "species", homepage: "homepage", maintainer: "maintainer" }[it.focus] || it.focus;
      return { text: `Which resource's ${what} do you want to know? For example:`, examples: top.map((r) => `What is the ${what} of ${nameOf(r)}?`) };
    }
    const opts = (it.options || []).map((o) => OPTION[o]?.(it)).filter(Boolean);
    if (opts.length >= 2 && !(it.options[0] === "recommend" && !it.entities.length)) return { text: `Do you want to ${opts[0].say}, or ${opts[1].say}?`, examples: opts.map((o) => o.ask) };
    const f = it.filters || {};
    const kind = f.kind ? KIND_PLURAL[f.kind] || `${kindName(f.kind)}s` : "resources";
    const cats = sortBy(data.categories || [], (c) => [-(c.count || 0)]).slice(0, 3);
    const label = kind[0].toUpperCase() + kind.slice(1);
    return { text: `Could you tell me a bit more? What kind of data or task is it for? For example:`, examples: cats.map((c) => `${label} for ${lower(c.name.split(/ & | and /)[0])}`) };
  }

  // Model-written text, buffered and checked against the catalog before anything is shown. Returns the model used, or
  // null when the deterministic answer was shown instead.
  async function* written({ generate, model, msgs, given, plain, after = null, weak = null }) {
    const facts = msgs.map((m) => m.content).join("\n").replace(/QUESTION: [^\n]*\n/, "");
    try {
      yield { type: "writing" };
      let text = "";
      for await (const piece of generate(msgs)) if (piece) text += piece;
      if (!text.trim()) throw new Error("empty answer");
      const v = verify(text, { given, facts });
      if (!v.ok) {
        yield { type: "verify", ok: false, reasons: v.reasons };
        if (weak) {
          // The plain answer would be weak too: ask instead of showing a notice and a poor answer.
          const c = weak();
          yield { type: "reset" };
          yield { type: "token", text: c.text };
          if (c.examples) yield { type: "examples", items: c.examples };
          return null;
        }
        yield { type: "notice", text: VERIFY_NOTICE, reasons: v.reasons };
        yield { type: "reset" };
        yield { type: "token", text: plain() };
        return null;
      }
      yield { type: "verify", ok: true };
      yield { type: "token", text: text.trim() };
      if (after) yield { type: "token", text: "\n\n" + after() };
      return model;
    } catch (err) {
      const why = String(err?.message || "it failed").replace(/\.$/, "");
      yield { type: "notice", text: `${model || "The answer writer"} couldn't write this answer: ${why}. Here are the best matches instead.` };
      yield { type: "reset" };
      yield { type: "token", text: plain() };
      return null;
    }
  }
  const nodeKey = (n) => (n.entry ? `e:${n.entry}` : `n:${norm(n.label)}`);
  const withCards = (ids) => summaries(ids).map((x) => ({ ...x, why: reasons({ ...x, license: byId.get(x.id)?.license }, []) }));

  // ----- the LLM planner's output, checked before use -----
  // The planner only reads the question; everything shown comes from the catalog. Invalid fields are dropped, unknown
  // resources removed, and a lookup or comparison without enough real resources becomes a clarifying question.
  const PLAN_INTENT = { off_topic: "offtopic", offtopic: "offtopic" };
  function vocabulary() {
    return {
      intents: PLAN_INTENTS, kinds: Object.keys(data.kindLabels || {}), kindLabels: data.kindLabels || {},
      categories: (data.categories || []).map((c) => ({ id: c.id, name: c.name })), formats: options().formats.map((x) => x.id), grades: GRADES,
      tags: sortBy(Object.entries(active.flatMap((r) => r.tags || []).reduce((m, t) => ({ ...m, [t]: (m[t] || 0) + 1 }), {})), ([, n]) => [-n]).slice(0, 60).map(([t]) => t),
      resources: active.map((r) => ({ acronym: r.acronym || null, name: r.name })),
    };
  }
  function resolveResource(name) {
    const n = String(name || "").trim();
    if (!n) return null;
    const id = entitiesIn(n).ids[0] || resolve(n)?.entry || null;
    if (id && byId.has(id)) return { id, entry: true };
    const node = resolve(n);
    return node ? { id: node.id, entry: false } : null;
  }
  function validatePlan(raw, question = null) {
    if (!raw || typeof raw !== "object") return { ok: false, reason: "not a JSON object" };
    const dropped = [];
    let intent = PLAN_INTENT[raw.intent] || raw.intent;
    if (!PLAN_INTENTS.includes(raw.intent) && !INTENTS.includes(intent) && intent !== "expand" && intent !== "clarify") return { ok: false, reason: `unknown intent ${JSON.stringify(raw.intent)}` };
    const f = {}, rf = raw.filters && typeof raw.filters === "object" ? raw.filters : {};
    const kinds = Object.keys(data.kindLabels || {});
    const kindAlias = { standard: "data-standard", standards: "data-standard", "data standard": "data-standard", "knowledge base": "knowledge-base" };
    if (rf.kind != null) { const k = kindAlias[lower(rf.kind)] || rf.kind; kinds.includes(k) ? (f.kind = k) : dropped.push(`kind ${rf.kind}`); }
    if (rf.category != null) (cats[rf.category] ? (f.category = rf.category) : dropped.push(`category ${rf.category}`));
    if (rf.format != null) { const fm = options().formats.find((x) => lower(x.id) === lower(rf.format)); fm ? (f.format = fm.id) : dropped.push(`format ${rf.format}`); }
    // A grade filter needs the word "grade" (or a letter grade) in the question: "best" sorts, it doesn't filter.
    if (rf.min_grade != null && question != null && !/\bgrade|\b[a-e][- ]?grade|\bgraded\b/i.test(question)) dropped.push(`min_grade ${rf.min_grade} (not asked for)`);
    else if (rf.min_grade != null) (GRADES.includes(rf.min_grade) ? (f.min_grade = rf.min_grade) : dropped.push(`min_grade ${rf.min_grade}`));
    for (const k of ["open_license", "maintained", "used"]) if (rf[k] === true) f[k] = true;
    const resources = [];
    for (const name of Array.isArray(raw.resources) ? raw.resources.slice(0, 4) : []) {
      const r = resolveResource(name);
      if (r && !resources.some((x) => x.id === r.id)) resources.push(r); else if (!r) dropped.push(`resource ${JSON.stringify(name)}`);
    }
    const topic = (Array.isArray(raw.topic) ? raw.topic : []).map(String).map((t) => t.trim()).filter((t) => t && t.length < 60).slice(0, 12);
    const plan = { intent, resources: resources.map((r) => r.id), filters: f, topic, follow_up: raw.follow_up === true, exclude_shown: raw.exclude_shown === true,
      clarify: typeof raw.clarify === "string" ? raw.clarify.slice(0, 300) : null };
    const entries = resources.filter((r) => r.entry).map((r) => r.id);
    if (intent === "lookup" && !entries.length) { plan.intent = "clarify"; dropped.push("lookup without a known resource"); }
    if (intent === "compare" && entries.length < 2) { plan.intent = entries.length === 1 ? "lookup" : "clarify"; dropped.push("compare without two known resources"); }
    return { ok: true, plan, entries, nodes: resources.filter((r) => !r.entry).map((r) => r.id), dropped };
  }
  // A checked plan as a route for chat().
  function fromPlan(v, question, earlier, lastIds) {
    const { plan } = v;
    const it = { intent: plan.intent, confidence: null, entities: v.entries, source: "llm", plan, filters: plan.filters, topic: plan.topic };
    // The model said "follow-up that expands the last answer": resolve it against the previous turn's route.
    if (plan.intent === "expand" || (plan.follow_up && !v.entries.length && ["help", "clarify"].includes(plan.intent))) {
      if (earlier.length) return { ...classify("tell me more", earlier, lastIds), source: "llm", plan };
      return { intent: "help", entities: [], source: "llm", plan };
    }
    if (plan.intent === "clarify") return { ...it, clarifyText: plan.clarify, options: [] };
    if (plan.intent === "recommend" || plan.intent === "connections") {
      if (plan.exclude_shown) { it.exclude = lastIds.slice(); it.more = !!lastIds.length; }
      if (plan.intent === "connections") it.connects = v.entries[0] || v.nodes[0] || null;
    }
    if (plan.intent === "list") it.query = question;
    return it;
  }
  // Run the planner with a deadline; on timeout its request is aborted.
  function planWithin(planner, args, ms) {
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    let timer;
    return Promise.race([
      Promise.resolve().then(() => planner(...args, { signal: ctl?.signal })),
      new Promise((_, no) => { timer = setTimeout(() => { ctl?.abort(); no(new Error(`no plan within ${ms / 1000} s`)); }, ms); }),
    ]).finally(() => clearTimeout(timer));
  }

  // ----- one chat turn (chat.stream) -----
  // The last turns, for the planner: each question with its plan, the ids shown and the start of the answer.
  function recentTurns(messages) {
    const turns = [];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m.role !== "user") continue;
      const a = messages[i + 1]?.role === "assistant" ? messages[i + 1] : null;
      if (a) turns.push({ question: String(m.content || "").slice(0, 300), plan: a.plan || null, ids: a.ids || [], answer: String(a.content || "").slice(0, 200) });
    }
    return turns.slice(-3);
  }
  const planOf = (it) => ({ intent: it.intent === "offtopic" ? "off_topic" : it.intent, resources: it.entities || [], filters: it.filters ? Object.fromEntries(Object.entries(it.filters).filter(([k]) => ["kind", "category", "format", "min_grade", "open_license", "maintained", "used"].includes(k))) : {},
    topic: it.topic || [], follow_up: !!it.followUp, exclude_shown: !!(it.exclude && it.exclude.length) });

  async function* chat(messages, { generate = null, model = null, sort = null, planner = null, planTimeout = 6000 } = {}) {
    const users = messages.filter((m) => m.role === "user" && m.content).map((m) => m.content);
    const question = String(users[users.length - 1] || "").trim().slice(0, 600);
    const earlier = users.slice(0, -1);
    const lastIds = [...messages].reverse().find((m) => m.role === "assistant" && Array.isArray(m.ids))?.ids || [];
    let it, planEv;
    if (planner) {
      // An LLM reads the question (intent, resources, filters, topic); its plan is checked, and the rules take over if not usable.
      try {
        const raw = await planWithin(planner, [question, recentTurns(messages.slice(0, -1)), vocabulary()], planTimeout);
        const v = validatePlan(raw, question);
        if (!v.ok) throw new Error(v.reason);
        it = fromPlan(v, question, earlier, lastIds);
        planEv = { type: "plan", plan: v.plan, source: "llm", ...(v.dropped.length ? { reason: `dropped ${v.dropped.join("; ")}` } : {}) };
      } catch (err) {
        it = { ...classify(question, earlier, lastIds), source: "rules-fallback" };
        planEv = { type: "plan", plan: planOf(it), source: "rules-fallback", reason: String(err?.message || err) };
      }
    } else {
      it = classify(question, earlier, lastIds);
      if (generate && it.intent === "clarify") it = (await modelIntent(question, generate)) || it;
      planEv = { type: "plan", plan: planOf(it), source: it.source === "model" ? "llm" : "rules" };
    }
    yield { type: "intent", intent: it.intent, confidence: it.confidence, entities: it.entities, source: it.source };
    yield planEv;
    yield* answer(it, { question, earlier, generate, model, sort });
  }

  // Answers a decided intent. chat() decides it with classify() (rules) or the legacy planner; the assistant's model
  // modes decide it from their validated plan and call this directly, so nothing here re-reads the question for
  // intent. `it` may carry explicit targets that bypass text parsing: creditQ ({mode, person|resource}),
  // creditPeople (logins shown, for "show more"), exclude (ids already shown), plan {filters, topic}.
  async function* answer(it, { question = "", earlier = [], generate = null, model = null, sort = null } = {}) {
    it = { entities: [], ...it };
    const fixed = function* (text, { items = [], examples: ex = null, links = null, extra = [] } = {}) {
      yield { type: "filters", filters: { intent: it.intent }, relaxed: [], words: [] };
      yield { type: "results", items };
      for (const e of extra) yield e;
      yield { type: "token", text };
      if (ex) yield { type: "examples", items: ex };
      if (links) yield { type: "links", links };
      yield { type: "done", model: null };
    };
    const entity = (i) => byId.get(it.entities[i]);

    if (it.intent === "help") { const h = it.long ? helpLong() : helpAnswer(); yield* fixed(h.text, { examples: h.examples, links: SITE_LINKS }); return; }
    if (it.intent === "list") { const l = listAnswer(it.query || question, it.page || 0, it.plan ? it.plan.filters : null); yield* fixed(l.text, { extra: [{ type: "list", ...l.list }] }); return; }
    if (it.intent === "greeting") { const h = greetingAnswer(question); yield* fixed(h.text, { examples: h.examples }); return; }
    if (it.intent === "offtopic") { yield { type: "offtopic" }; yield* fixed(OFF_TOPIC, { examples: [examples().find, examples().lookup].filter(Boolean) }); return; }
    if (it.intent === "clarify") {
      const c = it.clarifyText ? { text: it.clarifyText, examples: helpAnswer().examples.slice(0, 3) } : clarifyAnswer(it);
      yield* fixed(c.text, { examples: c.examples });
      return;
    }
    if (it.intent === "changes") { const c = changesAnswer(); yield* fixed(c.text, { items: withCards(c.ids) }); return; }
    if (it.intent === "credits") {
      // "Show more" after a credits answer: each credited person's own contributions, in the order shown before.
      if (it.creditsDetail != null || it.creditPeople) {
        const ixp = cindex().people;
        const byLogin = (l) => ixp.find((p) => String(p.github || p.name || "").toLowerCase() === String(l).toLowerCase());
        const prevQ = it.creditPeople ? null : creditQuestion(it.creditsDetail, earlier.slice(0, -1)) || { mode: "everyone" };
        const people = it.creditPeople ? (it.creditPeople.length ? it.creditPeople.map(byLogin).filter(Boolean) : csummary().people)
          : prevQ.mode === "person" ? [prevQ.person] : prevQ.mode === "resource" ? creditAnswer(prevQ).people : csummary().people;
        const parts = people.map((p) => creditAnswer({ mode: "person", person: p }));
        const ids = [...new Set(parts.flatMap((x) => x.ids))];
        const why = Object.assign({}, ...parts.map((x) => x.why || {}));
        const items = summaries(ids);
        for (const x of items) x.why = [...(why[x.id] || []), x.grade ? `Grade ${x.grade} (${x.score}/100)` : "Not evaluated yet"];
        yield { type: "filters", filters: { contributors: "details", intent: "credits" }, relaxed: [], words: [] };
        yield { type: "results", items };
        yield { type: "contributors", credits: { mode: "everyone", people: people.map(publicPerson) } };
        yield { type: "token", text: parts.map((x) => x.text).join("\n\n") + (people.length ? "\n\nEach person's full list is on the Contributors page." : "") };
        yield { type: "done", model: null };
        return;
      }
      const cq = it.creditQ || creditQuestion(question, earlier) || { mode: "everyone" };
      const a = creditAnswer(cq);
      const items = summaries(a.ids);
      for (const x of items) x.why = [...((a.why || {})[x.id] || []), x.grade ? `Grade ${x.grade} (${x.score}/100)` : "Not evaluated yet"];
      const credits = { mode: cq.mode, people: a.people.map(publicPerson), ...(a.resource ? { resource: a.resource } : {}) };
      yield { type: "filters", filters: { contributors: cq.mode }, relaxed: [], words: [] };
      yield { type: "results", items };
      yield { type: "contributors", credits };
      yield { type: "token", text: a.text };
      yield { type: "done", model: null };
      return;
    }
    if (it.intent === "stats") {
      yield { type: "filters", filters: { intent: "stats" }, relaxed: [], words: [] };
      yield { type: "results", items: [] };
      const used = generate ? yield* written({ generate, model, msgs: statsPrompt(question), given: [], plain: () => statsAnswer(question) }) : (yield { type: "token", text: statsAnswer(question) }, null);
      yield { type: "links", links: [{ href: "/evaluation/", label: "How resources are evaluated" }] };
      yield { type: "done", model: used };
      return;
    }
    if (it.intent === "lookup" && entity(0)) {
      const lf = lookupFacts(entity(0));
      yield { type: "filters", filters: { intent: "lookup" }, relaxed: [], words: [] };
      yield { type: "results", items: withCards([lf.e.id, ...(it.long ? [...(it.more || []), ...similarTo(lf.e)] : [])].filter((x, i, a) => a.indexOf(x) === i)) };
      if (lf.conn) yield { type: "connections", connects: { ...lf.conn, lookup: true } };
      const plain = () => lookupAnswer(lf, it.focus) + (it.long ? ` ${lookupMore(lf.e)}` : "") +
        (it.more?.length ? ` The other matches from before: ${joinList(it.more.map((id) => nameOf(byId.get(id))).filter(Boolean))}.` : "");
      const given = [`e:${lf.e.id}`, ...(lf.rec?.items || []).map((x) => `e:${x.id}`), ...(lf.conn?.others || []).map(nodeKey)];
      const used = generate ? yield* written({ generate, model, msgs: lookupPrompt(question, lf), given, plain }) : (yield { type: "token", text: plain() }, null);
      yield { type: "done", model: used };
      return;
    }
    if (it.intent === "compare" && entity(0) && entity(1)) {
      const [a, b] = [entity(0), entity(1)];
      const link = linkBetween(a, b);
      yield { type: "filters", filters: { intent: "compare" }, relaxed: [], words: [] };
      yield { type: "results", items: withCards([a.id, b.id]) };
      yield { type: "compare", a: { id: a.id, label: nameOf(a) }, b: { id: b.id, label: nameOf(b) }, rows: compareTable(a, b), link };
      const plain = () => compareAnswer(a, b, link);
      const used = generate ? yield* written({ generate, model, msgs: comparePrompt(question, a, b, link), given: [`e:${a.id}`, `e:${b.id}`], plain }) : (yield { type: "token", text: plain() }, null);
      yield { type: "done", model: used };
      return;
    }

    // recommend and connections (and lookups or comparisons whose names didn't resolve)
    let q = it.query || question, filters, topic = null;
    if (it.plan) {
      // The planner's filters and topic terms steer the same search; they can't add results that don't match.
      filters = { ...it.plan.filters };
      if (it.intent === "connections") { if (it.connects) filters.connects = it.connects; else filters.overview = true; }
      if (it.plan.topic.length) { topic = it.plan.topic; q = null; }
    } else filters = parse(q, it.more ? [] : earlier);
    sort = filters.sort || sort;
    delete filters.sort;
    // "Compare the best options for cell types": a ranked comparison over a search. The compare words are not
    // search terms; the top three matches by overall score go into one table.
    const compareSearch = (it.intent === "recommend" || it.intent === "compare") && !filters.connects && (it.entities || []).length < 2 && words(question).some((w) => COMPARE_WORDS.has(w));
    if (compareSearch) {
      const t = userTopic(question);
      const r = recommend({ q: q ? t || q : null, topic, limit: 3, sort: "score", ...filters });
      if (r.items.length) {
        const ids = r.items.map((x) => x.id);
        yield { type: "filters", filters: { ...r.filters, intent: "compare" }, relaxed: r.relaxed, words: r.words };
        yield { type: "results", items: r.items };
        if (r.items.length === 1) {
          yield { type: "token", text: `Only ${nameOf(r.items[0])} matches ${t || "that"} in the catalog, so there is nothing to compare it with. ${lookupAnswer(lookupFacts(byId.get(ids[0])))}` };
        } else {
          const es = ids.map((id) => byId.get(id));
          yield { type: "compare", cols: es.map((e) => ({ id: e.id, label: nameOf(e) })), rows: compareRows(es), link: null };
          yield { type: "token", text: compareManyAnswer(es, t) };
        }
        yield { type: "done", model: null };
        return;
      }
    }
    let rec, conn;
    if (filters.overview && g) {
      delete filters.overview;
      conn = overview(filters.kind);
      const hubs = new Map(conn.hubs.filter((h) => h.entry).map((h) => [h.entry, h]));
      const { kind: _k, ...rest } = filters;
      rec = recommend({ q: null, limit: 6, sort, _ids: [...hubs.keys()], ...rest });
      const order = [...hubs.keys()];
      rec.items = sortBy(rec.items, (x) => [order.includes(x.id) ? order.indexOf(x.id) : 99]);
      for (const x of rec.items) {
        const h = hubs.get(x.id);
        if (h) x.why = [`${h.links} links in the ecosystem graph, ${h.bridgeLinks} bridging communities`, ...x.why];
      }
      rec.filters = { ...rec.filters, overview: true };
    } else {
      delete filters.overview;
      rec = recommend({ q, topic, limit: 6, sort, exclude: it.exclude || null, ...filters });
      conn = rec.connects || null;
    }
    if (!rec.items.length && !(conn && (conn.found || conn.overview))) {
      // Nothing matches the topic: say so, never fill in with popular resources.
      const shown = (it.exclude || []).map((id) => byId.get(id)).filter(Boolean).map(nameOf);
      const text = it.more ? `I couldn't find another resource for that${shown.length ? ` beyond ${joinList(shown)}` : ""}. The guided recommender lets you change the filters, or you can browse the whole catalog.`
        : "I couldn't find a resource for that. Try other words, use the guided recommender, or browse the catalog.";
      yield* fixed(text, { links: SITE_LINKS });
      return;
    }
    yield { type: "filters", filters: { ...rec.filters, intent: it.intent }, relaxed: rec.relaxed, words: rec.words };
    yield { type: "results", items: rec.items };
    if (conn) yield { type: "connections", connects: conn };
    const isOverview = !!(conn && conn.overview);
    const plainRec = () => {
      if (!it.more) return plainAnswer(rec.items, rec.relaxed, topicOf(rec, it.plan ? null : question));
      const shown = (it.exclude || []).map((id) => byId.get(id)).filter(Boolean).map(nameOf);
      const lead = rec.relaxed.length ? `${joinList(shown) || "That"} ${shown.length === 1 ? "is" : "are"} the only match${shown.length === 1 ? "" : "es"} for everything you asked. Without the ${joinList(rec.relaxed)} filter${rec.relaxed.length > 1 ? "s" : ""}: ` : `Besides ${joinList(shown) || "those"}: `;
      return lead + rec.items.slice(0, 3).map((x) => `${nameOf(x)} (${x.why.filter((w) => !/^Matches /.test(w)).slice(0, 2).map(lowerFirst).join("; ")})`).join("; ") + ".";
    };
    const plain = isOverview ? () => overviewAnswer(conn) : conn ? () => connectionAnswer(rec.items, conn) : plainRec;
    const hasFacts = !!(rec.items.length || (conn && ((conn.others || []).length || isOverview)));
    let used = null;
    if (hasFacts && generate) {
      const msgs = isOverview ? overviewPrompt(question, conn) : conn && conn.found ? connectionPrompt(question, rec.items, conn) : prompt(question, rec.items, rec.relaxed);
      // The resources the model was given: only these may be named in its answer.
      const given = isOverview ? conn.hubs.slice(0, 6).map(nodeKey)
        : conn && conn.found ? [...rec.items.slice(0, 6).map((x) => `e:${x.id}`), nodeKey(conn.resource), ...(conn.others || []).slice(0, 6).map(nodeKey)]
        : rec.items.slice(0, 5).map((x) => `e:${x.id}`);
      const weak = !conn && topicOf(rec, question) === "your question" ? () => clarifyAnswer({ options: ["help"], entities: [], filters: rec.filters }) : null;
      used = yield* written({ generate, model, msgs, given, plain, after: conn && conn.found ? plain : null, weak });
    } else {
      yield { type: "token", text: plain() };
    }
    yield { type: "done", model: used };
  }

  return {
    data, options, recommend, parse, summaries, chat, answer,
    creditQuestion, creditAnswer, contributorSummary: csummary,
    creditPerson: (key) => { const k = String(key || "").toLowerCase(); return cindex().people.find((p) => String(p.github || "").toLowerCase() === k || String(p.name || "").toLowerCase() === k) || null; },
    resolve, mentioned, connections: (id, kind) => connections(id, kind), overview, nodeSummary,
    prompts: { prompt, connectionPrompt, overviewPrompt }, verify, mentionsIn,
  };
}

// Browser: fetch the data once and build the engine.
let _engine = null;
export function loadEngine(url = "/assist.json") {
  if (!_engine) _engine = fetch(url, { cache: "default" }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }).then((d) => createEngine(d));
  return _engine;
}
