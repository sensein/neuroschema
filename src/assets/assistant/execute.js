// Executes a validated plan against the snapshot. Only the predefined handlers below run; a plan cannot name code,
// paths or URLs. The order is fixed and documented:
//
//   1. scope       catalog | visible | previous (all matches of the last turn) | displayed (rows shown last) | ids
//   2. selection   explicit ids and ordinals ("the first two" = displayed order). Unknown ids → clarify, keeping the
//                  valid ones. An empty explicit selection never means "all".
//   3. filters     validated per field (type, range, conflicts); an invalid filter → clarify, never a wider query.
//                  Null never matches a numeric filter (unscored entries are reported as exclusions).
//   4. text        optional lexical restriction (the engine's BM25F search) for "anatomy ontologies with grade A".
//   5. analytics   count / aggregate / group over the complete matched set, before any display limit.
//   6. order       by the requested field, ties broken by stable id order (grade: A first).
//   7. limit       the requested limit; with `ties` (or "which scored highest?", limit 1) every row tied with the
//                  last kept value is kept.
//   8. display     at most DISPLAY rows; "show others" pages through the rest, excluding shown ids.
const V = new URL(import.meta.url).search;
const { FIELDS, GRADE_ORDER, COMPONENTS, LIMITS } = await import(`./plan.js${V}`);
const { fact, diffFact, valueOf, suggest, norm } = await import(`./snapshot.js${V}`);

export const DISPLAY = 10;
const SCORE_FIELDS = new Set(["overall", "fair", "grade", "adopters", "penalty", ...COMPONENTS]);
const DISCOVERY = new Set(["recommend", "search", "connections", "credits"]);

const clarify = (reason, mention = null, candidates = [], kept = []) => ({ status: "clarify", clarify: { reason, mention, candidates, kept }, facts: [], blocks: [{ id: "b1", type: "clarify", evidence: [], reason, mention, candidates, kept }] });

// ---------- step 3: semantic filter validation ----------
export function checkFilters(filters, snap) {
  const seen = {};
  for (const f of filters) {
    const def = FIELDS[f.field];
    if (!def || !def.ops.includes(f.op)) return clarify("unsupported_filter", `${f.field} ${f.op}`);
    const vals = f.op === "between" || f.op === "in" || f.op === "nin" ? f.value : [f.value];
    if (!Array.isArray(vals) || !vals.length) return clarify("unsupported_filter", `${f.field} ${f.op}`);
    if (f.op === "between" && (vals.length !== 2 || typeof vals[0] !== "number" || typeof vals[1] !== "number" || vals[0] > vals[1])) return clarify("impossible_range", `${f.field} between ${vals.join(" and ")}`);
    for (const v of vals) {
      if (def.type === "number") {
        if (typeof v !== "number" || !Number.isFinite(v)) return clarify("unsupported_filter", `${f.field} ${String(v)}`);
        if (v < def.min || v > def.max) return clarify("impossible_range", `${f.field} ${f.op} ${v} (possible range ${def.min}–${def.max})`);
      } else if (def.type === "enum") {
        if (!def.values.includes(v)) return clarify("unsupported_filter", `${f.field} ${String(v)}`);
      } else if (def.type === "category") {
        if (!snap.categories.some((c) => c.id === v)) return clarify("unsupported_filter", `area ${String(v)}`);
      } else if (def.type === "format") {
        if (!snap.formats.some((x) => x.toLowerCase() === String(v).toLowerCase())) return clarify("unsupported_filter", `format ${String(v)}`);
      } else if (def.type === "id") {
        if (!snap.byId.has(v)) return clarify("unknown_id", String(v), suggest(snap, String(v)));
      } else if (def.type === "boolean") {
        if (typeof v !== "boolean") return clarify("unsupported_filter", `${f.field} ${String(v)}`);
      } else if (typeof v !== "string" || !v.trim()) return clarify("unsupported_filter", `${f.field}`);
    }
    // Strict bounds that leave nothing possible (FAIR above 48, overall below 0).
    if (def.type === "number" && ((f.op === "gt" && f.value >= def.max) || (f.op === "lt" && f.value <= def.min))) return clarify("impossible_range", `${f.field} ${f.op === "gt" ? "above" : "below"} ${f.value}`);
    (seen[f.field] ||= []).push(f);
  }
  // Conflicts: two different equalities on one field, or bounds that cannot both hold.
  for (const [field, fs] of Object.entries(seen)) {
    const eqs = [...new Set(fs.filter((f) => f.op === "eq").map((f) => String(f.value)))];
    if (eqs.length > 1 && !["format", "species"].includes(field)) return clarify("conflict", `${field} ${eqs.join(" and ")}`);
    if (FIELDS[field].type === "number") {
      let lo = -Infinity, hi = Infinity;
      for (const f of fs) {
        if (f.op === "gt") lo = Math.max(lo, f.value + 1e-9); if (f.op === "gte") lo = Math.max(lo, f.value);
        if (f.op === "lt") hi = Math.min(hi, f.value - 1e-9); if (f.op === "lte") hi = Math.min(hi, f.value);
        if (f.op === "eq") { lo = Math.max(lo, f.value); hi = Math.min(hi, f.value); }
        if (f.op === "between") { lo = Math.max(lo, f.value[0]); hi = Math.min(hi, f.value[1]); }
      }
      if (lo > hi) return clarify("conflict", fs.map((f) => `${field} ${f.op} ${Array.isArray(f.value) ? f.value.join("–") : f.value}`).join(", "));
    }
  }
  return null;
}

const gradeRank = (g) => (g == null ? null : GRADE_ORDER.length - GRADE_ORDER.indexOf(g)); // A=5 … E=1
function matches(e, f) {
  const def = FIELDS[f.field];
  let v;
  if (f.field === "id") v = e.id;
  else if (f.field === "type") v = e.kind;
  else if (f.field === "category") v = e.category;
  else if (f.field === "format") { const fm = (e.formats || []).map((x) => x.toLowerCase()); const want = (Array.isArray(f.value) ? f.value : [f.value]).map((x) => String(x).toLowerCase()); const hit = want.some((w) => fm.includes(w)); return f.op === "ne" || f.op === "nin" ? !hit : hit; }
  else if (f.field === "license") { const hit = norm(e.license || "").includes(norm(f.value)); return f.op === "ne" ? !hit : hit; }
  else if (f.field === "species") { const hit = speciesFit(e, f.value) > 0; return f.op === "ne" ? speciesFit(e, f.value) !== 2 : hit; }
  else if (f.field === "status") v = e.legacy ? "legacy" : "active";
  else if (f.field === "evaluated") v = !!e.evaluated;
  else v = valueOf(e, f.field);
  if (f.field === "grade" && ["gt", "gte", "lt", "lte"].includes(f.op)) {
    const a = gradeRank(v), b = gradeRank(f.value);
    if (a == null) return false;
    return f.op === "gt" ? a > b : f.op === "gte" ? a >= b : f.op === "lt" ? a < b : a <= b;
  }
  if (f.op === "eq") return v === f.value;
  if (f.op === "ne") return v !== f.value;
  if (f.op === "in") return f.value.includes(v);
  if (f.op === "nin") return !f.value.includes(v);
  if (v == null || def.type !== "number") return false;
  if (f.op === "gt") return v > f.value;
  if (f.op === "gte") return v >= f.value;
  if (f.op === "lt") return v < f.value;
  if (f.op === "lte") return v <= f.value;
  if (f.op === "between") return v >= f.value[0] && v <= f.value[1];
  return false;
}

// How well an entry covers a species: 2 = named, 1 = covered by a broad scope (multi-species, mammals, primates),
// 0 = not covered. "Mouse" brain anatomy fits MBA (2) and UBERON (1), never the fruit-fly FBbt.
const MAMMALS = new Set(["mouse", "rat", "human", "macaque", "marmoset", "primate"]);
const PRIMATES = new Set(["human", "macaque", "marmoset"]);
export function speciesFit(e, value) {
  const v = norm(value), list = (e.species || []).map(norm);
  if (list.some((s) => s === v || s.includes(v))) return 2;
  if (list.includes("multi species") || (list.includes("mammals") && MAMMALS.has(v)) || (list.includes("primate") && PRIMATES.has(v))) return 1;
  return 0;
}
function sortRows(rows, order) {
  const cmpId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (!order) return rows.slice().sort(cmpId);
  const key = (e) => (order.field === "grade" ? gradeRank(e.grade) : valueOf(e, order.field));
  const dir = order.direction === "asc" ? 1 : -1;
  return rows.slice().sort((a, b) => {
    const x = key(a), y = key(b);
    if (x == null && y == null) return cmpId(a, b);
    if (x == null) return 1; // unscored last in either direction
    if (y == null) return -1;
    if (x < y) return -dir; if (x > y) return dir;
    return cmpId(a, b);
  });
}

// ---------- the executor ----------
// ctx: { snap, session, checks (optional per-criterion data), search(text, ids) → ids (optional) }
export function execute(plan, ctx) {
  const { snap, session } = ctx;
  if (plan.kind === "help") return { status: "help", facts: [], blocks: [{ id: "b1", type: "help", evidence: [] }] };
  if (plan.kind === "site") return { status: "answer", facts: [], blocks: [{ id: "b1", type: "site", evidence: [], topic: plan.topic, mention: plan.mention || null }], writer: false };
  if (plan.kind === "off_topic") return { status: "off_topic", facts: [], blocks: [{ id: "b1", type: "off_topic", evidence: [] }] };
  if (plan.kind === "unsupported") return { status: "unsupported", facts: [], blocks: [{ id: "b1", type: "unsupported", evidence: [], reason: plan.reason, mention: plan.mention || null }] };
  if (plan.kind === "clarify") {
    const known = (plan.candidates || []).filter((id) => snap.byId.has(id));
    return clarify(plan.reason, plan.mention, known, (plan.kept || []).filter((id) => snap.byId.has(id)));
  }
  if (plan.unresolved?.length) return clarify("unresolved_clause", plan.unresolved.join(", "));

  // 1–2. scope and selection
  let ids = [...new Set(plan.ids)];
  const unknown = ids.filter((id) => !snap.byId.has(id));
  const valid = ids.filter((id) => snap.byId.has(id));
  if (unknown.length) return clarify("unknown_id", unknown[0], suggest(snap, unknown[0]), valid);
  let base;
  const scope = ids.length && plan.scope === "catalog" ? "ids" : plan.scope;
  if (scope === "catalog") base = snap.entries;
  else if (scope === "visible") base = (ctx.visibleIds || []).map((id) => snap.byId.get(id)).filter(Boolean);
  else if (scope === "previous") base = session.matchIds.map((id) => snap.byId.get(id)).filter(Boolean);
  else if (scope === "displayed") base = session.displayIds.map((id) => snap.byId.get(id)).filter(Boolean);
  else base = valid.map((id) => snap.byId.get(id));
  if (plan.ordinals?.length) {
    const shown = session.displayIds;
    const bad = plan.ordinals.find((n) => n > shown.length);
    if (bad) return clarify(shown.length ? "ordinal_out_of_range" : "empty_selection", String(bad), [], valid);
    const picked = plan.ordinals.map((n) => shown[n - 1]);
    base = [...new Set([...picked, ...valid])].map((id) => snap.byId.get(id));
    ids = base.map((e) => e.id);
  }
  if (scope !== "catalog" && !base.length) return clarify("empty_selection", scope === "ids" ? null : scope, [], valid);

  // Discovery actions are answered by the engine (BM25F ranking, connections, credits) with this selection.
  const act = plan.actions;
  // A discovery combined with a structured action ("compare the best options for cell types") stays here: the
  // search restricts the rows (step 4) and the structured action runs on them.
  const structured = act.some((a) => ["compare", "rank", "count", "list", "aggregate", "group", "explain", "adopters", "lookup"].includes(a));
  if ((act.some((a) => DISCOVERY.has(a)) && !(structured && (plan.text || act.includes("search")))) || (act.includes("changes") && !act.some((a) => a === "explain") && !plan.fields.some((f) => SCORE_FIELDS.has(f)) && !ids.length)) {
    return { status: "delegate", delegate: { action: act.find((a) => DISCOVERY.has(a)) || "changes", ids, text: plan.text || null, filters: plan.filters, exclude: act.includes("more") ? session.shownIds : [] }, facts: [], blocks: [] };
  }

  // 3. filters
  const bad = checkFilters(plan.filters, snap);
  if (bad) { bad.clarify.kept = valid; bad.blocks[0].kept = valid; return bad; }
  let rows = base.filter((e) => plan.filters.every((f) => matches(e, f)));
  // 4. text restriction
  if (plan.text && ctx.search) { const hit = new Set(ctx.search(plan.text, rows.map((e) => e.id))); rows = rows.filter((e) => hit.has(e.id)); }
  if (act.includes("more")) rows = rows.filter((e) => !session.shownIds.includes(e.id));

  const usesScore = plan.filters.some((f) => SCORE_FIELDS.has(f.field)) || (plan.order && SCORE_FIELDS.has(plan.order.field));
  const exclusions = usesScore ? base.filter((e) => e.score == null).map((e) => e.id) : [];
  const metric = plan.order?.field || plan.fields.find((f) => SCORE_FIELDS.has(f)) || session.metric || null;
  const out = { status: "answer", facts: [], blocks: [], matchIds: rows.map((e) => e.id), metric, selected: ids, more: act.includes("more") };
  const add = (f) => { if (!out.facts.some((x) => x.id === f.id)) out.facts.push(f); return f; };
  const F = (e, p) => add(fact(snap, e, p));
  F.add = add;
  let n = 0;
  const block = (type, evidence, extra = {}) => { const b = { id: `b${++n}`, type, evidence, ...extra }; out.blocks.push(b); return b; };

  // Run history, criterion checks and adoption edges are feature-gated by the snapshot.
  if (act.includes("changes")) {
    block("unavailable", [], { code: "run_history", runs: snap.runs.length, rubrics: [...new Set(snap.runs.map((r) => r.rubricVersion).filter(Boolean))], current: snap.rubric });
    out.status = "answer"; out.writer = false;
    if (!act.some((a) => a !== "changes")) return out;
  }
  if (act.includes("methodology")) {
    const passages = findPassages(snap, plan.text || "", 2);
    block("methodology", [], { topic: plan.fields.find((f) => SCORE_FIELDS.has(f)) || metric || "overall", question: plan.text || "", passages });
    if (act.length === 1) { out.writer = false; out.displayIds = []; return out; }
  }
  // Relationships that are not scores: maintainers, publications, the evaluator, similar resources.
  const rel = ["maintainer", "publications", "evaluator", "similar"].find((a) => act.includes(a));
  if (rel) {
    const targets = (scope === "catalog" && !ids.length ? [] : base.filter((e) => plan.filters.every((f) => matches(e, f)))).slice(0, 12);
    if (rel === "evaluator") {
      for (const e of targets.slice(0, 3)) { const f = F(e, "overall"); block("evaluator", [f.id], { subject: e.id }); }
      if (!targets.length) block("evaluator", [], { subject: null });
      out.displayIds = targets.slice(0, 3).map((e) => e.id); out.writer = false; return out;
    }
    if (!targets.length) return clarify("missing_target", null, [], valid);
    if (rel === "similar") {
      const e = targets[0], picks = similarTo(snap, e, 4);
      for (const x of picks) F(x, "overall");
      block("similar", picks.map((x) => `${x.id}.overall`), { subject: e.id, ids: picks.map((x) => x.id) });
      out.displayIds = picks.map((x) => x.id); out.matchIds = out.displayIds; out.selected = [e.id]; out.writer = false; return out;
    }
    for (const e of targets) {
      const f = { id: `${e.id}.${rel}`, subject: e.id, predicate: rel, value: rel === "maintainer" ? e.maintainer || null : (e.publications || []), unit: null, run: null, source: `/o/${encodeURIComponent(e.id)}/` };
      F.add(f);
      block(rel, [f.id], { subject: e.id });
    }
    if (rel === "maintainer") block("caveat", [], { code: "roles" });
    out.displayIds = targets.map((e) => e.id); out.selected = targets.slice(0, 1).map((e) => e.id); out.writer = false;
    return out;
  }

  // 5. analytics over the complete set
  if (act.includes("count")) {
    const groupBy = act.includes("group") ? plan.fields.find((f) => ["grade", "type", "category"].includes(f)) || "grade" : null;
    const cf = { id: `count.${out.blocks.length + 1}`, subject: "selection", predicate: "count", value: rows.length, unit: "entries", run: usesScore ? snap.run?.id || null : null, source: usesScore ? snap.sources.rubric || null : snap.sources.catalog || null, derivation: { op: "count", inputs: rows.map((e) => e.id), denominator: base.length, scope } };
    out.facts.push(cf);
    block("count", [cf.id], { denominator: base.length, exclusions, filters: plan.filters, scope });
    if (groupBy) {
      const groups = {};
      for (const e of rows) { const k = groupBy === "grade" ? e.grade || "unscored" : groupBy === "type" ? e.kind : e.category; groups[k] = (groups[k] || 0) + 1; }
      let keys = groupBy === "grade" ? [...GRADE_ORDER, "unscored"].filter((k) => groups[k] != null) : Object.keys(groups).sort();
      if (plan.order) keys = keys.slice().sort((x, y) => (plan.order.direction === "asc" ? groups[x] - groups[y] : groups[y] - groups[x]) || (x < y ? -1 : 1));
      const gf = { id: `group.${groupBy}`, subject: "selection", predicate: `count_by_${groupBy}`, value: keys.map((k) => [k, groups[k]]), unit: "entries", run: snap.run?.id || null, source: snap.sources.rubric || null, derivation: { op: "group_count", inputs: rows.map((e) => e.id) } };
      out.facts.push(gf);
      block("groups", [gf.id], { by: groupBy, ordered: plan.order?.direction || null });
    }
    out.displayIds = []; out.writer = false;
    if (!act.some((a) => ["list", "rank", "compare", "aggregate"].includes(a))) return out;
  }
  if (act.includes("aggregate")) {
    for (const field of (plan.fields.filter((f) => FIELDS[f]?.type === "number").length ? plan.fields.filter((f) => FIELDS[f]?.type === "number") : [metric || "overall"])) {
      const vals = rows.map((e) => valueOf(e, field)).filter((v) => typeof v === "number");
      if (!vals.length) continue;
      const mean = Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 10) / 10;
      const af = { id: `agg.${field}`, subject: "selection", predicate: `${field}.summary`, value: { mean, min: Math.min(...vals), max: Math.max(...vals), n: vals.length }, unit: FIELDS[field].max ? `points (of ${FIELDS[field].max})` : null, run: snap.run?.id || null, source: snap.sources.rubric || null, derivation: { op: "mean_min_max", inputs: rows.filter((e) => typeof valueOf(e, field) === "number").map((e) => e.id) } };
      out.facts.push(af);
      block("aggregate", [af.id], { field, excluded: rows.length - vals.length });
    }
    out.writer = false;
    if (!act.some((a) => ["list", "rank", "compare"].includes(a))) { out.displayIds = []; return out; }
  }

  // 6–7. order and limit
  const rankish = act.includes("rank") || !!plan.order;
  let ordered = sortRows(rows, plan.order || (rankish ? { field: metric || "overall", direction: "desc" } : null));
  // Without an explicit order, a species filter ranks by relevance: resources naming the species before broad ones.
  const sp = plan.filters.find((f) => f.field === "species" && f.op === "eq");
  if (sp && !plan.order) ordered = ordered.map((e, i) => [e, i]).sort((a, b) => speciesFit(b[0], sp.value) - speciesFit(a[0], sp.value) || a[1] - b[1]).map(([e]) => e);
  let kept = ordered, tiedBeyond = 0;
  if (plan.limit && ordered.length > plan.limit) {
    const of = plan.order?.field || (rankish ? metric || "overall" : null);
    kept = ordered.slice(0, plan.limit);
    if (of) {
      const last = of === "grade" ? kept.at(-1).grade : valueOf(kept.at(-1), of);
      const tied = ordered.slice(plan.limit).filter((e) => (of === "grade" ? e.grade : valueOf(e, of)) === last && last != null);
      if (plan.ties || plan.limit === 1) kept = [...kept, ...tied];
      else tiedBeyond = tied.length;
    }
  }
  if (!rows.length) {
    out.status = "empty"; out.displayIds = []; out.writer = false;
    block("empty", [], { filters: plan.filters, scope, denominator: base.length, exclusions });
    return out;
  }

  // Explanations: one resource's assessment, criteria and penalties.
  if (act.includes("explain") || act.includes("improve")) {
    const targets = kept.slice(0, 2);
    if (!targets.length || (scope === "catalog" && !ids.length && !plan.filters.length)) return clarify("missing_target", null, [], valid);
    for (const e of targets) explainBlocks(e, ctx, F, block, act.includes("improve"));
    if (targets.length === 2) diffBlocks(targets[0], targets[1], ["overall", "fair"], F, block);
    out.displayIds = targets.map((e) => e.id);
    out.selected = targets.map((e) => e.id);
    out.writer = true;
    return out;
  }
  if (act.includes("compare")) {
    if (kept.length === 1 && plan.text && !ids.length) {
      const f = F(kept[0], "overall");
      block("only_match", [f.id], { subject: kept[0].id, text: plan.text });
      out.displayIds = [kept[0].id]; out.writer = false;
      return out;
    }
    if (kept.length < 2) return clarify("missing_target", kept[0]?.id || null, [], kept.map((e) => e.id));
    const fields = plan.fields.length ? plan.fields : ["overall", "fair", "grade", "adopters"];
    const shown = kept.slice(0, DISPLAY);
    tableBlock(shown, fields, F, block);
    if (shown.length === 2) diffBlocks(shown[0], shown[1], fields.filter((f) => FIELDS[f]?.type === "number"), F, block);
    caveats(shown, fields, block, F);
    out.displayIds = shown.map((e) => e.id);
    // "Which one has more adopters?" selects the winner for the next pronoun ("Why does it …?").
    out.selected = plan.order ? [sortRows(shown, plan.order)[0].id] : shown.map((e) => e.id);
    out.writer = true;
    return out;
  }
  if (act.includes("adopters")) {
    for (const e of kept.slice(0, 3)) {
      const f = F(e, "adopters");
      const named = { id: `${e.id}.usedBy`, subject: e.id, predicate: "usedBy", value: (e.usedBy || []).map((u) => u.name), unit: "projects", run: null, source: `/o/${encodeURIComponent(e.id)}/`, links: (e.usedBy || []).map((u) => u.url) };
      out.facts.push(named);
      block("adopters", [f.id, named.id], { subject: e.id });
    }
    if (!snap.features.adoptionEdges) block("caveat", [], { code: "adoption_edges" });
    out.displayIds = kept.slice(0, 3).map((e) => e.id);
    out.writer = false;
    return out;
  }
  // Lookup of exact facts: one entity and one field → a value block; otherwise a table.
  const fields = plan.fields.length ? plan.fields : rankish ? [plan.order?.field || metric || "overall", "grade"].filter((v, i, a) => a.indexOf(v) === i) : act.includes("lookup") ? ["overall", "grade", "fair"] : ["grade", "overall"];
  const shown = kept.slice(0, DISPLAY);
  if (act.includes("lookup") && shown.length === 1 && fields.length === 1) {
    const f = F(shown[0], fields[0]);
    block("value", [f.id]);
  } else {
    if (rankish || act.includes("list") || shown.length > 1) {
      const cf = { id: "count.match", subject: "selection", predicate: "count", value: kept.length, unit: "entries", run: null, source: null, derivation: { op: "count", inputs: kept.map((e) => e.id), denominator: rows.length, scope } };
      out.facts.push(cf);
      block("showing", [cf.id], { shown: shown.length, total: kept.length, matched: rows.length, tiedBeyond, ties: !!(plan.ties || plan.limit === 1) && kept.length > (plan.limit || 0) });
    }
    tableBlock(shown, fields, F, block);
  }
  caveats(shown, fields, block, F);
  out.displayIds = shown.map((e) => e.id);
  out.writer = false; // exact facts, lists and tables are never rewritten
  return out;
}

function tableBlock(rows, fields, F, block) {
  const ev = [];
  for (const e of rows) for (const p of fields) ev.push(F(e, p).id);
  return block("table", ev, { rows: rows.map((e) => e.id), columns: fields });
}
function diffBlocks(a, b, fields, F, block) {
  for (const p of fields) {
    if (!["overall", "fair", "adopters", "penalty", ...COMPONENTS].includes(p)) continue;
    const fa = F(a, p), fb = F(b, p), d = diffFact(fa, fb);
    if (!d) continue;
    F.add(d);
    block("diff", [d.id, fa.id, fb.id]);
  }
}
function caveats(rows, fields, block, F) {
  if (rows.some((e) => e.score == null) && fields.some((f) => SCORE_FIELDS.has(f))) block("caveat", [], { code: "unscored", ids: rows.filter((e) => e.score == null).map((e) => e.id) });
  if (rows.some((e) => e.qualityPartial) && fields.some((f) => f === "overall" || f === "grade")) block("caveat", [], { code: "partial_quality", ids: rows.filter((e) => e.qualityPartial).map((e) => e.id) });
  if (rows.length === 2 && fields.includes("overall") && rows.every((e) => e.score != null)) block("caveat", [], { code: "gap_cause" });
}
function explainBlocks(e, ctx, F, block, improve) {
  const { snap } = ctx;
  const ov = F(e, "overall"), gr = F(e, "grade");
  if (e.score == null) { block("value", [ov.id]); block("caveat", [], { code: "unscored", ids: [e.id] }); return; }
  const band = snap.grades.find((g) => g.grade === e.grade);
  const next = snap.grades[snap.grades.indexOf(band) - 1] || null;
  block("grade_band", [ov.id, gr.id], { subject: e.id, min: band?.min ?? null, nextGrade: next?.grade || null, nextMin: next?.min ?? null });
  const comps = snap.components.map((c) => F(e, c.key));
  block("components", comps.map((f) => f.id), { subject: e.id });
  const pen = F(e, "penalty");
  const checks = ctx.checks?.entries?.[e.id] || null;
  if (pen.value != null) block("penalty", [pen.id], { subject: e.id, steps: checks?.penalty?.steps?.filter((s) => s.pts) || null });
  if (!snap.features.checks || !checks) { block("unavailable", [], { code: "checks", subject: e.id }); }
  else {
    // Observed contributions: the criteria where points were missed, as recorded (not inferred).
    const missed = [];
    for (const c of snap.components) {
      const cc = checks.components[c.key];
      if (!cc) continue;
      for (const s of cc.steps) if (s.max != null && s.pts != null && s.pts < s.max) missed.push({ component: c.key, label: s.label, pts: s.pts, max: s.max, detail: s.detail });
    }
    const mf = { id: `${e.id}.missed`, subject: e.id, predicate: "missed_criteria", value: missed, unit: null, run: e.runId || snap.run?.id || null, source: snap.entryUrl(e.id) };
    F.add(mf);
    block("criteria", [mf.id], { subject: e.id, improve });
  }
  if (e.qualityApplies === false) block("caveat", [], { code: "quality_na", ids: [e.id] });
  if (e.qualityPartial) block("caveat", [], { code: "partial_quality", ids: [e.id] });
  block("caveat", [], { code: improve ? "no_simulation" : "not_merit" });
}

// Passages from the site's own pages and rubric that best match a question (local lexical match, no embeddings).
const STOP_ = 0;
const STOP = new Set("a an and are as at be by can do does for from has have how i if in is it its of on or the this to was what when where which who why will with you your neuroschema resource resources score scores".split(" "));
const stem = (w) => w.replace(/(ies)$/, "y").replace(/(ing|ed|es|s)$/, "").replace(/ability$/, "ab").replace(/ility$/, "il");
export function findPassages(snap, question, n = 2) {
  const qs = (String(question).toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => !STOP.has(w) && w.length > 1).map(stem);
  if (!qs.length) return [];
  const scored = (snap.passages || []).filter((p) => !/^(All scores|Run history)$/.test(p.section)).map((p) => {
    const words = new Set((`${p.section} ${p.text}`.toLowerCase().match(/[a-z0-9]+/g) || []).map(stem));
    const head = new Set((p.section.toLowerCase().match(/[a-z0-9]+/g) || []).map(stem));
    let s = 0;
    for (const w of qs) { if (words.has(w)) s += 1; if (head.has(w)) s += 1.5; }
    return { p, s };
  }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.p.id.localeCompare(b.p.id));
  return scored.slice(0, n).map((x) => ({ id: x.p.id, section: x.p.section, text: x.p.text, source: x.p.source }));
}
// Resources like a given one: same kind, shared area, tags and formats; ties by overall score then id.
export function similarTo(snap, e, n = 4) {
  const tags = new Set((e.tags || []).map((x) => x.toLowerCase())), fm = new Set(e.formats || []);
  return snap.entries.filter((x) => x.id !== e.id && !x.legacy).map((x) => {
    let s = (x.kind === e.kind ? 2 : 0) + (x.category === e.category ? 3 : 0) + (e.domains || []).filter((d) => x.category === d || (x.domains || []).includes(d)).length;
    s += (x.tags || []).filter((t) => tags.has(t.toLowerCase())).length * 1.5 + (x.formats || []).filter((f) => fm.has(f)).length * 0.3;
    return { x, s };
  }).filter((r) => r.s >= 3).sort((a, b) => b.s - a.s || (b.x.score ?? -1) - (a.x.score ?? -1) || (a.x.id < b.x.id ? -1 : 1)).slice(0, n).map((r) => r.x);
}
