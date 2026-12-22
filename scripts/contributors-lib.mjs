// Contributor credit on catalog entries: who added or updated each resource.
// Shared by the validator, the submission workflow (issue → PR), the merged-PR credit workflow and the site build.
//
// An entry's "contributors" is a list of people, oldest first:
//   { "github": "login", "name": "Full Name", "orcid": "0000-0002-1825-0097",
//     "role": "added" | "updated", "date": "YYYY-MM-DD", "issue": 12, "pr": 34 }
// Each needs a GitHub login or a name. "issue"/"pr" point at the GitHub discussion the credit came from.

import { readFileSync } from "node:fs";

export const ROLES = ["added", "updated"];

// Accounts that are never credited: GitHub Apps ("…[bot]"), well-known automation, and the accounts in
// site.config.json "contributorsExclude" (the BOT_TOKEN account that opens submission and credit PRs, AI assistants
// named in Co-Authored-By lines). CONTRIBUTORS_EXCLUDE=a,b adds more.
const EXCLUDED = (() => {
  let cfg = [];
  try {
    cfg = JSON.parse(readFileSync(new URL("../site.config.json", import.meta.url), "utf8")).contributorsExclude || [];
  } catch {}
  return new Set([...cfg, ...String(process.env.CONTRIBUTORS_EXCLUDE || "").split(",")].map((x) => x.trim().toLowerCase()).filter(Boolean));
})();
export const isBot = (login) => !login || /\[bot\]$/i.test(login) || /^(github-actions|dependabot|renovate)$/i.test(login) || EXCLUDED.has(String(login).toLowerCase());
const GITHUB = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const ORCID = /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KEYS = new Set(["github", "name", "orcid", "role", "date", "issue", "pr"]);

// ORCID iDs end in an ISO 7064 MOD 11-2 check digit; this catches typos.
export function orcidOk(id) {
  if (!ORCID.test(id || "")) return false;
  const d = id.replace(/-/g, "");
  let total = 0;
  for (const c of d.slice(0, -1)) total = (total + Number(c)) * 2;
  const check = (12 - (total % 11)) % 11;
  return d.at(-1) === (check === 10 ? "X" : String(check));
}

// Accepts "0000-0002-1825-0097", "https://orcid.org/0000-…" or "orcid.org/0000-…".
export const cleanOrcid = (s) => String(s || "").trim().replace(/^(https?:\/\/)?(www\.)?orcid\.org\//i, "").toUpperCase();
export const cleanGithub = (s) => String(s || "").trim().replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/^@/, "").replace(/\/+$/, "");

export function contributorProblems(list, where) {
  if (list == null) return [];
  if (!Array.isArray(list)) return [`${where}: "contributors" must be a list`];
  const p = [];
  list.forEach((c, i) => {
    const at = `${where}: contributors[${i}]`;
    if (!c || typeof c !== "object") return p.push(`${at} must be an object`);
    for (const k of Object.keys(c)) if (!KEYS.has(k)) p.push(`${at}: unknown field "${k}"`);
    if (!c.github && !c.name) p.push(`${at} needs a "github" login or a "name"`);
    if (c.github != null && !GITHUB.test(c.github)) p.push(`${at}: "${c.github}" is not a GitHub login`);
    if (c.name != null && (typeof c.name !== "string" || !c.name.trim())) p.push(`${at}: "name" must be text`);
    if (c.orcid != null && !orcidOk(c.orcid)) p.push(`${at}: "${c.orcid}" is not a valid ORCID iD (0000-0000-0000-000X)`);
    if (c.role != null && !ROLES.includes(c.role)) p.push(`${at}: "role" must be ${ROLES.join(" or ")}`);
    if (c.date != null && !DATE.test(c.date)) p.push(`${at}: "date" must be YYYY-MM-DD`);
    for (const k of ["issue", "pr"]) if (c[k] != null && !(Number.isInteger(c[k]) && c[k] > 0)) p.push(`${at}: "${k}" must be a GitHub number`);
  });
  return p;
}

// The same person: same GitHub login, else same ORCID, else same name.
const key = (c) => (c.github ? `gh:${c.github.toLowerCase()}` : c.orcid ? `orcid:${c.orcid}` : `name:${String(c.name || "").trim().toLowerCase()}`);
export const samePerson = (a, b) =>
  (a.github && b.github && a.github.toLowerCase() === b.github.toLowerCase()) || (a.orcid && b.orcid && a.orcid === b.orcid) || key(a) === key(b);

// Adds a credit unless the person already has one for this role. Missing name/ORCID on an existing credit are filled in.
export function credit(list, person, role, extra = {}) {
  const out = [...(list || [])];
  const c = Object.fromEntries(Object.entries({ ...person, role, ...extra }).filter(([, v]) => v != null && v !== ""));
  const same = out.filter((x) => samePerson(x, c));
  for (const x of same) {
    if (!x.name && c.name) x.name = c.name;
    if (!x.orcid && c.orcid) x.orcid = c.orcid;
    if (!x.github && c.github) x.github = c.github;
  }
  if (!same.some((x) => (x.role || "added") === role)) out.push(c);
  return out;
}

// An entry without its credits, to tell a real change from a change to the credits only.
export const withoutCredit = (e) => JSON.stringify({ ...e, contributors: undefined });

// Ids of entries a change added or edited (credits alone don't count), with the role each change earns.
export function changedEntries(before, after) {
  const old = new Map((before || []).map((e) => [e.id, e]));
  return after.flatMap((e) => {
    const o = old.get(e.id);
    if (!o) return [{ id: e.id, role: "added" }];
    return withoutCredit(o) !== withoutCredit(e) ? [{ id: e.id, role: "updated" }] : [];
  });
}

// Per-person totals for the site: every person once, with the entries they added and updated.
export function contributorIndex(catalog) {
  const people = [];
  for (const e of catalog)
    for (const c of e.contributors || []) {
      if (c.github && isBot(c.github)) continue;
      let p = people.find((x) => samePerson(x, c));
      if (!p) people.push((p = { github: c.github, name: c.name, orcid: c.orcid, added: [], updated: [], first: null, last: null }));
      p.github ||= c.github;
      p.name ||= c.name;
      p.orcid ||= c.orcid;
      const bucket = (c.role || "added") === "added" ? p.added : p.updated;
      if (!bucket.includes(e.id)) bucket.push(e.id);
      if (c.date) {
        if (!p.first || c.date < p.first) p.first = c.date;
        if (!p.last || c.date > p.last) p.last = c.date;
      }
    }
  return people;
}
