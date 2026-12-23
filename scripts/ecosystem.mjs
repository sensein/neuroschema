// The ecosystem graph: every NeuroSchema catalog entry, placed by layer (rows) and research community (columns),
// joined with the BBQS standards paper's knowledge graph (data/ecosystem/bbqs-graph.json) as reference.
//
// Nodes: all catalog entries, plus the paper's nodes that aren't in the catalog (archives, formats, schema
// languages and standards NeuroSchema hasn't cataloged yet). Edges: the paper's curated and registry edges,
// plus the import/reuse links NeuroSchema's evaluation finds between resources (OLS, Bioregistry, OBO Dashboard,
// the artifact itself). Edge scope follows the paper's strict rule: compare home communities; an edge touching a
// cross-cutting community (biology, general) is shared infrastructure.
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { imports as importsOf, reusedBy } from "./rubric.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export async function loadEcosystemData() {
  const read = async (p) => {
    const f = path.join(root, p);
    return existsSync(f) ? JSON.parse(await readFile(f, "utf8")) : null;
  };
  const bbqs = await read("data/ecosystem/bbqs-graph.json");
  const alignment = await read("data/ecosystem/alignment.json");
  return bbqs && alignment ? { bbqs, alignment } : null;
}

// Returns { nodes, edges, layers, communities, relations, source, problems }.
export function buildEcosystem({ catalog, evaluation, bbqs, alignment }) {
  const A = alignment;
  const problems = [];
  const layerIds = new Set(A.layers.map((l) => l.id));
  const commIds = new Set(A.communities.map((c) => c.id));
  const crossCutting = new Set(A.communities.filter((c) => c.crossCutting).map((c) => c.id));
  const catIds = new Set(catalog.map((e) => e.id));
  const ev = (id) => evaluation?.entries?.[id] || null;

  // Paper id -> graph node id: the catalog id when the paper node is a catalog entry, otherwise the paper id
  // (hyphenated, renamed where it would clash with a different catalog entry).
  const paperNode = new Map(bbqs.nodes.map((n) => [n.id, n]));
  const nodeIdOf = (pid) => A.paperToCatalog[pid] || A.paperIdRenames?.[pid] || pid.replace(/_/g, "-");
  for (const [pid, cid] of Object.entries(A.paperToCatalog)) {
    if (!paperNode.has(pid)) problems.push(`alignment: paper node "${pid}" not in bbqs-graph.json`);
    if (!catIds.has(cid)) problems.push(`alignment: catalog entry "${cid}" (for paper "${pid}") not in the catalog`);
  }
  for (const n of bbqs.nodes) if (!A.paperToCatalog[n.id] && catIds.has(nodeIdOf(n.id))) problems.push(`alignment: paper node "${n.id}" clashes with catalog entry "${nodeIdOf(n.id)}": map it in paperToCatalog or rename it in paperIdRenames`);

  const nodes = new Map();
  const catToPaper = Object.fromEntries(Object.entries(A.paperToCatalog).map(([p, c]) => [c, p]));
  for (const e of catalog) {
    const p = catToPaper[e.id] ? paperNode.get(catToPaper[e.id]) : null;
    const place = A.placement?.[e.id] || {};
    const layer = p?.layer || place.layer || A.kindLayer[e.kind] || "ontology_terminology";
    const communities = p?.communities || place.communities || A.categoryDefaults[e.category] || ["general"];
    const r = ev(e.id);
    nodes.set(e.id, {
      id: e.id, label: e.acronym || e.name, name: e.name, layer, communities, home: communities[0],
      entry: e.id, bbqs: !!p, paperId: p?.id || null, kind: e.kind, category: e.category,
      grade: r?.grade || null, score: r?.score ?? null, homepage: e.homepage || null, legacy: e.status === "legacy",
    });
  }
  for (const n of bbqs.nodes) {
    if (A.paperToCatalog[n.id]) continue;
    const id = nodeIdOf(n.id);
    nodes.set(id, {
      id, label: n.label, name: n.name, layer: n.layer, communities: n.communities, home: n.communities[0],
      entry: null, bbqs: true, paperId: n.id, kind: n.kind, category: null, grade: null, score: null, homepage: n.homepage || null, legacy: false,
    });
  }
  for (const n of nodes.values()) {
    if (!layerIds.has(n.layer)) problems.push(`ecosystem: "${n.id}" has unknown layer "${n.layer}"`);
    for (const c of n.communities) if (!commIds.has(c)) problems.push(`ecosystem: "${n.id}" has unknown community "${c}"`);
  }

  // Edges, merged per unordered pair: one line per pair, with every relation found between the two.
  const pairs = new Map();
  const add = (s, t, rel) => {
    if (s === t || !nodes.has(s) || !nodes.has(t)) return;
    const key = s < t ? `${s}|${t}` : `${t}|${s}`;
    let p = pairs.get(key);
    if (!p) pairs.set(key, (p = { s, t, rels: [] }));
    if (!p.rels.some((x) => x.origin === rel.origin && x.relation === rel.relation && x.from === s)) p.rels.push({ from: s, to: t, ...rel });
  };
  for (const e of bbqs.edges) {
    const s = nodeIdOf(e.source), t = nodeIdOf(e.target);
    if (!nodes.has(s) || !nodes.has(t)) {
      problems.push(`bbqs-graph: edge ${e.source} -> ${e.target} references an unknown node`);
      continue;
    }
    add(s, t, { origin: "bbqs", relation: e.relation, sources: e.sources, evidence: e.evidence, confidence: e.confidence, verified: e.verified });
  }
  const resolve = (x) => (catIds.has(x) ? x : A.importAliases?.[x] ? nodeIdOf(A.importAliases[x]) : null);
  for (const e of catalog) {
    const r = ev(e.id);
    if (!r) continue;
    for (const x of importsOf(r)) {
      const t = resolve(x);
      if (t) add(e.id, t, { origin: "neuroschema", relation: "imports", evidence: "Found by NeuroSchema's evaluation (OLS imports, Bioregistry dependencies, the artifact's imports)." });
    }
    for (const x of reusedBy(r)) {
      const s = resolve(x);
      if (s) add(s, e.id, { origin: "neuroschema", relation: "imports", evidence: "Found by NeuroSchema's evaluation (OBO Dashboard reuse, OLS exports, Bioregistry appearances)." });
    }
  }
  const scopeOf = (a, b) => (crossCutting.has(a.home) || crossCutting.has(b.home) ? "shared" : a.home === b.home ? "within" : "bridge");
  const edges = [...pairs.values()].map((p, i) => {
    const a = nodes.get(p.s), b = nodes.get(p.t);
    return { i, s: p.s, t: p.t, scope: scopeOf(a, b), span: a.layer === b.layer ? "within_layer" : "cross_layer", bbqs: p.rels.some((r) => r.origin === "bbqs"), ns: p.rels.some((r) => r.origin === "neuroschema"), rels: p.rels };
  });

  return { nodes: [...nodes.values()], edges, layers: A.layers, communities: A.communities, relations: A.relations, source: bbqs.source, problems };
}

// ---------- layout: the paper figure's grid, layers as rows and communities as columns ----------
const DX = 92; // horizontal spacing between nodes in a cell
const DY = 48; // vertical spacing between rows of nodes in a cell
const PAD_X = 26;
const PAD_Y = 30;
const LEFT = 250; // layer labels
const TOP = 64; // community labels

export function layoutEcosystem(g) {
  const used = new Set(g.nodes.map((n) => n.home));
  const comms = g.communities.filter((c) => used.has(c.id));
  const cell = (l, c) => g.nodes.filter((n) => n.layer === l && n.home === c).sort((a, b) => Number(b.bbqs) - Number(a.bbqs) || a.label.localeCompare(b.label));
  // Columns per community: enough for its fullest cell to stay compact (at most 6 across).
  const cols = Object.fromEntries(comms.map((c) => [c.id, Math.min(6, Math.max(1, Math.ceil(Math.sqrt(Math.max(...g.layers.map((l) => cell(l.id, c.id).length)) * 1.4))))]));
  let x = LEFT;
  const colX = {};
  for (const c of comms) {
    colX[c.id] = { x, w: cols[c.id] * DX + 2 * PAD_X };
    x += colX[c.id].w;
  }
  const width = x + 16;
  let y = TOP;
  const rowY = {};
  for (const l of g.layers) {
    const rows = Math.max(1, ...comms.map((c) => Math.ceil(cell(l.id, c.id).length / cols[c.id])));
    rowY[l.id] = { y, h: rows * DY + 2 * PAD_Y - 14 };
    y += rowY[l.id].h;
  }
  const height = y + 10;
  for (const l of g.layers)
    for (const c of comms) {
      const ns = cell(l.id, c.id);
      const k = cols[c.id];
      ns.forEach((n, i) => {
        const row = Math.floor(i / k);
        const inRow = Math.min(k, ns.length - row * k);
        // Center each row of nodes in its column.
        const x0 = colX[c.id].x + PAD_X + (k - inRow) * (DX / 2) + DX / 2;
        n.x = Math.round(x0 + (i % k) * DX);
        n.y = Math.round(rowY[l.id].y + PAD_Y + row * DY + 6);
      });
    }
  return { width, height, comms, colX, rowY };
}

// ---------- SVG ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const short = (s, n = 13) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

function edgePath(a, b, i) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const d = Math.hypot(dx, dy) || 1;
  // Bow each edge a little, alternating sides, so parallel edges and straight runs through nodes stay readable.
  const bow = Math.min(90, d * 0.16) * (i % 2 ? 1 : -1);
  const cx = (a.x + b.x) / 2 + (-dy / d) * bow;
  const cy = (a.y + b.y) / 2 + (dx / d) * bow;
  return `M${a.x} ${a.y}Q${Math.round(cx)} ${Math.round(cy)} ${b.x} ${b.y}`;
}

// preview: a static picture (no focusable nodes), for use inside a link, e.g. on the home page.
// The home page hero: the real graph in the same grid, drawn for the dark hero. Links draw themselves in from left
// to right, nodes appear, then pulses run along the bridges between communities and the hubs glow. Decorative only.
// It fills the free space around the hero's text, so the wide figure is folded into an L: the communities are split
// into two rows, each laid out with the same grid (all layers as rows). The top row is wider and reaches left beside
// the short headline; the bottom row is narrower and right-aligned, beside the description and search box.
const HERO_TOP_SHARE = 0.63; // share of the communities' width in the top row
export function ecosystemHeroSvg(g) {
  const sub = { ...g, nodes: g.nodes.map((n) => ({ ...n })) };
  const full = layoutEcosystem(sub);
  let acc = 0, k = full.comms.length;
  const target = (full.width - LEFT) * HERO_TOP_SHARE;
  for (let i = 0; i < full.comms.length; i++) {
    const w = full.colX[full.comms[i].id].w;
    acc += w;
    if (acc >= target) { k = acc - target > w / 2 ? i : i + 1; break; }
  }
  const groups = [full.comms.slice(0, k), full.comms.slice(k)].filter((x) => x.length);
  const parts = [];
  let yOff = 0;
  for (const grp of groups) {
    const ids = new Set(grp.map((c) => c.id));
    const part = { ...g, nodes: sub.nodes.filter((n) => ids.has(n.home)), communities: g.communities.filter((c) => ids.has(c.id)) };
    const Lg = layoutEcosystem(part);
    parts.push({ L: Lg, yOff, nodes: part.nodes });
    yOff += Lg.height + 10;
  }
  const width = Math.max(...parts.map((p) => p.L.width));
  // Right-align every row (the bottom one is narrower), then move its nodes into place.
  for (const p of parts) {
    p.dx = width - p.L.width;
    for (const n of p.nodes) { n.x += p.dx; n.y += p.yOff; }
  }
  const L = { width, height: yOff - 10 };
  const byId = new Map(sub.nodes.map((n) => [n.id, n]));
  const color = Object.fromEntries(g.communities.map((c) => [c.id, c.color]));
  const deg = new Map();
  for (const e of g.edges) for (const x of [e.s, e.t]) deg.set(x, (deg.get(x) || 0) + 1);
  const delay = (x) => ((x / L.width) * 2.4).toFixed(2); // left-to-right sweep
  const order = { shared: 0, within: 1, bridge: 2 };
  const edges = [...g.edges].sort((a, b) => order[a.scope] - order[b.scope]);
  const links = edges
    .map((e) => {
      const a = byId.get(e.s), b = byId.get(e.t);
      return `<path class="h-e s-${e.scope}" d="${edgePath(a, b, e.i)}" pathLength="100" style="--d:${delay(Math.min(a.x, b.x))}s"/>`;
    })
    .join("");
  const pulses = edges
    .filter((e) => e.scope === "bridge")
    .map((e, i) => `<path class="h-p" d="${edgePath(byId.get(e.s), byId.get(e.t), e.i)}" pathLength="100" style="animation-delay:${(3 + ((i * 1.37) % 9)).toFixed(2)}s"/>`)
    .join("");
  const nodes = sub.nodes
    .map((n) => {
      const d = deg.get(n.id) || 0;
      const r = (5 + Math.min(d, 20) * 0.4).toFixed(1);
      const c = color[n.home] || "#b9c6e4";
      const hub = d >= 10 ? " h-hub" : "";
      const shape = n.entry ? `fill="${c}"` : `fill="#0b1633" stroke="${c}" stroke-width="2.4"`;
      return `<a href="/ecosystem/?focus=${encodeURIComponent(n.id)}" tabindex="-1"><g class="h-n${hub}" transform="translate(${n.x} ${n.y})" style="animation-delay:${(Number(delay(n.x)) + 0.3).toFixed(2)}s${hub ? `;--c:${c}` : ""}"><circle r="${r}" ${shape}/><text y="${(Number(r) + 20).toFixed(0)}" text-anchor="middle">${esc(short(n.label, 9))}</text></g></a>`;
    })
    .join("");
  // The figure's frame, as on /ecosystem/: layer bands, the shared-infrastructure columns and the community names.
  // hits: a transparent area per row, so a click anywhere on a section opens /ecosystem/.
  let bands = "", shared = "", heads = "", hits = "";
  for (const { L: P, yOff: dy, dx } of parts) {
    hits += `<rect class="h-hit" x="${LEFT - 14 + dx}" y="${TOP - 46 + dy}" width="${P.width - LEFT + 14}" height="${P.height - TOP + 46}"/>`;
    bands += g.layers.map((l, i) => (i % 2 === 0 ? `<rect class="h-band" x="${LEFT - 6 + dx}" y="${P.rowY[l.id].y + dy}" width="${P.width - LEFT}" height="${P.rowY[l.id].h}"/>` : "")).join("");
    shared += P.comms.filter((c) => c.crossCutting).map((c) => `<rect class="h-shared" x="${P.colX[c.id].x + dx}" y="${TOP - 40 + dy}" width="${P.colX[c.id].w}" height="${P.height - TOP + 34}"/>`).join("");
    heads += P.comms.map((c) => `<text class="h-comm" x="${P.colX[c.id].x + P.colX[c.id].w / 2 + dx}" y="${TOP - 18 + dy}" text-anchor="middle" fill="${esc(c.color)}">${esc(c.label)}</text>`).join("");
  }
  // The whole graph at once; the layer-label margin is left out.
  const x0 = LEFT - 14, w = L.width - x0, y0 = TOP - 46, h = L.height - y0;
  // A short key under the figure: how the picture maps to the data.
  const caption = `<a class="hero-eco-cap" href="/ecosystem/"><b>How standards connect.</b> Rows are layers, columns are communities.<br><i><span class="k-dot"></span>in the catalog</i> <i><span class="k-ring"></span>not in catalog</i> <i><span class="k-line"></span>link</i> <i><span class="k-bridge"></span>bridge</i> <i class="k-go">Explore →</i></a>`;
  return `<div class="hero-eco-wrap"><div class="hero-eco-fig"><svg class="hero-eco" preserveAspectRatio="xMaxYMin meet" viewBox="${x0} ${y0} ${w} ${h}" style="aspect-ratio:${w} / ${h}" focusable="false" aria-hidden="true"><a href="/ecosystem/" tabindex="-1"><g class="h-hits">${hits}</g><g class="h-frame">${shared}${bands}${heads}</g><g class="h-links">${links}</g><g class="h-pulses">${pulses}</g></a><g class="h-nodes">${nodes}</g></svg>${caption}</div></div>`;
}

// A picture of part of the graph, for answers in the chat: one resource and everything linked to it (focus), or the
// whole graph (no focus). Same grid and styling as /ecosystem/; only the layers and communities in use are drawn.
export function ecosystemSnapshot(g, focus = null) {
  const sub = subgraph(g, focus);
  return sub && ecosystemSvg(sub, layoutEcosystem(sub), { preview: true, focus });
}

// The whole graph (no focus), or one resource with the resources linked to it and those links.
function subgraph(g, focus) {
  let nodes = g.nodes, edges = g.edges;
  if (focus) {
    edges = g.edges.filter((e) => e.s === focus || e.t === focus);
    const keep = new Set([focus, ...edges.flatMap((e) => [e.s, e.t])]);
    nodes = g.nodes.filter((n) => keep.has(n.id));
    if (!nodes.length) return null;
  }
  // Copies: the layout writes positions onto the nodes.
  nodes = nodes.map((n) => ({ ...n }));
  const used = new Set(nodes.map((n) => n.layer));
  return { ...g, nodes, edges, layers: g.layers.filter((l) => used.has(l.id)) };
}

// A self-contained picture for other sites (/ecosystem/figure/<id>.svg, used as <img> or in Markdown): the whole
// graph, or one resource and what it links to. Unlike the snapshots above it needs no stylesheet: every style is
// an attribute, on white, with a legend and a credit line. Same colors as the figure exported from /ecosystem/.
// With `site` (the site's address, no trailing slash) every resource links to its view on /ecosystem/ and the
// credit line to /ecosystem/. An <img> ignores the links; they work where the file is opened by itself, put
// inline, or converted to PDF (a figure in a paper).
const FIG_FONT = "Helvetica, Arial, sans-serif";
const FIG_INK = "#13213f";
const FIG_MUTED = "#5d6680";
const FIG_EDGE = {
  bridge: 'stroke="#c0392b" stroke-width="2.2"',
  within: 'stroke="#9da1aa" stroke-width="1.4"',
  shared: 'stroke="#c3c8ce" stroke-width="1" stroke-dasharray="5 4"',
};
export function ecosystemFigure(g, focus = null, { credit = "", site = "" } = {}) {
  const sub = subgraph(g, focus);
  if (!sub) return null;
  const link = (path, inner) => (site ? `<a href="${esc(site + path)}" target="_blank">${inner}</a>` : inner);
  const L = layoutEcosystem(sub);
  const byId = new Map(sub.nodes.map((n) => [n.id, n]));
  const color = Object.fromEntries(g.communities.map((c) => [c.id, c.color]));
  const out = [];
  for (const c of L.comms) if (c.crossCutting) out.push(`<rect x="${L.colX[c.id].x}" y="${TOP - 40}" width="${L.colX[c.id].w}" height="${L.height - TOP + 34}" fill="#faf5ea"/>`);
  sub.layers.forEach((l, i) => {
    const r = L.rowY[l.id];
    if (i % 2 === 0) out.push(`<rect x="${LEFT - 6}" y="${r.y}" width="${L.width - LEFT}" height="${r.h}" fill="#f4f2ec"/>`);
    out.push(`<text x="${LEFT - 18}" y="${r.y + r.h / 2 + 5}" font-size="15" font-weight="bold" text-anchor="end" fill="${FIG_INK}">${esc(l.label)}</text>`);
  });
  for (const c of L.comms) out.push(`<text x="${L.colX[c.id].x + L.colX[c.id].w / 2}" y="${TOP - 18}" font-size="15" font-weight="bold" text-anchor="middle" fill="${esc(c.color)}">${esc(c.label)}</text>`);
  // Links under resources; bridges last so they stay visible.
  const order = { shared: 0, within: 1, bridge: 2 };
  for (const e of [...sub.edges].sort((a, b) => order[a.scope] - order[b.scope])) out.push(`<path d="${edgePath(byId.get(e.s), byId.get(e.t), e.i)}" fill="none" ${FIG_EDGE[e.scope]}/>`);
  for (const n of sub.nodes) {
    const c = color[n.home] || "#888888";
    const ring = n.id === focus ? `<circle r="12.5" fill="none" stroke="${FIG_INK}" stroke-width="1.6"/>` : "";
    const shape = n.entry ? `<circle r="7.5" fill="${c}"/>` : `<circle r="6.5" fill="#ffffff" stroke="${c}" stroke-width="2.5"/>`;
    out.push(link(`/ecosystem/?focus=${encodeURIComponent(n.id)}`, `<g transform="translate(${n.x} ${n.y})">${ring}${shape}<text y="${n.id === focus ? 26 : 20}" font-size="11"${n.id === focus ? ' font-weight="bold"' : ""} text-anchor="middle" fill="${FIG_INK}" stroke="#ffffff" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${esc(short(n.label))}</text></g>`));
  }
  // Legend under the figure: only what appears in it. Text can't be measured here, so widths are estimated
  // (about 6.4px per character at 12px) and the legend wraps onto more lines in a narrow figure.
  const width = Math.max(L.width, 600);
  const key = [];
  if (sub.nodes.some((n) => n.entry)) key.push([`<circle cx="6" cy="0" r="6" fill="${FIG_MUTED}"/>`, 18, "In the NeuroSchema catalog"]);
  if (sub.nodes.some((n) => !n.entry)) key.push([`<circle cx="6" cy="0" r="5" fill="#ffffff" stroke="${FIG_MUTED}" stroke-width="2.2"/>`, 18, "Not in the NeuroSchema catalog"]);
  for (const [scope, label] of [["bridge", "Cross-community bridge"], ["within", "Within community"], ["shared", "Link to shared infrastructure"]])
    if (sub.edges.some((e) => e.scope === scope)) key.push([`<path d="M0 0H26" fill="none" ${FIG_EDGE[scope]}/>`, 34, label]);
  let lx = 16, ly = L.height + 22;
  for (const [mark, gap, label] of key) {
    const w = gap + Math.ceil(label.length * 6.4) + 24;
    if (lx > 16 && lx + w > width - 8) { lx = 16; ly += 22; }
    out.push(`<g transform="translate(${lx} ${ly})">${mark}<text x="${gap}" y="4" font-size="12" fill="${FIG_INK}">${esc(label)}</text></g>`);
    lx += w;
  }
  ly += 24;
  const what = focus ? `${byId.get(focus).label} and the ${sub.nodes.length - 1} resource${sub.nodes.length === 2 ? "" : "s"} linked to it` : `${sub.nodes.length} resources, ${sub.edges.length} links`;
  out.push(`<text x="16" y="${ly}" font-size="11" fill="${FIG_MUTED}">${esc(what)}</text>`);
  if (credit) out.push(link("/ecosystem/", `<text x="${width - 16}" y="${ly}" font-size="11" font-weight="bold" text-anchor="end" fill="${FIG_INK}">${esc(credit)}</text>`));
  const height = ly + 14;
  const title = focus ? `${byId.get(focus).name} in the neuroscience data standards ecosystem: the ${sub.nodes.length - 1} resources linked to it, by layer and community` : `Neuroscience data standards ecosystem: ${sub.nodes.length} resources and ${sub.edges.length} links, by layer and community`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="${FIG_FONT}" role="img"><title>${esc(title)}</title><rect width="100%" height="100%" fill="#ffffff"/>${out.join("")}</svg>\n`;
}

export function ecosystemSvg(g, L, { preview = false, focus = null } = {}) {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const color = Object.fromEntries(g.communities.map((c) => [c.id, c.color]));
  const bands = g.layers
    .map((l, i) => `${i % 2 === 0 ? `<rect class="eco-band" x="${LEFT - 6}" y="${L.rowY[l.id].y}" width="${L.width - LEFT}" height="${L.rowY[l.id].h}"/>` : ""}<text class="eco-layer" x="${LEFT - 18}" y="${L.rowY[l.id].y + L.rowY[l.id].h / 2}" text-anchor="end" dominant-baseline="middle">${esc(l.label)}</text>`)
    .join("");
  const shared = L.comms
    .filter((c) => c.crossCutting)
    .map((c) => `<rect class="eco-shared-col" x="${L.colX[c.id].x}" y="${TOP - 40}" width="${L.colX[c.id].w}" height="${L.height - TOP + 34}"/>`)
    .join("");
  const heads = L.comms
    .map((c) => `<text class="eco-comm" data-comm="${esc(c.id)}" x="${L.colX[c.id].x + L.colX[c.id].w / 2}" y="${TOP - 18}" text-anchor="middle" fill="${esc(c.color)}">${esc(c.label)}</text>`)
    .join("");
  const edges = g.edges
    .map((e) => `<path class="e e-${e.scope}" d="${edgePath(byId.get(e.s), byId.get(e.t), e.i)}" data-e="${e.i}"/>`)
    .join("");
  const nodes = g.nodes
    .map((n) => {
      const c = color[n.home] || "#888";
      const shape = n.entry
        ? `<circle r="7.5" fill="${c}"/>`
        : `<circle r="6.5" fill="var(--eco-bg)" stroke="${c}" stroke-width="2.5"/>`;
      if (preview) return `<g class="n${n.id === focus ? " n-focus" : ""}" transform="translate(${n.x} ${n.y})">${shape}<text y="20" text-anchor="middle">${esc(short(n.label))}</text></g>`;
      return `<g class="n${n.entry ? " n-cat" : ""}${n.bbqs ? " n-bbqs" : ""}" data-id="${esc(n.id)}" transform="translate(${n.x} ${n.y})" tabindex="0" role="button" aria-label="${esc(n.name)}"><circle class="n-hit" r="16"/>${shape}<text y="20" text-anchor="middle">${esc(short(n.label))}</text></g>`;
    })
    .join("");
  const tid = preview ? (focus ? `eco-snap-${esc(focus)}` : "eco-preview-title") : "eco-title";
  return `<svg class="eco-svg${preview ? " eco-preview-svg" : ""}" viewBox="0 0 ${L.width} ${L.height}" width="${L.width}" height="${L.height}" role="img" aria-labelledby="${tid}"><title id="${tid}">Neuroscience data standards ecosystem: ${g.nodes.length} resources and ${g.edges.length} links, by layer and community</title><g class="eco-frame">${shared}${bands}${heads}</g><g class="eco-edges">${edges}</g><g class="eco-nodes">${nodes}</g></svg>`;
}
