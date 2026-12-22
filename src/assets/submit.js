// Submission form: builds a catalog entry, validates it, and opens a pre-filled GitHub issue that the submission
// workflow turns into a pull request. The issue's author is credited (scripts/issue-to-entry.mjs); the ORCID iD typed
// here goes into the issue form's ORCID field, and co-contributors into the entry's "contributors".
(() => {
  const form = document.getElementById("submit-form");
  if (!form) return;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const preview = document.getElementById("json-preview");
  const errorsEl = document.getElementById("form-errors");
  const val = (n) => (form.elements[n]?.value || "").trim();
  const list = (n) => val(n).split(",").map((s) => s.trim()).filter(Boolean);
  const slug = (s) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  const updateId = new URLSearchParams(location.search).get("update");

  // ---------- "Used by": one row per project ----------
  const rowsBox = $("[data-usedby]");
  const tpl = $("[data-usedby-row]");
  const addRow = (u = {}) => {
    const row = tpl.content.firstElementChild.cloneNode(true);
    for (const k of ["name", "url", "note"]) row.querySelector(`[data-f="${k}"]`).value = u[k] || "";
    rowsBox.appendChild(row);
    return row;
  };
  $("[data-usedby-add]").addEventListener("click", () => {
    addRow().querySelector("input").focus();
    render();
  });
  rowsBox.addEventListener("click", (e) => {
    if (!e.target.closest("[data-usedby-remove]")) return;
    e.target.closest(".usedby-row").remove();
    if (!rowsBox.children.length) addRow();
    render();
  });
  addRow();
  const usedBy = () =>
    $$(".usedby-row", rowsBox)
      .map((r) => Object.fromEntries(["name", "url", "note"].map((k) => [k, r.querySelector(`[data-f="${k}"]`).value.trim()])))
      .filter((u) => u.name || u.url || u.note)
      .map(({ name, url, note }) => ({ name, url, ...(note ? { note } : {}) }));

  // ---------- Credit: the submitter (from the session) plus optional co-contributors ----------
  const creditBox = $("[data-credit]");
  const creditTpl = $("[data-credit-row]");
  const addCredit = () => {
    const row = creditTpl.content.firstElementChild.cloneNode(true);
    creditBox.appendChild(row);
    return row;
  };
  $("[data-credit-add]").addEventListener("click", () => {
    addCredit().querySelector("input").focus();
    render();
  });
  creditBox.addEventListener("click", (e) => {
    if (!e.target.closest("[data-credit-remove]")) return;
    e.target.closest(".usedby-row").remove();
    render();
  });
  const cleanOrcid = (s) => s.trim().replace(/^(https?:\/\/)?(www\.)?orcid\.org\//i, "").toUpperCase();
  const cleanGithub = (s) => s.trim().replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/^@/, "").replace(/\/+$/, "");
  // ORCID iDs end in an ISO 7064 MOD 11-2 check digit (same check as scripts/contributors-lib.mjs).
  const orcidOk = (id) => {
    if (!/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(id)) return false;
    const d = id.replace(/-/g, "");
    let t = 0;
    for (const c of d.slice(0, -1)) t = (t + Number(c)) * 2;
    const k = (12 - (t % 11)) % 11;
    return d.at(-1) === (k === 10 ? "X" : String(k));
  };
  // Co-contributors only: the submitter is the issue's GitHub author, credited by the workflow.
  const contributors = () =>
    $$(".usedby-row", creditBox)
      .map((r) => ({ name: r.querySelector('[data-f="name"]').value.trim() || undefined, github: cleanGithub(r.querySelector('[data-f="github"]').value) || undefined, orcid: cleanOrcid(r.querySelector('[data-f="orcid"]').value) || undefined }))
      .filter((c) => c.name || c.github || c.orcid);

  function entry() {
    const e = {
      id: slug(val("acronym") || val("name")),
      acronym: val("acronym") || undefined,
      name: val("name"),
      category: val("category"),
      kind: val("kind"),
      description: val("description"),
      formats: list("formats"),
      species: list("species"),
      maintainer: val("maintainer") || undefined,
      license: val("license") || undefined,
      homepage: val("homepage") || undefined,
      repository: val("repository") || undefined,
      download: val("download") || undefined,
      ols: val("ols").toLowerCase() || undefined,
      obo: val("obo").toLowerCase() || undefined,
      bioportal: val("bioportal") || undefined,
      publications: val("doi") ? [{ title: "(filled in by reviewer from Crossref)", doi: val("doi").replace(/^https?:\/\/(dx\.)?doi\.org\//, "") }] : [],
      usedBy: usedBy(),
      tags: list("tags"),
      contributors: contributors(),
    };
    if (!e.contributors.length) delete e.contributors;
    return JSON.parse(JSON.stringify(e)); // drop undefined
  }

  function problems(e) {
    const p = [];
    const url = (s) => !s || /^https?:\/\/\S+$/.test(s);
    if (!e.name) p.push("Name is required.");
    if (!e.description || e.description.length < 40) p.push("Description should be at least 40 characters.");
    if (!e.homepage && !e.repository) p.push("Give a homepage or a repository.");
    for (const k of ["homepage", "repository", "download"]) if (!url(e[k])) p.push(`${k[0].toUpperCase() + k.slice(1)} must be an http(s) URL.`);
    if (e.publications[0] && !/^10\.\d{4,9}\/\S+$/.test(e.publications[0].doi)) p.push("DOI should look like 10.xxxx/…");
    for (const u of e.usedBy) {
      if (!u.name) p.push("Each “Used by” project needs a name.");
      if (!u.url || !url(u.url)) p.push(`“Used by”: give an http(s) URL for ${u.name || "each project"}.`);
    }
    const mine = cleanOrcid(val("orcid"));
    if (mine && !orcidOk(mine)) p.push(`Your ORCID iD “${mine}” is not valid (check the digits).`);
    for (const c of e.contributors || []) {
      if (!c.name && !c.github) p.push("Each co-contributor needs a name or a GitHub login.");
      if (c.github && !/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(c.github)) p.push(`“${c.github}” is not a GitHub login.`);
      if (c.orcid && !orcidOk(c.orcid)) p.push(`“${c.orcid}” is not a valid ORCID iD (check the digits).`);
    }
    return [...new Set(p)];
  }

  const render = () => (preview.textContent = JSON.stringify(entry(), null, 2));
  const showErrors = (p) => {
    errorsEl.hidden = !p.length;
    errorsEl.innerHTML = p.map((x) => `<span>${x.replace(/</g, "&lt;")}</span>`).join("");
  };
  const check = () => {
    const e = entry();
    const p = problems(e);
    showErrors(p);
    return p.length ? null : e;
  };

  // Correction mode: /submit/?update=<id> prefills from the published entry.
  if (updateId) {
    form.elements.update.value = updateId;
    fetch(`/o/${encodeURIComponent(updateId)}/entry.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((e) => {
        if (!e) return;
        const set = (n, v) => form.elements[n] && v != null && (form.elements[n].value = Array.isArray(v) ? v.join(", ") : v);
        for (const k of ["name", "acronym", "category", "kind", "description", "homepage", "repository", "download", "maintainer", "license", "ols", "obo", "bioportal", "formats", "species", "tags"]) set(k, e[k]);
        set("doi", e.publications?.[0]?.doi);
        if ((e.usedBy || []).length) {
          rowsBox.innerHTML = "";
          e.usedBy.forEach(addRow);
        }
        $(".submit-form h2").textContent = `Suggest a correction to ${e.acronym || e.name}`;
        render();
      });
  }

  form.addEventListener("input", render);
  form.addEventListener("change", render);
  render();

  // The pre-filled issue: the same fields the GitHub issue form (.github/ISSUE_TEMPLATE/add-resource.yml) has.
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const e = check();
    if (!e) return;
    const repo = form.dataset.repo;
    if (!repo) return showErrors(["No GitHub repository is configured for submissions."]);
    const upd = val("update");
    const notes = val("notes");
    const body = [
      "```json",
      JSON.stringify(e, null, 2),
      "```",
      ...(notes ? ["", "**Notes from submitter**", "", notes] : []),
    ].join("\n");
    const params = new URLSearchParams({
      template: "add-resource.yml",
      title: `${upd ? "Update" : "Add"}: ${e.acronym || e.name}`,
      entry: body,
      "update-id": upd,
      orcid: cleanOrcid(val("orcid")),
    });
    const url = `${repo}/issues/new?${params}`;
    showErrors([]);
    // GitHub limits URL length; long entries fall back to copy-paste.
    if (url.length > 7500) {
      await navigator.clipboard?.writeText(body).catch(() => {});
      alert("This entry is too long for a pre-filled link. The entry was copied: paste it into the “Catalog entry” field of the form that opens next.");
      window.open(`${repo}/issues/new?template=add-resource.yml`, "_blank", "noopener");
    } else window.open(url, "_blank", "noopener");
  });

  document.getElementById("copy-json")?.addEventListener("click", async (ev) => {
    const e = check();
    if (!e) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(e, null, 2));
      ev.target.textContent = "Copied ✓";
      setTimeout(() => (ev.target.textContent = "Copy JSON for a pull request"), 1800);
    } catch {
      alert("Copy failed; select the preview text instead.");
    }
  });

  document.getElementById("download-json")?.addEventListener("click", () => {
    const e = check();
    if (!e) return;
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([JSON.stringify(e, null, 2)], { type: "application/json" })), download: `${e.id || "entry"}.json` });
    a.click();
    URL.revokeObjectURL(a.href);
  });
})();
