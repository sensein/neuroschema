# NeuroSchema — neuroschema.org

A curated catalog of neuroscience ontologies, schemas, vocabularies and data standards. Every entry is scored automatically on FAIRness, quality, maintenance and adoption, and each score records the exact version it was measured on.

<img width="1506" height="811" alt="The NeuroSchema home page" src="https://github.com/user-attachments/assets/a16fe6cf-d4b2-4219-af9d-b1e373b77e8f" />

## How it works

![A contributor submits a resource; GitHub checks validate it and it is merged into the catalog. The evaluation runs on the maintainer's machine, looks up facts in registries and writes scores. GitHub Pages builds and hosts the site, which the browser reads as pages and open JSON.](docs/architecture.svg)

1. **Submit.** A contributor fills in [neuroschema.org/submit](https://neuroschema.org/submit/) or opens a pull request. GitHub checks validate the entry and a maintainer merges it into the catalog.
2. **Evaluate.** The maintainer runs the evaluation on their own machine. It looks up facts in public registries and writes the scores and their history.
3. **Publish.** Every push to `main` rebuilds the site on GitHub Pages. A new entry is listed right away, marked *not evaluated yet* until the next evaluation.
4. **Use.** The site is static: no server, no accounts. Search, recommendations and the chat run in the browser, and all data is open JSON.

## Quick start

```bash
npm run dev        # build and preview at http://localhost:4321
npm run validate   # check the catalog
npm run refresh    # run the evaluation and rebuild (maintainers)
```

Requires Node ≥ 18. There is nothing to `npm install`.

## Scoring

Each entry gets a score from 0 to 100 and a grade from A to E. The score adds up Findable, Accessible, Interoperable, Reusable, ontology quality, maintenance and adoption, minus penalties for inactivity and logical errors.

See [how we score](https://neuroschema.org/evaluation/) on the site, or [docs/scoring.md](docs/scoring.md) for the full rubric and data sources.

## Contributing

Add or correct a resource at [neuroschema.org/submit](https://neuroschema.org/submit/). To change the catalog, rubric or code, see [CONTRIBUTING.md](CONTRIBUTING.md).

## More

- [docs/maintaining.md](docs/maintaining.md): all commands, repository setup, deploy, data and API, the assistant.
- [DECISIONS.md](DECISIONS.md): why things are the way they are.
- [OntoReview](https://ontoreview.net/) (RRID:SCR_029380): the companion workbench to evaluate, improve, visualize and document your own ontologies.
- Manuscript: in progress.

## License

The NeuroSchema code and site are licensed under the [Apache License 2.0](LICENSE). Cataloged ontologies and schemas belong to their maintainers and keep their own licenses, which are shown on each record.
