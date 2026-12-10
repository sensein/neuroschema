// Ecosystem graph (/ecosystem/): filters, hover and selection, details panel, search, zoom and pan.
// The SVG is rendered on the server (scripts/ecosystem.mjs); this script only adds interaction.
(() => {
  const root = document.querySelector("[data-eco]");
  const dataEl = document.getElementById("eco-data");
  if (!root || !dataEl) return;
  const D = JSON.parse(dataEl.textContent);
  const svg = root.querySelector(".eco-svg");
  const canvas = root.querySelector("[data-eco-canvas]");
  const panel = root.querySelector("[data-eco-panel]");
  const status = root.querySelector("[data-eco-status]");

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
  const state = {
    view: params.get("view") === "bbqs" ? "bbqs" : "all",
    commOff: new Set(),
    scopes: new Set(["bridge", "within", "shared"]),
    ns: true,
    selected: null,
  };
  const nodeOn = (n) => (state.view === "all" || n.bbqs) && !state.commOff.has(n.communities[0]);
  const edgeOn = (e) =>
    state.scopes.has(e.scope) &&
    (state.view === "bbqs" ? e.bbqs : e.bbqs || (e.ns && state.ns)) &&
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
    status.textContent = `Showing ${nn} resource${nn === 1 ? "" : "s"} and ${ne} link${ne === 1 ? "" : "s"}${state.view === "bbqs" ? " from the BBQS standards paper" : ""}`;
    root.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === state.view)));
    const nsBox = root.querySelector('[data-origin="neuroschema"]');
    nsBox.disabled = state.view === "bbqs";
    nsBox.closest("label").style.opacity = state.view === "bbqs" ? ".45" : "";
    if (state.selected && !nodeOn(byId.get(state.selected))) select(null);
    else if (state.selected) {
      focusOn(state.selected);
      renderPanel(state.selected);
    }
    const q = new URLSearchParams(location.search);
    state.view === "bbqs" ? q.set("view", "bbqs") : q.delete("view");
    state.selected ? q.set("focus", state.selected) : q.delete("focus");
    history.replaceState(null, "", `${location.pathname}${q.size ? `?${q}` : ""}${location.hash}`);
  }

  root.querySelectorAll("[data-view]").forEach((b) =>
    b.addEventListener("click", () => {
      state.view = b.dataset.view;
      apply();
    })
  );
  root.querySelectorAll("[data-comm]").forEach((b) => {
    if (b.tagName !== "BUTTON") return;
    b.addEventListener("click", () => {
      const c = b.dataset.comm;
      state.commOff.has(c) ? state.commOff.delete(c) : state.commOff.add(c);
      b.setAttribute("aria-pressed", String(!state.commOff.has(c)));
      apply();
    });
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
          .filter((r) => state.view === "all" || r.origin === "bbqs")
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
      <p>${n.entry ? `<a href="/o/${encodeURIComponent(n.entry)}/"><b>NeuroSchema entry</b></a>${n.grade ? ` · grade ${esc(n.grade)} (${esc(n.score)})` : ""}` : `<span class="muted">Not in the NeuroSchema catalog yet. <a href="/submit/">Submit it</a></span>`}${n.homepage ? ` · <a href="${esc(n.homepage)}" rel="noopener">Homepage ↗</a>` : ""}</p>
      <h4>${links.length} link${links.length === 1 ? "" : "s"}${hidden ? ` <span class="muted">(${hidden} hidden by filters)</span>` : ""}</h4>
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
    const q = new URLSearchParams(location.search);
    id ? q.set("focus", id) : q.delete("focus");
    history.replaceState(null, "", `${location.pathname}${q.size ? `?${q}` : ""}${location.hash}`);
  }

  panel.addEventListener("click", (ev) => {
    if (ev.target.closest(".ep-close")) return select(null);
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
  document.addEventListener("keydown", (ev) => ev.key === "Escape" && state.selected && select(null));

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
      // Show what was asked for: leave the BBQS view or turn its community back on.
      if (state.view === "bbqs" && !n.bbqs) state.view = "all";
      state.commOff.delete(n.communities[0]);
      root.querySelector(`button[data-comm="${CSS.escape(n.communities[0])}"]`)?.setAttribute("aria-pressed", "true");
      apply();
    }
    select(n.id, true);
  };
  search.addEventListener("change", goSearch);
  search.addEventListener("keydown", (ev) => ev.key === "Enter" && (ev.preventDefault(), goSearch()));

  // ---------- zoom and pan (on the SVG's viewBox) ----------
  const [W, H] = svg.getAttribute("viewBox").split(" ").slice(2).map(Number);
  let vb = { x: 0, y: 0, w: W, h: H };
  const setVb = () => svg.setAttribute("viewBox", `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
  const aspect = () => canvas.clientWidth / Math.max(1, canvas.clientHeight);
  // Fit: the whole graph; start: full height from the left edge, so labels are readable.
  function fit(all) {
    const a = aspect();
    if (all) {
      vb = W / H > a ? { x: 0, y: (H - W / a) / 2, w: W, h: W / a } : { x: (W - H * a) / 2, y: 0, w: H * a, h: H };
    } else {
      vb = { x: 0, y: 0, w: H * a, h: H };
      if (vb.w > W) return fit(true);
    }
    setVb();
  }
  function zoom(f, cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2) {
    const w = Math.min(W * 2, Math.max(160, vb.w * f));
    const k = w / vb.w;
    vb = { x: cx - (cx - vb.x) * k, y: cy - (cy - vb.y) * k, w, h: vb.h * k };
    setVb();
  }
  function centerOn(n) {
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
  root.querySelector('[data-zoom="fit"]').addEventListener("click", () => fit(true));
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
  let lastAspect = aspect();
  new ResizeObserver(() => {
    const a = aspect();
    if (Math.abs(a - lastAspect) < 0.01) return;
    vb.w = vb.h * a;
    lastAspect = a;
    setVb();
  }).observe(canvas);

  fit(false);
  apply();
  const f = params.get("focus");
  if (f && byId.has(f) && nodeOn(byId.get(f))) select(f, true);
})();
