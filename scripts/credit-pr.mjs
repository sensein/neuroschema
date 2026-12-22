#!/usr/bin/env node
// Credits the author of a pull request that edits data/catalog.json directly (not through the issue form).
//
//   node scripts/credit-pr.mjs check <before-ref> [after-ref]   Markdown for the PR's check comment: which entries the
//                                                              PR adds or changes and whether its author is credited.
//   node scripts/credit-pr.mjs apply <before-ref> <after-ref>  After a merge: credit the author on those entries in
//                                                              the working tree's catalog. Prints the summary line.
//
// Reads PR_AUTHOR (GitHub login), PR_AUTHOR_NAME, PR_NUMBER and PR_DATE from the environment. Without an after-ref the
// working tree's catalog is used. Bot accounts are skipped. Writes `summary` to $GITHUB_OUTPUT when there is one.
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { changedEntries, credit, samePerson } from "./contributors-lib.mjs";

const [mode, beforeRef, afterRef] = process.argv.slice(2);
if (!["check", "apply"].includes(mode) || !beforeRef) {
  console.error("Usage: node scripts/credit-pr.mjs check|apply <before-ref> [after-ref]");
  process.exit(2);
}
const FILE = "data/catalog.json";
// A ref that can't be resolved is an error, never "an empty catalog": that would credit the author on every entry.
const at = (ref) => {
  execFileSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { stdio: "ignore" });
  try {
    return JSON.parse(execFileSync("git", ["show", `${ref}:${FILE}`], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }));
  } catch (err) {
    if (/does not exist|exists on disk, but not in/i.test(String(err.stderr || err.message))) return []; // no catalog yet at that commit
    throw err;
  }
};
const login = process.env.PR_AUTHOR || "";
const bot = !login || /\[bot\]$/i.test(login) || /^(github-actions|dependabot|renovate)$/i.test(login);
const before = at(beforeRef);
const merged = afterRef ? at(afterRef) : JSON.parse(readFileSync(FILE, "utf8"));
const changes = changedEntries(before, merged);
const person = { github: login, name: process.env.PR_AUTHOR_NAME || undefined };
const credited = (e) => (e?.contributors || []).some((c) => samePerson(c, person));
const label = (e) => e?.acronym || e?.name || e?.id;

if (mode === "check") {
  if (!changes.length || bot) process.exit(0);
  const byId = new Map(merged.map((e) => [e.id, e]));
  const rows = changes.map(({ id, role }) => {
    const e = byId.get(id);
    return `| [${label(e)}](https://neuroschema.org/o/${id}/) | ${role} | ${credited(e) ? "✅ credited" : "added on merge"} |`;
  });
  console.log(`### Contributor credit\n\n@${login} is credited for the entries this pull request ${changes.some((c) => c.role === "added") ? "adds or " : ""}changes. ` +
    `Credits show on each resource's page and on [/contributors/](https://neuroschema.org/contributors/).\n\n| Entry | Role | Credit |\n|---|---|---|\n${rows.join("\n")}\n\n` +
    `To add your ORCID iD or co-contributors, add them to the entry's \`contributors\` list, e.g. \`{ "github": "${login}", "orcid": "0000-0002-1825-0097" }\`.`);
  process.exit(0);
}

// apply: credit on the current catalog (main may have moved on since the merge).
if (bot) process.exit(0);
const catalog = JSON.parse(readFileSync(FILE, "utf8"));
const meta = { date: (process.env.PR_DATE || new Date().toISOString()).slice(0, 10), pr: Number(process.env.PR_NUMBER) || undefined };
const done = [];
for (const { id, role } of changes) {
  const e = catalog.find((x) => x.id === id);
  if (!e || credited(e)) continue;
  e.contributors = credit(e.contributors, person, role, meta);
  done.push(label(e));
}
if (!done.length) process.exit(0);
writeFileSync(FILE, JSON.stringify(catalog, null, 2) + "\n");
const summary = `Credit @${login} for ${done.length === 1 ? done[0] : `${done.length} entries`}${meta.pr ? ` (#${meta.pr})` : ""}`;
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `summary=${summary}\n`);
console.log(summary);
