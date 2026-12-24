// The versioned snapshot the assistant answers from (dist/assist.json, written by scripts/assist-data.mjs), plus the
// alias index and the fact builder. Every number shown in an answer is a fact made here, carrying its subject,
// predicate, value, unit, run and source; differences are computed in code with a derivation listing their inputs.

export function createSnapshot(data) {
  const s = data.snapshot || {};
  const entries = (data.entries || []).map((e) => ({ ...e }));
  const byId = new Map(entries.map((e) => [e.id, e]));
  const snap = {
    buildId: s.buildId || "unversioned",
    rubric: s.rubric || null,
    run: s.run || null,
    evaluatedAt: s.evaluatedAt || null,
    fairMax: s.fairMax ?? 48,
    overallMax: s.overallMax ?? 100,
    grades: s.grades || [{ grade: "A", min: 85 }, { grade: "B", min: 70 }, { grade: "C", min: 55 }, { grade: "D", min: 40 }, { grade: "E", min: 0 }],
    components: s.components || [],
    penalty: s.penalty || null,
    sources: s.sources || {},
    runs: s.runs || [],
    features: s.features || { checks: false, penalties: false, namedAdopters: false, adoptionEdges: false, runHistory: false, simulate: false },
    brand: data.brand || "the catalog",
    site: s.site || null, passages: s.passages || [],
    kindLabels: data.kindLabels || {},
    categories: data.categories || [],
    entries, byId,
  };
  snap.people = peopleOf(data);
  snap.aliases = aliasIndex(snap);
  snap.formats = [...new Set(entries.flatMap((e) => e.formats || []))];
  snap.entryUrl = (id) => (snap.sources.entry ? snap.sources.entry.replace("{id}", encodeURIComponent(id)) : `/o/${encodeURIComponent(id)}/#evaluation`);
  snap.label = (id) => { const e = byId.get(id); return e ? e.acronym || e.name : id; };
  return snap;
}

// ---------- contributors ----------
// People credited for adding or updating entries (entries[].contributors), bots and excluded accounts left out,
// most contributions first. Public catalog credits only: login, display name and counts; never contact details.
export function peopleOf(data) {
  const exclude = new Set((data.contributorsExclude || []).map((x) => String(x).toLowerCase()));
  const map = new Map();
  for (const e of data.entries || []) {
    for (const c of e.contributors || []) {
      const gh = String(c.github || "").toLowerCase();
      if ((gh && (gh.endsWith("[bot]") || exclude.has(gh))) || (!gh && exclude.has(String(c.name || "").toLowerCase()))) continue;
      const key = gh || String(c.name || "").toLowerCase();
      if (!key) continue;
      const p = map.get(key) || { login: c.github || null, name: c.name || c.github, added: [], updated: [], first: null, last: null };
      (c.role === "updated" ? p.updated : p.added).push(e.id);
      if (c.date) { if (!p.first || c.date < p.first) p.first = c.date; if (!p.last || c.date > p.last) p.last = c.date; }
      map.set(key, p);
    }
  }
  return [...map.values()].map((p) => ({ ...p, added: [...new Set(p.added)], updated: [...new Set(p.updated)] }))
    .sort((a, b) => (b.added.length + b.updated.length) - (a.added.length + a.updated.length) || String(a.login || a.name).localeCompare(String(b.login || b.name)));
}
export const personKey = (p) => String(p?.login || p?.github || p?.name || "").toLowerCase();

// ---------- aliases ----------
// Lowercased surface forms → ids. Built from ids, acronyms and names; "HPO" and "hp" both resolve to hp.
const norm = (t) => String(t || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9+]+/g, " ").trim();
export { norm };
// Words too common to stand for a resource on their own, even when they equal an id or acronym (GO is decided in context).
export const AMBIGUOUS = new Set(["go", "top", "cl", "pr", "so", "ro", "hp", "ma", "mi", "it", "as", "is", "on", "or", "and", "a", "i", "us", "uo"]);
function aliasIndex(snap) {
  const m = new Map();
  const add = (k, id) => { k = norm(k); if (!k) return; if (!m.has(k)) m.set(k, new Set()); m.get(k).add(id); };
  for (const e of snap.entries) {
    add(e.id, e.id);
    if (e.acronym) { add(e.acronym, e.id); add(e.acronym.replace(/[-_ ]/g, ""), e.id); }
    if (e.name) add(e.name, e.id);
    // "Human Phenotype Ontology" → "hpo" when the acronym differs (hp vs HPO).
    if (e.name) { const ini = e.name.split(/\s+/).filter((w) => /^[A-Z]/.test(w)).map((w) => w[0]).join("").toLowerCase(); if (ini.length >= 2 && ini.length <= 6) add(ini, e.id); }
  }
  return m;
}
// Mentions in a question: longest alias match first, each word used once. Returns [{ id, text, ambiguous, start }].
export function findMentions(snap, question) {
  const words = norm(question).split(" ").filter(Boolean);
  const raw = String(question || "");
  const out = [], used = new Set();
  for (let len = Math.min(6, words.length); len >= 1; len--) {
    for (let i = 0; i + len <= words.length; i++) {
      if ([...Array(len).keys()].some((k) => used.has(i + k))) continue;
      const text = words.slice(i, i + len).join(" ");
      const ids = snap.aliases.get(text);
      if (!ids || ids.size !== 1) continue;
      const id = [...ids][0];
      let ambiguous = false;
      if (len === 1 && AMBIGUOUS.has(text)) {
        // Short words count when written in capitals ("GO", "CL") or right after a resource-ish cue.
        const caps = new RegExp(`(^|[^A-Za-z])${text.toUpperCase()}([^A-Za-z]|$)`).test(raw);
        const cue = /\b(ontology|ontologies|vs|versus|compare|and|score|grade|fair|of|for|about|is|uses?)\b/i.test(raw);
        if (!caps) { if (!cue || text.length < 2 || ["a", "i", "is", "on", "or", "and", "as", "it", "us"].includes(text)) continue; ambiguous = true; }
      }
      for (let k = 0; k < len; k++) used.add(i + k);
      out.push({ id, text, ambiguous, start: i, len });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
// Close spellings for an unknown mention (for "Did you mean …?").
export function suggest(snap, mention, n = 3) {
  const t = norm(mention);
  if (!t) return [];
  const scored = [];
  for (const [k, ids] of snap.aliases) {
    const d = osa(t, k);
    const tol = t.length <= 3 ? 0 : t.length <= 6 ? 1 : 2;
    if (d <= tol || (t.length >= 3 && k.startsWith(t))) for (const id of ids) scored.push({ id, d });
  }
  const best = new Map();
  for (const x of scored.sort((a, b) => a.d - b.d)) if (!best.has(x.id)) best.set(x.id, x.d);
  return [...best.keys()].slice(0, n);
}
export function osa(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

// ---------- values ----------
export function valueOf(e, field) {
  switch (field) {
    case "overall": return e.score ?? null;
    case "fair": return e.fair ?? null;
    case "grade": return e.grade ?? null;
    case "adopters": return e.adopterCount ?? (e.evaluated ? e.adopters : null);
    case "penalty": return e.penalty ?? null;
    case "type": return e.kind;
    case "category": return e.category;
    case "license": return e.license;
    case "formats": return e.formats || [];
    case "lastActivity": return e.lastActivity;
    case "version": return e.version;
    case "name": return (e.acronym || e.name || e.id).toLowerCase();
    default: return e.components?.[field]?.score ?? null;
  }
}
const UNITS = { overall: "points (of 100)", fair: "points (of 48)", adopters: "projects", penalty: "points", grade: "grade" };
export const PREDICATE_LABEL = { overall: "Overall score", fair: "FAIR subtotal", grade: "Grade", adopters: "Recorded adopters", penalty: "Penalty", lastActivity: "Last activity", version: "Evaluated version", type: "Type", category: "Area", license: "License", formats: "Formats" };

// A fact. id is stable within a snapshot: `<subject>.<predicate>`.
export function fact(snap, e, predicate) {
  const comp = snap.components.find((c) => c.key === predicate);
  let value = valueOf(e, predicate), unit = UNITS[predicate] || null, max = null;
  if (comp) { const c = e.components?.[predicate]; value = c ? c.score : null; max = c ? c.max : comp.max; unit = `points (of ${max})`; }
  if (predicate === "overall") max = snap.overallMax;
  if (predicate === "fair") max = snap.fairMax;
  const scoreish = ["overall", "fair", "grade", "penalty", "adopters"].includes(predicate) || !!comp;
  return {
    id: `${e.id}.${predicate}`, subject: e.id, predicate, value, unit, max,
    // Partial quality assessment marks the overall score (and grade) with an asterisk.
    partial: (predicate === "overall" || predicate === "grade") && !!e.qualityPartial,
    applies: predicate === "quality" ? e.qualityApplies !== false : true,
    run: scoreish ? (e.runId || snap.run?.id || null) : null,
    source: scoreish ? snap.entryUrl(e.id) : `/o/${encodeURIComponent(e.id)}/`,
  };
}
export function diffFact(a, b) {
  if (typeof a.value !== "number" || typeof b.value !== "number") return null;
  return {
    id: `diff.${a.id}~${b.id}`, subject: `${a.subject}~${b.subject}`, predicate: `${a.predicate}.difference`,
    value: Math.abs(a.value - b.value), unit: a.unit, higher: a.value === b.value ? null : a.value > b.value ? a.subject : b.subject,
    run: a.run === b.run ? a.run : null, source: null, derivation: { op: "abs_difference", inputs: [a.id, b.id] },
  };
}
// The text of a fact value, with null kept distinct from zero and "not applicable" kept distinct from both.
export function showValue(f) {
  if (f.applies === false) return "not applicable";
  if (f.value == null) return f.predicate === "overall" || f.predicate === "grade" || f.predicate === "fair" ? "unscored" : "not recorded";
  if (Array.isArray(f.value)) return f.value.join(", ") || "none listed";
  if (f.predicate === "grade") return `${f.value}${f.partial ? "*" : ""}`;
  if (f.predicate === "lastActivity") return new Date(f.value).toISOString().slice(0, 10);
  if (f.max != null) return `${f.value}/${f.max}${f.partial ? "*" : ""}`;
  return String(f.value);
}
