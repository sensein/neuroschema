#!/usr/bin/env node
// Builds the static site into dist/ from data/*.json. Templates live in scripts/site.mjs (shared with web/server.mjs).
import { writeFile, mkdir, rm, cp } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { localData } from "./paths.mjs";
import { createSite, loadLocalData } from "./site.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, "dist");
const data = await loadLocalData();
const { catalog, categories, runs } = data;
const { files, evaluatedAt } = await createSite(data);

await rm(dist, { recursive: true, force: true });
await cp(path.join(root, "src/assets"), path.join(dist, "assets"), { recursive: true });
if (existsSync(path.join(root, "public"))) await cp(path.join(root, "public"), dist, { recursive: true });
for (const [p, render] of files) {
  const content = render();
  const out = path.join(dist, p);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, content);
}
// Data for the in-browser recommender and chat (src/assets/engine.js).
{ const m = await import("./assist-data.mjs"), assist = await m.assistData(data);
  await writeFile(path.join(dist, "assist.json"), JSON.stringify(assist));
  await writeFile(path.join(dist, "assist-checks.json"), JSON.stringify(m.assistChecks(data, assist))); }
// Hosting under a subfolder (e.g. https://sensein.group/neuroschema/ before the custom domain is set):
// BASE_PATH=/neuroschema prefixes every root-relative link to a file or folder of the site. Unset, nothing changes.
const base = (process.env.BASE_PATH || "").replace(/\/+$/, "");
if (base) {
  if (!/^(\/[A-Za-z0-9._-]+)+$/.test(base)) throw new Error(`BASE_PATH must look like /folder, got "${process.env.BASE_PATH}"`);
  const { readdir, readFile } = await import("node:fs/promises");
  const tops = (await readdir(dist)).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  // A site path: "/" + a top-level name of dist/, then the end of the path segment. Only after a quote, `url(`,
  // `url=` or a srcset separator, so regular expressions and prose in the scripts are left alone.
  const link = new RegExp(`(["'\`]|url\\(|url=|, )/(${tops})(?=[/"'\`?#)$\\s]|$)`, "g");
  const home = /((?:href|action)=["'])\/(?=["'?#])/g; // links to the home page
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (/\.(html|js|css|svg|webmanifest)$/.test(e.name)) {
        const before = await readFile(p, "utf8");
        const after = before.replace(link, `$1${base}/$2`).replace(home, `$1${base}/`);
        if (after !== before) await writeFile(p, after);
      }
    }
  };
  await walk(dist);
  console.log(`Base path: ${base}`);
}
if (existsSync(path.join(localData, "evaluation.json"))) console.log(`Note: previewing local evaluation data from .local/data (not committed). Deploys use data/ as committed by scripts/refresh.sh.`);
console.log(`Built ${files.size} files into dist/ (${catalog.length} entries, ${categories.length} categories, ${runs.length} archived run${runs.length === 1 ? "" : "s"}${evaluatedAt ? `, latest evaluation ${evaluatedAt}` : ""})`);
