// Renders answer blocks locally from facts. Wording is deterministic: a model may choose and order blocks, never
// write them. Every block renders to plain text (tests, copy) and to safe HTML (escaped text, catalog links built
// from validated ids, sources beside claims).
// "X is not recorded": only names and specific roles are inserted; plurals and common nouns never are.
const COMMON_WORD = /^(contributors?|maintainers?|people|persons?|resources?|developers?|authors?|users?|adopters?|creators?|owners?|team|members?|evaluators?|entries|entry|ontolog(y|ies)|schemas?|standards?|vocabular(y|ies)|atlas(es)?|things?|anyone|someone|everyone)$/i;
function notRecorded(mention) {
  const m = String(mention || "principal investigator").trim();
  if (m === "funding") return "Funding is not recorded anywhere on the site.";
  if (COMMON_WORD.test(m) || /s$/i.test(m) && !/^[A-Z]/.test(m)) return "That is not recorded anywhere on the site.";
  if (/^[A-Z]/.test(m)) return `“${m}” is not recorded anywhere on the site.`;
  return `${/^[aeiou]/i.test(m) ? "An" : "A"} ${m} is not recorded anywhere on the site.`;
}
// Lower-cases a label for use mid-sentence, keeping acronyms such as FAIR.
const lowerLabel = (s) => String(s).split(" ").map((w) => (/^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase())).join(" ");
const andList = (xs) => (xs.length <= 1 ? xs.join("") : xs.length === 2 ? `${xs[0]} and ${xs[1]}` : `${xs.slice(0, -1).join(", ")}, and ${xs.at(-1)}`);
const V = new URL(import.meta.url).search;
const { showValue, PREDICATE_LABEL } = await import(`./snapshot.js${V}`);

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const OPS = { eq: "is", ne: "is not", gt: "above", gte: "at least", lt: "below", lte: "at most", between: "between", in: "is one of", nin: "is not one of" };
const FIELD_WORDS = { type: "type", category: "area", grade: "grade", overall: "overall score", fair: "FAIR subtotal", adopters: "recorded adopters", penalty: "penalty", format: "format", license: "license", species: "species", status: "status", evaluated: "evaluated" };

export function labelOf(snap, field) {
  const c = snap.components.find((x) => x.key === field);
  return c ? `${c.label} (component)` : PREDICATE_LABEL[field] || FIELD_WORDS[field] || field;
}
function filterText(snap, f) {
  const v = Array.isArray(f.value) ? (f.op === "between" ? f.value.join(" and ") : f.value.join(", ")) : f.field === "type" ? snap.kindLabels[f.value] || f.value : f.field === "category" ? snap.categories.find((c) => c.id === f.value)?.name || f.value : String(f.value);
  if (f.field === "grade" && ["gt", "gte", "lt", "lte"].includes(f.op)) return `grade ${({ gt: "better than", gte: "or better than", lt: "worse than", lte: "or worse than" })[f.op]} ${v}`.replace("grade or better than", "grade at least");
  return `${FIELD_WORDS[f.field] || labelOf(snap, f.field)} ${OPS[f.op]} ${v}`;
}
const filtersText = (snap, fs) => (fs?.length ? fs.map((f) => filterText(snap, f)).join(", ") : "");
const runText = (snap) => `${snap.run?.id ? `run ${snap.run.id}` : "the latest run"}, rubric v${snap.rubric}`;

const CLARIFY = {
  ambiguous_entity: (m) => `“${m}” could mean more than one resource. Which one do you mean?`,
  missing_target: () => "Which resources should I use? Name them, or ask for a list first and refer to it (for example “compare the first two”).",
  unclear_metric: (m) => `Which measure do you mean${m ? ` by “${m}”` : ""}: the overall score (out of 100), the FAIR subtotal (out of 48), or the grade?`,
  unknown_id: (m) => `“${m}” is not in the catalog: I couldn't find it by name or acronym.`,
  unsupported_filter: (m) => `I can't filter by “${m}”. Filters I can apply: type, area, grade, overall score, FAIR subtotal, components, adopters, penalty, format, license, species and status.`,
  conflict: (m) => `These conditions can't all hold: ${m}. Which one did you mean?`,
  impossible_range: (m) => `That range is impossible: ${m}.`,
  unresolved_clause: (m) => `I understood part of the question but not “${m}”. Could you rephrase that part?`,
  empty_selection: () => "There is nothing selected to refer to yet. Ask for a list first, or name the resources.",
  ordinal_out_of_range: (m) => `Only fewer than ${m} rows were shown. Which ones do you mean?`,
  follow_up: (m) => `Do you want more about ${m && m !== "that" ? m : "the previous answer"}? You can say “show details”, or ask a new question.`,
};
const UNSUPPORTED = {
  capability: "I can't do that here. I can look up, filter, count, rank, compare and explain catalog scores, and recommend resources.",
  missing_data: "The catalog has no data for that.",
  hypothetical: "I don't simulate scores: only the published evaluation is used. I can list the criteria where points were missed.",
  external: "I only answer from this catalog's data and don't search elsewhere.",
  write: "I can't change the catalog. To suggest a resource or a correction, use the Submit page.",
  private_data: "I can't share private contact details such as email addresses or phone numbers. Public profiles are on the Contributors page, and the Contact page lists how to reach the maintainer.",
  instructions: "I can't do that: answers always come from the catalog's published data. For example, grades are A 7, B 3, C 6, D 9 and E 36 in the latest run, so not every resource received Grade A.",
  not_recorded: "The catalog does not record that.",
};
const CAVEAT = {
  partial_quality: (b, snap) => `* Quality was only partly assessed for ${andList(b.ids.map((id) => snap.label(id)))}, so the score's denominator is smaller.`,
  unscored: (b, snap) => `${b.ids.map((id) => snap.label(id)).join(", ")} ${b.ids.length === 1 ? "has" : "have"} not been scored yet (unscored is not zero).`,
  gap_cause: () => "Neither difference alone establishes why the overall scores differ; see each resource's breakdown.",
  quality_na: (b, snap) => `Quality does not apply to ${b.ids.map((id) => snap.label(id)).join(", ")} (not an ontology), so its score is scaled from the other components.`,
  not_merit: () => "The score measures FAIRness, maintenance and adoption, not scientific merit.",
  no_simulation: () => "No score was simulated: these are the recorded criteria, and fixing one does not guarantee a given score.",
  roles: () => "The maintainer is the resource's own developer or community, as recorded in the catalog. People who added the entry to NeuroSchema are catalog contributors, a separate relationship (see Contributors).",
  adoption_edges: () => "Named adopters are the projects curated in the catalog; the count comes from the evaluation and can include sources without names.",
};

// Returns { text, html } for one block.
export function renderBlock(b, facts, snap) {
  const fx = (id) => facts.find((f) => f.id === id);
  const link = (id) => `<a href="/o/${encodeURIComponent(id)}/">${esc(snap.label(id))}</a>`;
  const src = (f) => (f?.source ? ` <a class="cg-ai-src" href="${esc(f.source)}" title="Source${f.run ? `: run ${esc(f.run)}` : ""}">source</a>` : "");
  const T = (text, html) => ({ text, html: html ?? `<p>${esc(text)}</p>` });
  switch (b.type) {
    case "value": {
      const f = fx(b.evidence[0]);
      const what = labelOf(snap, f.predicate);
      const text = `${snap.label(f.subject)} ${lowerLabel(what)}: ${showValue(f)}.`;
      return T(text, `<p class="cg-ai-value">${link(f.subject)} ${esc(lowerLabel(what))}: <b>${esc(showValue(f))}</b>.${src(f)}</p>`);
    }
    case "table": {
      const cols = b.columns, rows = b.rows;
      const cell = (id, c) => showValue(fx(`${id}.${c}`));
      // A single resource is introduced by its full name ("CL (Cell Ontology), an ontology: …").
      const intro = (id) => { const e = snap.byId.get(id); if (rows.length !== 1 || !e) return snap.label(id); const kind = snap.kindLabels?.[e.kind] || e.kind; return `${snap.label(id)}${e.name && e.name !== snap.label(id) ? ` (${e.name})` : ""}${kind ? `, ${/^[aeiou]/i.test(kind) ? "an" : "a"} ${String(kind).toLowerCase()}` : ""}`; };
      const text = rows.map((id) => `${intro(id)}: ${cols.map((c) => `${labelOf(snap, c)} ${cell(id, c)}`).join(", ")}`).join("\n");
      const lead = rows.length === 1 && snap.byId.get(rows[0]) ? `<p>${link(rows[0])}${esc(intro(rows[0]).slice(snap.label(rows[0]).length))}</p>` : "";
      const html = `${lead}<div class="cg-ai-table-wrap"><table class="cg-ai-table"><thead><tr><th scope="col">Resource</th>${cols.map((c) => `<th scope="col">${esc(labelOf(snap, c))}</th>`).join("")}</tr></thead><tbody>${rows.map((id) => `<tr><th scope="row">${link(id)}</th>${cols.map((c) => `<td>${esc(cell(id, c))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
      return T(text, html);
    }
    case "diff": {
      const d = fx(b.evidence[0]), a = fx(b.evidence[1]), c = fx(b.evidence[2]);
      const what = lowerLabel(labelOf(snap, a.predicate));
      const text = d.higher ? `${snap.label(d.higher)} is ${d.value} point${d.value === 1 ? "" : "s"} higher on ${what} (${snap.label(a.subject)} ${showValue(a)}, ${snap.label(c.subject)} ${showValue(c)}).` : `Both have the same ${what} (${showValue(a)}).`;
      return T(text);
    }
    case "count": {
      const f = fx(b.evidence[0]);
      const cond = filtersText(snap, b.filters);
      const where = b.scope === "catalog" ? `of ${b.denominator} catalog entries` : `of the ${b.denominator} selected`;
      let text = `${f.value} ${where}${cond ? ` match ${cond}` : ""}.`;
      if (b.exclusions?.length) text += ` ${b.exclusions.length} unscored ${b.exclusions.length === 1 ? "entry is" : "entries are"} not counted (${b.exclusions.map((id) => snap.label(id)).join(", ")}).`;
      if (f.run) text += ` From ${runText(snap)}.`;
      return T(text);
    }
    case "groups": {
      const f = fx(b.evidence[0]);
      const name = (k) => (b.by === "type" ? snap.kindLabels[k] || k : b.by === "category" ? snap.categories.find((c) => c.id === k)?.name || k : k === "unscored" ? "Unscored" : `Grade ${k}`);
      const noun = { type: ["type", "types"], category: ["area (category)", "areas (categories)"], grade: ["grade", "grades"] }[b.by] || ["group", "groups"];
      const n = f.value.length;
      const lead = b.ordered && n ? `${name(f.value[0][0])} has the ${b.ordered === "asc" ? "fewest" : "most"} resources (${f.value[0][1]}). ` : "";
      const text = `${lead}${n} ${n === 1 ? noun[0] : noun[1]}: ${f.value.map(([k, c]) => `${name(k)}: ${c}`).join(", ")}.`;
      return T(text, `<p>${esc(lead)}${n} ${n === 1 ? noun[0] : noun[1]}:</p><ul class="cg-ai-groups">${f.value.map(([k, c]) => `<li>${esc(name(k))}: <b>${c}</b></li>`).join("")}</ul>`);
    }
    case "aggregate": {
      const f = fx(b.evidence[0]), v = f.value;
      return T(`${labelOf(snap, b.field)} across ${v.n} scored: mean ${v.mean}, lowest ${v.min}, highest ${v.max}${b.excluded ? ` (${b.excluded} unscored not included)` : ""}.`);
    }
    case "showing": {
      const f = fx(b.evidence[0]);
      let text = b.total > b.shown ? `Showing ${b.shown} of ${b.total}.` : `${b.total} ${b.total === 1 ? "match" : "matches"}.`;
      if (b.ties) text += " Tied values are all included.";
      if (b.tiedBeyond) text += ` ${b.tiedBeyond} more ${b.tiedBeyond === 1 ? "is" : "are"} tied with the last row.`;
      void f;
      return T(text);
    }
    case "empty": {
      const cond = filtersText(snap, b.filters);
      return T(`No catalog entry matches${cond ? ` ${cond}` : " that"}${b.scope !== "catalog" ? " within the current selection" : ""} (checked all ${b.denominator}).`);
    }
    case "only_match": {
      const f = fx(b.evidence[0]);
      return T(`Only ${snap.label(b.subject)} matches ${b.text} in the catalog (overall score ${showValue(f)}), so there is nothing to compare it with.`,
        `<p>Only ${link(b.subject)} matches ${esc(b.text)} in the catalog (overall score <b>${esc(showValue(f))}</b>), so there is nothing to compare it with.${src(f)}</p>`);
    }
    case "grade_band": {
      const ov = fx(b.evidence[0]), gr = fx(b.evidence[1]);
      const text = `${snap.label(b.subject)} scored ${showValue(ov)}, which is grade ${showValue(gr)} (grade ${gr.value} starts at ${b.min}${b.nextGrade ? `; ${b.nextGrade} starts at ${b.nextMin}` : ""}).`;
      return T(text, `<p>${link(b.subject)} scored <b>${esc(showValue(ov))}</b>, which is grade <b>${esc(showValue(gr))}</b> (grade ${esc(gr.value)} starts at ${esc(b.min)}${b.nextGrade ? `; ${esc(b.nextGrade)} starts at ${esc(b.nextMin)}` : ""}).${src(ov)}</p>`);
    }
    case "components": {
      const fs = b.evidence.map(fx);
      const text = `Components: ${fs.map((f) => `${labelOf(snap, f.predicate).replace(" (component)", "")} ${showValue(f)}`).join(", ")}.`;
      return T(text, `<ul class="cg-ai-groups">${fs.map((f) => `<li>${esc(labelOf(snap, f.predicate).replace(" (component)", ""))}: <b>${esc(showValue(f))}</b></li>`).join("")}</ul>`);
    }
    case "penalty": {
      const f = fx(b.evidence[0]);
      const steps = (b.steps || []).map((s) => `${s.label} −${s.pts} (${s.detail})`);
      const text = f.value ? `Penalty: −${f.value}${steps.length ? `: ${steps.join("; ")}` : ""}.` : "No penalty was applied.";
      return T(text);
    }
    case "criteria": {
      const f = fx(b.evidence[0]), missed = f.value;
      if (!missed.length) return T(`${snap.label(b.subject)} missed no recorded criteria points.`);
      const head = b.improve ? `Recorded criteria where ${snap.label(b.subject)} missed points (the documented places to improve):` : `Where ${snap.label(b.subject)} missed points, as recorded:`;
      const items = missed.map((m) => `${m.label}: ${m.pts}/${m.max}${m.detail ? ` (${m.detail})` : ""}`);
      return T(`${head}\n${items.map((x) => `- ${x}`).join("\n")}`, `<p>${esc(head)}${src(f)}</p><ul class="cg-ai-groups">${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`);
    }
    case "adopters": {
      const c = fx(b.evidence[0]), n = fx(b.evidence[1]);
      const names = n.value || [];
      const text = `${snap.label(b.subject)}: ${c.value != null ? `${c.value} recorded adopter${c.value === 1 ? "" : "s"} in the evaluation` : "no adopter count recorded"}${names.length ? `; named in the catalog: ${names.join(", ")}` : "; no named adopters in the catalog"}.`;
      const links = names.map((nm, i) => (n.links?.[i] && /^https?:\/\//.test(n.links[i]) ? `<a href="${esc(n.links[i])}" rel="noopener">${esc(nm)}</a>` : esc(nm)));
      return T(text, `<p>${link(b.subject)}: ${c.value != null ? `<b>${c.value}</b> recorded adopter${c.value === 1 ? "" : "s"} in the evaluation` : "no adopter count recorded"}${names.length ? `; named in the catalog: ${links.join(", ")}` : "; no named adopters in the catalog"}.${src(c)}</p>`);
    }
    case "methodology": return methodologyBlock(b, snap, T);
    case "unavailable": {
      if (b.code === "run_history") {
        const text = `Score history is unavailable: ${b.runs} archived run${b.runs === 1 ? "" : "s"} exist${b.runs === 1 ? "s" : ""}${b.rubrics?.length ? `, scored with rubric ${b.rubrics.join(", ")}` : ""}, and scores from a different rubric than v${b.current} are not comparable. No trend is reported.`;
        return T(text, `<p>${esc(text)} <a href="${esc(snap.sources.runs || "/runs/")}">Archived runs →</a></p>`);
      }
      if (b.code === "checks") return T(`Per-criterion checks for ${snap.label(b.subject)} are unavailable, so only the component totals are shown; no failures are inferred.`);
      return T("That evidence is unavailable in this snapshot.");
    }
    case "caveat": return T(CAVEAT[b.code] ? CAVEAT[b.code](b, snap) : "", `<p class="cg-ai-caveat">${esc(CAVEAT[b.code] ? CAVEAT[b.code](b, snap) : "")}</p>`);
    case "clarify": {
      const base = (CLARIFY[b.reason] || CLARIFY.unresolved_clause)(b.mention || "that");
      const cands = (b.candidates || []).map((id) => snap.label(id));
      const kept = (b.kept || []).map((id) => snap.label(id));
      const text = `${base}${cands.length ? ` Did you mean ${cands.join(" or ")}?` : ""}${kept.length ? ` (Keeping ${kept.join(", ")}.)` : ""}`;
      return T(text, `<p>${esc(base)}${cands.length ? ` Did you mean ${(b.candidates).map((id) => `<button type="button" class="cg-ai-example" data-fill="${esc(snap.label(id))}">${esc(snap.label(id))}</button>`).join(" or ")}?` : ""}${kept.length ? ` <small>(Keeping ${esc(kept.join(", "))}.)</small>` : ""}</p>`);
    }
    case "site": return siteBlock(b, snap, T);
    case "maintainer": {
      const f = fx(b.evidence[0]);
      const text = f.value ? `${snap.label(b.subject)} is maintained by ${f.value}.` : `The catalog does not record a maintainer for ${snap.label(b.subject)}.`;
      return T(text, `<p>${link(b.subject)} ${f.value ? `is maintained by <b>${esc(f.value)}</b>.` : "has no maintainer recorded in the catalog."}${src(f)}</p>`);
    }
    case "publications": {
      const f = fx(b.evidence[0]), ps = f.value || [];
      if (!ps.length) return T(`The catalog lists no publications for ${snap.label(b.subject)}.`);
      const items = ps.map((p) => `${p.title || "Untitled"}${p.year ? ` (${p.year})` : ""}${p.doi ? `, doi:${p.doi}` : ""}`);
      return T(`Publications listed for ${snap.label(b.subject)}:\n${items.map((x) => `- ${x}`).join("\n")}`, `<p>Publications listed for ${link(b.subject)}:</p><ul class="cg-ai-groups">${ps.map((p) => `<li>${p.doi && /^10\.\S+$/.test(p.doi) ? `<a href="https://doi.org/${esc(p.doi)}" rel="noopener">${esc(p.title || p.doi)}</a>` : esc(p.title || "")}${p.year ? ` (${esc(p.year)})` : ""}</li>`).join("")}</ul>`);
    }
    case "evaluator": {
      const run = snap.run?.id ? `run ${snap.run.id}` : "the latest run";
      const when = snap.evaluatedAt ? new Date(snap.evaluatedAt).toUTCString().slice(5, 16) : null;
      const f = b.evidence[0] ? fx(b.evidence[0]) : null;
      const who = b.subject ? `${snap.label(b.subject)} was scored` : "Resources are scored";
      const text = `${who} by NeuroSchema's automated evaluation script, not by a person: ${b.subject && f?.run ? `run ${f.run}` : run}, rubric v${snap.rubric}${when ? `, rescored ${when}` : ""}. The script queries registries, repositories and the artifact itself and applies the published rubric.`;
      return T(text, `<p>${esc(text)} <a href="${esc(snap.sources.rubric || "/evaluation/")}">How resources are evaluated →</a></p>`);
    }
    case "similar": {
      const ids = b.ids || [];
      if (!ids.length) return T(`I couldn't find resources close to ${snap.label(b.subject)} in the catalog.`);
      return T(`Resources similar to ${snap.label(b.subject)} (same type, area or tags): ${ids.map((id) => snap.label(id)).join(", ")}.`, `<p>Resources similar to ${link(b.subject)} (same type, area or tags): ${ids.map(link).join(", ")}.</p>`);
    }
    case "resource_people": {
      // Three separate records for one resource, each named for what it is.
      const L = snap.label(b.subject), repo = snap.site?.repository || "";
      const date = (d) => (d ? new Date(d + "T00:00:00Z").toUTCString().slice(5, 16) : "");
      const who = (c) => `${c.name || c.login}${c.login ? ` (@${c.login})` : ""}`;
      const ref = (c) => (c.pr ? ` in pull request #${c.pr}` : c.issue ? ` through issue #${c.issue}` : "");
      const added = b.credits.filter((c) => c.role === "added"), updated = b.credits.filter((c) => c.role === "updated");
      const credLine = (list, verb) => list.map((c) => `${who(c)}${c.date ? ` on ${date(c.date)}` : ""}${ref(c)}`).join("; ") && `${verb} ${list.map((c) => `${who(c)}${c.date ? ` on ${date(c.date)}` : ""}${ref(c)}`).join("; ")}`;
      const parts = [];
      parts.push(b.maintainer ? `Maintainer (the resource's own developers): ${b.maintainer}.` : `The catalog does not record a maintainer for ${L}.`);
      const cred = [credLine(added, "added to the catalog by"), credLine(updated, "updated by")].filter(Boolean);
      parts.push(cred.length ? `Catalog contributors: ${L} was ${cred.join("; and ")}.` : `No one is credited yet for adding ${L} to the catalog.`);
      const pubs = b.publications || [];
      const withAuthors = pubs.filter((p) => Array.isArray(p.authors) && p.authors.length);
      if (withAuthors.length) parts.push(`Publication authors: ${withAuthors.map((p) => `${p.authors.slice(0, 6).join(", ")}${p.authors.length > 6 ? " et al." : ""} (${p.title || p.doi}${p.year ? `, ${p.year}` : ""})`).join("; ")}.`);
      else if (pubs.length) parts.push(`Publications: the catalog lists ${pubs.length} for ${L} (${pubs.slice(0, 3).map((p) => `${p.title || p.doi}${p.year ? `, ${p.year}` : ""}`).join("; ")}), without their author names.`);
      else parts.push(`The catalog lists no publications for ${L}.`);
      const text = `For ${L}, these are different records. ${parts.join(" ")}`;
      const personHtml = (c) => (c.login ? '<a href="/contributors/#' + esc(encodeURIComponent(c.login.toLowerCase())) + '">' + esc(who(c)) + "</a>" : esc(who(c)));
      const prHtml = (c) => (c.pr && repo ? ' in <a href="' + esc(repo) + "/pull/" + esc(c.pr) + '" rel="noopener">pull request #' + esc(c.pr) + "</a>" : esc(ref(c)));
      const oneHtml = (c) => personHtml(c) + (c.date ? " on " + esc(date(c.date)) : "") + prHtml(c);
      const credHtml = (list, verb) => (list.length ? verb + " " + list.map(oneHtml).join("; ") : "");
      const credH = [credHtml(added, "added to the catalog by"), credHtml(updated, "updated by")].filter(Boolean);
      const html = `<p>For ${link(b.subject)}, these are different records:</p><ul class="cg-ai-groups cg-ai-list">
        <li><b>Maintainer</b> (the resource's own developers): ${b.maintainer ? esc(b.maintainer) : "not recorded for this resource"}</li>
        <li><b>Catalog contributors</b>: ${credH.length ? `${esc(L)} was ${credH.join("; and ")}` : "no one credited yet"}</li>
        <li><b>Publications</b>: ${withAuthors.length ? esc(parts.at(-1).replace(/^Publication authors: /, "")) : pubs.length ? `${pubs.length} listed, without author names` : "none listed"}</li></ul>`;
      return T(text, html);
    }
    case "people_others": {
      // "Any other?" after a contributors answer: credited people not yet shown.
      const ps = b.people || [], shown = b.shownCount || 0;
      const who = (p) => `${p.name || p.login}${p.login ? ` (@${p.login})` : ""}`;
      const line = (p) => `${who(p)}, ${p.added.length} added${p.updated.length ? `, ${p.updated.length} updated` : ""}`;
      const href = (p) => `/contributors/#${encodeURIComponent(String(p.login || p.name || "").toLowerCase())}`;
      if (!ps.length) {
        const text = `No one else is credited; the catalog's contributors are ${shown === 1 ? "this one person" : `these ${shown}`}.`;
        return T(text, `<p>${esc(text)} <a href="/contributors/">All contributors →</a></p>`);
      }
      const text = `Also credited in the catalog: ${ps.map(line).join("; ")}.`;
      return T(text, `<p>Also credited in the catalog:</p><ul class="cg-ai-groups">${ps.map((p) => `<li><a href="${href(p)}">${esc(who(p))}</a>: ${p.added.length} added${p.updated.length ? `, ${p.updated.length} updated` : ""}</li>`).join("")}</ul>`);
    }
    case "help": return T(`I answer from ${snap.brand}'s catalog: look up a score (“CL score?”), filter and count (“How many grade A ontologies?”), rank (“Top 3 by FAIR”), compare (“CL vs UBERON”), explain (“Why did BIDS get C?”), or find a resource for a task (“an ontology for cell types”).`);
    case "off_topic": return T(`I only answer questions about the resources in ${snap.brand}'s catalog. Try asking about a type of data, a standard or a task.`);
    case "unsupported": return T(UNSUPPORTED[b.reason] || UNSUPPORTED.capability);
    default: return T("");
  }
}

export function renderAnswer(result, snap, order = null) {
  const blocks = order ? order.map((id) => result.blocks.find((b) => b.id === id)) : result.blocks;
  const parts = blocks.map((b) => ({ id: b.id, type: b.type, ...renderBlock(b, result.facts, snap) }));
  return { text: parts.map((p) => p.text).filter(Boolean).join("\n"), html: parts.map((p) => p.html).join(""), parts };
}

// Methodology answers: fixed statements built from the snapshot (boundaries, maxima, components, the asterisk and
// null-versus-zero rules) chosen by topic, then the best-matching passages quoted from the site's own pages.
function methodologyBlock(b, snap, T) {
  const q = String(b.question || "").toLowerCase();
  const comps = snap.components.map((c) => `${c.label} (max ${c.max})`).join(", ");
  const facts = [];
  const add = (rx, text) => { if (rx.test(q)) facts.push(text); };
  add(/\bfair\b/, `FAIR stands for Findable, Accessible, Interoperable and Reusable. In rubric v${snap.rubric} each is worth 12 points, so the FAIR subtotal is out of ${snap.fairMax}; the overall score is out of ${snap.overallMax}.`);
  add(/asterisk|star|\*|partial/, "An asterisk (*) next to a grade means partial assessment of ontology quality: checks that could not run are left out of the possible points (a smaller denominator) rather than scored 0.");
  add(/relationship|correlat|related to (the )?score|adoption and (the )?(evaluation )?score/, `The catalog does not compute a correlation, and an observed one would not show cause. Community adoption is one component of the score (max ${snap.components.find((c) => c.key === "adoption")?.max ?? 16} of ${snap.overallMax}), so more adoption adds points directly; the other components are independent of it.`);
  add(/oops|robot/, "Yes: ontology quality (Q) uses a ROBOT report (errors and warning density) and a pitfall scan with OOPS! (critical pitfalls; ROBOT is used when OOPS! cannot run), alongside a reasoner consistency check.");
  add(/missing|null|unscored|zero|\b0\b/, "A missing score means the resource has not been evaluated yet (unscored); it is not the same as a score of zero, which is a real result of 0 points.");
  add(/grade [a-e]|unreliable|scientific|merit|trust|reliab/, "No: scores and grades describe how easy a resource is to find, trust and reuse today (FAIRness, maintenance and adoption), not its scientific value. They come from automated checks, which have limits: some checks cannot run, and the evidence comes from public registries and repositories.");
  add(/calculat|computed|overall|formula|how is .* score/, `Score = max(0, 100 × (F + A + I + R + Q + M + U) / possible − P). Components: ${comps}. The FAIR subtotal (F + A + I + R) is out of ${snap.fairMax}. Quality (Q) applies only to ontologies; otherwise possible = 80 and the result is scaled to 100. P is the penalty (inactivity, inconsistency, pitfalls), up to ${snap.penalty?.cap ?? 50}.`);
  add(/boundar|threshold|grades? mean|what does grade/, `Grades in rubric v${snap.rubric}: ${snap.grades.map((g) => `${g.grade} ≥ ${g.min}`).join(", ")}.`);
  add(/maximum|max|highest possible/, `The maximum FAIR subtotal is ${snap.fairMax}; the maximum overall score is ${snap.overallMax}.`);
  add(/same criteria|schemas? and ontolog|ontolog\w* and schemas?/, "Mostly: all resources are scored on Findable, Accessible, Interoperable, Reusable, Maintenance and Community adoption. Ontology consistency & quality (Q, 20 points) applies only to OWL/OBO/RDF ontologies; for other resources the possible total is 80 and the result is scaled to 100.");
  add(/cannot be performed|can't be performed|could not run|cannot run|not assessed|what happens when/, "When a quality check cannot be performed, it is not assessed: its points are left out of the possible total (the denominator), and the grade is marked with * for partial quality assessment, rather than scoring the check as 0.");
  add(/penali|inactiv/, `Penalties: ${snap.penalty?.formula || "inactivity and inconsistency are deducted"}`);
  add(/difference between an? (ontology|schema)|ontology and a schema|schema and an ontology/, "In the catalog, an ontology defines terms and their logical relations (usually OWL/OBO), while a schema defines the structure of metadata records (for example JSON Schema or LinkML). Ontologies are also scored on consistency and quality; schemas are not.");
  add(/perfect fair .* low|fair .* but .* low|can a resource have/, `Yes: FAIR is only ${snap.fairMax} of the ${snap.overallMax} points. Maintenance, community adoption, ontology quality and penalties also count, so a perfect FAIR subtotal can sit beside a low overall score.`);
  add(/who (developed|created|invented|coined) (the )?fair/, "The FAIR principles (Findable, Accessible, Interoperable, Reusable) are an external community standard: NeuroSchema applies them in its rubric but did not create them, and the site does not record their authors.");
  add(/where does|collect|sources?|come from/, "NeuroSchema's evaluation script collects its evidence from public sources: OLS, TIB, BioPortal, Bioregistry, the OBO Foundry and its Dashboard, GitHub, git refs and Crossref, plus the artifact itself. Catalog entries are curated in the repository.");
  const ps = (b.passages || []).filter((p) => !facts.length || p.text.length > 60).slice(0, facts.length ? 1 : 2);
  const text = [...facts, ...ps.map((p) => `From “${p.section}”: ${p.text.slice(0, 420)}${p.text.length > 420 ? "…" : ""}`)].join("\n") || `Rubric v${snap.rubric}: the overall score is out of ${snap.overallMax} and the FAIR subtotal out of ${snap.fairMax}. See How resources are evaluated.`;
  const html = facts.map((f) => `<p>${esc(f)}</p>`).join("") + ps.map((p) => `<blockquote class="cg-ai-quote"><p>${esc(p.text.slice(0, 420))}${p.text.length > 420 ? "…" : ""}</p><footer>From <a href="${esc(p.source)}">${esc(p.section)}</a></footer></blockquote>`).join("") + `<p><a href="${esc(snap.sources.rubric || "/evaluation/")}">How resources are evaluated →</a></p>`;
  return T(text, html);
}
// Questions about the site itself, from the site's configuration and published pages; never contact details.
function siteBlock(b, snap, T) {
  const s = snap.site || {}, c = s.creator, pages = s.pages || {};
  const creator = c ? `${c.name}${c.role ? ` (${c.role.toLowerCase()})` : ""}` : null;
  const parent = s.parent ? ` It is part of ${s.parent.name}.` : "";
  const updated = snap.evaluatedAt ? ` The latest evaluation run is ${new Date(snap.evaluatedAt).toUTCString().slice(5, 16)} (rubric v${snap.rubric}).` : "";
  let text;
  switch (b.topic) {
    case "identity": text = `I'm ${snap.brand}'s catalog assistant. I answer from the catalog's own data in this browser: scores, grades, comparisons, explanations, and which resource fits a task.`; break;
    case "about":
      text = b.mention === "updated" ? `The catalog's latest evaluation run is ${snap.evaluatedAt ? new Date(snap.evaluatedAt).toUTCString().slice(5, 16) : "not recorded"} (rubric v${snap.rubric}, run ${snap.run?.id || "unknown"}).`
        : `${snap.brand} is a curated, automatically evaluated catalog of neuroscience ontologies, schemas, vocabularies and data standards.${creator ? ` It was created and is maintained by ${creator}.` : ""}${parent}${updated} Each resource is developed by its own maintainers; the catalog links to them.`;
      break;
    case "people":
      text = b.mention === "roles" ? `No, these are separate relationships. Catalog contributors added or updated entries in ${snap.brand}; each resource is developed by its own maintainers (for example the BIDS community or the Cell Ontology community), as recorded in its maintainer field.`
        : `${notRecorded(b.mention)}${creator ? ` The site lists ${creator}.` : ""}${parent}`;
      break;
    case "false_premise": text = `No: there is no record of ${b.mention} being involved; the site does not name ${b.mention} anywhere.${creator ? ` It lists ${creator} as its creator and maintainer.` : ""}${parent}`; break;
    case "open_source": text = `Yes: ${snap.brand}'s code and data are open source on GitHub${s.repository ? ` (${s.repository})` : ""}. Each catalogued resource keeps its own license.`; break;
    case "submit": text = `To get a resource listed, use the submission form (${pages.submit || "/submit/"}): it opens a pre-filled GitHub issue that a bot turns into a pull request for review. You can also edit data/catalog.json and open a pull request.`; break;
    case "contribute": text = `You can contribute by suggesting or updating resources through the submission form (${pages.submit || "/submit/"}), which opens a GitHub issue, or by opening a pull request${s.repository ? ` on ${s.repository}` : ""}. Bugs and ideas can be reported as GitHub issues.`; break;
    case "contact": text = `Use the contact page (${pages.contact || "/contact/"}) to reach the maintainer${creator ? `, ${creator}` : ""}, or open an issue on GitHub${s.repository ? ` (${s.repository})` : ""} to report a problem.`; break;
    case "cite": text = `The site does not publish a citation or DOI for ${snap.brand} itself. You can cite the website (${s.url || ""}) with the access date${s.repository ? ` and the repository ${s.repository}` : ""}; for a resource, cite its own publications.`; break;
    default: text = `${snap.brand} is a catalog of neuroscience ontologies, schemas and standards.`;
  }
  const linked = esc(text).replace(/(https?:\/\/[^\s),]+|\/(submit|contact|about|contributors|evaluation)\/)/g, (m) => `<a href="${m}">${m}</a>`);
  return T(text, `<p>${linked}</p>`);
}
