#!/usr/bin/env node
// Turns a "Add / update a resource" issue into a change to data/catalog.json.
// Used by .github/workflows/submission.yml. Reads the issue body from ISSUE_BODY, and who opened it from
// ISSUE_AUTHOR (GitHub login), ISSUE_AUTHOR_NAME, ISSUE_NUMBER and ISSUE_CREATED: the issue author is always
// credited on the entry, whether the issue came from the site's form or GitHub's issue form.
// Writes `id`, `mode` and `summary` to $GITHUB_OUTPUT; exits non-zero with a readable message on bad input.
import { readFile, writeFile, appendFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { validateCatalog } from "./validate-lib.mjs";
import { credit, cleanOrcid, cleanGithub, isBot, orcidOk } from "./contributors-lib.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const catalogPath = path.join(root, "data/catalog.json");
const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
const categories = JSON.parse(await readFile(path.join(root, "data/categories.json"), "utf8"));
const body = process.env.ISSUE_BODY || "";

async function out(k, v) {
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `${k}<<EOF\n${v}\nEOF\n`);
  else console.log(`${k}=${v}`);
}
async function fail(msg) {
  await out("error", msg);
  console.error(msg);
  process.exit(1);
}

// Issue forms render each field as "### Label\n\nvalue".
const field = (label) => body.match(new RegExp(`###\\s*${label}\\s*\\n+([\\s\\S]*?)(?=\\n###\\s|$)`, "i"))?.[1]?.trim();
const json = body.match(/```(?:json)?\s*\n([\s\S]*?)\n```/)?.[1];
if (!json) await fail("Couldn't find a ```json block with the entry in the issue.");
let entry;
try {
  entry = JSON.parse(json);
} catch (e) {
  await fail(`The entry JSON doesn't parse: ${e.message}`);
}
if (Array.isArray(entry)) entry = entry[0];

const updateId = (field("Existing entry id \\(for corrections\\)") || "").replace(/_No response_/i, "").trim() || null;
const slug = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
entry.id = slug(updateId || entry.id || entry.acronym || entry.name);

// Fill publication titles/years from Crossref so submitters only need the DOI.
for (const p of entry.publications || []) {
  p.doi = String(p.doi || "").replace(/^https?:\/\/(dx\.)?doi\.org\//, "");
  try {
    const r = await fetch(`https://api.crossref.org/works/${encodeURIComponent(p.doi)}`, { headers: { "User-Agent": "neuroschema-bot/1.0 (https://neuroschema.org)" } });
    if (r.ok) {
      const m = (await r.json()).message;
      if (!p.title || p.title.startsWith("(")) p.title = m.title?.[0] || p.title;
      p.year ??= m.issued?.["date-parts"]?.[0]?.[0];
    }
  } catch {}
}

// ---------- who to credit ----------
// The issue author comes from GitHub itself. Co-contributors come from the entry JSON (the site's form) or the
// issue form's "Other contributors" field, one per line: "@login", "Full Name" or either followed by ", <ORCID iD>".
const none = (s) => (!s || /^_No response_$/i.test(s.trim()) ? "" : s.trim());
const offered = Array.isArray(entry.contributors) ? entry.contributors : [];
delete entry.contributors; // credits are kept and extended below, never replaced by a submission
const people = [];
const bad = [];
// An issue opened by a bot account (never credited) credits only the people listed in it.
const author = process.env.ISSUE_AUTHOR && !isBot(process.env.ISSUE_AUTHOR) ? { github: process.env.ISSUE_AUTHOR, name: process.env.ISSUE_AUTHOR_NAME || undefined } : null;
const authorOrcid = cleanOrcid(none(field("Your ORCID iD \\(optional\\)")));
if (author) {
  const self = offered.find((c) => cleanGithub(c.github).toLowerCase() === author.github.toLowerCase());
  const orcid = authorOrcid || cleanOrcid(self?.orcid);
  if (orcid && !orcidOk(orcid)) bad.push(`"${orcid}" is not a valid ORCID iD.`);
  people.push({ ...author, name: author.name || self?.name?.trim() || undefined, orcid: orcidOk(orcid) ? orcid : undefined });
}
for (const c of offered) {
  const p = { github: cleanGithub(c.github) || undefined, name: String(c.name || "").trim() || undefined, orcid: cleanOrcid(c.orcid) || undefined };
  if (author && p.github?.toLowerCase() === author.github.toLowerCase()) continue;
  if ((p.github || p.name) && !(p.github && isBot(p.github))) people.push(p);
}
for (const line of none(field("Other contributors \\(optional\\)")).split("\n").map((s) => s.replace(/^[-*]\s*/, "").trim()).filter(Boolean)) {
  const [who, orcid] = line.split(",").map((s) => s.trim());
  const p = who.startsWith("@") ? { github: cleanGithub(who) } : { name: who };
  if (orcid) p.orcid = cleanOrcid(orcid);
  people.push(p);
}
for (const p of people) if (p.orcid && !orcidOk(p.orcid)) bad.push(`"${p.orcid}" (${p.github ? "@" + p.github : p.name}) is not a valid ORCID iD.`);
if (bad.length) await fail(`Contributors: ${bad.join(" ")}`);
const meta = {
  date: (process.env.ISSUE_CREATED || new Date().toISOString()).slice(0, 10),
  issue: Number(process.env.ISSUE_NUMBER) || undefined,
};

let mode;
const idx = catalog.findIndex((e) => e.id === entry.id);
if (updateId) {
  if (idx < 0) await fail(`There is no entry "${updateId}" to update.`);
  // Keep fields the submitter didn't send (e.g. curated modules/tools).
  catalog[idx] = { ...catalog[idx], ...Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== "" && !(Array.isArray(v) && !v.length))) };
  mode = "update";
} else {
  if (idx >= 0) await fail(`An entry with id "${entry.id}" already exists. If this is a correction, put "${entry.id}" in the "Existing entry id" field.`);
  catalog.push({ publications: [], usedBy: [], tags: [], ...entry });
  mode = "add";
}
{
  const target = catalog.find((e) => e.id === entry.id);
  let list = target.contributors || [];
  for (const p of people) list = credit(list, p, mode === "add" ? "added" : "updated", meta);
  if (list.length) target.contributors = list;
}

const problems = validateCatalog(catalog, categories);
if (problems.length) await fail(`The entry has problems:\n${problems.map((p) => `- ${p}`).join("\n")}`);

await writeFile(catalogPath, JSON.stringify(catalog, null, 2) + "\n");
await out("id", entry.id);
await out("mode", mode);
const saved = catalog.find((e) => e.id === entry.id);
await out("summary", `${mode === "add" ? "Add" : "Update"} ${saved.acronym || saved.name} (\`${entry.id}\`)`);
await out("credited", people.map((p) => (p.github ? `@${p.github}` : p.name)).join(", "));
console.log(`${mode}: ${entry.id}`);
