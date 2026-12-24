// Ecosystem graph (/ecosystem/): filters, hover and selection, details panel, search, zoom and pan.
// The SVG is rendered on the server (scripts/ecosystem.mjs); this script only adds interaction.
// The same script runs /ecosystem/embed/ (data-embed), the graph alone for an <iframe> on another site: it fills
// the frame, hides the toolbar unless ?controls=1, and links back to the same view on /ecosystem/.
(() => {
  const root = document.querySelector("[data-eco]");
  const dataEl = document.getElementById("eco-data");
  if (!root || !dataEl) return;
  const D = JSON.parse(dataEl.textContent);
  const svg = root.querySelector(".eco-svg");
  const canvas = root.querySelector("[data-eco-canvas]");
  const panel = root.querySelector("[data-eco-panel]");
  const status = root.querySelector("[data-eco-status]");
  const EMBED = root.hasAttribute("data-embed");
  // The folder of /ecosystem/, as an absolute URL, wherever the site is hosted (also under a subfolder).
  const ECO_URL = new URL(EMBED ? "../" : "./", location.href.split(/[?#]/)[0]).href;
  // Browsers show an SVG's <title> as a tooltip anywhere over the graph, where it covers the figure. Keep the
  // description for screen readers as aria-label instead.
  const svgTitle = svg.querySelector(":scope > title");
  if (svgTitle) {
    svg.setAttribute("aria-label", svgTitle.textContent);
    svg.removeAttribute("aria-labelledby");
    svgTitle.remove();
  }

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const byId = new Map(D.nodes.map((n) => [n.id, n]));
  const nodeEl = new Map([...svg.querySelectorAll(".n")].map((g) => [g.dataset.id, g]));
  const edgeEl = [...svg.querySelectorAll(".eco-edges path")];
  const adj = new Map(D.nodes.map((n) => [n.id, []]));
  D.edges.forEach((e, i) => {
    adj.get(e.s).push(i);
    adj.get(e.t).push(i);
  });

  // ---------- filters ----------
  const params = new URLSearchParams(location.search);
  // Hidden columns (communities) and rows (layers) are left out of the layout, so the figure closes up around
  // what is left. They are kept in the URL (?hideCols=biology,general&hideRows=data_format) so a view can be shared.
  const FONT_STEPS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const listParam = (k) => (params.get(k) || "").split(",").filter(Boolean);
  const state = {
    // Text sizes, set apart: row/column headers (?headText=) and resource labels (?labelText=).
    font: Object.fromEntries(["head", "label"].map((k) => [k, FONT_STEPS.includes(+params.get(`${k}Text`)) ? +params.get(`${k}Text`) : 1])),
    commOff: new Set(listParam("hideCols").filter((c) => c in D.communities)),
    layerOff: new Set(listParam("hideRows").filter((l) => l in D.layers)),
    scopes: new Set(["bridge", "within", "shared"]),
    ns: true,
    selected: null,
    // ?only=<id>: show just this resource, the resources linked to it and those links.
    only: null,
  };
  const neighbors = (id) => new Set([id, ...adj.get(id).map((i) => (D.edges[i].s === id ? D.edges[i].t : D.edges[i].s))]);
  let onlySet = null;
  const setOnly = (id) => {
    state.only = id && byId.has(id) ? id : null;
    onlySet = state.only ? neighbors(state.only) : null;
  };
  setOnly(params.get("only"));
  if (EMBED && params.get("controls") === "1") document.body.dataset.controls = "";
  const nodeOn = (n) => !state.commOff.has(n.communities[0]) && !state.layerOff.has(n.layer) && (!onlySet || onlySet.has(n.id));
  const edgeOn = (e) =>
    state.scopes.has(e.scope) &&
    (e.bbqs || (e.ns && state.ns)) &&
    (!state.only || e.s === state.only || e.t === state.only) &&
    nodeOn(byId.get(e.s)) &&
    nodeOn(byId.get(e.t));

  function apply() {
    let nn = 0, ne = 0;
    for (const n of D.nodes) {
      const on = nodeOn(n);
      nodeEl.get(n.id).classList.toggle("off", !on);
      nn += on;
    }
    D.edges.forEach((e, i) => {
      const on = edgeOn(e);
      edgeEl[i].classList.toggle("off", !on);
      ne += on;
    });
    status.textContent = `Showing ${nn} resource${nn === 1 ? "" : "s"} and ${ne} link${ne === 1 ? "" : "s"}`;
    root.querySelectorAll("button[data-comm]").forEach((b) => b.setAttribute("aria-pressed", String(!state.commOff.has(b.dataset.comm))));
    root.querySelectorAll("button[data-layer]").forEach((b) => b.setAttribute("aria-pressed", String(!state.layerOff.has(b.dataset.layer))));
    showAll.hidden = !state.commOff.size && !state.layerOff.size && !state.only;
    root.querySelectorAll("[data-font]").forEach((g) => {
      const v = state.font[g.dataset.font];
      g.querySelector("output").textContent = `${Math.round(v * 100)}%`;
      g.querySelector('[data-step="-1"]').disabled = v === FONT_STEPS[0];
      g.querySelector('[data-step="1"]').disabled = v === FONT_STEPS.at(-1);
    });
    const key = `${[...state.commOff].sort()}|${[...state.layerOff].sort()}|${state.font.head}|${state.font.label}|${state.only || ""}`;
    if (key !== layoutKey) {
      layoutKey = key;
      relayout();
    }
    if (state.selected && !nodeOn(byId.get(state.selected))) select(null);
    else if (state.selected) {
      focusOn(state.selected);
      renderPanel(state.selected);
    }
    syncUrl();
  }

  // The current view as query parameters, written onto q (other parameters in q are kept).
  function viewParams(q = new URLSearchParams()) {
    state.only ? q.set("only", state.only) : q.delete("only");
    state.commOff.size ? q.set("hideCols", [...state.commOff].join(",")) : q.delete("hideCols");
    state.layerOff.size ? q.set("hideRows", [...state.layerOff].join(",")) : q.delete("hideRows");
    for (const k of ["head", "label"]) state.font[k] !== 1 ? q.set(`${k}Text`, state.font[k]) : q.delete(`${k}Text`);
    state.selected ? q.set("focus", state.selected) : q.delete("focus");
    return q;
  }
  const withQuery = (url, q) => `${url}${q.size ? `?${q}` : ""}`;
  // Keeps the address bar on the current view, so it can be shared; in an embed, also the link back to the site.
  const openLink = document.querySelector("[data-eco-open]");
  function syncUrl() {
    const q = viewParams(new URLSearchParams(location.search));
    q.delete("view"); // retired BBQS-only view: old links open the full graph
    history.replaceState(null, "", `${withQuery(location.pathname, q)}${location.hash}`);
    if (openLink) openLink.href = withQuery(ECO_URL, viewParams());
  }

  const toggle = (set, v) => (set.has(v) ? set.delete(v) : set.add(v));
  root.querySelectorAll("button[data-comm]").forEach((b) => b.addEventListener("click", () => (toggle(state.commOff, b.dataset.comm), apply())));
  root.querySelectorAll("button[data-layer]").forEach((b) => b.addEventListener("click", () => (toggle(state.layerOff, b.dataset.layer), apply())));
  root.querySelectorAll("[data-font]").forEach((g) =>
    g.querySelectorAll("[data-step]").forEach((b) =>
      b.addEventListener("click", () => {
        const k = g.dataset.font;
        state.font[k] = FONT_STEPS[Math.max(0, Math.min(FONT_STEPS.length - 1, FONT_STEPS.indexOf(state.font[k]) + +b.dataset.step))];
        apply();
      })
    )
  );
  const showAll = root.querySelector("[data-show-all]");
  showAll.addEventListener("click", () => {
    state.commOff.clear();
    state.layerOff.clear();
    setOnly(null);
    apply();
  });
  root.querySelectorAll("[data-scope]").forEach((cb) =>
    cb.addEventListener("change", () => {
      cb.checked ? state.scopes.add(cb.dataset.scope) : state.scopes.delete(cb.dataset.scope);
      apply();
    })
  );
  root.querySelector('[data-origin="neuroschema"]').addEventListener("change", (ev) => {
    state.ns = ev.target.checked;
    apply();
  });

  // ---------- hover, selection and the details panel ----------
  function focusOn(id) {
    svg.querySelectorAll(".hl").forEach((x) => x.classList.remove("hl"));
    if (!id) return svg.classList.remove("focus");
    svg.classList.add("focus");
    nodeEl.get(id).classList.add("hl");
    for (const i of adj.get(id)) {
      if (edgeEl[i].classList.contains("off")) continue;
      edgeEl[i].classList.add("hl");
      const e = D.edges[i];
      nodeEl.get(e.s === id ? e.t : e.s).classList.add("hl");
    }
  }

  const relText = (r, self) => {
    const verb = D.relations[r.relation] || r.relation.replace(/_/g, " ");
    const other = r.from === self ? r.to : r.from;
    const btn = `<button type="button" class="ep-node" data-go="${esc(other)}">${esc(byId.get(other).label)}</button>`;
    const me = `<b>${esc(byId.get(self).label)}</b>`;
    return r.from === self ? `${me} ${esc(verb)} ${btn}` : `${btn} ${esc(verb)} ${me}`;
  };
  const sourceText = (r) => {
    if (r.origin === "neuroschema") return "NeuroSchema evaluation";
    const s = (r.sources || []).map((x) => (x === "curated" ? "curated" : x === "rrid" ? "RRID" : x === "fairsharing" ? "FAIRsharing" : x));
    const v = (r.sources || []).includes("curated") ? (r.verified ? " · verified" : " · not yet verified") : "";
    return `BBQS paper (${s.join(", ")})${r.confidence ? ` · ${r.confidence} confidence` : ""}${v}`;
  };

  // NeuroSchema's evaluation of a catalog entry: grade, score, FAIR subtotal and a bar per criterion.
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : null);
  function evalCard(n) {
    const v = n.eval;
    if (!n.entry) return "";
    if (!v) return `<p class="muted small">In the catalog, not evaluated yet.</p>`;
    const rows = D.rubric
      .map((rb) => {
        const s = v.crit[rb.key];
        const pct = s == null ? 0 : Math.max(0, Math.round((100 * s) / rb.max));
        return `<div class="ev-row${s == null ? " na" : ""}${rb.fair ? " fair" : ""}" title="${esc(rb.label)}"><span class="ev-sym">${esc(rb.symbol)}</span><span class="ev-label">${esc(rb.label)}</span><span class="ev-bar"><i style="width:${pct}%"></i></span><span class="ev-num">${s == null ? "n/a" : `${s}<small>/${rb.max}</small>`}</span></div>`;
      })
      .join("");
    const meta = [v.version ? `Version ${esc(v.version.length > 26 ? v.version.slice(0, 25) + "…" : v.version)}` : null, v.lastActivity ? `last activity ${esc(fmtDate(v.lastActivity))}` : null, v.evaluatedAt ? `evaluated ${esc(fmtDate(v.evaluatedAt))}` : null].filter(Boolean).join(" · ");
    return `<div class="ev-card">
        <div class="ev-head"><span class="grade grade-${esc(v.grade)}"><b>${esc(v.grade)}</b> ${esc(v.score)}${v.partial ? "*" : ""}</span><span><b>${esc(v.score)}</b>/100 · FAIR <b>${esc(v.fair ?? "—")}</b>/${esc(D.fairMax)}</span></div>
        ${rows}
        ${v.penalty ? `<div class="ev-row ev-pen"><span class="ev-sym">P</span><span class="ev-label">${esc(v.penaltyReason || "Penalty")}</span><span class="ev-bar"></span><span class="ev-num">${esc(v.penalty)}</span></div>` : ""}
        ${meta ? `<p class="ev-meta">${meta}</p>` : ""}
        <a class="ev-link" href="/o/${encodeURIComponent(n.entry)}/#evaluation">Full evaluation and provenance →</a>
      </div>`;
  }

  function renderPanel(id) {
    const n = byId.get(id);
    const comm = (c) => D.communities[c]?.label || c;
    const links = adj.get(id).filter((i) => !edgeEl[i].classList.contains("off"));
    const hidden = adj.get(id).length - links.length;
    const items = links
      .map((i) => D.edges[i])
      .sort((a, b) => ["bridge", "within", "shared"].indexOf(a.scope) - ["bridge", "within", "shared"].indexOf(b.scope))
      .flatMap((e) =>
        e.rels
          .map((r) => `<li class="s-${e.scope}">${relText(r, id)}<small>${esc(sourceText(r))}${r.evidence ? ` — ${esc(r.evidence)}` : ""}</small></li>`)
      )
      .join("");
    panel.innerHTML = `<button type="button" class="ep-close" aria-label="Close">×</button>
      <h3>${esc(n.label)}</h3>
      ${n.name !== n.label ? `<p class="ep-meta">${esc(n.name)}</p>` : ""}
      <div class="ep-tags">
        ${n.communities.map((c, i) => `<span class="ep-tag" style="border-color:${esc(D.communities[c]?.color)}">${esc(comm(c))}${i === 0 && n.communities.length > 1 ? " (home)" : ""}</span>`).join("")}
        <span class="ep-tag">${esc(D.layers[n.layer] || n.layer)}</span>
        ${n.bbqs ? `<span class="ep-tag bbqs">In the BBQS paper</span>` : ""}
      </div>
      ${evalCard(n)}
      <p>${n.entry ? `<a href="/o/${encodeURIComponent(n.entry)}/"><b>NeuroSchema entry</b></a>` : `<span class="muted">Not in the NeuroSchema catalog yet, so not evaluated. <a href="/submit/">Submit it</a></span>`}${n.homepage ? ` · <a href="${esc(n.homepage)}" rel="noopener">Homepage ↗</a>` : ""}</p>
      <h4>${links.length} link${links.length === 1 ? "" : "s"}${hidden ? ` <span class="muted">(${hidden} hidden by filters)</span>` : ""}</h4>
      ${adj.get(id).length ? `<button type="button" class="ep-only" data-only="${esc(id)}" aria-pressed="${state.only === id}">${state.only === id ? "Show the whole graph" : "Show only these"}</button>` : ""}
      ${items ? `<ul>${items}</ul>` : `<p class="muted">No links ${hidden ? "with the current filters" : "recorded yet"}.</p>`}`;
    panel.hidden = false;
  }

  function select(id, center = false) {
    nodeEl.forEach((g) => g.classList.remove("sel"));
    state.selected = id;
    if (!id) {
      panel.hidden = true;
      focusOn(null);
    } else {
      nodeEl.get(id).classList.add("sel");
      focusOn(id);
      renderPanel(id);
      if (center) centerOn(byId.get(id));
    }
    syncUrl();
  }

  panel.addEventListener("click", (ev) => {
    if (ev.target.closest(".ep-close")) return select(null);
    const only = ev.target.closest("[data-only]");
    if (only) {
      setOnly(state.only === only.dataset.only ? null : only.dataset.only);
      return apply();
    }
    const go = ev.target.closest("[data-go]");
    if (go) select(go.dataset.go, true);
  });
  for (const [id, g] of nodeEl) {
    g.addEventListener("mouseenter", () => !state.selected && focusOn(id));
    g.addEventListener("mouseleave", () => !state.selected && focusOn(null));
    g.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (!dragged) select(state.selected === id ? null : id);
    });
    g.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        select(id);
      }
    });
  }
  document.addEventListener("keydown", (ev) => ev.key === "Escape" && state.selected && !document.querySelector("dialog[open]") && select(null));

  // ---------- search ----------
  const search = root.querySelector("[data-eco-search]");
  const findNode = (q) => {
    q = q.trim().toLowerCase();
    if (!q) return null;
    return D.nodes.find((n) => n.label.toLowerCase() === q || n.name.toLowerCase() === q) || D.nodes.find((n) => n.label.toLowerCase().startsWith(q) || n.name.toLowerCase().includes(q));
  };
  const goSearch = () => {
    const n = findNode(search.value);
    if (!n) return;
    if (!nodeOn(n)) {
      // Show what was asked for: bring its column and row back.
      state.commOff.delete(n.communities[0]);
      state.layerOff.delete(n.layer);
      if (onlySet && !onlySet.has(n.id)) setOnly(null);
      apply();
    }
    select(n.id, true);
  };
  search.addEventListener("change", goSearch);
  search.addEventListener("keydown", (ev) => ev.key === "Enter" && (ev.preventDefault(), goSearch()));

  // ---------- zoom and pan (on the SVG's viewBox) ----------
  let [W, H] = svg.getAttribute("viewBox").split(" ").slice(2).map(Number);
  let vb = { x: 0, y: 0, w: W, h: H };
  const setVb = () => svg.setAttribute("viewBox", `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
  const aspect = () => canvas.clientWidth / Math.max(1, canvas.clientHeight);
  const stage = root.querySelector(".eco-stage");
  // The graph always opens whole ("fit"), so nothing looks missing; people zoom in from there. The stage takes the
  // graph's proportions (within limits), so the fitted graph fills it instead of floating in empty space.
  // Screen margins kept clear in the fitted view: the zoom buttons on the left, the status line at the bottom.
  const PAD = { l: 58, r: 12, t: 10, b: 30 };
  let fitted = true;
  function sizeStage() {
    if (EMBED) return; // an embed fills its frame (CSS)
    const h = Math.round(((stage.clientWidth - PAD.l - PAD.r) * H) / W) + PAD.t + PAD.b;
    stage.style.height = `${Math.max(360, Math.min(h, Math.round(window.innerHeight * 0.82)))}px`;
  }
  function fit() {
    const cw = Math.max(1, canvas.clientWidth), ch = Math.max(1, canvas.clientHeight);
    const s = Math.min((cw - PAD.l - PAD.r) / W, (ch - PAD.t - PAD.b) / H);
    const w = cw / s, h = ch / s;
    // Center the graph in the area left between the margins.
    const x = -(PAD.l + (cw - PAD.l - PAD.r - W * s) / 2) / s;
    const y = -(PAD.t + (ch - PAD.t - PAD.b - H * s) / 2) / s;
    vb = { x, y, w, h };
    fitted = true;
    setVb();
  }
  function zoom(f, cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2) {
    const w = Math.min(W * 2, Math.max(160, vb.w * f));
    const k = w / vb.w;
    vb = { x: cx - (cx - vb.x) * k, y: cy - (cy - vb.y) * k, w, h: vb.h * k };
    fitted = false;
    setVb();
  }
  function centerOn(n) {
    fitted = false;
    if (vb.w > W * 0.6) zoom(Math.min(1, (H * aspect()) / vb.w));
    // With the details panel open on the right, center the node in the space left of it.
    const covered = panel.hidden ? 0 : panel.offsetWidth / Math.max(1, canvas.clientWidth);
    vb.x = n.x - vb.w * (1 - covered) / 2;
    vb.y = n.y - vb.h / 2;
    setVb();
  }
  // Node positions come from the SVG's transforms.
  for (const [id, g] of nodeEl) {
    const m = g.getAttribute("transform").match(/translate\(([\d.]+) ([\d.]+)\)/);
    Object.assign(byId.get(id), { x: +m[1], y: +m[2] });
  }
  const toSvg = (cx, cy) => {
    const r = svg.getBoundingClientRect();
    const s = Math.max(vb.w / r.width, vb.h / r.height);
    // preserveAspectRatio meet centers the viewBox: account for the letterbox.
    const ox = (r.width - vb.w / s) / 2, oy = (r.height - vb.h / s) / 2;
    return [vb.x + (cx - r.left - ox) * s, vb.y + (cy - r.top - oy) * s, s];
  };
  root.querySelector('[data-zoom="in"]').addEventListener("click", () => zoom(0.75));
  root.querySelector('[data-zoom="out"]').addEventListener("click", () => zoom(1 / 0.75));
  root.querySelector('[data-zoom="fit"]').addEventListener("click", () => fit());
  canvas.addEventListener(
    "wheel",
    (ev) => {
      if (!ev.ctrlKey && !ev.metaKey) return; // plain scrolling scrolls the page; pinch or ⌘/Ctrl zooms
      ev.preventDefault();
      const [x, y] = toSvg(ev.clientX, ev.clientY);
      zoom(Math.exp(ev.deltaY * 0.01), x, y);
    },
    { passive: false }
  );
  let drag = null, dragged = false;
  canvas.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    drag = { x: ev.clientX, y: ev.clientY, vx: vb.x, vy: vb.y, s: toSvg(ev.clientX, ev.clientY)[2] };
    dragged = false;
  });
  window.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (!dragged && Math.hypot(dx, dy) < 4) return;
    if (!dragged) canvas.classList.add("dragging");
    dragged = true;
    fitted = false;
    vb.x = drag.vx - dx * drag.s;
    vb.y = drag.vy - dy * drag.s;
    setVb();
  });
  window.addEventListener("pointerup", () => {
    drag = null;
    canvas.classList.remove("dragging");
    setTimeout(() => (dragged = false), 0);
  });
  canvas.addEventListener("click", (ev) => !dragged && !ev.target.closest(".n") && state.selected && select(null));
  // On resize: a fitted graph stays fitted; a zoomed one keeps its zoom and just widens or narrows.
  let lastAspect = aspect();
  window.addEventListener("resize", sizeStage);
  new ResizeObserver(() => {
    const a = aspect();
    if (Math.abs(a - lastAspect) < 0.01) return;
    lastAspect = a;
    if (fitted) return fit();
    vb.w = vb.h * a;
    setVb();
  }).observe(canvas);

  // ---------- export (SVG, PDF, PNG) for papers ----------
  // Exports the graph as currently filtered, at full extent (not the zoomed view), on white, with a legend.
  // With a resource selected, the export keeps the page's focus: that resource and its links stand out.
  // Everything is drawn from one scene, so the three formats match; text uses Helvetica/Arial, which PDF
  // viewers have built in, so the SVG and PDF need no embedded fonts.
  const FONT = "Helvetica, Arial, sans-serif";
  const INK = "#13213f";
  const FAINT = 0.1; // opacity of what is outside the focus, as on the page (.eco-svg.focus in style.css)
  const SCOPE_STYLE = { bridge: { stroke: "#c0392b", sw: 2.2 }, within: { stroke: "#9da1aa", sw: 1.4 }, shared: { stroke: "#c3c8ce", sw: 1, dash: [5, 4] } };
  const measureCtx = document.createElement("canvas").getContext("2d");
  // Widths are measured in both the export's font and the page's, and the wider one is used, so text fits in both.
  const pageFont = getComputedStyle(svg).fontFamily || FONT;
  const textWidth = (s, size, bold) => {
    let w = 0;
    for (const fam of [FONT, pageFont]) {
      measureCtx.font = `${bold ? "bold " : ""}${size}px ${fam}`;
      w = Math.max(w, measureCtx.measureText(s).width);
    }
    return w;
  };

  // The figure is laid out again from only what is visible, with the same grid rules as the page
  // (scripts/ecosystem.mjs layoutEcosystem), so a filtered view (hidden columns or rows) gets a tight figure
  // without empty rows or columns. The page uses it too (relayout below).
  // Text sizes (the "Headers" and "Labels" controls, 100% to 1000%). h scales the row/column headers and the top
  // margin; l scales the resource labels and the vertical spacing. Widths are measured in figureLayout: the left
  // margin fits the longest layer name, each column its community name and its longest resource label, and row
  // heights the layer names, so labels are always shown whole and never run into each other.
  const LABEL_PX = 11;
  const geom = ({ head: h, label: l }) => ({
    h, l, DX: 92, DY: Math.round(Math.max(48, 12 + 30 * l)), PAD_X: 26, PAD_Y: Math.round(Math.max(30, 10 * l)),
    LABEL_Y: Math.round(20 * l),
    LEFT: 250, TOP: Math.round(64 * h), HEAD: Math.round(18 * h), SHARED: Math.round(40 * h),
  });
  let G = geom(state.font);
  const HEAD_PX = 22; // row (layer) and column (community) headers, at text size 100%; resource labels are 11
  function figureLayout() {
    const nodes = D.nodes.filter(nodeOn);
    const edges = D.edges.map((e, i) => ({ ...e, i })).filter(edgeOn);
    const comms = Object.keys(D.communities).filter((c) => nodes.some((n) => n.communities[0] === c));
    const layers = Object.keys(D.layers).filter((l) => nodes.some((n) => n.layer === l));
    const cell = (l, c) => nodes.filter((n) => n.layer === l && n.communities[0] === c).sort((a, b) => Number(b.bbqs) - Number(a.bbqs) || a.label.localeCompare(b.label));
    const cols = Object.fromEntries(comms.map((c) => [c, Math.min(6, Math.max(1, Math.ceil(Math.sqrt(Math.max(...layers.map((l) => cell(l, c).length)) * 1.4))))]));
    const colX = {}, rowY = {}, pos = new Map();
    // Row and column headers grow with the text size: the left margin fits the longest layer name, and a column is
    // at least as wide as its community name, so large headers never run into each other.
    const headSize = HEAD_PX * G.h;
    G.LEFT = Math.max(G.LEFT, Math.ceil(Math.max(0, ...layers.map((l) => textWidth(D.layers[l], headSize, true) * 1.1))) + 40);
    // Spacing between resources in a column: wide enough for its longest label, whole (measured in Helvetica; the
    // page's font runs a little wider, hence the margin).
    const dx = Object.fromEntries(comms.map((c) => [c, Math.ceil(Math.max(G.DX, ...nodes.filter((n) => n.communities[0] === c).map((n) => textWidth(n.label, LABEL_PX * G.l) * 1.12 + 14)))]));
    let x = G.LEFT;
    for (const c of comms) {
      const head = textWidth(D.communities[c].label, headSize, true) * 1.12 + 24;
      colX[c] = { x, w: Math.max(cols[c] * dx[c] + 2 * G.PAD_X, Math.ceil(head)) };
      x += colX[c].w;
    }
    let y = G.TOP;
    for (const l of layers) {
      const rows = Math.max(1, ...comms.map((c) => Math.ceil(cell(l, c).length / cols[c])));
      // At least as tall as its layer name, so large row headers don't overlap.
      rowY[l] = { y, h: Math.max(rows * G.DY + 2 * G.PAD_Y - 14, Math.ceil(headSize * 1.6)) };
      y += rowY[l].h;
    }
    for (const l of layers)
      for (const c of comms) {
        const ns = cell(l, c), k = cols[c], d = dx[c];
        // Center each row of resources in its column.
        const x0 = colX[c].x + (colX[c].w - k * d) / 2;
        ns.forEach((n, i) => {
          const row = Math.floor(i / k), inRow = Math.min(k, ns.length - row * k);
          pos.set(n.id, { x: Math.round(x0 + (k - inRow) * (d / 2) + d / 2 + (i % k) * d), y: Math.round(rowY[l].y + G.PAD_Y + row * G.DY + 6) });
        });
      }
    return { nodes, edges, comms, layers, colX, rowY, pos, width: x + 16, height: y + 10 };
  }
  // Same gentle bow as the page's edges.
  function bowed(a, b, i) {
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
    const bow = Math.min(90, d * 0.16) * (i % 2 ? 1 : -1);
    return { x0: a.x, y0: a.y, cx: Math.round((a.x + b.x) / 2 - (dy / d) * bow), cy: Math.round((a.y + b.y) / 2 + (dx / d) * bow), x1: b.x, y1: b.y };
  }

  // Hiding a column or row lays the page's graph out again from what is left (the export's layout), so the figure
  // closes up instead of keeping empty space: the frame is redrawn, nodes and links move, and the view is refitted.
  // The page always lays itself out here on load (the server's layout is the fallback without JavaScript), so the
  // headers' size can set column widths and the left margin.
  let layoutKey = null;
  const frame = svg.querySelector(".eco-frame");
  function relayout() {
    G = geom(state.font);
    svg.style.setProperty("--eco-fs", state.font.label);
    svg.style.setProperty("--eco-head", `${HEAD_PX * state.font.head}px`);
    nodeEl.forEach((g, id) => {
      const t = g.querySelector("text");
      t.textContent = byId.get(id).label;
    });
    const F = figureLayout();
    const { LEFT, TOP } = G;
    frame.innerHTML =
      F.comms.filter((c) => D.communities[c].crossCutting).map((c) => `<rect class="eco-shared-col" x="${F.colX[c].x}" y="${TOP - G.SHARED}" width="${F.colX[c].w}" height="${F.height - TOP + G.SHARED - 6}"/>`).join("") +
      F.layers.map((l, i) => `${i % 2 === 0 ? `<rect class="eco-band" x="${LEFT - 6}" y="${F.rowY[l].y}" width="${F.width - LEFT}" height="${F.rowY[l].h}"/>` : ""}<text class="eco-layer" x="${LEFT - 18}" y="${F.rowY[l].y + F.rowY[l].h / 2}" text-anchor="end" dominant-baseline="middle">${esc(D.layers[l])}</text>`).join("") +
      F.comms.map((c) => `<text class="eco-comm" data-comm="${esc(c)}" x="${F.colX[c].x + F.colX[c].w / 2}" y="${TOP - G.HEAD}" text-anchor="middle" fill="${esc(D.communities[c].color)}">${esc(D.communities[c].label)}</text>`).join("");
    for (const [id, p] of F.pos) {
      nodeEl.get(id).setAttribute("transform", `translate(${p.x} ${p.y})${G.l !== 1 ? ` scale(${G.l})` : ""}`);
      Object.assign(byId.get(id), p);
    }
    D.edges.forEach((e, i) => {
      const a = F.pos.get(e.s), b = F.pos.get(e.t);
      if (!a || !b) return;
      const p = bowed(a, b, i);
      edgeEl[i].setAttribute("d", `M${p.x0} ${p.y0}Q${p.cx} ${p.cy} ${p.x1} ${p.y1}`);
    });
    W = F.width;
    H = F.height;
    svg.setAttribute("width", W);
    svg.setAttribute("height", H);
    sizeStage();
    fit();
  }

  function buildScene() {
    G = geom(state.font);
    const s = G.l; // resources, links and the legend follow the resource labels' size
    const lineStyle = (scope) => { const st = SCOPE_STYLE[scope]; return { ...st, sw: st.sw * s, dash: st.dash?.map((d) => d * s) }; };
    const LEGEND_H = Math.round(56 * s);
    const F = figureLayout();
    const items = [];
    for (const c of F.comms) if (D.communities[c].crossCutting) items.push({ t: "rect", x: F.colX[c].x, y: G.TOP - G.SHARED, w: F.colX[c].w, h: F.height - G.TOP + G.SHARED - 6, fill: "#faf5ea" });
    F.layers.forEach((l, i) => {
      if (i % 2 === 0) items.push({ t: "rect", x: G.LEFT - 6, y: F.rowY[l].y, w: F.width - G.LEFT, h: F.rowY[l].h, fill: "#f4f2ec" });
      items.push({ t: "text", x: G.LEFT - 18, y: F.rowY[l].y + F.rowY[l].h / 2 + 7 * G.h, size: HEAD_PX * G.h, bold: true, anchor: "end", fill: INK, text: D.layers[l] });
    });
    for (const c of F.comms) items.push({ t: "text", x: F.colX[c].x + F.colX[c].w / 2, y: G.TOP - G.HEAD, size: HEAD_PX * G.h, bold: true, anchor: "middle", fill: D.communities[c].color, text: D.communities[c].label });
    // A selected resource (the page's focus) is exported as the page shows it: the resource, its links and the
    // resources they reach at full strength, everything else faint. Faint items are drawn first, so they stay under.
    const focus = state.selected && F.pos.has(state.selected) ? state.selected : null;
    const hlEdge = (e) => !focus || e.s === focus || e.t === focus;
    const hlNodes = focus ? new Set([focus, ...F.edges.filter(hlEdge).map((e) => (e.s === focus ? e.t : e.s))]) : null;
    const hlNode = (n) => !focus || hlNodes.has(n.id);
    const faint = (on) => (on ? {} : { opacity: FAINT });
    // Edges under nodes; bridges drawn last so they stay visible.
    const order = { shared: 0, within: 1, bridge: 2 };
    [...F.edges].sort((a, b) => hlEdge(a) - hlEdge(b) || order[a.scope] - order[b.scope]).forEach((e) => {
      const st = lineStyle(e.scope);
      if (focus && hlEdge(e)) st.sw = Math.max(st.sw, 2.6 * s);
      items.push({ t: "path", ...bowed(F.pos.get(e.s), F.pos.get(e.t), e.i), ...st, ...faint(hlEdge(e)) });
    });
    for (const n of [...F.nodes].sort((a, b) => hlNode(a) - hlNode(b))) {
      const { x, y } = F.pos.get(n.id);
      const color = D.communities[n.communities[0]]?.color || "#888888";
      const dim = faint(hlNode(n));
      items.push(n.entry ? { t: "circle", cx: x, cy: y, r: 7.5 * s, fill: color, ...dim } : { t: "circle", cx: x, cy: y, r: 6.5 * s, fill: "#ffffff", stroke: color, sw: 2.5 * s, ...dim });
      items.push({ t: "text", x, y: y + G.LABEL_Y, size: LABEL_PX * s, anchor: "middle", fill: INK, halo: 3 * s, text: n.label, ...dim });
    }
    // Legend along the bottom: only the entries that appear in this figure. It grows with the text size.
    const H = F.height, W = F.width;
    let lx = G.LEFT;
    const ly = H + 26 * s;
    const legendText = (t) => {
      items.push({ t: "text", x: lx, y: ly + 4 * s, size: 12 * s, anchor: "start", fill: INK, text: t });
      lx += textWidth(t, 12 * s) + 28 * s;
    };
    if (F.nodes.some((n) => n.entry)) items.push({ t: "circle", cx: lx + 6 * s, cy: ly, r: 6 * s, fill: "#5d6680" }), (lx += 18 * s), legendText("In the NeuroSchema catalog");
    if (F.nodes.some((n) => !n.entry)) items.push({ t: "circle", cx: lx + 6 * s, cy: ly, r: 5 * s, fill: "#ffffff", stroke: "#5d6680", sw: 2.2 * s }), (lx += 18 * s), legendText("Not in the NeuroSchema catalog");
    for (const [scope, label] of [["bridge", "Cross-community bridge"], ["within", "Within community"], ["shared", "Link to shared infrastructure"]]) {
      if (!F.edges.some((e) => e.scope === scope)) continue;
      items.push({ t: "path", x0: lx, y0: ly, cx: lx + 13 * s, cy: ly, x1: lx + 26 * s, y1: ly, ...lineStyle(scope) });
      lx += 34 * s;
      legendText(label);
    }
    const counts = `${F.nodes.length} resources, ${F.edges.length} links.`;
    items.push({ t: "text", x: G.LEFT, y: ly + 24 * s, size: 10 * s, anchor: "start", fill: "#5d6680", text: counts });
    // Credit, bottom right: where the figure was generated, with the date.
    const host = D.site?.host || "neuroschema.org";
    const credit = `Generated from ${host} on ${new Date().toISOString().slice(0, 10)}`;
    const creditW = textWidth(credit, 11 * s, true);
    // Wide enough for the legend and both footnotes, when few columns are shown.
    const w = Math.max(W, Math.ceil(lx + 16), Math.ceil(G.LEFT + textWidth(counts, 10 * s) + 32 + creditW + 16));
    items.push({ t: "text", x: w - 16, y: ly + 24 * s, size: 11 * s, bold: true, anchor: "end", fill: "#13264f", text: credit });
    return { w, h: H + LEGEND_H, items };
  }

  // ----- SVG -----
  const xmlEsc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  function sceneToSvg(sc) {
    const out = sc.items.map((it) => {
      const op = it.opacity != null ? ` opacity="${it.opacity}"` : "";
      if (it.t === "rect") return `<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" fill="${it.fill}"/>`;
      if (it.t === "path") return `<path d="M${it.x0} ${it.y0}Q${it.cx} ${it.cy} ${it.x1} ${it.y1}" fill="none" stroke="${it.stroke}" stroke-width="${it.sw}"${it.dash ? ` stroke-dasharray="${it.dash.join(" ")}"` : ""}${op}/>`;
      if (it.t === "circle") return `<circle cx="${it.cx}" cy="${it.cy}" r="${it.r}" fill="${it.fill}"${it.stroke ? ` stroke="${it.stroke}" stroke-width="${it.sw}"` : ""}${op}/>`;
      const a = it.anchor === "middle" ? "middle" : it.anchor === "end" ? "end" : "start";
      return `<text x="${it.x}" y="${it.y}" font-size="${it.size}"${it.bold ? ' font-weight="bold"' : ""} text-anchor="${a}" fill="${it.fill}"${it.halo ? ` stroke="#ffffff" stroke-width="${it.halo}" stroke-linejoin="round" paint-order="stroke"` : ""}${op}>${xmlEsc(it.text)}</text>`;
    });
    return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sc.w} ${sc.h}" width="${sc.w}" height="${sc.h}" font-family="${FONT}"><rect width="100%" height="100%" fill="#ffffff"/>${out.join("")}</svg>\n`;
  }

  // ----- PDF (vector; one page, 1 unit = 1 pt; Helvetica and Helvetica-Bold, WinAnsi) -----
  function sceneToPdf(sc) {
    const f = (v) => (Math.round(v * 100) / 100).toString();
    const rgb = (hex) => {
      const h = hex.replace("#", "");
      const n = h.length === 3 ? h.split("").map((c) => parseInt(c + c, 16)) : [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
      return n.map((x) => f(x / 255)).join(" ");
    };
    const pdfStr = (s) =>
      [...s]
        .map((ch) => {
          const c = ch.charCodeAt(0);
          if (ch === "…") return "\\205";
          if (ch === "−" || ch === "–") return "\\226";
          if (ch === "(" || ch === ")" || ch === "\\") return "\\" + ch;
          if (c < 32 || c > 126) return c >= 160 && c <= 255 ? "\\" + c.toString(8) : "?";
          return ch;
        })
        .join("");
    const ops = [`1 0 0 -1 0 ${f(sc.h)} cm`, "1 1 1 rg", `0 0 ${f(sc.w)} ${f(sc.h)} re f`];
    const K = 0.5523;
    for (const it of sc.items) {
      // Faint items (outside the focus) are drawn with the /GS1 graphics state, which sets their opacity.
      const dim = it.opacity != null && it.opacity < 1;
      if (dim) ops.push("q /GS1 gs");
      if (it.t === "rect") ops.push(`${rgb(it.fill)} rg ${f(it.x)} ${f(it.y)} ${f(it.w)} ${f(it.h)} re f`);
      else if (it.t === "path") {
        // Quadratic to cubic: control points two thirds of the way to the quadratic control point.
        const c1x = it.x0 + (2 / 3) * (it.cx - it.x0), c1y = it.y0 + (2 / 3) * (it.cy - it.y0);
        const c2x = it.x1 + (2 / 3) * (it.cx - it.x1), c2y = it.y1 + (2 / 3) * (it.cy - it.y1);
        ops.push(`${rgb(it.stroke)} RG ${f(it.sw)} w ${it.dash ? `[${it.dash.join(" ")}] 0 d` : "[] 0 d"} ${f(it.x0)} ${f(it.y0)} m ${f(c1x)} ${f(c1y)} ${f(c2x)} ${f(c2y)} ${f(it.x1)} ${f(it.y1)} c S`);
      } else if (it.t === "circle") {
        const { cx, cy, r } = it, k = K * r;
        const shape = `${f(cx + r)} ${f(cy)} m ${f(cx + r)} ${f(cy + k)} ${f(cx + k)} ${f(cy + r)} ${f(cx)} ${f(cy + r)} c ${f(cx - k)} ${f(cy + r)} ${f(cx - r)} ${f(cy + k)} ${f(cx - r)} ${f(cy)} c ${f(cx - r)} ${f(cy - k)} ${f(cx - k)} ${f(cy - r)} ${f(cx)} ${f(cy - r)} c ${f(cx + k)} ${f(cy - r)} ${f(cx + r)} ${f(cy - k)} ${f(cx + r)} ${f(cy)} c`;
        ops.push(`[] 0 d ${rgb(it.fill)} rg ${it.stroke ? `${rgb(it.stroke)} RG ${f(it.sw)} w ${shape} b` : `${shape} f`}`);
      } else {
        const wdt = textWidth(it.text, it.size, it.bold);
        const x = it.anchor === "middle" ? it.x - wdt / 2 : it.anchor === "end" ? it.x - wdt : it.x;
        const font = it.bold ? "/F2" : "/F1";
        const run = (mode) => `BT ${font} ${f(it.size)} Tf ${mode} Tr 1 0 0 -1 ${f(x)} ${f(it.y)} Tm (${pdfStr(it.text)}) Tj ET`;
        // A white halo under node labels keeps them readable over edges, as on the page.
        if (it.halo) ops.push(`1 1 1 RG ${f(it.halo)} w 1 j [] 0 d ${run(1)}`);
        ops.push(`${rgb(it.fill)} rg ${run(0)}`);
      }
      if (dim) ops.push("Q");
    }
    const content = ops.join("\n");
    const objs = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(sc.w)} ${f(sc.h)}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> /ExtGState << /GS1 << /Type /ExtGState /ca ${FAINT} /CA ${FAINT} >> >> >> /Contents 4 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
      `<< /Title (${pdfStr("NeuroSchema ecosystem graph")}) /Producer (NeuroSchema) /CreationDate (D:${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z) >>`,
    ];
    let pdf = "%PDF-1.4\n";
    const offsets = [];
    objs.forEach((o, i) => {
      offsets.push(pdf.length);
      pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${objs.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    // Every character above is ASCII (non-ASCII text is written as octal escapes), so length = bytes.
    return new Blob([pdf], { type: "application/pdf" });
  }

  // ----- PNG (rendered from the SVG; as large as browsers' canvas limits allow, up to 3×) -----
  function sceneToPng(sc) {
    const scale = Math.min(3, Math.sqrt(16e6 / (sc.w * sc.h)));
    const img = new Image();
    const url = URL.createObjectURL(new Blob([sceneToSvg(sc)], { type: "image/svg+xml" }));
    return new Promise((resolve, reject) => {
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = Math.round(sc.w * scale);
        c.height = Math.round(sc.h * scale);
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG export failed"))), "image/png");
      };
      img.onerror = () => reject(new Error("PNG export failed"));
      img.src = url;
    });
  }

  const download = (blob, ext) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `neuroschema-ecosystem${state.selected ? `-${state.selected}` : ""}.${ext}`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  root.querySelectorAll("[data-export]").forEach((b) =>
    b.addEventListener("click", async () => {
      const fmt = b.dataset.export;
      const sc = buildScene();
      try {
        if (fmt === "svg") download(new Blob([sceneToSvg(sc)], { type: "image/svg+xml" }), "svg");
        else if (fmt === "pdf") download(sceneToPdf(sc), "pdf");
        else download(await sceneToPng(sc), "png");
      } catch (err) {
        status.textContent = err.message;
      }
    })
  );
  // ---------- embed (snippets for showing this view on another site) ----------
  const dialog = root.parentNode.querySelector("[data-embed-dialog]");
  const embedOpen = root.querySelector("[data-embed-open]");
  if (dialog && embedOpen && dialog.showModal) {
    const code = (k) => dialog.querySelector(`[data-embed-code="${k}"]`);
    const htmlAttr = (v) => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    embedOpen.addEventListener("click", () => {
      const brand = D.site?.name || "NeuroSchema";
      // The picture shows one resource with its links (the "only" one, else the selected one), or the whole graph.
      const one = [state.only, state.selected].find((id) => id && adj.get(id).length) || null;
      const label = one ? byId.get(one).label : null;
      const q = viewParams();
      code("iframe").value = `<iframe src="${htmlAttr(withQuery(`${ECO_URL}embed/`, q))}" title="${htmlAttr(label ? `${label} in the ${brand} ecosystem graph` : `${brand} ecosystem graph`)}" width="100%" height="520" style="border:1px solid #d9d6cc;border-radius:8px" loading="lazy"></iframe>`;
      const alt = label ? `${label} and the standards, archives and vocabularies it connects to (${brand})` : `The neuroscience data standards ecosystem (${brand})`;
      code("image").value = `<a href="${htmlAttr(withQuery(ECO_URL, q))}"><img src="${htmlAttr(`${ECO_URL}figure/${one ? encodeURIComponent(one) : "all"}.svg`)}" alt="${htmlAttr(alt)}"></a>`;
      dialog.querySelector("[data-embed-note]").textContent = one
        ? `The picture shows ${label} and what it links to. It doesn't follow hidden columns, rows or link filters.`
        : "The picture shows the whole graph. Select a resource first for a picture of it and what it links to. It doesn't follow hidden columns, rows or link filters.";
      dialog.showModal();
    });
    dialog.querySelectorAll("[data-copy]").forEach((b) =>
      b.addEventListener("click", async () => {
        const ta = document.getElementById(b.dataset.copy);
        ta.select();
        try {
          await navigator.clipboard.writeText(ta.value);
          b.textContent = "Copied";
        } catch {
          b.textContent = "Press ⌘/Ctrl + C";
        }
        setTimeout(() => (b.textContent = "Copy"), 1800);
      })
    );
    // A click on the backdrop closes it.
    dialog.addEventListener("click", (ev) => ev.target === dialog && dialog.close());
  } else if (embedOpen) embedOpen.closest(".eco-export").hidden = true;

  // For scripted checks: window.__ecoExport("svg" | "pdf" | "png") returns the file as text (PNG as a data URL).
  window.__ecoExport = async (fmt) => {
    const sc = buildScene();
    if (fmt === "svg") return sceneToSvg(sc);
    if (fmt === "pdf") return sceneToPdf(sc).text();
    const b = await sceneToPng(sc);
    return new Promise((r) => {
      const fr = new FileReader();
      fr.onload = () => r(fr.result);
      fr.readAsDataURL(b);
    });
  };

  sizeStage();
  fit();
  apply();
  const f = params.get("focus");
  if (f && byId.has(f) && nodeOn(byId.get(f))) select(f, true);
})();
