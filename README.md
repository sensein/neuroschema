# NeuroSchema — neuroschema.org

A curated catalog of neuroscience ontologies, schemas, vocabularies and data standards. Every entry is evaluated automatically against the FAIR principles, maintenance and community adoption, with a progressive inactivity penalty. Each run records the exact version evaluated and keeps full provenance. The site is fully static, hosted on GitHub Pages: no server, no accounts. Search, recommendations and the chat run in the browser (with an optional on-device WebGPU model), and all data is published as open JSON files. Evaluation runs on the maintainer's machine; pushing the results redeploys the site.

<img width="1506" height="811" alt="image" src="https://github.com/user-attachments/assets/a16fe6cf-d4b2-4219-af9d-b1e373b77e8f" />


## Manuscript
- In progress

## Quick start

```bash
npm run dev               # build + preview at http://localhost:4321 (PORT=3200 npm run dev for another port)
npm run build             # build into dist/ (also validates the catalog)
npm run validate          # structural checks: fields, ids, URLs, DOIs format, duplicates
npm run validate:online   # + links resolve, DOIs exist in Crossref, OLS ids are real
npm run evaluate          # run the evaluation → data/evaluation.json + data/runs/<run>.json
docker build -t neuroschema/oops docker/oops     # OOPS! pitfall scanner, built from source
OOPS_IMAGE=neuroschema/oops ROBOT_JAR=robot.jar node scripts/quality.mjs   # quality checks (run locally; scripts/refresh.sh does it for you)
python3 scripts/pitfalls.py scan ontology.owl   # Python pitfall scan (fallback when OOPS! can't run)
npm run rescore           # recompute scores from stored facts after a rubric change (no network)
npm run quality:all       # ROBOT, pitfalls and imports read from the file, for every ontology; resumable
node scripts/sync-bbqs.mjs <ecokg output/graph.json> --commit <sha>   # refresh the BBQS paper graph behind /ecosystem/
python3 scripts/sync-bids-tools.py   # refresh the BIDS converters from the BIDS website (scripts/refresh.sh does it for you)
```

**Ecosystem graph (`/ecosystem/`).** Every catalog entry, placed by layer and research community, joined with the [BBQS standards paper](https://github.com/brain-bbqs/standards_paper)'s knowledge graph and the import/reuse links found by the evaluation. `data/ecosystem/bbqs-graph.json` is a vendored copy of the paper's graph (regenerate it with `ecokg report` in the paper's `knowledge_graph/`, then run the sync above). `data/ecosystem/alignment.json` is NeuroSchema's own: which paper node is which catalog entry, and where catalog-only entries sit. New entries fall back to defaults by category and kind.

**Tool lists from other sites (`data/tools/`).** Where a community already keeps a list of tools for its standard, the entry page shows that list instead of a copy curated here. `data/tools/bids-converters.json` is the BIDS website's list of converters ([bids.neuroimaging.io/tools/converters.html](https://bids.neuroimaging.io/tools/converters.html), from `data/tools/converters.yml` in [bids-standard/bids-website](https://github.com/bids-standard/bids-website)), copied at a recorded commit by `scripts/sync-bids-tools.py`, which `scripts/refresh.sh` runs. It appears as a *Converters* panel on the BIDS page and in `/o/bids/entry.json` (`toolLists`). Corrections go to the BIDS website, not here. The entry's own `tools` stay for the core tooling curated here.

Requires Node ≥ 18. There's nothing to `npm install`. Set `GITHUB_TOKEN` locally to avoid GitHub's 60 requests/hour limit when running `npm run evaluate`.

## How scoring works (rubric v4, deliberately strict)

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

Grades: A ≥ 85, B ≥ 70, C ≥ 55, D ≥ 40, E < 40. The rules live in [`scripts/rubric.mjs`](scripts/rubric.mjs).

**Data sources:**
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
- `scripts/quality.mjs` in CI: ROBOT ELK reasoning and report for every ontology (the OBO Dashboard's results are shown for comparison), plus the OOPS! pitfall scanner

**Versions and provenance.** Each run records the exact version evaluated: the version IRI/info in the artifact, or else the OLS version, release tag or commit. Every fact stores its source URL and retrieval time. Runs are archived, unchanged, in `data/runs/`, which feeds the per-entry history. Failed lookups carry forward the last good value, flagged.

> **Evaluation runs locally.** Run `npm run refresh` (or `scripts/refresh.sh --push`) to update scores: it pulls, runs the OOPS!/ROBOT quality checks in Docker, evaluates, rebuilds and commits `data/evaluation.json`, `data/runs/` and `data/quality/`. Your local run is the only writer of those files, so they never conflict. GitHub Actions only handle submissions and their checks. Set `GITHUB_TOKEN` (or log in with `gh`) first.

## Data, search and chat (all static)

```
data/*.json ──(local) evaluate / rescore / quality──▶ data/evaluation.json, data/runs/, data/quality/
     │                                                          │
     └────────────── scripts/build.mjs ◀────────────────────────┘
                          │
                          ▼
   dist/: HTML pages + open JSON (catalog.json, catalog.jsonld, /o/<id>/entry.json, contributors.json,
          ecosystem.json, runs/, search-index.json) + assist.json for the in-browser engine
                          │
                          ▼  .github/workflows/pages.yml on every push to main → gh-pages branch
                    GitHub Pages (neuroschema.org; pull request previews under /pr-preview/pr-<N>/)
```

- **Data & API** (`/api-docs/`): the JSON files above are the API: no keys, no rate limits, open CORS.
- **Embedding the ecosystem graph** (`/api-docs/#embed`): other sites can show the graph in an iframe (`/ecosystem/embed/?only=bids`: no header, analytics or cookies) or as a self-contained picture (`/ecosystem/figure/<id>.svg`, `/ecosystem/figure/all.svg`). The **Embed** button on `/ecosystem/` writes the snippet for the current view.
- **Find a resource** (`/recommend/`): the guided recommender and the chat assistant run in the browser over `assist.json`, a versioned snapshot built by `scripts/assist-data.mjs` from the same build as the catalog. The assistant has three modes, one per turn (D-036):
  - **Standard** (the default): a deterministic rules parser and templates. No model.
  - **Local AI**: a WebLLM model chosen by the user runs in a Web Worker on their GPU. It loads only after the user opts in, and nothing leaves the browser.
  - **Bring your own token**: OpenAI, Anthropic, Mistral, OpenRouter or any OpenAI-compatible server, called directly from the browser. The key is kept for the tab only.

  In an AI mode the model plans (strict JSON validated against one schema) and selects evidence. Deterministic handlers compute every fact from the snapshot, and blocks are rendered locally. Failures fall back to the rules once. Chats stay in the browser's local storage. Add `?debug=1` to see each turn's plan, planner and fallback reason.
- **Tests:** `node --test scripts/engine.test.mjs`.

The former server stack (`backend/`, `web/`, `infrastructure/`: FastAPI, Postgres, Ollama, accounts, MCP) is no longer deployed; see D-035 in DECISIONS.md.

## Layout

| Path | What |
|---|---|
| `data/catalog.json` | The curated catalog (edit via PR or the submission flow) |
| `data/catalog.schema.json` | JSON Schema for entries |
| `data/categories.json` | Domains |
| `data/evaluation.json` | Latest evaluation (generated) |
| `data/runs/*.json` | Archived run snapshots (generated, append-only) |
| `data/tools/*.json` | Tool lists copied from other sites, e.g. the BIDS website's converters (generated by `scripts/sync-bids-tools.py`) |
| `scripts/` | build, validate, evaluate, rubric, issue → entry, PR report |
| `src/assets/` | CSS, JS, logos, favicons, social image |
| `.github/` | issue form, PR template, workflows |

## Contributions (all through Git)

To change the catalog, rubric or code and preview the effect on scores locally, see [CONTRIBUTING.md](CONTRIBUTING.md).

1. A contributor fills in **neuroschema.org/submit**, which opens a pre-filled GitHub issue. They can also open the issue form directly, or send a pull request editing `data/catalog.json`.
2. **Submission to pull request** (`.github/workflows/submission.yml`) converts the issue into a pull request. It fills paper titles from Crossref and comments on the issue with the PR link, or with what needs fixing.
3. **Checks** (`.github/workflows/ci.yml`) runs on every PR. It validates the catalog and, as advisory checks that never block a PR, checks links, DOIs and OLS IDs for the changed entries. It posts a summary as a PR comment and in the job summary. No evaluation runs in CI.
   **Preview** (`.github/workflows/preview.yml`) builds the site as the PR would make it and links it in a PR comment (`neuroschema.org/pr-preview/pr-<N>/`); see [Deploy](#deploy).
4. A maintainer reviews and merges. **Deploy to GitHub Pages** (`.github/workflows/pages.yml`) publishes the site; the new resource is listed right away, marked *not evaluated yet*.
5. The maintainer's next local evaluation run (`scripts/refresh.sh --push`) scores it, and the push redeploys the site.

Contributors are credited on each entry (`contributors`: GitHub login, name, ORCID iD, role, date, issue/PR). Bot accounts are never credited: logins ending in `[bot]`, GitHub's automation accounts, and the accounts listed in `site.config.json` → `contributorsExclude` (the `BOT_TOKEN` account `neuroschema-bot`, and `claude`).

### Repository setup

- **Secrets:** add `BOT_TOKEN`, a fine-grained personal access token for this repo with *Contents*, *Pull requests* and *Issues* set to read & write. PRs opened by the bot then trigger the Checks workflow; with only the built-in token, GitHub doesn't run workflows on bot-created PRs. Keep the token's account (`neuroschema-bot`) in `site.config.json` → `contributorsExclude` so it is never listed as a contributor.
- **Pages:** Settings → Pages → Source: *Deploy from a branch*, branch `gh-pages`, folder `/ (root)`, custom domain `neuroschema.org` (`public/CNAME`), *Enforce HTTPS*. `pages.yml` creates the branch at its first run; until the Source is switched it also deploys through *GitHub Actions*, as before, and previews are not served. Point the domain's DNS at GitHub Pages (apex `A` records 185.199.108.153, .109.153, .110.153, .111.153, or a `CNAME` for `www`).
- **Labels:** create a `submission` label (the issue form applies it).
- **Branch protection on `main`:** require pull requests, and require the "Checks / validate-and-build" status to pass before merging.
- **Actions → General:** allow GitHub Actions to create pull requests.
- Set `"repository"` in `site.config.json` to the GitHub URL so the site links to the issue form.

## Deploy

GitHub Pages, from `.github/workflows/pages.yml`: every push to `main` validates the catalog, runs `node scripts/build.mjs` and publishes `dist/` to the `gh-pages` branch, which Pages serves. That covers merged submissions, credit PRs and the evaluation results you push after `scripts/refresh.sh`. There is no server to run, back up or pay for. Preview locally with `npm run dev`.

**Pull request previews.** `.github/workflows/preview.yml` builds a pull request merged into `main` and publishes it under `pr-preview/pr-<N>/` on the same branch, so it is served at `neuroschema.org/pr-preview/pr-<N>/`, and links it in a comment on the pull request ([rossjrw/pr-preview-action](https://github.com/rossjrw/pr-preview-action)). It updates the preview on every push and removes it when the pull request is closed. Each page of a preview has a banner naming the pull request and commit, is marked `noindex` and loads no analytics (`SITE_PREVIEW`, `SITE_PREVIEW_URL` at build time). Pull requests from branches of this repository, the bot's submissions among them, are previewed by themselves. A fork's pull request gets a read-only token, so a maintainer previews it after reading the change: *Actions → Preview → Run workflow* with its number, or with *remove* to take a preview down. The deploy from `main` keeps only the previews of open pull requests, so those of closed ones go at the next deploy.

## SEO

Every page has a canonical URL, Open Graph/Twitter cards and a JSON-LD `@graph`. The graph includes Organization, WebSite with SearchAction, BreadcrumbList, and, depending on the page, Dataset/DefinedTermSet, DataCatalog, ItemList or CollectionPage. The site also publishes `sitemap.xml`, `robots.txt`, a web manifest, `catalog.jsonld` (W3C DCAT), and per-entry PROV-O provenance in `/o/<id>/entry.json`.

## License

The NeuroSchema code and site are licensed under the [Apache License 2.0](LICENSE). Cataloged ontologies and schemas belong to their maintainers and keep their own licenses, which are shown on each record.
