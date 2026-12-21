// The data the in-browser assistant (src/assets/engine.js and src/assets/assistant/) works from, written at build:
//
//   dist/assist.json         every catalog entry with the fields ranking and answers need (including entries not
//                            evaluated yet, with grade and score null), the categories, the ecosystem graph, and a
//                            versioned `snapshot` header: build ID, evaluation run, rubric version, source URLs,
//                            the rubric's components and grade boundaries, and the archived runs.
//   dist/assist-checks.json  per-criterion steps and penalty steps for every evaluated entry (fetched only when a
//                            question asks "why"), stamped with the same build ID.
//
// Both come from the same build as the catalog pages: no scores are kept by hand. `checkIntegrity` runs at build time
// and throws on dangling IDs, a grade that disagrees with the v4.1 boundaries, a FAIR subtotal that is not the sum of
// its components, or mixed runs. Contributor records are kept exactly as in data/catalog.json; bot accounts are left
// out of answers by the engine, using `contributorsExclude`.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadEcosystemData, buildEcosystem } from "./ecosystem.mjs";
import { RUBRIC, RUBRIC_VERSION, GRADES, FAIR_MAX, PENALTY } from "./rubric.mjs";

const KIND_LABEL = { ontology: "Ontology", schema: "Schema", vocabulary: "Vocabulary", atlas: "Atlas", "data-standard": "Data standard", "knowledge-base": "Knowledge base" };
const BOTS = ["github-actions", "dependabot", "renovate"];
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Archived run headers (data/runs/*.json): id, dates, scope, entry count and the rubric each was scored with.
async function runHeaders(dir = path.join(ROOT, "data/runs")) {
  let files = [];
  try { files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort(); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const r = JSON.parse(await readFile(path.join(dir, f), "utf8")).run || {};
      out.push({ id: r.id || f.replace(/\.json$/, ""), startedAt: r.startedAt || null, scope: r.scope || null, entryCount: r.entryCount ?? null, rubricVersion: r.evaluator?.rubricVersion || null });
    } catch {}
  }
  return out;
}

// The site's own published text, split into passages by heading, for methodology and "about" answers quoted
// locally (never model knowledge). Email addresses and phone numbers are removed.
const PAGES = [["evaluation", "/evaluation/"], ["about", "/about/"], ["contact", "/contact/"], ["submit", "/submit/"], ["privacy", "/privacy/"]];
const decode = (t) => t.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
export function pagePassages(html, page, url) {
  let h = String(html);
  const main = h.match(/<main[\s\S]*?<\/main>/i);
  if (main) h = main[0];
  h = h.replace(/<(script|style|nav|footer|header|svg|form|noscript)[\s\S]*?<\/\1>/gi, " ").replace(/<(h[1-3])[^>]*>/gi, "\n@@H@@").replace(/<\/h[1-3]>/gi, "@@/H@@\n")
    .replace(/<(p|li|tr|div|section|dt|dd|br)[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ");
  const text = decode(h).replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "").replace(/\+?\d[\d\s().-]{8,}\d/g, "").replace(/[ \t]+/g, " ");
  const out = [];
  let section = page, buf = [];
  const flush = () => {
    const body = buf.join(" ").replace(/\s+/g, " ").trim();
    if (body.length > 40) for (let i = 0, k = 0; i < body.length; i += 900, k++) out.push({ id: `${page}.${out.length + 1}`, page, section, text: body.slice(i, i + 900), source: url });
    buf = [];
  };
  for (const line of text.split("\n")) {
    const m = line.match(/@@H@@([\s\S]*?)@@\/H@@/);
    if (m) { flush(); section = m[1].replace(/\s+/g, " ").trim() || section; continue; }
    if (line.trim()) buf.push(line.trim());
  }
  flush();
  return out;
}
function passagesFrom(dist, site) {
  const out = [];
  for (const [page, p] of PAGES) {
    const f = path.join(dist, p, "index.html");
    if (existsSync(f)) out.push(...pagePassages(readFileSync(f, "utf8"), page, `${site}${p}`));
  }
  return out;
}
// The rubric's own descriptions (scripts/rubric.mjs), one passage per criterion.
const rubricPassages = (site) => [
  ...RUBRIC.map((c) => ({ id: `rubric.${c.key}`, page: "rubric", section: `${c.symbol} ${c.label} (max ${c.max}${c.fair ? ", FAIR" : ""}${c.ontologyOnly ? ", ontologies only" : ""})`, text: `${c.formula}. ${c.how || ""}`.slice(0, 1400), source: `${site}/evaluation/` })),
  { id: "rubric.penalty", page: "rubric", section: PENALTY.label, text: `${PENALTY.formula} ${PENALTY.how || ""}`.slice(0, 1400), source: `${site}/evaluation/` },
  { id: "rubric.grades", page: "rubric", section: "Grades", text: `Grade boundaries in rubric v${RUBRIC_VERSION}: ${GRADES.map((g) => `${g.grade} ≥ ${g.min}`).join(", ")}. The FAIR subtotal (Findable + Accessible + Interoperable + Reusable) is out of ${FAIR_MAX}; the overall score is out of 100.`, source: `${site}/evaluation/` },
];

const gradeOf = (score) => (score == null ? null : GRADES.find((g) => score >= g.min).grade);

// `graph` (optional): an ecosystem graph already in the shape below, e.g. a test fixture; otherwise it is built from
// data/ecosystem/ like the /ecosystem/ page. `runs` (optional): run headers, e.g. a test fixture.
export async function assistData({ config, categories, catalog, evaluation }, { graph, runs, dist = path.join(ROOT, "dist") } = {}) {
  const ev = evaluation?.entries || {};
  const site = String(config.url || "").replace(/\/+$/, "");
  const catName = Object.fromEntries(categories.map((c) => [c.id, c.name]));
  const domainsOf = (e) => [...new Set([e.category, ...(e.domains || [])])];
  const entries = catalog.map((e, position) => {
    const r = ev[e.id] || null;
    const facts = r || {};
    const components = r?.breakdown ? Object.fromEntries(RUBRIC.map((c) => [c.key, r.breakdown[c.key] ? { score: r.breakdown[c.key].score ?? null, max: r.breakdown[c.key].max ?? c.max } : null])) : null;
    return {
      id: e.id, position, name: e.name, acronym: e.acronym || null, description: e.description || "",
      category: e.category, domains: e.domains || [], kind: e.kind || null,
      formats: e.formats || [], tags: e.tags || [], species: e.species || [], maintainer: e.maintainer || null,
      // Search text with the API's weights: acronym (A) > name (B) > maintainer, tags, species, formats, modules and
      // area names (C) > description (D).
      searchC: [e.maintainer || "", ...(e.tags || []), ...(e.species || []), ...(e.formats || []), ...(e.modules || []).map((m) => m.name || ""),
        ...domainsOf(e).map((d) => catName[d] || "")].join(" "),
      legacy: e.status === "legacy", status: e.status || "active",
      grade: r?.grade ?? null, score: r?.score ?? null, fair: r?.fair ?? null, lastActivity: r?.lastActivity ?? null,
      adopters: r?.adopterCount != null ? r.adopterCount : (e.usedBy || []).length,
      adopterCount: r?.adopterCount ?? null,
      // Named adopters as curated in the catalog (direction: these projects use this resource).
      usedBy: (e.usedBy || []).map((u) => ({ name: u.name, url: u.url || null, note: u.note || null })),
      version: r?.evaluatedVersion?.label ?? null,
      penalty: facts.penalty?.score ?? null, qualityPartial: !!facts.qualityPartial, qualityNotAssessed: facts.qualityNotAssessed ?? null,
      qualityApplies: r ? !!facts.qualityApplies : null, earned: facts.earned ?? null, possible: facts.possible ?? null, gross: facts.gross ?? null,
      components, runId: facts.runId ?? null, evaluatedAt: facts.evaluatedAt ?? null, consistent: facts.consistent ?? null,
      evaluated: !!r,
      license: e.license || null, homepage: e.homepage || null, repository: e.repository || null,
      publications: (e.publications || []).map((p) => ({ title: p.title || null, doi: p.doi || null, year: p.year ?? null })),
      contributors: (e.contributors || []).map((c) => ({ ...c })),
    };
  });
  const reach = Object.fromEntries(categories.map((c) => [c.id, catalog.filter((e) => domainsOf(e).includes(c.id)).length]));
  const count = Object.fromEntries(categories.map((c) => [c.id, catalog.filter((e) => e.category === c.id).length]));

  const ecoData = graph === undefined ? await loadEcosystemData() : null;
  let ecosystem = graph ?? null;
  if (ecoData) {
    const g = buildEcosystem({ catalog, evaluation, ...ecoData });
    ecosystem = {
      source: g.source, relations: g.relations,
      layers: g.layers.map((l) => ({ id: l.id, label: l.label })),
      communities: g.communities.map((c) => ({ id: c.id, label: c.label, crossCutting: !!c.crossCutting })),
      nodes: g.nodes.map((n) => ({ id: n.id, label: n.label, name: n.name, layer: n.layer, communities: n.communities, entry: n.entry, bbqs: n.bbqs, homepage: n.homepage })),
      edges: g.edges.map((e) => ({ s: e.s, t: e.t, scope: e.scope, rels: e.rels })),
    };
  }
  const run = evaluation?.run || null;
  // The data revision: a hash of exactly what answers are computed from, so a page holding an older snapshot can
  // tell it apart (and assist-checks.json from another build is refused).
  const buildId = createHash("sha256").update(JSON.stringify({ catalog, evaluation })).digest("hex").slice(0, 16);
  const snapshot = {
    buildId,
    rubric: evaluation?.rubricVersion || RUBRIC_VERSION,
    run: run ? { id: run.id, startedAt: run.startedAt || null, finishedAt: run.finishedAt || null, scope: run.scope || null } : null,
    evaluatedAt: evaluation?.rescoredAt || evaluation?.generatedAt || null,
    fairMax: FAIR_MAX, overallMax: 100,
    grades: GRADES.map((g) => ({ ...g })),
    components: RUBRIC.map((c) => ({ key: c.key, label: c.label, symbol: c.symbol, max: c.max, fair: !!c.fair, ontologyOnly: !!c.ontologyOnly, formula: c.formula })),
    penalty: { label: PENALTY.label, formula: PENALTY.formula, cap: PENALTY.cap },
    sources: {
      site, rubric: `${site}/evaluation/`, entry: `${site}/o/{id}/#evaluation`, catalog: `${site}/catalog.json`,
      run: run ? `${site}/runs/${run.id}.json` : null, runs: `${site}/runs/`,
    },
    runs: runs ?? await runHeaders(),
  };
  // What the repository has evidence for; the assistant says "unavailable" for anything false here. Run history
  // counts only archived runs scored with the current rubric: scores from older rubrics are not comparable.
  const sameRubric = snapshot.runs.filter((r) => r.rubricVersion === snapshot.rubric).length;
  snapshot.features = { checks: true, penalties: true, namedAdopters: true, adoptionEdges: false, runHistory: sameRubric >= 2, simulate: false };
  // Who runs the site, as the site itself states it (config and the contact page); never contact details.
  snapshot.site = {
    name: config.brand || config.name || null, url: site, repository: config.repository || null,
    creator: config.contact?.name ? { name: config.contact.name, role: config.contact.role || null, github: config.contact.github || null, site: config.contact.site || null } : null,
    parent: config.parent?.name ? { name: config.parent.name, url: config.parent.url || null } : null,
    about: config.about || null,
    pages: { about: `${site}/about/`, contact: `${site}/contact/`, submit: `${site}/submit/`, evaluation: `${site}/evaluation/`, contributors: `${site}/contributors/`, privacy: `${site}/privacy/` },
  };
  snapshot.passages = [...rubricPassages(site), ...(dist ? passagesFrom(dist, site) : [])];
  const out = {
    version: 2,
    brand: config.brand || config.name || "the catalog",
    evaluation: { generatedAt: evaluation?.generatedAt || null, rescoredAt: evaluation?.rescoredAt || null, run: run?.id || null },
    snapshot,
    contributorsExclude: [...new Set([...BOTS, ...(config.contributorsExclude || [])].map((x) => String(x).toLowerCase()))],
    kindLabels: KIND_LABEL,
    categories: categories.map((c) => ({ id: c.id, name: c.name, blurb: c.blurb || null, count: count[c.id], reach: reach[c.id] })),
    entries,
    ecosystem,
  };
  checkIntegrity(out, evaluation);
  return out;
}

// Per-criterion and penalty steps, as recorded by the evaluator, for explanations ("Why did BIDS get C?").
export function assistChecks({ evaluation }, assist) {
  const ev = evaluation?.entries || {};
  const entries = {};
  for (const e of assist.entries) {
    const r = ev[e.id];
    if (!r?.breakdown) continue;
    entries[e.id] = {
      components: Object.fromEntries(Object.entries(r.breakdown).map(([k, c]) => [k, { score: c.score ?? null, max: c.max ?? null, steps: (c.steps || []).map((s) => ({ label: s.label, pts: s.pts ?? null, max: s.max ?? null, detail: s.detail || "" })) }])),
      penalty: r.penalty ? { score: r.penalty.score ?? 0, reason: r.penalty.reason || "", steps: (r.penalty.steps || []).map((s) => ({ label: s.label, pts: s.pts ?? 0, detail: s.detail || "" })) } : null,
    };
  }
  return { buildId: assist.snapshot.buildId, run: assist.snapshot.run?.id || null, rubric: assist.snapshot.rubric, entries };
}

// Build-time referential integrity. Throws with every problem found.
export function checkIntegrity(assist, evaluation) {
  const problems = [];
  const ids = new Set();
  for (const e of assist.entries) {
    if (ids.has(e.id)) problems.push(`duplicate entry id ${e.id}`);
    ids.add(e.id);
  }
  const cats = new Set(assist.categories.map((c) => c.id));
  for (const e of assist.entries) {
    if (e.category && !cats.has(e.category)) problems.push(`${e.id}: unknown category ${e.category}`);
    if (e.score != null) {
      if (gradeOf(e.score) !== e.grade) problems.push(`${e.id}: grade ${e.grade} disagrees with score ${e.score} under rubric ${assist.snapshot.rubric}`);
      if (e.score < 0 || e.score > 100) problems.push(`${e.id}: score ${e.score} out of range`);
    } else if (e.grade != null) problems.push(`${e.id}: grade without a score`);
    if (e.fair != null && (e.fair < 0 || e.fair > assist.snapshot.fairMax)) problems.push(`${e.id}: FAIR ${e.fair} out of range`);
    if (e.components && e.fair != null) {
      const sum = assist.snapshot.components.filter((c) => c.fair).reduce((s, c) => s + (e.components[c.key]?.score || 0), 0);
      if (sum !== e.fair) problems.push(`${e.id}: FAIR ${e.fair} is not the sum of its components (${sum})`);
    }
  }
  for (const id of Object.keys(evaluation?.entries || {})) if (!ids.has(id)) problems.push(`evaluation entry ${id} is not in the catalog`);
  for (const n of assist.ecosystem?.nodes || []) if (n.entry && !ids.has(n.entry)) problems.push(`ecosystem node ${n.id} points at missing entry ${n.entry}`);
  // Mixed revisions: the snapshot's rubric must be the one the scores were (re)computed with.
  if (evaluation?.rubricVersion && evaluation.rubricVersion !== assist.snapshot.rubric) problems.push(`rubric ${evaluation.rubricVersion} vs snapshot ${assist.snapshot.rubric}`);
  if (problems.length) throw new Error(`assist data integrity check failed:\n  ${problems.join("\n  ")}`);
  return true;
}
