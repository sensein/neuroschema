#!/usr/bin/env node
// Vendors the BBQS standards paper's ecosystem knowledge graph into data/ecosystem/bbqs-graph.json.
//
// The graph is built in https://github.com/brain-bbqs/standards_paper (knowledge_graph/, the `ecokg` tool).
// Generate its graph.json there, then copy it here:
//
//   cd standards_paper/knowledge_graph && uv venv && uv pip install -e . && ecokg report   # -> output/graph.json
//   node scripts/sync-bbqs.mjs path/to/output/graph.json --commit <standards_paper commit>
//
// Only the paper's nodes and edges are copied. How they line up with the NeuroSchema catalog (which paper
// node is which catalog entry, where catalog-only entries sit) lives in data/ecosystem/alignment.json.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const commit = args.includes("--commit") ? args[args.indexOf("--commit") + 1] : null;
if (!file) {
  console.error("Usage: node scripts/sync-bbqs.mjs <ecokg output/graph.json> --commit <sha>");
  process.exit(1);
}

const g = JSON.parse(await readFile(file, "utf8"));
// Homepages are in seeds.yaml (knowledge_graph/data/), next to output/: read id/homepage pairs line by line.
const homepages = {};
try {
  let id = null;
  for (const line of (await readFile(path.join(path.dirname(file), "../data/seeds.yaml"), "utf8")).split("\n")) {
    const m = line.match(/^\s*- id:\s*(\S+)/);
    if (m) id = m[1];
    const h = line.match(/^\s+homepage:\s*(\S+)/);
    if (h && id && h[1] !== "null") homepages[id] = h[1];
  }
} catch {
  console.warn("seeds.yaml not found next to output/: homepages left out");
}
const split = (s) => (s ? String(s).split(";").filter(Boolean) : []);
const nodes = g.nodes.map((n) => {
  // ecokg stores communities sorted; the home community (first in seeds.yaml) is kept separately.
  const communities = [n.home, ...split(n.communities).filter((c) => c !== n.home)];
  return {
    id: n.id,
    label: n.label || n.id,
    name: n.name || n.label || n.id,
    layer: n.layer,
    also_layers: split(n.also_layers),
    kind: n.kind || null,
    communities,
    rrid: n.rrid || null,
    fairsharing: n.fairsharing || null,
    homepage: homepages[n.id] || null,
  };
});
const edges = g.edges.map((e) => ({
  source: e.source,
  target: e.target,
  relation: e.relation,
  sources: split(e.sources),
  provenance: e.provenance || null,
  evidence: e.evidence || null,
  confidence: e.confidence || null,
  verified: e.verified === true,
  registry_labels: split(e.registry_labels),
}));

const out = {
  source: {
    repository: "https://github.com/brain-bbqs/standards_paper",
    path: "knowledge_graph/",
    commit,
    generatedBy: "ecokg report (output/graph.json)",
    syncedAt: new Date().toISOString().slice(0, 10),
    status: `Draft: ${edges.filter((e) => e.verified).length} of ${edges.filter((e) => e.sources.includes("curated")).length} curated edges expert-verified.`,
  },
  nodes,
  edges,
};
await mkdir(path.join(root, "data/ecosystem"), { recursive: true });
await writeFile(path.join(root, "data/ecosystem/bbqs-graph.json"), JSON.stringify(out, null, 1) + "\n");
console.log(`data/ecosystem/bbqs-graph.json: ${nodes.length} nodes, ${edges.length} edges (${out.source.status})`);
