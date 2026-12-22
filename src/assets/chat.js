// Recommendation chat (/recommend/ask/), in the style of a chat assistant: chats in a sidebar, a centered
// conversation, and a composer at the bottom. Each turn goes through the mode controller (assistant/controller.js):
// Standard (built-in rules), Local AI (WebGPU, llm.js) or the person's own provider token (providers.js), one planner
// per turn with a one-time rules fallback; answers are rendered from /assist.json facts, and discovery questions use
// engine.js. ?assistant=legacy serves the previous engine.js path. Chats are kept in this browser's local storage only.
(() => {
  const app = document.querySelector("[data-chatapp]");
  if (!app) return;
  // Load the modules with the same cache-busting version as this script.
  const V = (document.currentScript?.src || "").split("?")[1] || "";
  const mod = (name) => import(`/assets/${name}${V ? `?${V}` : ""}`);
  const enginePromise = mod("engine.js").then((m) => m.loadEngine());
  const llmPromise = mod("llm.js");
  const providersPromise = mod("providers.js");
  const plannerPromise = mod("planner.js");
  // Questions whose meaning is known in advance (example buttons): no planner call for them.
  const knownQuestions = new Set();
  const planCache = new Map();
  let planFailures = 0, plannerOff = false;
  const understanding = () => { try { return localStorage.getItem("ai-understanding") !== "off"; } catch { return true; } };

  const $ = (s, r = app) => r.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const log = $("[data-chat-log]"), scroller = $("[data-chat-scroll]"), empty = $("[data-chat-empty]"), list = $("[data-chat-list]");
  const form = $("[data-chat-form]"), input = form.elements.q, sendBtn = $(".cg-send");
  const KIND = { ontology: "Ontology", schema: "Schema", vocabulary: "Vocabulary", atlas: "Atlas", "data-standard": "Data standard", "knowledge-base": "Knowledge base" };
  const LABEL = { maintained: "Actively maintained", open_license: "Open license", used: "Used by other projects" };
  const MAX_CHATS = 30, MAX_MESSAGES = 60;
  let chatId = null, history = [], busy = false, chats = [];
  const store = {
    get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  const localChats = () => store.get("chats-local", []);
  const saveLocal = (all) => store.set("chats-local", all.slice(0, MAX_CHATS).map((c) => ({ ...c, messages: c.messages.slice(-MAX_MESSAGES) })));

  // ---------- layout helpers ----------
  const atBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  const toBottom = (force) => { if (force || atBottom()) scroller.scrollTop = scroller.scrollHeight; };
  const grow = () => { input.style.height = "auto"; input.style.height = `${Math.min(input.scrollHeight, 200)}px`; };
  input.addEventListener("input", grow);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
  const setEmpty = (on) => { empty.hidden = !on; log.hidden = on; };
  $("[data-chat-menu]").addEventListener("click", (e) => {
    const open = !app.classList.contains("side-open");
    app.classList.toggle("side-open", open);
    e.currentTarget.setAttribute("aria-expanded", String(open));
  });

  // ---------- messages ----------
  const linkify = (text, items) => {
    let html = esc(text).replace(/\n{2,}/g, "</p><p>").replace(/\n/g, "<br>");
    for (const x of items || []) {
      for (const n of [x.acronym, x.name].filter(Boolean).sort((a, b) => b.length - a.length)) {
        const rx = new RegExp(`(^|[^\\w>/])(${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![\\w<])`, "g");
        if (rx.test(html)) { html = html.replace(rx, `$1<a href="/o/${esc(x.id)}/">$2</a>`); break; }
      }
    }
    return `<p>${html}</p>`;
  };
  const card = (x, i) => `<a class="cg-rec" href="/o/${esc(x.id)}/">
      <span class="cg-rec-n">${i + 1}</span>
      <span class="cg-rec-body"><span class="cg-rec-title"><b>${esc(x.acronym || x.name)}</b>${x.acronym ? ` <span>${esc(x.name)}</span>` : ""}</span>
        <span class="cg-rec-why">${(x.why || []).slice(0, 3).map(esc).join(" · ")}</span></span>
      ${x.grade ? `<span class="grade grade-${esc(x.grade)}"><b>${esc(x.grade)}</b><small>${x.score}</small></span>` : `<span class="muted small" title="Scored in the next evaluation run">Not evaluated yet</span>`}
    </a>`;
  // Linked resources that aren't in the catalog (from a "what connects to X" question).
  function othersHtml(c) {
    const o = (c && c.found && c.others) || [];
    if (!o.length) return "";
    return `<details class="cg-more"><summary>Also linked to ${esc(c.resource.label)}, not in the catalog (${o.length})</summary><ul class="cg-others">${o.map((x) => `<li>${x.homepage ? `<a href="${esc(x.homepage)}" rel="noopener">${esc(x.label)}</a>` : `<b>${esc(x.label)}</b>`} <small>${esc((x.relations || []).join("; "))} · ${esc(x.source || "")}</small></li>`).join("")}</ul></details>`;
  }
  // A picture of the graph for connection answers (prebuilt SVGs under /ecosystem/snap/), inlined so the site's CSS
  // styles it; clicking it opens the interactive graph.
  function snapHtml(c) {
    if (!c || !c.found) return "";
    const id = c.overview ? "all" : c.resource.id;
    const href = c.overview ? "/ecosystem/" : `/ecosystem/?focus=${encodeURIComponent(id)}`;
    const label = c.overview ? "The whole ecosystem graph" : `${c.resource.label} and the resources linked to it`;
    return `<figure class="cg-snap"><a href="${href}" data-snap="/ecosystem/snap/${encodeURIComponent(id)}.svg" aria-label="${esc(label)}: open the interactive graph"></a>
      <figcaption>${esc(label)} · <a href="${href}">Open the interactive graph →</a></figcaption></figure>`;
  }
  const snapCache = new Map();
  function loadSnaps(el) {
    for (const a of el.querySelectorAll("[data-snap]")) {
      const url = a.dataset.snap;
      if (!snapCache.has(url)) snapCache.set(url, fetch(url).then((r) => (r.ok ? r.text() : "")).catch(() => ""));
      snapCache.get(url).then((svg) => {
        if (svg.startsWith("<svg")) a.innerHTML = svg;
        else a.closest(".cg-snap")?.remove();
      });
    }
  }
  // People cards for credit answers ("who added NIfTI?", "what has Yaroslav contributed?", "who are the contributors?").
  function peopleHtml(cr) {
    const ps = (cr && cr.people) || [];
    if (!ps.length) return "";
    const face = (p) => p.github ? `<img src="https://github.com/${encodeURIComponent(p.github)}.png?size=72" alt="" width="36" height="36" loading="lazy">` : `<span class="cg-initials">${esc((p.name || "?").split(/\s+/).map((w) => w[0]).slice(0, 2).join(""))}</span>`;
    const head = cr.mode === "resource" ? `Credited for ${esc(cr.resource?.label || "this resource")}` : cr.mode === "person" ? "Contributor" : "Contributors";
    return `<div class="cg-recs cg-people"><div class="cg-recs-head"><span>${head}</span><a href="/contributors/">All contributors →</a></div>
      ${ps.map((p) => `<a class="cg-person" href="${esc(p.profile)}">${face(p)}<span><b>${esc(p.name || "@" + p.github)}</b>${p.github && p.name ? ` <small>@${esc(p.github)}</small>` : ""}<small>${p.added} added · ${p.updated} updated${p.first ? ` · since ${esc(new Date(p.first).toLocaleDateString("en-US", { month: "short", year: "numeric" }))}` : ""}</small></span></a>`).join("")}</div>`;
  }
  // "Grade B or better"; there is no grade above A, so A reads just "Grade A".
  const gradeLabel = (g) => (g === "A" ? "Grade A" : `Grade ${g} or better`);
  // Comparison table for "X vs Y", or for the top matches of a ranked comparison (any number of columns).
  function compareHtml(c) {
    if (!c) return "";
    const cols = c.cols || [c.a, c.b];
    const names = cols.map((x) => x.label);
    const head = names.length === 2 ? `${esc(names[0])} and ${esc(names[1])} side by side` : `${names.map(esc).join(", ")} side by side`;
    return `<div class="cg-recs"><div class="cg-recs-head"><span>${head}</span></div>
      <div class="cg-ai-table-wrap"><table class="cg-ai-table"><thead><tr><th scope="col"><span class="sr">Fact</span></th>${cols.map((x) => `<th scope="col"><a href="/o/${esc(x.id)}/">${esc(x.label)}</a></th>`).join("")}</tr></thead>
      <tbody>${c.rows.map(([k, ...vs]) => `<tr><th scope="row">${esc(k)}</th>${vs.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
      ${c.link ? `<p class="cg-graph-link">In the ecosystem graph: ${esc(c.link)}</p>` : ""}</div>`;
  }
  // Example questions (help, greetings, clarifying questions): clicking one puts it in the message box.
  const examplesHtml = (xs) => (xs && xs.length ? `<div class="cg-ai-examples" role="group" aria-label="Example questions">${xs.map((q) => `<button type="button" class="cg-ai-example" data-fill="${esc(q)}">${esc(q)}</button>`).join("")}</div>` : "");
  const linksHtml = (ls) => (ls && ls.length ? `<p class="cg-ai-links">${ls.map((l) => `<a href="${esc(l.href)}">${esc(l.label)} →</a>`).join("")}</p>` : "");
  // A deterministic list ("list all ontologies"): grouped, first 25 shown, the rest behind "Show all N".
  function listHtml(l) {
    if (!l) return "";
    const flat = l.groups.flatMap((g) => g.items.map((x) => ({ ...x, group: g.label })));
    const row = (x) => `<li><a href="/o/${esc(x.id)}/"><b>${esc(x.acronym || x.name)}</b>${x.acronym ? ` <span>${esc(x.name)}</span>` : ""}</a>
      ${x.grade ? `<span class="grade grade-${esc(x.grade)}" title="Grade ${esc(x.grade)} (${esc(x.score)}/100)"><b>${esc(x.grade)}</b><small>${esc(x.score)}</small></span>` : `<span class="muted small">Not evaluated yet</span>`}
      ${x.line ? `<small>${esc(x.line)}</small>` : ""}</li>`;
    const block = (xs) => {
      let html = "", cur = null;
      for (const x of xs) {
        if (x.group !== cur) { if (cur !== null) html += "</ul>"; html += `<h3 class="cg-ai-group">${esc(x.group)}</h3><ul class="cg-ai-items">`; cur = x.group; }
        html += row(x);
      }
      return cur === null ? "" : html + "</ul>";
    };
    const first = flat.slice(0, l.limit), rest = flat.slice(l.limit);
    const others = (l.others || []).length ? `<p class="cg-ai-links">Also in the catalog: ${l.others.map((o) => `<button type="button" class="cg-ai-example" data-suggest="${esc(o.ask)}">${esc(o.label)}</button>`).join(" ")}</p>` : "";
    return `<div class="cg-recs cg-ai-list"><div class="cg-recs-head"><span>${l.total} in the catalog</span><a href="${esc(l.catalog)}">Open in the catalog →</a></div>
      ${block(first)}${rest.length ? `<details class="cg-more"><summary>Show all ${l.total - l.start}</summary>${block(rest)}</details>` : ""}${others}</div>`;
  }
  function recsHtml(d) {
    return `${compareHtml(d.compare)}${listHtml(d.list)}${cardsHtml(d)}${examplesHtml(d.examples)}${linksHtml(d.links)}`;
  }
  const HEAD = { lookup: "Resource", compare: "Compared", changes: "Recently changed" };
  function cardsHtml(d) {
    const intent = (d.filters || {}).intent;
    if (HEAD[intent]) {
      const items = d.items || [], c = d.connects;
      if (!items.length) return "";
      const graphLink = c && c.found ? `<a href="/ecosystem/?focus=${encodeURIComponent(c.resource.id)}">See ${esc(c.resource.label)} in the ecosystem graph →</a>` : "";
      return `${intent === "lookup" ? snapHtml(c) : ""}<div class="cg-recs"><div class="cg-recs-head"><span>${HEAD[intent]}</span>${graphLink}</div>${items.map(card).join("")}${intent === "lookup" ? othersHtml(c) : ""}</div>`;
    }
    if (d.credits) {
      const items = d.items || [];
      const head = d.credits.mode === "person" ? "Their resources" : "Resource";
      return `${peopleHtml(d.credits)}${items.length ? `<div class="cg-recs"><div class="cg-recs-head"><span>${head}</span></div>${items.slice(0, 3).map(card).join("")}${items.length > 3 ? `<details class="cg-more"><summary>Show ${items.length - 3} more</summary>${items.slice(3).map((x, i) => card(x, i + 3)).join("")}</details>` : ""}</div>` : ""}`;
    }
    const items = d.items || [];
    const c = d.connects;
    const graphLink = c && c.found && !c.overview ? `<a href="/ecosystem/?focus=${encodeURIComponent(c.resource.id)}">See ${esc(c.resource.label)} in the ecosystem graph →</a>` : "";
    if (!items.length) return c && c.found ? `${snapHtml(c)}<div class="cg-recs"><div class="cg-recs-head"><span>Connections</span>${graphLink}</div>${othersHtml(c)}</div>` : "";
    const f = d.filters || {};
    if (c && c.overview) {
      return `${snapHtml(c)}<div class="cg-recs">
        <div class="cg-recs-head"><span>Most connected in the catalog</span><a href="/ecosystem/">Explore the graph →</a></div>
        ${items.slice(0, 3).map(card).join("")}
        ${items.length > 3 ? `<details class="cg-more"><summary>Show ${items.length - 3} more</summary>${items.slice(3).map((x, i) => card(x, i + 3)).join("")}</details>` : ""}
      </div>`;
    }
    const tags = [f.connects && c && c.found && `Linked to ${c.resource.label}`, f.kind && (KIND[f.kind] || f.kind), f.format, f.min_grade && gradeLabel(f.min_grade), ...["maintained", "open_license", "used"].filter((k) => f[k]).map((k) => LABEL[k])].filter(Boolean);
    const q = new URLSearchParams(Object.entries({ ...f, q: (d.words || []).join(" ") }).filter(([, v]) => v).map(([k, v]) => [k, v === true ? "true" : v]));
    return `${snapHtml(c)}<div class="cg-recs">
      <div class="cg-recs-head"><span>Recommendations${tags.length ? ` · ${tags.map(esc).join(" · ")}` : ""}</span><a href="/recommend/guided/?${q}">Refine these filters →</a></div>
      ${(d.relaxed || []).length ? `<p class="cg-relaxed">No exact match, so these were relaxed: ${esc(d.relaxed.join(", "))}</p>` : ""}
      ${items.slice(0, 3).map(card).join("")}
      ${items.length > 3 ? `<details class="cg-more"><summary>Show ${items.length - 3} more</summary>${items.slice(3).map((x, i) => card(x, i + 3)).join("")}</details>` : ""}
      ${othersHtml(c)}${graphLink ? `<p class="cg-graph-link">${graphLink}</p>` : ""}
    </div>`;
  }
  const userMsg = (text) => {
    const d = document.createElement("div");
    d.className = "cg-msg user";
    d.innerHTML = `<div class="cg-bubble">${esc(text).replace(/\n/g, "<br>")}</div>`;
    log.append(d);
  };
  const botMsg = () => {
    const d = document.createElement("div");
    d.className = "cg-msg bot";
    d.innerHTML = `<div class="cg-avatar" aria-hidden="true">✦</div><div class="cg-content"><div class="cg-text"><p class="cg-typing"><span></span><span></span><span></span></p></div><div class="cg-extra"></div><div class="cg-actions"></div></div>`;
    log.append(d);
    return d;
  };
  const noticeHtml = (text, reasons) => (text ? `<div class="cg-notice">${esc(text)}${reasons && reasons.length ? ` <details class="cg-ai-why"><summary>Why?</summary><ul>${reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></details>` : ""}</div>` : "");
  const DEBUG = new URLSearchParams(location.search).get("debug") === "1";
  const debugHtml = (it) => (DEBUG && it ? `<span class="cg-ai-chip" title="Intent, confidence, source">${esc(it.intent)}${it.confidence != null ? ` · ${esc(it.confidence)}` : ""} · ${esc(it.source)}${it.entities?.length ? ` · ${esc(it.entities.join(", "))}` : ""}</span>` : "");
  let brand = "NeuroSchema";
  enginePromise.then((e) => { brand = e.data.brand || brand; }).catch(() => {});
  const answerCards = (items) => (items || []).length ? `<div class="cg-recs"><div class="cg-recs-head"><span>Resources</span></div>${items.slice(0, 3).map(card).join("")}${items.length > 3 ? `<details class="cg-more"><summary>Show ${items.length - 3} more</summary>${items.slice(3).map((x, i) => card(x, i + 3)).join("")}</details>` : ""}</div>` : "";
  const footerHtml = (f) => (f ? `<span class="cg-ai-src">Mode: ${esc(f.mode)}${f.domain ? ` · Domain: ${esc(f.domain)}` : ""} · Read by ${esc(f.planner)} · Written by ${esc(f.writer)} · Facts from the catalog${f.fallback ? `<span class="cg-ai-fallback"> · ${esc(f.fallback)}</span>` : ""}</span>` : "");
  const fallbackHtml = (t) => (t ? `<div class="cg-notice cg-ai-fallback-notice" role="status">${esc(t)} <button type="button" class="cg-ai-example" data-open-mode>Change mode or key</button></div>` : "");
  const finishBot = (el, text, data, model) => {
    if (data.html != null) {
      // A structured answer from the mode controller: rendered locally from catalog facts (render.js).
      el.querySelector(".cg-text").innerHTML = fallbackHtml(data.fallbackNotice) + noticeHtml(data.notice, data.reasons) + data.html;
      el.querySelector(".cg-extra").innerHTML = answerCards(data.items);
    } else {
      el.querySelector(".cg-text").innerHTML = fallbackHtml(data.fallbackNotice) + noticeHtml(data.notice, data.reasons) + linkify(text, data.items);
      el.querySelector(".cg-extra").innerHTML = recsHtml(data);
    }
    loadSnaps(el);
    const intent = data.intent?.intent || data.filters?.intent;
    const by = model ? `Written by ${esc(model)} · checked against the catalog`
      : ["recommend", "connections", undefined].includes(intent) ? ((data.items || []).length || data.connects ? "Best matches, from the catalog" : "")
      : ["help", "list", "stats", "lookup", "compare", "changes", "credits"].includes(intent) ? "Answered from the catalog" : "";
    el.querySelector(".cg-actions").innerHTML = `<button type="button" data-copy-text title="Copy the answer">Copy</button>
      ${data.footer ? footerHtml(data.footer) : `<span>${by}</span>`}${debugHtml(data.intent)}`;
    if (DEBUG && data.plan) el.querySelector(".cg-actions").insertAdjacentHTML("afterend", `<details class="cg-ai-plan"><summary>How I read this (${esc(data.plan.source)})</summary>${data.plan.reason ? `<p>${esc(data.plan.reason)}</p>` : ""}<pre>${esc(JSON.stringify(data.plan.plan, null, 2))}</pre></details>`);
    el.querySelector("[data-copy-text]").addEventListener("click", async (e) => {
      try { await navigator.clipboard.writeText(text); e.target.textContent = "Copied ✓"; setTimeout(() => (e.target.textContent = "Copy"), 1500); } catch {}
    });
  };

  // ---------- sending ----------
  // Every turn goes through the mode controller (assistant/controller.js): exactly one planner per turn (rules, the
  // local model or the person's own provider), a one-time rules fallback, and answers rendered from catalog facts.
  // ?assistant=legacy keeps the previous engine.js path reachable for comparison.
  const LEGACY = new URLSearchParams(location.search).get("assistant") === "legacy";
  const MODE_LABEL = { rules: "Standard", webgpu: "Local AI", byot: "Your token" };
  const DOMAIN_LABEL = { contributors: "Contributors", evaluation: "Evaluation", resources: "Resources", about: "About the catalog" };
  const PLANNER_LABEL = { rules: "built-in rules", webgpu: "local model", byot: "your provider" };
  // Model output is collected into one string for the controller, which validates it before use.
  const collect = async (generate, messages, { signal, schema } = {}, maxTokens) => {
    let out = "";
    for await (const piece of generate(messages, { maxTokens, temperature: 0, json: schema || null, signal })) { out += piece || ""; if (out.length > 12000) break; }
    return out;
  };
  let controllerPromise = null;
  const getAssistant = () => (controllerPromise ||= Promise.all([enginePromise, mod("assistant/controller.js"), llmPromise.catch(() => null), providersPromise.catch(() => null)]).then(([engine, ctl, llm, prov]) => {
    const settings = () => (prov ? prov.loadSettings() : { mode: "rules" });
    const adapters = {
      webgpu: llm && {
        id: "webgpu", label: () => llm.label(), get small() { return llm.isSmall(); },
        available: async () => !!llm.generator(),
        reason: () => (llm.generator() ? null : "not_loaded"),
        plan: (m, o) => collect(llm.generator(), m, o, 900),
        write: (m, o) => collect(llm.generator(), m, o, 500),
      },
      byot: prov && {
        id: "byot", label: () => prov.labelOf(settings()),
        // No key in this tab (keys are per tab): don't call the provider at all.
        available: async () => { const st = settings(); return st.mode === "byot" && (!prov.PROVIDERS[st.provider]?.keyRequired || !!prov.getKey(st.provider)); },
        reason: () => { const st = settings(); return prov.PROVIDERS[st.provider]?.keyRequired && !prov.getKey(st.provider) ? "no_key" : null; },
        who: () => prov.PROVIDERS[settings().provider]?.label.replace(/ \(.*\)$/, "") || "The provider",
        gen: () => { const st = settings(); return prov.generator(st, prov.getKey(st.provider), { siteUrl: location.origin, siteName: engine.data.brand }); },
        plan(m, o) { return collect(this.gen(), m, o, 1200); },
        write(m, o) { return collect(this.gen(), m, o, 700); },
      },
    };
    const a = ctl.createAssistant({
      data: engine.data, engine, adapters, mode: settings().mode,
      loadChecks: () => fetch(`/assist-checks.json${V ? `?${V}` : ""}`).then((r) => (r.ok ? r.json() : null)),
    });
    return { a, ctl, prov, llm, settings, engine };
  }));

  // Engine events (discovery answers) → the text and data the existing cards render.
  function fromEvents(events) {
    let text = "", data = {}, notice = "", reasons = null, model = null;
    for (const ev of events) {
      if (ev.type === "filters") data = { ...data, filters: ev.filters, relaxed: ev.relaxed, words: ev.words };
      else if (ev.type === "results") data.items = ev.items;
      else if (ev.type === "connections") data.connects = ev.connects;
      else if (ev.type === "contributors") data.credits = ev.credits;
      else if (ev.type === "notice") { notice = ev.text; reasons = ev.reasons || null; }
      else if (ev.type === "intent") data.intent = { intent: ev.intent, confidence: ev.confidence, entities: ev.entities, source: ev.source };
      else if (ev.type === "examples") data.examples = ev.items;
      else if (ev.type === "links") data.links = ev.links;
      else if (ev.type === "list") data.list = { total: ev.total, start: ev.start, limit: ev.limit, groups: ev.groups, catalog: ev.catalog, others: ev.others };
      else if (ev.type === "compare") data.compare = ev.cols ? { cols: ev.cols, rows: ev.rows, link: ev.link } : { a: ev.a, b: ev.b, rows: ev.rows, link: ev.link };
      else if (ev.type === "verify") data.verified = ev.ok;
      else if (ev.type === "reset") text = "";
      else if (ev.type === "token") text += ev.text;
      else if (ev.type === "done") model = ev.model;
    }
    if (notice) { data.notice = notice; data.reasons = reasons; }
    return { text, data, model };
  }

  // What answered, shown under each answer: mode, planner, writer and any fallback, separately.
  function footerOf(turn, ctl) {
    const fb = turn.fallback;
    return {
      mode: MODE_LABEL[turn.mode] || turn.mode,
      domain: DOMAIN_LABEL[turn.domain] || null,
      planner: PLANNER_LABEL[turn.planner] || turn.planner || "none",
      writer: turn.writer === turn.mode ? PLANNER_LABEL[turn.writer] : turn.writer === "rejected" ? "templates (model's arrangement rejected)" : turn.writer === "failed" ? "templates (model didn't answer)" : "templates",
      fallback: fb ? `${fb.stage === "planner" ? "Read by built-in rules" : "Arranged by templates"} because ${ctl.CATEGORY_TEXT[fb.category] || "the model was unavailable"}` : null,
    };
  }
  // ?debug=1: the domain, the plan used and, for model modes, the model's raw plan (plans carry no secrets).
  const debugPlan = (turn) => {
    const info = { domain: turn.domain, planner: turn.planner, repaired: !!turn.repaired, fallback: turn.fallback || null };
    if (turn.rawPlan) { info.raw = turn.rawPlan; try { console.debug("[assistant] raw plan", turn.mode, turn.rawPlan); } catch {} }
    return { plan: turn.plan, source: `${turn.planner}${turn.repaired ? ", repaired" : ""}${turn.domain ? ` · domain ${turn.domain}` : ""}`, reason: JSON.stringify(info) };
  };
  const itemOf = (snap, id) => { const e = snap.byId.get(id); return e ? { id: e.id, acronym: e.acronym, name: e.name, grade: e.grade, score: e.score, why: [snap.kindLabels?.[e.kind] || e.kind, e.status === "legacy" ? "Legacy" : null].filter(Boolean) } : null; };

  let stopTurn = null;
  async function assistantTurn(el, q) {
    const { a, ctl, settings } = await getAssistant();
    const st = settings();
    a.setMode(st.mode); // choosing the mode is the consent; the dialog says what is sent where
    const ac = new AbortController();
    stopTurn = () => ac.abort();
    const turn = await a.ask(q, {
      history: history.slice(0, -1).slice(-8), signal: ac.signal,
      onStatus: (s) => { if (s === "writing" || s === "planning") el.querySelector(".cg-text").innerHTML = `<p class="cg-typing" aria-hidden="true"><span></span><span></span><span></span></p><p class="cg-ai-writing" role="status">${s === "planning" ? "Reading your question…" : "Arranging the answer…"}</p>`; },
    });
    stopTurn = null;
    if (turn.status === "canceled" || turn.status === "stale") return { canceled: true };
    if (turn.status === "error") throw new Error(ctl.CATEGORY_TEXT[turn.result?.category] || "the assistant is unavailable");
    const footer = footerOf(turn, ctl);
    // A planner that failed is said plainly at the top of the answer, with a way to fix it.
    let fallbackNotice = null;
    if (turn.fallback?.stage === "planner") {
      const ad = turn.mode === "byot" ? a.adapters?.byot : null;
      const who = turn.mode === "webgpu" ? "the local model" : ad?.who?.() || "The provider";
      const f = ctl.FALLBACK_NOTICE[turn.fallback.category] || ctl.FALLBACK_NOTICE.unavailable;
      const t = f(who);
      fallbackNotice = t.charAt(0).toUpperCase() + t.slice(1);
    }
    if (turn.events) {
      const r = fromEvents(turn.events);
      r.data.footer = footer; r.data.answerIntent = turn.intent; r.data.fallbackNotice = fallbackNotice;
      if (DEBUG) r.data.plan = debugPlan(turn);
      return { ...r, intent: turn.intent, ids: (r.data.items || []).map((x) => x.id) };
    }
    const ids = turn.result?.displayIds || [];
    const items = ids.map((id) => itemOf(a.snap, id)).filter(Boolean);
    const data = { html: turn.rendered?.html || "", items, footer, fallbackNotice, answerIntent: turn.intent, plan: DEBUG ? debugPlan(turn) : null };
    return { text: turn.rendered?.text || "", data, model: null, intent: turn.intent, ids };
  }

  async function legacyTurn(el, q) {
    let text = "", data = {}, model = null, notice = "", reasons = null;
    const engine = await enginePromise;
    const w = await currentWriter(engine);
    if (w.notice) notice = w.notice;
    // With an AI writer on, a first model call reads the question (planner.js); engine.js checks the plan and runs the search.
    let planner = null;
    if (w.generate && !plannerOff && !knownQuestions.has(q) && (w.kind !== "device" || !w.tiny || understanding())) {
      const pl = await plannerPromise.catch(() => null);
      if (pl) {
        const raw = pl.makePlanner(w.generate, { small: !!w.small, brand });
        const key = `${q}|${(history.at(-2)?.content || "").slice(0, 120)}`;
        planner = (...args) => { if (!planCache.has(key)) planCache.set(key, raw(...args).catch((e) => { planCache.delete(key); throw e; })); return planCache.get(key); };
      }
    }
    for await (const ev of engine.chat(history.slice(-8), { generate: w.generate || null, model: w.generate ? w.label : null, planner })) {
      if (ev.type === "filters") data = { ...data, filters: ev.filters, relaxed: ev.relaxed, words: ev.words };
      else if (ev.type === "results") data.items = ev.items;
      else if (ev.type === "connections") data.connects = ev.connects;
      else if (ev.type === "contributors") data.credits = ev.credits;
      else if (ev.type === "notice") { notice = ev.text; reasons = ev.reasons || null; }
      else if (ev.type === "intent") data.intent = { intent: ev.intent, confidence: ev.confidence, entities: ev.entities, source: ev.source };
      else if (ev.type === "examples") data.examples = ev.items;
      else if (ev.type === "links") data.links = ev.links;
      else if (ev.type === "list") data.list = { total: ev.total, start: ev.start, limit: ev.limit, groups: ev.groups, catalog: ev.catalog, others: ev.others };
      else if (ev.type === "compare") data.compare = ev.cols ? { cols: ev.cols, rows: ev.rows, link: ev.link } : { a: ev.a, b: ev.b, rows: ev.rows, link: ev.link };
      else if (ev.type === "verify") data.verified = ev.ok;
      else if (ev.type === "plan") {
        data.plan = { plan: ev.plan, source: ev.source, reason: ev.reason || null };
        if (planner) planFailures = ev.source === "rules-fallback" ? planFailures + 1 : 0;
        if (planFailures >= 3 && !plannerOff) { plannerOff = true; notice = "The AI couldn't read questions reliably, so questions are now read by built-in rules for this session."; }
      }
      else if (ev.type === "writing") el.querySelector(".cg-text").innerHTML = `<p class="cg-typing" aria-hidden="true"><span></span><span></span><span></span></p><p class="cg-ai-writing" role="status">Writing answer…</p>`;
      else if (ev.type === "reset") text = "";
      else if (ev.type === "token") {
        text += ev.text;
        el.querySelector(".cg-text").innerHTML = noticeHtml(notice, reasons) + linkify(text, data.items);
        toBottom();
      } else if (ev.type === "done") model = ev.model;
    }
    if (notice) { data.notice = notice; data.reasons = reasons; }
    return { text, data, model, intent: data.intent?.intent || null, ids: (data.items || []).map((x) => x.id) };
  }

  const SEND_ICON = sendBtn.innerHTML;
  const setBusy = (on) => {
    busy = on;
    sendBtn.disabled = LEGACY ? on : false;
    if (LEGACY) return;
    sendBtn.setAttribute("aria-label", on ? "Stop" : "Send");
    sendBtn.innerHTML = on ? `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.5"/></svg>` : SEND_ICON;
  };
  async function send(q) {
    q = q.trim();
    if (!q || busy) return;
    setBusy(true);
    setEmpty(false);
    userMsg(q);
    history.push({ role: "user", content: q });
    const el = botMsg();
    toBottom(true);
    try {
      const r = LEGACY ? await legacyTurn(el, q) : await assistantTurn(el, q);
      if (r.canceled) {
        el.querySelector(".cg-text").innerHTML = `<p class="muted">Stopped.</p>`;
        history.pop();
      } else {
        const { text, data, model } = r;
        finishBot(el, text, data, model);
        history.push({ role: "assistant", content: text, ids: r.ids || [], intent: r.intent || null, plan: data.plan?.plan || null });
        for (const x of data.examples || []) knownQuestions.add(x);
        for (const x of data.list?.others || []) knownQuestions.add(x.ask);
        // Keep this chat in this browser.
        const all = localChats();
        let c = all.find((x) => x.id === chatId);
        if (!c) { c = { id: `l-${Date.now().toString(36)}`, title: q.length > 70 ? q.slice(0, 67) + "…" : q, messages: [] }; all.unshift(c); chatId = c.id; setTitle(c.title); }
        c.messages.push({ role: "user", content: q }, { role: "assistant", content: text, data: { ...data, model, ids: r.ids || [], intent: r.intent || null } });
        saveLocal([c, ...all.filter((x) => x.id !== c.id)]);
        chats = localChats().map(({ id, title }) => ({ id, title }));
        renderList();
      }
    } catch (err) {
      el.querySelector(".cg-text").innerHTML = `<p class="cg-error">${esc(err?.message ? `Couldn't answer: ${err.message}` : "Something went wrong.")}</p>`;
      history.pop();
    }
    stopTurn = null;
    setBusy(false);
    toBottom();
    input.focus();
  }
  // While a turn runs, the send button stops it.
  sendBtn.addEventListener("click", (e) => { if (busy && !LEGACY) { e.preventDefault(); stopTurn?.(); } });
  form.addEventListener("submit", (e) => { e.preventDefault(); if (busy) return; const q = input.value; input.value = ""; grow(); send(q); });
  app.addEventListener("click", (e) => {
    if (e.target.closest("[data-open-mode]")) { document.querySelector(".cg-ai-trigger")?.click(); return; }
    const s = e.target.closest("[data-suggest]");
    if (s) return send(s.dataset.suggest);
    const f = e.target.closest("[data-fill]");
    if (f) { input.value = f.dataset.fill; grow(); input.focus(); }
  });

  // ---------- chats kept in this browser ----------
  const setTitle = (t) => ($("[data-chat-title]").textContent = t || "Find the right resource");
  const search = $("[data-chat-search]");
  const searchBox = search?.querySelector("input");
  const matches = (c) => {
    const ws = (searchBox?.value || "").toLowerCase().split(/\s+/).filter(Boolean);
    const t = (c.title || "").toLowerCase();
    return ws.every((w) => t.includes(w));
  };
  function renderList() {
    const shown = chats.filter(matches);
    list.innerHTML = shown.length
      ? shown.map((c) => `<div class="cg-item${c.id === chatId ? " active" : ""}" data-id="${esc(c.id)}"><a href="/recommend/ask/" data-open>${esc(c.title)}</a><span class="cg-item-tools"><button type="button" data-rename title="Rename" aria-label="Rename">✎</button><button type="button" data-delete title="Delete" aria-label="Delete">✕</button></span></div>`).join("")
      : `<p class="cg-side-note">${chats.length ? "No chats match your search." : "Your chats will appear here. They stay in this browser."}</p>`;
    const title = $(".cg-side-title");
    if (title) title.textContent = "Your chats";
    const clear = $("[data-clear-chats]");
    if (clear) clear.hidden = !chats.length;
    if (search) search.hidden = !chats.length;
  }
  searchBox?.addEventListener("input", renderList);
  searchBox?.addEventListener("keydown", (e) => { if (e.key === "Escape" && searchBox.value) { searchBox.value = ""; renderList(); } });
  // Rename in place: the title turns into a text box; Enter or leaving it saves, Esc cancels.
  function saveTitle(id, value) {
    const c = chats.find((x) => x.id === id);
    const t = value.trim().slice(0, 120);
    if (!c || !t || t === c.title) return renderList();
    const all = localChats();
    const lc = all.find((x) => x.id === id);
    if (lc) { lc.title = t; saveLocal(all); }
    c.title = t;
    renderList();
    if (id === chatId) setTitle(c.title);
  }
  function startRename(id) {
    const item = [...list.querySelectorAll(".cg-item")].find((x) => x.dataset.id === id);
    const c = chats.find((x) => x.id === id);
    if (!item || !c || item.classList.contains("editing")) return;
    const box = document.createElement("input");
    box.className = "cg-rename";
    box.value = c.title;
    box.maxLength = 120;
    box.setAttribute("aria-label", "Chat name");
    item.querySelector("[data-open]").replaceWith(box);
    item.classList.add("editing");
    box.focus();
    box.select();
    let done = false;
    const finish = (save) => { if (done) return; done = true; save ? saveTitle(id, box.value) : renderList(); };
    box.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.preventDefault(); finish(false); }
    });
    box.addEventListener("blur", () => finish(true));
  }
  list.addEventListener("dblclick", (e) => {
    const item = e.target.closest(".cg-item");
    if (item && e.target.closest("[data-open]")) { e.preventDefault(); startRename(item.dataset.id); }
  });
  list.addEventListener("click", (e) => {
    const item = e.target.closest(".cg-item");
    if (!item) return;
    const id = item.dataset.id;
    if (e.target.closest("[data-open]")) {
      e.preventDefault();
      if (id !== chatId) openChat(id);
      app.classList.remove("side-open");
    } else if (e.target.closest("[data-rename]")) startRename(id);
    else if (e.target.closest("[data-delete]")) deleteChat(id);
  });
  function deleteChat(id) {
    if (!confirm("Delete this chat from this browser?")) return;
    saveLocal(localChats().filter((x) => x.id !== id));
    chats = chats.filter((x) => x.id !== id);
    if (id === chatId) newChat(); else renderList();
  }
  function deleteAllChats() {
    if (!chats.length || !confirm(`Delete all ${chats.length} chats from this browser?`)) return;
    saveLocal([]);
    chats = [];
    newChat();
  }
  $("[data-clear-chats]")?.addEventListener("click", deleteAllChats);

  // Right-click (or long-press) menu on a chat: Rename, Delete, Delete all.
  const menu = document.createElement("div");
  menu.className = "cg-ctx";
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  menu.innerHTML = `<button type="button" role="menuitem" data-act="rename">Rename</button><button type="button" role="menuitem" data-act="delete" class="danger">Delete</button><hr><button type="button" role="menuitem" data-act="all" class="danger">Delete all chats</button>`;
  document.body.append(menu);
  let menuFor = null;
  const closeMenu = () => { menu.hidden = true; menuFor = null; };
  list.addEventListener("contextmenu", (e) => {
    const item = e.target.closest(".cg-item");
    if (!item || item.classList.contains("editing")) return;
    e.preventDefault();
    menuFor = item.dataset.id;
    menu.hidden = false;
    const { innerWidth: w, innerHeight: h } = window;
    menu.style.left = `${Math.min(e.clientX, w - menu.offsetWidth - 8)}px`;
    menu.style.top = `${Math.min(e.clientY, h - menu.offsetHeight - 8)}px`;
    menu.querySelector("button").focus();
  });
  menu.addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    const id = menuFor;
    closeMenu();
    if (act === "rename") startRename(id);
    else if (act === "delete") deleteChat(id);
    else if (act === "all") deleteAllChats();
  });
  menu.addEventListener("keydown", (e) => {
    const items = [...menu.querySelectorAll("button")];
    const i = items.indexOf(document.activeElement);
    if (e.key === "Escape") closeMenu();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus(); }
  });
  document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });
  window.addEventListener("blur", closeMenu);
  window.addEventListener("resize", closeMenu);
  list.addEventListener("scroll", closeMenu);
  const resetAssistant = () => { stopTurn?.(); if (controllerPromise) controllerPromise.then(({ a }) => a.reset()).catch(() => {}); };
  function newChat() {
    resetAssistant();
    chatId = null; history = []; log.innerHTML = ""; setEmpty(true); setTitle();
    renderList();
    input.focus();
  }
  $("[data-new-chat]").addEventListener("click", (e) => { e.preventDefault(); newChat(); app.classList.remove("side-open"); });
  function openChat(id) {
    const c = localChats().find((x) => x.id === id);
    if (!c) return newChat();
    resetAssistant();
    chatId = c.id; history = []; log.innerHTML = ""; setEmpty(!c.messages.length); setTitle(c.title);
    for (const m of c.messages) {
      if (m.role === "user") userMsg(m.content);
      else finishBot(botMsg(), m.content, m.data || {}, m.data?.model);
      history.push(m.role === "user" ? { role: "user", content: m.content } : { role: "assistant", content: m.content, ids: m.data?.ids || (m.data?.items || []).map((x) => x.id), intent: m.data?.intent || null, plan: m.data?.plan?.plan || null });
    }
    renderList();
    toBottom(true);
  }

  // ---------- answer writer: matches only, on-device AI, or the person's own API key ----------
  // Recommendations always come from engine.js in this browser; this only chooses who writes the short answer.
  async function currentWriter(engine) {
    const prov = await providersPromise.catch(() => null);
    const s = prov ? prov.loadSettings() : { mode: "rules" };
    if (s.mode === "webgpu") {
      const llm = await llmPromise.catch(() => null);
      const g = llm?.generator();
      if (g) return { generate: g, label: llm.label(), kind: "device", small: llm.isSmall(), tiny: llm.isTiny() };
      return { notice: llm?.getState().status === "loading" ? "The on-device AI is still downloading, so here are the best matches directly." : "The on-device AI isn't available, so here are the best matches directly." };
    }
    if (s.mode === "byot") {
      return { generate: prov.generator(s, prov.getKey(s.provider), { siteUrl: location.origin, siteName: engine.data.brand }), label: prov.labelOf(s), kind: "api" };
    }
    return {};
  }

  const status = $("[data-chat-status]");
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "cg-ai-trigger";
  trigger.setAttribute("aria-haspopup", "dialog");
  if (status) { status.textContent = ""; status.append(trigger); }
  const dialog = document.createElement("dialog");
  dialog.className = "cg-ai-dialog";
  dialog.setAttribute("aria-labelledby", "cg-ai-title");
  dialog.innerHTML = `<form method="dialog" class="cg-ai-form" novalidate>
    <div class="cg-ai-head"><h2 id="cg-ai-title">Assistant mode</h2><button type="button" class="cg-ai-close" data-ai-cancel aria-label="Close">✕</button></div>
    <p class="cg-ai-lead">Numbers and lists always come from this catalog's own data. Choose who reads your question and arranges the answer.</p>
    <fieldset class="cg-ai-modes"><legend class="sr">How questions are answered</legend>
      <div class="cg-ai-opt" data-ai-mode="rules">
        <label class="cg-ai-opt-head"><input type="radio" name="mode" value="rules"><span><b>Standard</b><small>Built-in rules read your question. Nothing to download, nothing sent anywhere.</small></span></label>
      </div>
      <div class="cg-ai-opt" data-ai-mode="webgpu">
        <label class="cg-ai-opt-head"><input type="radio" name="mode" value="webgpu" aria-controls="cg-ai-panel-webgpu"><span><b>Local AI (WebGPU)</b><small>A small open model runs in your browser, in a background worker. Downloaded once after you choose it. Needs WebGPU. Nothing you type leaves this browser.</small><small class="cg-ai-device" data-ai-device role="status"></small><progress class="cg-ai-progress" data-ai-progress max="100" hidden></progress></span></label>
      <div class="cg-ai-api cg-ai-panel" id="cg-ai-panel-webgpu" role="group" aria-label="Local AI settings" data-ai-dev hidden>
        <label>Model<select name="deviceModel" aria-describedby="cg-ai-sources"></select></label>
        <small class="cg-ai-hint" id="cg-ai-sources" data-ai-sources></small>
        <label class="cg-ai-check" data-ai-understand hidden><input type="checkbox" name="understand"> Use AI for understanding questions <small>(small models sometimes misread them; the built-in rules take over when they do)</small></label>
        <div class="cg-ai-row"><button type="button" class="cg-ai-btn" data-ai-delete>Delete downloaded model</button><span class="cg-ai-result" data-ai-dev-result role="status" aria-live="polite"></span></div>
      </div>
      </div>
      <div class="cg-ai-opt" data-ai-mode="byot">
        <label class="cg-ai-opt-head"><input type="radio" name="mode" value="byot" aria-controls="cg-ai-panel-byot"><span><b>Bring your own token</b><small>OpenAI, Anthropic, Mistral, OpenRouter, or any OpenAI-compatible server (for example Ollama or LM Studio on your computer).</small></span></label>
      <div class="cg-ai-api cg-ai-panel" id="cg-ai-panel-byot" role="group" aria-label="Bring your own token settings" data-ai-api hidden>
        <div class="cg-ai-grid">
          <label>Provider<select name="provider"></select></label>
          <label>Model<select name="model" aria-describedby="cg-ai-models"></select></label>
        </div>
        <label data-ai-other hidden>Model name<input name="modelOther" autocomplete="off" spellcheck="false" placeholder="llama3.2:1b"></label>
        <small class="cg-ai-hint" id="cg-ai-models" data-ai-models role="status" aria-live="polite"></small>
        <label data-ai-base hidden>Base URL<input name="baseUrl" type="url" inputmode="url" placeholder="http://localhost:11434/v1" autocomplete="off" spellcheck="false"><small>Local servers must allow requests from this site (for Ollama, set OLLAMA_ORIGINS).</small></label>
        <div class="cg-ai-keybox">
          <span class="cg-ai-keylabel" id="cg-ai-keylabel">API key</span>
          <div class="cg-ai-saved" data-ai-saved hidden>
            <span class="cg-ai-tick" aria-hidden="true">✓</span>
            <span class="cg-ai-saved-text" data-ai-saved-text role="status" aria-live="polite"></span>
            <span class="cg-ai-saved-btns"><button type="button" class="cg-ai-btn" data-ai-replace>Replace key</button><button type="button" class="cg-ai-btn" data-ai-forget>Forget key</button></span>
          </div>
          <div class="cg-ai-entry" data-ai-entry>
            <div class="cg-ai-keyrow"><input name="key" type="password" autocomplete="off" spellcheck="false" aria-labelledby="cg-ai-keylabel" data-ai-key><button type="button" class="cg-ai-btn" data-ai-show aria-pressed="false" aria-label="Show key">Show</button></div>
            <div class="cg-ai-row" data-ai-replace-actions hidden><button type="button" class="cg-ai-btn" data-ai-key-save>Save key</button><button type="button" class="cg-ai-btn" data-ai-key-cancel>Cancel</button></div>
            <small data-ai-keylink></small>
          </div>
        </div>
        <p class="cg-ai-privacy" data-ai-privacy></p>
        <div class="cg-ai-row"><button type="button" class="cg-ai-btn" data-ai-test>Test connection</button><span class="cg-ai-result" data-ai-result role="status" aria-live="polite"></span></div>
      </div>
      </div>
    </fieldset>
    <p class="cg-ai-error" data-ai-error role="alert" hidden></p>
    <div class="cg-ai-actions"><button type="button" class="btn-ghost btn-sm" data-ai-cancel>Cancel</button><button type="submit" class="btn btn-sm">Save</button></div>
  </form>`;
  document.body.append(dialog);
  const dq = (s) => dialog.querySelector(s);
  const dform = dq("form");

  Promise.all([providersPromise, llmPromise, enginePromise.catch(() => null)]).then(async ([prov, llm, engine]) => {
    const P = prov.PROVIDERS;
    const brand = engine?.data?.brand || "this catalog";
    dform.elements.provider.innerHTML = Object.entries(P).map(([id, p]) => `<option value="${id}">${esc(p.label)}</option>`).join("");
    // Older opt-in for the on-device AI becomes the "On-device AI" choice.
    let settings = prov.loadSettings();
    const gpu = await llm.supported().catch(() => false);

    function renderTrigger() {
      const s = prov.loadSettings(), d = llm.getState();
      let text = "Standard", dot = "off";
      if (s.mode === "byot") { text = prov.labelOf(s); dot = prov.getKey(s.provider) || !P[s.provider].keyRequired ? "on" : "warn"; }
      else if (s.mode === "webgpu") {
        if (!gpu || d.status === "unsupported") { text = "Local AI · not supported here"; dot = "warn"; }
        else if (d.status === "ready") { text = `${llm.chosen().label} · on this device`; dot = "on"; }
        else if (d.status === "loading") { text = `${llm.chosen().label} · ${d.progress}%`; dot = "busy"; }
        else if (d.status === "error") { text = "Local AI · couldn't load"; dot = "warn"; }
        else { text = "Local AI · starting"; dot = "busy"; }
      }
      trigger.innerHTML = `<span class="cg-ai-dot ${dot}" aria-hidden="true"></span><span class="cg-ai-label"><span class="cg-ai-kicker">Mode:</span> ${esc(text)}</span><span class="cg-ai-caret" aria-hidden="true">▾</span>`;
      trigger.setAttribute("aria-label", `Assistant mode: ${text}. Change`);
    }
    function renderDevice() {
      const d = llm.getState(), line = dq("[data-ai-device]"), bar = dq("[data-ai-progress]");
      line.textContent = !gpu ? "Not supported in this browser (needs WebGPU, e.g. a recent Chrome or Edge)." : d.status === "ready" ? "Ready on this device." : d.status === "loading" ? `Downloading… ${d.progress}%` : d.status === "error" ? "Couldn't load the model. Try again." : "Supported on this device.";
      bar.hidden = d.status !== "loading";
      bar.value = d.progress || 0;
      dform.querySelector('input[value="webgpu"]').disabled = !gpu && settings.mode !== "webgpu";
      dq("[data-ai-dev]").hidden = dform.elements.mode.value !== "webgpu" || !gpu;
      markSelected();
      renderSources();
    }
    // The model list: size, GPU memory, a short note, and whether it is already downloaded.
    const downloaded = {};
    function fillDeviceModels(selected = llm.chosen().key) {
      const sel = dform.elements.deviceModel;
      sel.innerHTML = llm.MODELS.map((m) => {
        const vr = llm.variant(m);
        return `<option value="${esc(m.key)}"${m.key === selected ? " selected" : ""}>${esc(m.label)} · ${esc(m.note)} · ${esc(m.size)}, needs ≈${(vr.vram / 1024).toFixed(1)} GB GPU memory${downloaded[m.key] ? " · Downloaded" : ""}</option>`;
      }).join("");
    }
    async function checkDownloads() {
      for (const m of llm.MODELS) downloaded[m.key] = await llm.isDownloaded(m).catch(() => false);
      const keep = dform.elements.deviceModel.value;
      fillDeviceModels(keep || undefined);
      renderSources();
    }
    function renderSources() {
      const m = llm.MODELS.find((x) => x.key === dform.elements.deviceModel.value) || llm.chosen();
      const src = llm.sources(m);
      const hf = src.model.replace(/^https?:\/\//, "");
      dq("[data-ai-sources]").innerHTML = `Downloaded from Hugging Face (<a href="${esc(src.model)}" rel="noopener" target="_blank">${esc(hf)}</a>), ` +
        `with the WebGPU library from raw.githubusercontent.com (<a href="${esc(src.lib)}" rel="noopener" target="_blank">mlc-ai/binary-mlc-llm-libs</a>) ` +
        `and the runtime from jsDelivr (<a href="${esc(src.runtime)}" rel="noopener" target="_blank">esm.run/@mlc-ai/web-llm</a>). ` +
        `Stored in your browser's cache; nothing you type is sent.${llm.hasF16() === false ? " This GPU lacks 16-bit shaders, so the q4f32 build is used." : ""}`;
      dq("[data-ai-delete]").disabled = !downloaded[m.key];
      dq("[data-ai-understand]").hidden = !llm.isTiny(m);
      dform.elements.understand.checked = understanding();
    }
    dq("[data-ai-delete]").addEventListener("click", async (e) => {
      const m = llm.MODELS.find((x) => x.key === dform.elements.deviceModel.value);
      if (!m || !confirm(`Delete ${m.label} from this browser's cache? It will be downloaded again if you use it.`)) return;
      e.target.disabled = true;
      try { await llm.deleteDownloaded(m); dq("[data-ai-dev-result]").textContent = `${m.label} deleted.`; }
      catch (err) { dq("[data-ai-dev-result]").textContent = `Couldn't delete: ${err.message}`; }
      await checkDownloads();
      renderTrigger();
    });
    function renderApi() {
      const f = dform.elements, id = f.provider.value, p = P[id];
      dq("[data-ai-api]").hidden = f.mode.value !== "byot";
      markSelected();
      dq("[data-ai-base]").hidden = id !== "custom";
      dq("[data-ai-other]").hidden = f.model.value !== OTHER;
      // Saved-key state, per provider: a status row when a key is stored, the input only when adding or replacing one.
      const key = prov.getKey(id), has = !!key, rep = has && !!replacing[id];
      dq("[data-ai-saved]").hidden = !has || rep;
      dq("[data-ai-entry]").hidden = has && !rep;
      dq("[data-ai-replace-actions]").hidden = !rep;
      if (has) {
        dq("[data-ai-saved-text]").textContent = `Key kept for this tab · ••••${key.slice(-4)}${tested[id] ? ` · Last tested: ${tested[id]}` : ""}`;
      }
      f.key.placeholder = rep ? "Paste the new key" : p.keyRequired ? "Paste your API key" : "API key (optional for local servers)";
      dq("[data-ai-keylink]").innerHTML = p.keys ? `<a href="${esc(p.keys)}" rel="noopener" target="_blank">Get your ${esc(p.label)} API key</a>` : "";
      const who = id === "custom" ? "the server at the base URL you enter" : p.label;
      dq("[data-ai-privacy]").innerHTML = `When you ask a question, your question, a short summary of the recent conversation, and the catalog's names, categories and contributors are sent directly from this browser to ${esc(who)}, under ${id === "custom" ? "that server's" : "their"} terms${p.terms ? ` (<a href="${esc(p.terms)}" rel="noopener" target="_blank">terms</a>)` : ""}. Your key is kept only for this tab (never saved on this device) and is only sent to ${esc(id === "custom" ? "that server" : p.label)}. ${id === "custom" ? "" : `${esc(p.label)} may charge your account for each question.`}`;
    }
    // ---- the model dropdown: curated picks, then whatever the provider's /models lists ----
    const OTHER = "__other";
    let replacing = {}, tested = {}; // per provider: replacing the saved key; last "Test connection" result
    const fetched = {}, loading = {}, failed = {};
    let draft = {}; // model chosen per provider while the dialog is open
    const selectedModel = () => { const f = dform.elements; return f.model.value === OTHER ? f.modelOther.value.trim() : f.model.value; };
    const opt = (m, cur) => `<option value="${esc(m)}"${m === cur ? " selected" : ""}>${esc(m)}</option>`;
    function fillModels() {
      const f = dform.elements, id = f.provider.value, cur = draft[id] || P[id].model;
      if (id === "custom") {
        const list = fetched.custom || [];
        const known = list.includes(cur) || (!list.length && cur);
        f.model.innerHTML = (list.length ? list : [cur]).filter(Boolean).map((m) => opt(m, cur)).join("") + `<option value="${OTHER}"${known ? "" : " selected"}>Other…</option>`;
        if (!known) f.modelOther.value = cur;
      } else {
        const { suggested, more } = prov.modelChoices(id, fetched[id] || null, cur);
        f.model.innerHTML = more.length
          ? `<optgroup label="Suggested">${suggested.map((m) => opt(m, cur)).join("")}</optgroup><optgroup label="All ${esc(P[id].label)} models (${more.length})">${more.map((m) => opt(m, cur)).join("")}</optgroup>`
          : suggested.map((m) => opt(m, cur)).join("");
      }
      const label = P[id].label.replace(/ \(.*\)$/, "");
      dq("[data-ai-models]").textContent = loading[id] ? `Loading models from ${id === "custom" ? "the server" : label}…`
        : failed[id] ? `Couldn't load the model list (${failed[id]}). ${id === "custom" ? "Choose Other… to type a model name." : "Showing suggested models."}`
        : fetched[id] ? (id === "custom" ? `${fetched[id].length} models on this server.` : `Suggested first, then all ${fetched[id].length} chat models ${id === "openrouter" ? "on OpenRouter" : "your key can use"}.`)
        : id === "custom" ? "Enter the base URL to list the server's models, or choose Other… to type a name."
        : id === "openrouter" ? "Suggested models." : `Suggested models. Enter your key to list every model your ${label} account can use.`;
      dq("[data-ai-other]").hidden = f.model.value !== OTHER;
    }
    async function loadModels(force = false) {
      const f = dform.elements, id = f.provider.value;
      const key = f.key.value.trim() || prov.getKey(id);
      const s = { provider: id, baseUrl: f.baseUrl.value.trim(), models: {} };
      if (P[id].keyRequired && !key && id !== "openrouter") return;
      if (id === "custom" && !/^https?:\/\/\S+$/.test(s.baseUrl)) return;
      if (loading[id] || (fetched[id] && !force)) return;
      loading[id] = true; delete failed[id];
      if (f.provider.value === id) fillModels();
      try { fetched[id] = await prov.listModels(s, key); } catch (err) { failed[id] = err.message; }
      loading[id] = false;
      if (f.provider.value === id) { draft[id] = selectedModel() || draft[id]; fillModels(); }
    }
    const formSettings = () => {
      const f = dform.elements, provider = f.provider.value;
      return { mode: f.mode.value, provider, models: { ...settings.models, ...draft, [provider]: selectedModel() || P[provider].model }, baseUrl: f.baseUrl.value.trim() };
    };
    const showError = (msg) => { const e = dq("[data-ai-error]"); e.hidden = !msg; e.textContent = msg || ""; };

    function open() {
      settings = prov.loadSettings();
      const f = dform.elements;
      f.mode.value = settings.mode;
      f.provider.value = settings.provider;
      draft = { ...settings.models };
      f.baseUrl.value = settings.baseUrl;
      f.key.value = "";
      f.modelOther.value = "";
      replacing = {};
      showKey(false);
      fillModels();
      fillDeviceModels();
      if (gpu) checkDownloads();
      dq("[data-ai-result]").textContent = "";
      showError("");
      renderDevice();
      renderApi();
      dialog.showModal();
      (dform.querySelector('input[name="mode"]:checked') || dform.querySelector('input[name="mode"]')).focus();
      if (settings.mode === "byot") loadModels();
    }
    trigger.addEventListener("click", open);
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog || e.target.closest("[data-ai-cancel]")) dialog.close();
    });
    // The selected card wraps its own settings; the others collapse to their header row.
    function markSelected() {
      const m = dform.elements.mode.value;
      dialog.querySelectorAll(".cg-ai-opt").forEach((c) => c.classList.toggle("is-selected", c.dataset.aiMode === m));
    }
    // Pointer selection moves focus into the new settings; arrow keys leave it on the radio.
    let arrowing = false;
    dq(".cg-ai-modes").addEventListener("keydown", (e) => { arrowing = /^Arrow/.test(e.key); });
    dq(".cg-ai-modes").addEventListener("pointerdown", () => { arrowing = false; });
    function revealMode() {
      const card = dialog.querySelector(`.cg-ai-opt[data-ai-mode="${dform.elements.mode.value}"]`);
      if (!card) return;
      requestAnimationFrame(() => {
        card.scrollIntoView({ block: "nearest" });
        const panel = card.querySelector(".cg-ai-panel:not([hidden])");
        const first = panel && [...panel.querySelectorAll("select, input, button")].find((x) => !x.disabled && x.offsetParent);
        if (first && !arrowing) first.focus();
      });
    }
    dform.addEventListener("change", (e) => {
      const n = e.target.name, f = dform.elements;
      if (n === "model" || n === "modelOther") draft[f.provider.value] = selectedModel();
      if (n === "provider") fillModels();
      if (n === "provider" || n === "mode") { dq("[data-ai-result]").textContent = ""; showError(""); }
      renderApi();
      if (n === "mode" || n === "deviceModel") renderDevice();
      if (n === "mode") revealMode();
      if (n === "model" && f.model.value === OTHER) f.modelOther.focus();
      if (n === "baseUrl") { delete fetched.custom; delete failed.custom; fillModels(); }
      if (f.mode.value === "byot" && ["mode", "provider", "key", "baseUrl"].includes(n)) loadModels(n === "key");
    });
    function showKey(on) {
      const b = dq("[data-ai-show]");
      dform.elements.key.type = on ? "text" : "password";
      b.textContent = on ? "Hide" : "Show";
      b.setAttribute("aria-pressed", String(on));
      b.setAttribute("aria-label", on ? "Hide key" : "Show key");
    }
    dq("[data-ai-show]").addEventListener("click", () => showKey(dform.elements.key.type === "password"));
    dq("[data-ai-forget]").addEventListener("click", () => {
      const id = dform.elements.provider.value;
      prov.forgetKey(id);
      delete tested[id]; delete replacing[id];
      dform.elements.key.value = "";
      dq("[data-ai-result]").textContent = `${P[id].label} key forgotten.`;
      renderApi();
      renderTrigger();
      dform.elements.key.focus();
    });
    dq("[data-ai-replace]").addEventListener("click", () => {
      const f = dform.elements;
      replacing[f.provider.value] = true;
      f.key.value = "";
      showKey(false);
      renderApi();
      f.key.focus();
    });
    const endReplace = () => {
      const f = dform.elements;
      delete replacing[f.provider.value];
      f.key.value = "";
      showKey(false);
      renderApi();
      dq("[data-ai-replace]").focus();
    };
    dq("[data-ai-key-cancel]").addEventListener("click", endReplace);
    dq("[data-ai-key-save]").addEventListener("click", () => {
      const f = dform.elements, id = f.provider.value, key = f.key.value.trim();
      if (!key) { f.key.focus(); return showError("Paste the new key, or choose Cancel."); }
      showError("");
      prov.setKey(id, key);
      delete tested[id];
      endReplace();
      renderTrigger();
      loadModels(true);
    });
    dq("[data-ai-test]").addEventListener("click", async (e) => {
      const s = formSettings(), key = dform.elements.key.value.trim() || prov.getKey(s.provider), out = dq("[data-ai-result]");
      e.target.disabled = true;
      out.textContent = "Testing…";
      try {
        const reply = await prov.testConnection(s, key, { siteUrl: location.origin, siteName: brand });
        out.textContent = `Connected ✓ (replied “${reply.slice(0, 20)}”)`;
        if (key && key === prov.getKey(s.provider)) tested[s.provider] = "OK";
        loadModels(true);
      } catch (err) {
        out.textContent = `Failed: ${err.message}`;
        if (key && key === prov.getKey(s.provider)) tested[s.provider] = "failed";
      }
      e.target.disabled = false;
      if (dform.elements.provider.value === s.provider) renderApi();
    });
    dform.addEventListener("submit", async (e) => {
      e.preventDefault();
      const s = formSettings(), f = dform.elements;
      if (s.mode === "byot") {
        if (s.provider === "custom" && !/^https?:\/\/\S+$/.test(s.baseUrl)) return showError("Enter the server's base URL, e.g. http://localhost:11434/v1.");
        if (!selectedModel()) { f.modelOther.focus(); return showError("Enter the model name."); }
        const key = f.key.value.trim();
        if (P[s.provider].keyRequired && !key && !prov.getKey(s.provider)) return showError(`Enter your ${P[s.provider].label} API key.`);
        if (key) prov.setKey(s.provider, key);
      }
      if (s.mode === "webgpu" && !gpu) return showError("This browser can't run Local AI (it needs WebGPU). Choose another option.");
      prov.saveSettings(s);
      settings = s;
      if (controllerPromise) controllerPromise.then(({ a }) => a.setMode(s.mode)).catch(() => {});
      f.key.value = "";
      dialog.close();
      try { localStorage.setItem("ai-understanding", dform.elements.understand.checked ? "on" : "off"); } catch {}
      if (s.mode === "webgpu") llm.enable(dform.elements.deviceModel.value || undefined).catch(() => {});
      else if (llm.getState().status !== "off") llm.disable();
      renderTrigger();
    });
    llm.onChange(() => { renderTrigger(); if (dialog.open) renderDevice(); });
    if (settings.mode === "webgpu" && gpu) llm.enable().catch(() => {});
    renderTrigger();
  }).catch(() => { trigger.innerHTML = `<span class="cg-ai-dot off" aria-hidden="true"></span><span class="cg-ai-label">Mode: Standard</span>`; trigger.disabled = true; });

  // ---------- start ----------
  const note = $("[data-save-note]");
  if (note) note.textContent = "Your chats stay in this browser; nothing is sent to a server.";
  chats = localChats().map(({ id, title }) => ({ id, title }));
  renderList();
  setEmpty(true);
  // A question handed over from another page (session storage, never the URL).
  let pending = null;
  try { pending = sessionStorage.getItem("ask-question"); sessionStorage.removeItem("ask-question"); } catch {}
  if (pending) send(pending);
  else input.focus();
})();
