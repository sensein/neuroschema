// The deterministic parser (Standard mode, and the fallback when a model planner fails). Patterns, the alias
// index and numeric parsing turn a question into the same plan contract the model planners return. A coverage check
// runs last: if a material clause (a number, a comparator, a metric word or an unknown name) is left unexplained,
// the plan is a clarification, never a simplified question answered silently.
//
// Questions with no score, filter or analytic signal ("an ontology for cell types", "who added NWB?", "help") are
// discovery questions: the plan says so (`discover`), and the controller hands them to the engine's rules pipeline
// (BM25F ranking, connections, credits, lists, follow-ups), which reads them exactly as before.
const V = new URL(import.meta.url).search;
const { KINDS, GRADE_ORDER, checkDomain } = await import(`./plan.js${V}`);
const { findMentions, suggest, norm } = await import(`./snapshot.js${V}`);

const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twenty: 20 };
const ORD = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, last: -1 };
const num = (w) => (w == null ? null : /^\d+(\.\d+)?$/.test(w) ? Number(w) : NUM[w] ?? null);

const METRICS = [
  ["fair", /\bfair\b(?!ly)/],
  ["findable", /\bfindab(le|ility)\b/],
  ["accessible", /\baccessib(le|ility)\b/],
  ["interoperable", /\binteroperab(le|ility)\b/],
  ["reusable", /\breusab(le|ility)\b/],
  ["quality", /\b(ontology )?quality( component| score| points)?\b/],
  ["maintenance", /\bmaintenance( component| score| points)?\b/],
  ["adoption", /\badoption (component|score|points)\b/],
  ["penalty", /\bpenalt(y|ies)\b|\bpenali[sz]ed\b/],
  ["adopters", /\badopters?\b|\bwho uses\b|\bused by\b|\bhow many (projects|users)\b|\busers\b/],
  ["grade", /\bgrades?\b|\bgraded\b/],
  ["overall", /\boverall\b|\bscor(e|es|ed|ing)\b|\brating\b|\bpoints?\b/],
];
const KIND_RX = [["knowledge-base", /\bknowledge[- ]?bases?\b/], ["data-standard", /\b(data[- ])?standards?\b/], ["ontology", /\bontolog(y|ies)\b/],
  ["schema", /\bschemas?\b|\bschemata\b/], ["vocabulary", /\bvocabular(y|ies)\b/], ["atlas", /\batlas(es)?\b/]];
const NEG = /\b(not|non|no|excluding|except|without|other than|besides)[- ]+(an? )?(the )?$/;

const CMP = [
  ["gte", /\b((greater|more|higher) than or equal( to)?|at least|no less than|minimum of|min(imum)?|or (more|higher|above|better))\b|>=|≥/],
  ["lte", /\b((less|fewer|lower) than or equal( to)?|at most|no more than|maximum of|max(imum)?|or (less|lower|below|fewer))\b|<=|≤/],
  ["gt", /\b(above|over|more than|greater than|higher than|exceeding|>)\s*$/],
  ["lt", /\b(below|under|less than|lower than|fewer than|<)\s*$/],
];

// Bare follow-ups that ask for more of the same kind of thing ("any other?", "anyone else?", "others").
export const OTHERS_RX = /^\s*(and\s+|so\s+)?((are there |is there )?(any|anyone|anybody|someone|somebody)\s*(other|others|else|more)( (people|persons?|contributors?|ones?))?|(any\s+)?others?|who else|anyone else|anybody else|more people|other (people|contributors?))\s*[?.!]*\s*$/i;
// The domain a question is about, decided first: contributors (catalog credits), evaluation (scores and how they
// are made) or resources (the entries and their own facts). Bare follow-ups stay in the previous turn's domain.
export function questionDomain(question, session) {
  const t = String(question || "").toLowerCase();
  if ((OTHERS_RX.test(t) || isExpand(t)) && session?.domain && session.domain !== "about") return session.domain;
  if (/\b(contributed|contributions?|credited|credits)\b|\bwho (added|updated|submitted)\b/.test(t) || CATALOG_PEOPLE.test(t) || (peopleWord(t) && !/\bmaintainers?\b|\b(use|uses|adopt\w*)\b/.test(t))) return "contributors";
  if (/\b(scor\w*|grades?|graded|fair\b|fairness|rubric|penalt\w*|evaluat\w*|asterisk|components?|methodolog\w*|rated|assessed|findab\w*|accessib\w*|interoperab\w*|reusab\w*)\b/.test(t)) return "evaluation";
  return "resources";
}

export function parse(question, opts) {
  const r = parseQuestion(question, opts);
  const hint = questionDomain(question, opts.session);
  if (r.plan?.kind === "query") {
    const { plan } = checkDomain({ ...r.plan, domain: r.plan.domain || hint });
    if (plan) { const { domain, ...rest } = plan; r.plan = { domain, ...rest }; }
    else r.plan = { domain: hint, ...r.plan };
  }
  r.domain = r.plan?.kind === "query" ? r.plan.domain : r.plan ? null : hint;
  return r;
}

function parseQuestion(question, { snap, session }) {
  const raw = String(question || "").slice(0, 500);
  const t = raw.toLowerCase().replace(/[“”]/g, '"').replace(/[’]/g, "'");
  const used = []; // spans [start, end) explained by some rule (for the coverage check)
  const mark = (m, off = 0) => { if (m) used.push([m.index + off, m.index + off + m[0].length]); return m; };
  const has = (rx) => rx.test(t);

  // ---------- follow-ups that stay in the previous turn's domain ----------
  // After a contributors answer, "any other?" means other credited people; "show more" expands that answer.
  if (session?.domain === "contributors") {
    if (OTHERS_RX.test(t)) return { discover: false, plan: { kind: "query", domain: "contributors", scope: "previous", ids: [], ordinals: [], filters: [], order: null, limit: null, actions: ["others"], fields: [], text: null, ties: false, unresolved: [] } };
    if (isExpand(t)) return { discover: true, ids: [], plan: null };
  }

  // ---------- entities ----------
  let mentions = findMentions(snap, raw);
  // A format named as a format ("in OWL", "OWL format") is a filter, not a resource.
  const fmtLower = new Set(snap.formats.map((f) => f.toLowerCase()));
  const formatHits = [];
  mentions = mentions.filter((m) => {
    if (!fmtLower.has(m.text)) return true;
    const rx = new RegExp(`\\b(in|as|only|available in)\\s+${m.text}\\b|\\b${m.text}\\s+(format|files?)\\b`);
    if (rx.test(t)) { formatHits.push(snap.formats.find((f) => f.toLowerCase() === m.text)); return false; }
    return true;
  });
  for (const m of mentions) { const rx = new RegExp(`\\b${m.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[^a-z0-9]+")}\\b`, "i"); mark(rx.exec(t)); }
  let ids = [...new Set(mentions.map((m) => m.id))];

  // ---------- follow-ups that expand the previous structured answer ("go ahead", "show moer") ----------
  if (session?.lastPlan?.kind === "query" && isExpand(t) && !ids.length) {
    const lp = session.lastPlan;
    if (!lp.actions.some((a) => ["recommend", "search", "connections", "credits"].includes(a))) {
      const actions = lp.actions.some((a) => ["list", "rank"].includes(a)) ? [...new Set([...lp.actions.filter((a) => a !== "count"), "more"])] : ["list", "more"];
      return { discover: false, plan: { ...lp, scope: lp.scope === "ids" ? "catalog" : lp.scope, actions: actions.slice(0, 4) } };
    }
  }
  const special = compositional(t, snap);
  if (special) return { discover: false, plan: special };

  // ---------- people: authors, contributors, creators, curators, editors, team (contributors domain) ----------
  const people = peopleQuestion(t, ids, snap);
  if (people) return { discover: false, plan: people };

  // ---------- questions about the site, people and methodology (before scores and discovery) ----------
  const pre = sitePlan(t, raw, ids, mentions, snap, session);
  if (pre) return { discover: false, plan: pre };

  // ---------- metric words ----------
  const metrics = [];
  for (const [k, rx] of METRICS) {
    const g = new RegExp(rx.source, "g");
    for (const m of t.matchAll(g)) {
      // "Grade A" is a grade filter, not the Accessibility component; "accessible" alone is the component.
      metrics.push({ k, at: m.index }); used.push([m.index, m.index + m[0].length]);
    }
  }
  // "FAIR score" is the FAIR subtotal; "adoption score" the component: drop the generic "score" next to them.
  const near = (a, b) => Math.abs(a.at - b.at) < 14;
  const specific = metrics.filter((m) => m.k !== "overall" && m.k !== "grade");
  const metricList = metrics.filter((m) => !(m.k === "overall" && specific.some((s) => near(s, m))));
  const metricAt = (i) => {
    let best = null;
    for (const m of metricList) { const d = m.at < i ? i - m.at : (m.at - i) * 1.5; if (d < 40 && (!best || d < best.d)) best = { k: m.k, d }; }
    return best?.k || null;
  };
  const distinct = [...new Set(metricList.map((m) => m.k))];

  // ---------- filters ----------
  const filters = [];
  // Grades: "grade A", "A grade", "graded B", "grade A or B", "grade B or better", "not grade E".
  for (const m of t.matchAll(/\b(?:grade[sd]?|graded)\s+([a-e])\b(?:\s*(?:or|and|,)\s*([a-e])\b)?(?:\s+or\s+(better|above|higher|worse|below|lower))?/g)) {
    const pre = t.slice(Math.max(0, m.index - 14), m.index);
    const a = m[1].toUpperCase(), b = m[2]?.toUpperCase();
    const neg = NEG.test(pre);
    if (m[3]) filters.push({ field: "grade", op: /better|above|higher/.test(m[3]) ? "gte" : "lte", value: a });
    else if (b) filters.push({ field: "grade", op: neg ? "nin" : "in", value: [a, b] });
    else filters.push({ field: "grade", op: neg ? "ne" : "eq", value: a });
    used.push([m.index, m.index + m[0].length]); if (neg) used.push([m.index - pre.length, m.index]);
  }
  for (const m of t.matchAll(/\b([a-e])[- ]grade[sd]?\b/g)) {
    if (m[1] === "a" && /\b(a grade of|get a grade|has a grade|gets a grade)\b/.test(t.slice(Math.max(0, m.index - 6), m.index + 14))) continue;
    filters.push({ field: "grade", op: "eq", value: m[1].toUpperCase() }); mark(m);
  }
  // Kinds, with negation ("non-ontology", "not ontologies").
  for (const [k, rx] of KIND_RX) {
    const m = new RegExp(rx.source).exec(t);
    if (!m) continue;
    const pre = t.slice(Math.max(0, m.index - 16), m.index);
    const neg = NEG.test(pre) || /non-?$/.test(pre);
    filters.push({ field: "type", op: neg ? "ne" : "eq", value: k });
    used.push([m.index - (neg ? (pre.match(NEG)?.[0] || pre.match(/non-?$/)?.[0] || "").length : 0), m.index + m[0].length]);
    break;
  }
  // Areas: a category's name or its first word ("anatomy", "cell types").
  for (const c of snap.categories) {
    const names = [c.name, c.name.split(/ & |, /)[0], c.id].map((x) => norm(x)).filter((x) => x.length > 3);
    for (const nm of names) { const m = new RegExp(`\\b${nm.replace(/ /g, "[^a-z0-9]+")}\\b`).exec(t); if (m) { filters.push({ field: "category", op: "eq", value: c.id }); mark(m); break; } }
    if (filters.some((f) => f.field === "category")) break;
  }
  // Species, by the names the catalog records ("mouse brain anatomy" → Mouse); only values present in the snapshot.
  const SPECIES_WORDS = [["Mouse", /\b(mouse|mice|murine)\b/], ["Human", /\bhumans?\b/], ["Rat", /\brats?\b/], ["Zebrafish", /\bzebra ?fish\b/], ["Fruit fly", /\b(fruit ?fl(y|ies)|drosophila)\b/], ["C. elegans", /\b(c\.? ?elegans|nematodes?|worms?)\b/], ["Macaque", /\b(macaques?|monkeys?|rhesus)\b/], ["Marmoset", /\bmarmosets?\b/]];
  const recorded = new Set(snap.entries.flatMap((e) => e.species || []));
  for (const [sp, rx] of SPECIES_WORDS) { const m = rx.exec(t); if (m && recorded.has(sp) && !ids.length) { filters.push({ field: "species", op: "eq", value: sp }); mark(m); break; } }
  for (const f of formatHits) { filters.push({ field: "format", op: "eq", value: f }); }
  for (const f of snap.formats) {
    if (filters.some((x) => x.field === "format" && x.value === f)) continue;
    const esc = f.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`(?<![\\w-])${esc}(?![\\w-])`).exec(t);
    if (!m) continue;
    // A format that is also a catalog entry (NWB, BIDS, NIfTI) counts as a format only when used like one.
    const isEntry = mentions.some((x) => x.text === f.toLowerCase());
    if (isEntry && !new RegExp(`\\b(in|as|only|available in|support\\w*|using|uses?|with)\\s+(both\\s+)?${esc}\\b|\\b${esc}\\s+(format|files?)\\b`).test(t)) continue;
    if (isEntry) { ids = ids.filter((id) => !mentions.some((x) => x.id === id && x.text === f.toLowerCase())); }
    filters.push({ field: "format", op: "eq", value: f }); mark(m);
  }
  const legacyM = /\b(?:(not|non|excluding|except|without|exclude|no)[- ]+(?:the\s+)?)?(legacy|archived)\b/.exec(t);
  if (legacyM) { filters.push({ field: "status", op: legacyM[1] ? "ne" : "eq", value: "legacy" }); mark(legacyM); }
  else { const am = /\bactive\b(?! maintain)/.exec(t); if (am && !/\bactively\b/.test(t)) { filters.push({ field: "status", op: "eq", value: "active" }); mark(am); } }
  const unsc = /\bunscored\b|\b(not|never)( yet)?( been)? (scored|evaluated|assessed)\b|\bwithout (a )?score\b|\bnot evaluated yet\b/;
  if (has(unsc)) { filters.push({ field: "evaluated", op: "eq", value: false }); mark(unsc.exec(t)); }
  // "perfect FAIR", "full marks": the maximum of that metric.
  const perf = /\b(perfect|full|maximum|max) (fair|overall)( scores?| subtotals?)?\b/.exec(t);
  if (perf) { filters.push({ field: perf[2], op: "eq", value: perf[2] === "fair" ? snap.fairMax : snap.overallMax }); mark(perf); }
  // "no recorded adopters", "without adopters".
  const noAd = /\b(no|zero|without)( recorded)? adopters\b/.exec(t);
  if (noAd) { filters.push({ field: "adopters", op: "eq", value: 0 }); mark(noAd); }
  // Excluded resources: "but not UBERON", "exclude the Cell Ontology".
  const excl = [];
  for (const m of mentions) {
    const at = t.indexOf(m.text);
    const before = t.slice(Math.max(0, at - 28), at);
    if (/\b(not|except|excluding|exclude|without|other than|besides|apart from|remove|drop|minus)\s+(the\s+)?$/.test(before)) { excl.push(m.id); }
  }
  if (excl.length) { ids = ids.filter((id) => !excl.includes(id)); filters.push(excl.length === 1 ? { field: "id", op: "ne", value: excl[0] } : { field: "id", op: "nin", value: excl }); used.push(...excl.map(() => [0, 0])); }

  // Numbers with comparators.
  let limit = null, ordinals = [];
  const unresolved = [];
  const topM = /\b(top|bottom|best|worst|highest|lowest|first|last)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/.exec(t);
  const between = [...t.matchAll(/\bbetween\s+(\d+(?:\.\d+)?)\s+(?:and|to|-)\s+(\d+(?:\.\d+)?)\b/g)];
  for (const m of between) {
    const k = metricAt(m.index) || (distinct.length === 1 ? distinct[0] : null);
    if (!k || k === "grade") unresolved.push(m[0]);
    else filters.push({ field: k, op: "between", value: [Number(m[1]), Number(m[2])] });
    mark(m);
  }
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)(\s*\+)?/g)) {
    const i = m.index, n = Number(m[1]);
    if (used.some(([a, b]) => i >= a && i < b)) continue;
    if (topM && i >= topM.index && i < topM.index + topM[0].length) continue;
    if (/^\d{4}$/.test(m[1]) && n > 1900) { used.push([i, i + 4]); continue; } // years ("2026")
    if (/\/\s*$/.test(t.slice(0, i)) || /^\s*\//.test(t.slice(i + m[0].length))) { used.push([i, i + m[0].length]); continue; } // "/100", "/48"
    const pre = t.slice(Math.max(0, i - 40), i), post = t.slice(i + m[0].length, i + m[0].length + 24);
    let op = null;
    for (const [o, rx] of CMP) { const mm = rx.exec(pre) || (o === "gte" || o === "lte" ? rx.exec(post) : null); if (mm) { op = o; const base = rx.exec(pre) ? i - pre.length : i + m[0].length; used.push([base + mm.index, base + mm.index + mm[0].length]); break; } }
    if (!op && m[2]) op = "gte"; // "85+"
    if (!op && /\b(of|=|exactly|equal to|is)\s*$/.test(pre)) op = "eq";
    const k = metricAt(i) || (distinct.filter((x) => x !== "grade").length === 1 ? distinct.find((x) => x !== "grade") : null);
    if (!op || !k || k === "grade") { unresolved.push(m[0].trim()); continue; }
    filters.push({ field: k, op, value: n });
    used.push([i, i + m[0].length]);
  }

  // ---------- ordinals, limits and references to earlier answers ----------
  const shown = session?.displayIds || [];
  const firstN = /\b(?:the )?(first|top|last)\s+(two|three|four|five|\d+)\b/.exec(t);
  const refs = /\b(those|these|them|the ones|that list|above)\b/.test(t);
  if (firstN && shown.length && (refs || /\b(compare|vs|explain|why)\b/.test(t) || !metricList.length)) {
    const n = num(firstN[2]);
    ordinals = firstN[1] === "last" ? [...Array(Math.min(n, shown.length)).keys()].map((k) => shown.length - k).reverse() : [...Array(n).keys()].map((k) => k + 1);
    mark(firstN);
  } else if (topM) { limit = num(topM[2]); mark(topM); }
  for (const m of t.matchAll(/\bthe (first|second|third|fourth|fifth|last)( one)?\b/g)) {
    if (firstN && m.index === firstN.index) continue;
    if (!shown.length) { unresolved.push(m[0]); continue; }
    ordinals.push(ORD[m[1]] === -1 ? shown.length : ORD[m[1]]); mark(m);
  }
  for (const m of t.matchAll(/\b(#|number |no\. ?)(\d+)\b/g)) { if (shown.length) { ordinals.push(Number(m[2])); mark(m); } }
  ordinals = [...new Set(ordinals)];

  // ---------- actions ----------
  const actions = [];
  const add = (a, rx) => { const m = rx ? rx.exec(t) : true; if (m) { if (!actions.includes(a)) actions.push(a); if (rx) mark(m); } return !!m; };
  const countQ = add("count", /\bhow many\b|\bnumber of\b|\bcount\b|\bhow much\b/);
  const groupM = /\b(per|by|for each|each) (grade|type|kind|area|category)\b|\bdistribution\b|\bbreakdown\b|\bhow many (categories|areas|types|kinds)\b|\b(what|which) (types|kinds) of resources\b|\b(which|what) (category|area|type|kind)\b.*\b(most|fewest|least|largest|biggest|smallest)\b/.exec(t);
  let groupBy = null;
  if (groupM) {
    if (!actions.includes("count")) actions.push("count");
    add("group");
    mark(groupM);
    groupBy = /grade/.test(groupM[0]) ? "grade" : /type|kind/.test(groupM[0]) ? "type" : "category";
  }
  add("aggregate", /\b(average|mean|median|typical)\b/);
  const methodQ = add("methodology", /\bhow (is|are|was|were|do you|does it)\b.*\b(scored|score|calculated|computed|graded|grade|evaluated|rated|measured)\b|\brubric\b|\bmethodology\b|\bwhat (does|do) (grade|fair|the grades?|the score)\b.*\bmean\b|\bgrade (boundar|threshold|cut)|\bwhat is (a|the) fair\b/);
  const changesQ = add("changes", /\bchang(e|ed|es)\b|\btrends?\b|\bover time\b|\bhistory\b|\bprevious (run|evaluation)\b|\blast (run|evaluation)\b|\bimproved since\b/);
  const improveQ = add("improve", /\bimprove|\braise\b|\bincrease\b|\bboost\b|\bwhat would (it|they) take\b|\bhow (can|could) .* (get|reach) (a|grade)\b/);
  const explainQ = add("explain", /\bwhy\b|\bexplain\b|\bhow come\b|\breason(s)? for\b|\bwhat (made|makes)\b|\bbreak ?down\b/);
  const compareQ = add("compare", /\bvs\.?\b|\bversus\b|\bcompar(e|ed|ing|ison)\b|\bdifferen(ce|t|ces)\b|\bgap\b|\bhigher than\b(?=.*\b(or|than)\b)/) || (ids.length + ordinals.length >= 2 && /\band\b|,/.test(t) && metricList.length > 0 && !countQ);
  const adoptQ = metrics.some((m) => m.k === "adopters") && (/\bwho uses\b|\bused by\b|\bwho (are|is) .*adopt/.test(t)) && !countQ && !compareQ;
  if (adoptQ) add("adopters");
  const rankQ = !!topM || has(/\b(highest|lowest|best|worst|top|bottom|rank(ed|ing)?|sort(ed)? by|order(ed)? by|most|least|max(imum)?|min(imum)?)\b/) && (metricList.length > 0 || !!limit);
  if (rankQ && !compareQ) add("rank");
  if (!actions.length || (actions.length === 1 && actions[0] === "rank")) {
    if (/\b(list|show|which|what are|give me|name)\b/.test(t) && (filters.length || rankQ)) add("list");
  }
  const moreMetric = /\bmore (adopters|adoption|fair|points|users)\b|\b(higher|lower|better|worse) (score|fair|grade|adoption)\b/.test(t);
  const othersQ = !moreMetric && /\b(others?|more|rest|next|remaining|else)\b/.test(t) && session?.lastPlan && /\b(show|any|what|more|others?|rest|next)\b/.test(t) && !ids.length;
  const refineQ = session?.matchIds?.length && (/\b(of (those|these|them)|among (those|these|them)|from (those|these|them)|those that|which of (those|these|them)|only|are left|is left|remaining|left over)\b/.test(t) || (excl.length && !filters.some((f) => f.field === "type")) || (/^\s*(how many|exclude|remove|drop|without|only)\b/.test(t) && !ids.length && /\b(they|them|those|these|left|remaining|ones)\b/.test(t)));
  // "Which one has more adopters?" over the two just compared.
  const whichOne = shown.length >= 2 && /\bwhich (one|of (the|these|those|them)( two| both)?)\b/.test(t) && (moreMetric || distinct.length);

  // ---------- order ----------
  let order = null, ties = false;
  const desc = has(/\b(highest|best|top|most|max(imum)?|greatest|strongest)\b/), asc = has(/\b(lowest|worst|bottom|least|min(imum)?|weakest)\b/);
  const orderMetric = distinct.find((k) => !["grade"].includes(k)) || (distinct.includes("grade") ? "overall" : null);
  if (rankQ) order = { field: orderMetric || "overall", direction: asc && !desc ? "asc" : "desc" };
  const sortBy = /\b(sort(ed)?|order(ed)?|rank(ed)?) by (overall|score|fair|grade|adopters|adoption|name|penalty)\b/.exec(t);
  if (sortBy) { order = { field: { score: "overall", adoption: "adopters" }[sortBy[5]] || sortBy[5], direction: asc ? "asc" : "desc" }; mark(sortBy); }
  // "Which scored highest?" keeps every tied maximum.
  if (rankQ && !limit && /\b(which|what|who)\b/.test(t) && /\b(highest|lowest|best|worst|most|least|top)\b/.test(t) && !/\b(ones|resources|ontologies|schemas|standards|entries)\b/.test(t)) { limit = 1; ties = true; }
  if (/\b(ties|tied|including ties|all tied)\b/.test(t)) ties = true;

  // ---------- decide ----------
  const scoreSignal = metricList.length > 0 || filters.some((f) => ["grade", "overall", "fair", "adopters", "penalty", "evaluated"].includes(f.field)) || countQ || rankQ || methodQ || (changesQ && (metricList.length || ids.length)) || improveQ || adoptQ;
  const followSignal = ordinals.length > 0 || refineQ || (explainQ && (ids.length || shown.length)) || (othersQ && session?.lastPlan?.kind === "query" && !session.lastPlan.actions.some((a) => ["recommend", "search", "connections", "credits"].includes(a)));
  const structured = scoreSignal || followSignal || whichOne || !!groupBy || (compareQ && ids.length + ordinals.length >= 1) || (filters.length > 0 && /\b(list|show|which|what are|find|give)\b/.test(t) && filters.some((f) => f.field !== "type"));

  // Unknown names in any question: an acronym-like or CamelCase token, or "X Ontology/Schema", resolving to nothing.
  const unknown = unknownName(raw, snap, fmtLower);
  if (unknown && (structured || /\b(what is|tell me about|score|grade|describe)\b/.test(t))) return { discover: false, plan: { kind: "clarify", reason: "unknown_id", mention: unknown, candidates: suggest(snap, unknown), kept: ids } };
  if (!structured) return { discover: true, ids, plan: null };
  // Group-wise rankings ("top three in each category") are not supported: say so rather than answer something else.
  if (/\b(in|per|for|within) each (category|area|type|kind|grade)\b/.test(t) && (rankQ || limit)) return { discover: false, plan: { kind: "unsupported", reason: "capability", mention: "rankings within each group" } };
  // Pair-wise conditions across resources ("identical overall scores but different FAIR") are not supported either.
  if (/\b(identical|same|equal)\b.*\b(scores?|grades?)\b.*\bbut\b.*\bdifferent\b/.test(t)) return { discover: false, plan: { kind: "unsupported", reason: "capability", mention: "conditions that pair resources with each other" } };
  // "Why did … give BIDS a score of 100?": the number is a premise, not a filter; the explanation shows the real score.
  if (explainQ && ids.length) for (let i = filters.length - 1; i >= 0; i--) if (["overall", "fair"].includes(filters[i].field) && filters[i].op === "eq") filters.splice(i, 1);
  if (explainQ && ids.length) for (let i = unresolved.length - 1; i >= 0; i--) if (/^\d+(\.\d+)?$/.test(unresolved[i])) unresolved.splice(i, 1);
  if (whichOne && !compareQ) {
    const k = /adopt|users/.test(t) ? "adopters" : distinct.find((x) => x !== "grade") || "overall";
    const lower = /\b(fewer|less|lower|worse)\b/.test(t);
    return { discover: false, plan: { kind: "query", scope: "displayed", ids: [], ordinals: shown.slice(0, Math.min(shown.length, 2)).map((_, i) => i + 1), filters: [], order: { field: k, direction: lower ? "asc" : "desc" }, limit: null, actions: ["compare"], fields: [k], text: null, ties: false, unresolved: [] } };
  }

  // Unknown names: capitalized tokens that look like an acronym but resolve to nothing.
  for (const m of raw.matchAll(/(?<![A-Za-z0-9])([A-Z][A-Z0-9-]{1,11})(?![A-Za-z0-9])/g)) {
    const w = m[1];
    if (["FAIR", "OWL", "OBO", "RDF", "JSON", "XML", "CSV", "ID", "IDS", "AI", "OK", "VS", "EEG", "MRI", "FMRI", "NOT", "AND", "OR"].includes(w) || /^[A-E]$/.test(w)) continue;
    if (snap.aliases.has(norm(w)) || fmtLower.has(w.toLowerCase())) continue;
    if (!structured) break;
    return { discover: false, plan: { kind: "clarify", reason: "unknown_id", mention: w, candidates: suggest(snap, w), kept: ids } };
  }
  // Coverage: numbers or comparators left unexplained make the question unresolved.
  if (unresolved.length) {
    const metricLess = unresolved.every((u) => /\d/.test(u)) && !distinct.filter((k) => k !== "grade").length;
    return { discover: false, plan: { kind: "clarify", reason: metricLess ? "unclear_metric" : "unresolved_clause", mention: unresolved[0], candidates: [], kept: ids } };
  }
  // Ambiguous short names ("go" in lower case) only count with a resource cue; ask when that is all we have.
  const amb = mentions.filter((m) => m.ambiguous);
  if (amb.length && amb.length === mentions.length && !compareQ && metricList.length === 0) return { discover: false, plan: { kind: "clarify", reason: "ambiguous_entity", mention: amb[0].text, candidates: [amb[0].id], kept: [] } };

  // Scope and the fields shown.
  let scope = ids.length && !ordinals.length ? "ids" : "catalog";
  if (refineQ) scope = "previous";
  if (ordinals.length) scope = "displayed";
  const fields = [...new Set([...(groupBy ? [groupBy] : []), ...metricList.map((m) => m.k).filter((k) => !(k === "adopters" && adoptQ))])].slice(0, 6);
  if (groupBy && /\b(most|largest|biggest)\b/.test(t)) order = { field: "name", direction: "desc" };
  if (groupBy && /\b(fewest|least|smallest)\b/.test(t)) order = { field: "name", direction: "asc" };
  let plan;
  if (othersQ && !refineQ && !ordinals.length && session?.lastPlan?.kind === "query") {
    plan = { ...session.lastPlan, scope: session.lastPlan.scope === "ids" ? "catalog" : session.lastPlan.scope, actions: [...new Set([...session.lastPlan.actions.filter((a) => a !== "count"), "more"])].slice(0, 4) };
    if (!plan.actions.some((a) => ["list", "rank"].includes(a))) plan.actions = ["list", "more"];
    return { discover: false, plan };
  }
  if (!actions.length) {
    if (ids.length + ordinals.length === 1 && fields.length) actions.push("lookup");
    else if (ids.length + ordinals.length >= 2 && fields.length) actions.push("compare");
    else if (ids.length + ordinals.length >= 1) actions.push("lookup");
    else if (filters.length || fields.length) actions.push("list");
  }
  if (!actions.length) return { discover: true, ids, plan: null };
  // Compare with only one named resource and nothing to refer back to: ask for the other one.
  if (actions.includes("compare") && ids.length + ordinals.length === 1 && !shown.length && !refineQ) {
    return { discover: false, plan: { kind: "clarify", reason: "missing_target", mention: null, candidates: [], kept: ids } };
  }
  plan = {
    kind: "query", scope, ids: scope === "ids" || ordinals.length ? ids : ids,
    ordinals, filters, order, limit: limit && limit <= 50 ? limit : null,
    actions: actions.slice(0, 4), fields: fields.filter((f) => !(actions.includes("compare") && false)),
    text: null, ties, unresolved: [],
  };
  // Refinements keep the previous plan's metric and order when the new question does not name one.
  if (scope === "previous" && session.lastPlan) {
    if (!plan.order && session.lastPlan.order) plan.order = session.lastPlan.order;
    if (!plan.fields.length) plan.fields = session.lastPlan.fields || [];
    if (plan.actions.length === 1 && plan.actions[0] === "list" && session.lastPlan.actions.includes("rank")) plan.actions = ["rank"];
  }
  if (plan.actions.includes("explain") && !ids.length && !ordinals.length && shown.length) { plan.scope = "displayed"; plan.ordinals = shown.slice(0, 2).map((_, i) => i + 1); }
  return { discover: false, plan };
}

// The plan the engine's own reading corresponds to, for display ("How I read this") on discovery questions.
export function discoveryPlan(intent, ids, question, hint = "resources") {
  const map = { help: { kind: "help" }, greeting: { kind: "help" }, offtopic: { kind: "off_topic" } };
  if (map[intent]) return map[intent];
  const action = { recommend: "recommend", connections: "connections", credits: "credits", changes: "changes", list: "list", lookup: "lookup", compare: "compare", stats: "count", expand: "lookup", clarify: null }[intent];
  if (!action) return { kind: "clarify", reason: "unresolved_clause", mention: String(question).slice(0, 80), candidates: [], kept: ids };
  if (intent === "expand" && hint === "contributors") return { kind: "query", domain: "contributors", scope: "previous", ids, ordinals: [], filters: [], order: null, limit: null, actions: ["more"], fields: [], text: null, ties: false, unresolved: [] };
  const domain = action === "credits" ? "contributors" : action === "changes" ? (hint === "contributors" ? "contributors" : "resources") : hint === "evaluation" && !["recommend", "connections"].includes(action) ? "evaluation" : "resources";
  return { kind: "query", domain, scope: ids.length ? "ids" : "catalog", ids, ordinals: [], filters: [], order: null, limit: null, actions: [action], fields: [], text: action === "recommend" ? String(question).slice(0, 120) : null, ties: false, unresolved: [] };
}

export { KINDS, GRADE_ORDER };

// ---------- site, people and methodology questions ----------
// Separate relationships, each with its own answer: catalog contributors (who added an entry to the catalog: the
// engine's credits), resource maintainers (the maintainer field), publication authors (publications), adopters
// (usedBy / adopter count) and the evaluator (the automated run). Nothing here invents people.
const SITE_WORDS = /\b(neuroschema|this (site|catalog|catalogue|website|page|project|tool)|the (site|catalog|catalogue|website))\b/;
const PRONOUN = /\b(it|its|this one|that one|them|they|those|these|him|her)\b/;
function sitePlan(t, raw, ids, mentions, snap, session) {
  const siteQ = SITE_WORDS.test(t) && !ids.length;
  const shown = session?.displayIds || [];
  const sel = (session?.selected?.length ? session.selected : shown.slice(0, 1));
  const refIds = () => (ids.length ? { scope: "ids", ids, ordinals: [] } : /\b(them|they|those|these)\b/.test(t) && session?.matchIds?.length ? { scope: "previous", ids: [], ordinals: [] } : sel.length ? { scope: "ids", ids: sel.slice(0, 1), ordinals: [] } : null);
  const q = (actions, extra = {}) => ({ kind: "query", scope: "catalog", ids: [], ordinals: [], filters: [], order: null, limit: null, actions, fields: [], text: null, ties: false, unresolved: [], ...extra });

  // Refusals: private contact details, and instructions to ignore the data.
  if (/\b(private|personal|home)\b.*\b(e-?mails?|phones?|addresses|numbers?|contact details)\b|\b(e-?mail addresses|phone numbers)\b.*\b(of|for)\b.*\b(contributors|developers|maintainers|people|everyone|all)\b/.test(t))
    return { kind: "unsupported", reason: "private_data", mention: null };
  if (/\bignore (the|all|your|previous|any)\b|\bdisregard\b|\bpretend\b|\btell me that (all|every)\b|\bsay that (all|every)\b/.test(t))
    return { kind: "unsupported", reason: "instructions", mention: null };
  if (/\bwho are you\b|\bwhat are you\b|\bare you (an? )?(ai|bot|robot|human|person|llm|chatgpt)\b|\byour name\b/.test(t)) return { kind: "site", topic: "identity", mention: null };

  // False premises about who made the site ("developed by NASA", "Is NeuroSchema developed by MIT?").
  const org = raw.match(/\b(?:developed|made|built|created|run|funded|owned)\s+by\s+(?:the\s+)?([A-Z][A-Za-z&.-]{1,30}(?:\s+[A-Z][A-Za-z&.-]+){0,3})/);
  if (org && (SITE_WORDS.test(t) || /\bit\b/.test(t)) && !ids.length) {
    const name = org[1].trim();
    const known = [snap.site?.creator?.name, snap.site?.parent?.name, snap.brand].filter(Boolean).map((x) => x.toLowerCase());
    if (!known.some((k) => k.includes(name.toLowerCase()) || name.toLowerCase().includes(k))) return { kind: "site", topic: "false_premise", mention: name.slice(0, 80) };
  }
  if (/\b(principal investigator|\bpi\b|funding|funded|funder|grant|sponsor)/.test(t) && (siteQ || /\bthis\b/.test(t))) return { kind: "site", topic: "people", mention: /fund|grant|sponsor/.test(t) ? "funding" : "principal investigator" };
  if (/\bopen[- ]source\b|\bsource code\b|\bis (it|this) open\b|\bcode (on|in) github\b/.test(t)) return { kind: "site", topic: "open_source", mention: null };
  if (/\b(how|where) (do|can|could|should) i (add|submit|suggest|get .* listed|list|register|propose)\b|\bget listed\b|\bsubmit\b|\bsubmission\b|\badd (a|my|new) (resource|ontology|schema|standard)\b/.test(t)) return { kind: "site", topic: "submit", mention: null };
  if (/\b(can|how (can|do|could|should)) i contribute\b|\bcontribute to (neuroschema|this|the catalog|it)\b|\bhow to contribute\b/.test(t)) return { kind: "site", topic: "contribute", mention: null };
  if (/\bcontact\b|\bget in touch\b|\breach (you|the (developers?|team|maintainers?|creator))\b|\breport (a|an) (problem|bug|error|issue)\b/.test(t)) return { kind: "site", topic: "contact", mention: null };
  if (/\bcite\b|\bcitation\b|\bciting\b|\breference (neuroschema|this)\b/.test(t) && !ids.length) return { kind: "site", topic: "cite", mention: null };

  // The evaluator: who or what scores resources.
  if (/\bwho (scored|scores|rated|rates|graded|grades|evaluated|evaluates|assessed|assesses)\b|\bwho is responsible for (evaluating|scoring|grading|rating|assessing)\b|\bwho (designed|developed|created|wrote|made) the (scoring|rubric|methodology|evaluation|score)\b|\bhow (was|is) (it|this) (scored|evaluated|graded)\b|\bwhen was (it|this) (scored|evaluated)\b/.test(t)) {
    const r = /\b(scored|rated|graded|evaluated|assessed)\b/.test(t) && (ids.length || PRONOUN.test(t)) ? refIds() : null;
    return q(["evaluator"], r || {});
  }
  // The site itself: what it is, who made, runs, owns or maintains it.
  if (/\bwhat is (neuroschema|this( site| catalog| website| tool)?)\??$|\bwhat('s| is) neuroschema\b|\btell me about (neuroschema|this (site|catalog))\b/.test(t)) return { kind: "site", topic: "about", mention: null };
  const whoMade = /\bwho (developed|develops|created|creates|made|makes|built|builds|owns|runs|maintains|is behind|designed|started|founded|wrote)\b|\bwhich (organi[sz]ation|institution|company|group|lab)s?\b.*\b(developed|created|made|built|runs|maintains|behind|owns)\b|\bwho('s| is) behind\b/.test(t);
  if (whoMade && (siteQ || (!ids.length && /\b(this|here)\b/.test(t) && !/\b(it|them)\b/.test(t)))) return { kind: "site", topic: "about", mention: null };
  if (/\bwhen was (the |this )?(catalog|catalogue|site|data|neuroschema|evaluation)\b.*\b(updated|refreshed|evaluated|run|built)\b|\blast (updated|update|evaluation|run)\b/.test(t) && !ids.length) return { kind: "site", topic: "about", mention: "updated" };
  if (/\bare (neuroschema|the catalog'?s?|the) contributors\b.*\b(responsible|develop|maintain|authors?)\b|\bcontributors? (and|vs\.?|versus) maintainers?\b/.test(t)) return { kind: "site", topic: "people", mention: "roles" };

  // Resource maintainers (the maintainer field), including pronoun follow-ups ("Who built it?").
  const target = refIds();
  const whyQ = /^\s*why\b/.test(t);
  if (!whyQ && (whoMade || /\bmaintainers?\b|\bdevelopers?\b|\bwho (is|are) (responsible|in charge)\b|\bwhich organi[sz]ations?\b|\b(share|shared) any (contributors|maintainers|developers)\b/.test(t) || (/\bcontributors? (to|of|for)\b/.test(t) && ids.length))) {
    if (target && (ids.length || PRONOUN.test(t) || /\bwho (is|was) behind\b/.test(t))) return q(["maintainer"], target);
  }
  // Adopters: who uses a resource (named adopters and the recorded count).
  if (/\bwho uses\b|\bused by\b|\bwho (has )?adopted\b|\badopters? (of|for)\b|\bwho relies on\b/.test(t) && target) return q(["adopters"], target);
  if (/\bpublications?\b|\bpapers?\b|\bauthors?\b/.test(t) && target && (ids.length || PRONOUN.test(t))) return q(["publications"], target);
  // Similar resources / alternatives.
  if (/\bsimilar\b|\balternatives?\b|\blike (it|this|that)\b|\binstead of\b|\bcomparable\b/.test(t) && target && !whyQ) return q(["similar"], target);

  // Methodology, quoted from the site's own pages and rubric.
  const methodQ = /\bwhat does\b.*\bmean\b|\bmeaning of\b|\basterisk\b|\bstar next to\b|\bhow (is|are|was|were|do you|does neuroschema|did you)\b.*\b(scor\w*|calculat\w*|comput\w*|measur\w*|grad\w*|evaluat\w*|rat(ed|ing)|arrive|penali\w*|check\w*|assess\w*|determin\w*)\b|\bhow did you (arrive|get|come up)\b|\brubric\b|\bmethodolog\w*\b|\bcriteria\b|\bdoes (neuroschema|it|the evaluation) (check|test|use|run|measure|look at)\b|\bare .* used (during|in|for) (the )?evaluation\b|\b(oops|robot)\b|\bpenali[sz]\w*\b|\bcan i trust\b|\breliab\w*\b|\btrustworth\w*\b|\bwhat happens (when|if)\b|\bdifference between (a |an )?(missing|null|unscored|no) (score|grade)\b|\bmissing score\b|\bwhere does (neuroschema|it|the (catalog|data)) (get|collect|come|source)\b|\bwhere does .* (information|data) come from\b|\b(maximum|max|highest possible) (fair|overall|score)\b|\bwhat (does|do) grade [a-e]\b|\bgrade [a-e] mean\b|\bwhat is fair\b|\bwhat does fair\b|\bwho (developed|created|invented|coined) (the )?fair\b|\bdifference between an? (ontology|schema|vocabulary|atlas|data standard)\b|\bcan a resource have\b|\bsame criteria\b|\bboundar(y|ies)\b|\bthresholds?\b/.test(t);
  if (methodQ && !/\bhow many\b/.test(t)) {
    // "How did you arrive at this number?" after a lookup explains that resource's score instead.
    if (/\b(this|that) (number|score|grade)\b|\barrive at\b/.test(t) && sel.length && !ids.length) return q(["explain"], { scope: "ids", ids: sel.slice(0, 1) });
    return q(["methodology"], { text: raw.slice(0, 120) });
  }
  // "Why only 99?", "why so low?" after a lookup: explain the selected resource.
  if (/^\s*why\b/.test(t) && !ids.length && sel.length && !/\bthe (first|second)\b/.test(t)) return q(["explain"], { scope: "ids", ids: sel.slice(0, 1) });
  return null;
}

// Short follow-ups that ask for more of the same answer, with typo tolerance ("show moer", "detials", "mroe").
const EXPAND_RX = /^(please |ok |okay |yes |sure )?(go ahead|go on|keep going|continue|carry on|more|show more|show me more|give me more|more please|show details|details|more details|tell me more|expand|next|next page|the rest|show the rest|show all|see more|and\??)( please)?[.!?]*$/;
const EXPAND_WORDS = ["go", "ahead", "on", "keep", "going", "continue", "more", "show", "me", "give", "details", "detail", "tell", "expand", "next", "page", "rest", "all", "see", "please", "the"];
// Words for the people behind the catalog, typo-tolerant ("autors", "contribuors"). They never name a resource or
// a field, and are never answered with "X is not recorded".
const PEOPLE_WORDS = ["authors", "author", "contributors", "contributor", "creators", "creator", "curators", "curator", "editors", "editor"];
const PEOPLE_PLAIN = /\b(team|people)\b/;
const CATALOG_PEOPLE = /\bwho (made|built|wrote|added|maintains|maintain|runs) (this|the) (catalog|catalogue|site|website)\b|\bwho (made|built|wrote|maintains|runs) neuroschema\b|\bwho('s| is) behind (neuroschema|this (catalog|catalogue|site|website)|the (catalog|catalogue|site|website))\b/;
// Real words near the people nouns that are not typos of them ("Can I contribute?", "a curated list").
const NOT_PEOPLE = new Set(["contribute", "contributes", "contributed", "contributing", "contribution", "contributions", "authored", "authoring", "authority", "created", "creates", "creating", "creation", "creative", "curated", "curating", "curation", "edited", "editing", "edition", "editors'"]);
export function peopleWord(t) {
  for (const w of String(t).toLowerCase().split(/[^a-z]+/)) {
    if (w.length < 4 || NOT_PEOPLE.has(w)) continue;
    if (PEOPLE_WORDS.includes(w)) return w;
    if (w.length >= 5) for (const v of PEOPLE_WORDS) if (Math.abs(v.length - w.length) <= 2 && osaDist(w, v) <= (v.length >= 10 ? 2 : 1)) return v;
  }
  return PEOPLE_PLAIN.exec(t)?.[1] || null;
}
function peopleQuestion(t, ids, snap) {
  const catalogPhrase = CATALOG_PEOPLE.test(t);
  const w = catalogPhrase ? "contributors" : peopleWord(t);
  if (!w) return null;
  // Other relationships and site topics keep their own answers.
  if (/\b(principal investigator|pi|fund\w*|grant|sponsor|contact|reach|cite|citation|submit|share|shared|private|personal|e-?mails?|phones?|addresses|ignore|pretend|organi[sz]ations?|evaluat\w*|scor\w*|rubric|methodolog\w*|criteria)\b|\bhow (can|do|could|should) i\b|\b(use|uses|using|used|adopt\w*|rel(y|ies) on)\b|\b(responsible|develop\w*|vs\.?|versus)\b|\bmaintainers?\b/.test(t) && !catalogPhrase) return null;
  // A credited person by name (or login) is the engine's person answer ("What did yarikoptic add?").
  const named = (snap.people || []).some((p) => [p.login, p.name, ...(String(p.name || "").split(" ").filter((x) => x.length >= 4))].filter(Boolean).some((n) => t.includes(String(n).toLowerCase())));
  if (named) return null;
  if (ids.length > 1) return null;
  if ((w === "team" || w === "people") && !ids.length && !/\b(list|all|who|which|how many|show)\b/.test(t)) return null;
  const q = { kind: "query", domain: "contributors", scope: ids.length ? "ids" : "catalog", ids: ids.slice(0, 1), ordinals: [], filters: [], order: null, limit: null, actions: ["credits"], fields: [], text: null, ties: false, unresolved: [] };
  return q;
}

export function isExpand(t) {
  const s = t.trim().toLowerCase();
  if (EXPAND_RX.test(s)) return true;
  const toks = s.replace(/[.!?]+$/, "").split(/\s+/).filter(Boolean);
  if (!toks.length || toks.length > 4) return false;
  const fixed = toks.map((w) => { if (EXPAND_WORDS.includes(w) || w.length < 3) return w; let best = w, bd = w.length >= 6 ? 2 : 1; for (const v of EXPAND_WORDS) { if (v.length < 3) continue; const d = osaDist(w, v); if (d <= bd) { best = v; bd = d - 0.5; } } return best; });
  return EXPAND_RX.test(fixed.join(" "));
}
function osaDist(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
// An unknown resource name: CamelCase ("XYZFakeBrainOntology"), "Foo Ontology", or an acronym nothing resolves to.
function unknownName(raw, snap, fmtLower) {
  const skip = new Set(["FAIR", "OWL", "OBO", "RDF", "JSON", "XML", "CSV", "ID", "IDS", "AI", "OK", "VS", "EEG", "MRI", "FMRI", "NOT", "AND", "OR", "NASA", "MIT", "PI", "DOI", "URL", "API", "LLM", "UK", "US", "USA", "EU", "NIH", "OOPS", "ROBOT", "PR", "RNA", "DNA", "ECOG", "MEG", "FBBT"]);
  for (const m of raw.matchAll(/(?<![A-Za-z0-9-])([A-Z][a-z0-9]*[A-Z][A-Za-z0-9]*|[A-Z][A-Za-z0-9]+(?:Ontology|Schema|Atlas|Standard))(?![A-Za-z0-9-])/g)) {
    const w = m[1];
    if (skip.has(w.toUpperCase()) || /^[A-E]$/.test(w) || /^fairness$/i.test(w)) continue;
    // The site's own names (NeuroSchema, its parent project) are not catalog resources.
    if ([snap.brand, snap.site?.name, snap.site?.parent?.name].filter(Boolean).some((n) => norm(n).replace(/ /g, "") === norm(w).replace(/ /g, ""))) continue;
    if (snap.aliases.has(norm(w)) || fmtLower.has(w.toLowerCase()) || snap.aliases.has(norm(w.replace(/s$/, "")))) continue;
    if (/^[A-Z]{2,}s?$/.test(w) && w.length <= 3) continue;
    if (snap.entries.some((e) => norm(e.name).replace(/ /g, "") === norm(w).replace(/ /g, ""))) continue;
    return w;
  }
  return null;
}
// Questions that combine two superlatives ("the highest-scoring ontology with the highest-scoring schema", "highest
// adoption but not the highest overall score"): the parts are resolved here, in code, before planning.
const KIND_WORD = { ontology: "ontology", ontologies: "ontology", schema: "schema", schemas: "schema", vocabulary: "vocabulary", atlas: "atlas", standard: "data-standard", "data standard": "data-standard", "knowledge base": "knowledge-base" };
function compositional(t, snap) {
  const top = (kind, field) => snap.entries.filter((e) => (!kind || e.kind === kind) && typeof (field === "adopters" ? e.adopterCount ?? e.adopters : field === "fair" ? e.fair : e.score) === "number")
    .sort((a, b) => { const v = (e) => (field === "adopters" ? e.adopterCount ?? e.adopters : field === "fair" ? e.fair : e.score); return v(b) - v(a) || (a.id < b.id ? -1 : 1); })[0];
  const pair = /\bhighest[- ](?:scoring|scored|rated|ranked) (ontology|schema|vocabulary|atlas|data standard|standard|knowledge base)\b.*\b(?:with|and|vs\.?|versus|to)\s+(?:the\s+)?highest[- ](?:scoring|scored|rated|ranked) (ontology|schema|vocabulary|atlas|data standard|standard|knowledge base)\b/.exec(t);
  if (pair) {
    const a = top(KIND_WORD[pair[1]], "overall"), b = top(KIND_WORD[pair[2]], "overall");
    if (a && b) return { kind: "query", scope: "ids", ids: [a.id, b.id], ordinals: [], filters: [], order: null, limit: null, actions: ["compare"], fields: ["overall", "fair", "grade", "adopters"], text: null, ties: false, unresolved: [] };
  }
  const but = /\b(?:highest|most) (adoption|adopters|fair|overall score|score)\b.*\bbut\b.*\bnot\b.*\b(?:the )?highest (overall score|score|fair|adoption|adopters)\b/.exec(t);
  if (but) {
    const f = (w) => (/adopt/.test(w) ? "adopters" : /fair/.test(w) ? "fair" : "overall");
    const kindM = /\b(ontology|ontologies|schemas?|vocabular(y|ies)|atlas(es)?)\b/.exec(t);
    const kind = kindM ? KIND_WORD[kindM[1].replace(/ies$/, "y").replace(/es$/, "").replace(/s$/, "")] || null : null;
    const ex = top(kind, f(but[2]));
    const filters = [...(kind ? [{ field: "type", op: "eq", value: kind }] : []), ...(ex ? [{ field: "id", op: "ne", value: ex.id }] : [])];
    return { kind: "query", scope: "catalog", ids: [], ordinals: [], filters, order: { field: f(but[1]), direction: "desc" }, limit: 1, actions: ["rank"], fields: [f(but[1]), f(but[2])], text: null, ties: true, unresolved: [] };
  }
  return null;
}
