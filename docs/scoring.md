# How scoring works (rubric v4, deliberately strict)

`Score = max(0, 100 · (F + A + I + R + Q + M + U) / possible − P)`. Here `possible` is 100 for ontologies and 80 for everything else, because Q only applies to ontologies. Q checks NeuroSchema couldn't run (no retrievable file, file too large, tool timed out) are left out of `possible` too, and such grades are marked with *.

| | Criterion | Max | Measures |
|---|---|---|---|
| F | Findable | 12 | PID, number of portals/registries indexing it (incl. LOV), citable reference |
| A | Accessible | 12 | homepage, artifact over HTTP(S), metadata persists in any registry |
| I | Interoperable | 12 | formal format, semantic-web IRIs, imports other vocabularies |
| R | Reusable | 12 | open license, version declared *inside* the artifact, OBO principles pass rate or a FAIRsharing listing |
| Q | Ontology consistency & quality | 20 | **logical consistency (10)**, OWL 2 DL, BFO/COB + RO, ROBOT report (OBO-style ontologies only), critical pitfalls |
| M | Maintenance | 16 | recency + releases in the last 12 months |
| U | Adoption | 16 | adopting projects, reuse by other ontologies, stars/citations |
| P | Penalties | −50 | inactivity (−4/year after 1 year, max −20; −10 if archived/legacy/OBO-inactive), inconsistent −20 (score capped at 54), critical pitfalls −3 each (max −12); unsatisfiable classes and ROBOT errors only cost Q points |

Grades: A ≥ 85, B ≥ 70, C ≥ 55, D ≥ 40, E < 40. The rules live in [`scripts/rubric.mjs`](../scripts/rubric.mjs).

## Data sources

- link checks
- the artifact itself (version IRI)
- git refs (commit, tags)
- GitHub
- OLS v2 (classes, properties, individuals, imports/exports, IRIs, languages)
- TIB Terminology Service
- BioPortal (with an API key)
- Bioregistry (cross-portal IDs, dependencies, reuse)
- OBO Foundry registry and OBO Dashboard (principle checks, ROBOT report, consistency, reuse)
- Crossref
- `scripts/quality.mjs`, run locally: ROBOT ELK reasoning and report for every ontology (the OBO Dashboard's results are shown for comparison), plus the OOPS! pitfall scanner

## Versions and provenance

Each run records the exact version evaluated: the version IRI/info in the artifact, or else the OLS version, release tag or commit. Every fact stores its source URL and retrieval time. Runs are archived, unchanged, in `data/runs/`, which feeds the per-entry history. Failed lookups carry forward the last good value, flagged.
