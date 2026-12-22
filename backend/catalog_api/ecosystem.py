"""How standards connect: the ecosystem graph (/ecosystem/) for recommendations, the API and MCP.

The graph is built at ingest by scripts/ecosystem.mjs, the same code as the site's page: every catalog entry, the BBQS
standards paper's resources and links, and the import/reuse links found by the evaluation. Here it answers "what is
connected to X?": each link with its relation, its source (BBQS paper or NeuroSchema evaluation) and its evidence.
"""
from __future__ import annotations

import re

from . import store

SCOPE_LABEL = {"bridge": "bridge between communities", "within": "within the same community", "shared": "shared infrastructure"}
SCOPE_ORDER = {"bridge": 0, "within": 1, "shared": 2}
SOURCE_LABEL = {"curated": "curated", "rrid": "RRID", "fairsharing": "FAIRsharing"}
# Catalog kinds and the paper's layers, so "which ontologies…" also covers resources only in the paper.
KIND_LAYERS = {"ontology": {"ontology_terminology"}, "vocabulary": {"ontology_terminology"}, "atlas": {"ontology_terminology"},
               "knowledge-base": {"ontology_terminology"}, "schema": {"data_standard", "dataset_organization", "schema_language"},
               "data-standard": {"data_standard", "dataset_organization"}}

# Questions about connections: "what connects to BIDS", "which ontologies does NWB use", "works with", "bridges"…
INTENT = re.compile(
    r"\b(connect\w*|link\w*|works? (with|together)|compatib\w*|interoperat\w*|integrat\w*|bridg\w*|related to|relationship\w*|"
    r"relations?|depend\w*|imports?|import(s|ed|ing)|reus\w*|used (by|with|in|together)|uses|use[sd]? with|use[sd]? by|alongside|"
    r"pair\w* with|go(es)? with|fits? with|fit together|relate|interact\w*|landscape|ecosystem|neighbou?rs?)\b"
    r"|\b(does|do|can)\b[^?.!]*\b(use|support|accept|organi[sz]e|annotate|extend|store|reference)\b"
)


async def graph() -> dict | None:
    return (await store._meta()).get("ecosystem")


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


def _index(g: dict) -> dict[str, dict]:
    """Every way to name a node (id, label, full name; case and punctuation ignored) → node."""
    idx: dict[str, dict] = {}
    for n in g["nodes"]:
        for k in (n["id"], n["label"], n["name"], n["id"].replace("-", " ")):
            k = _norm(k)
            if k and k not in idx:
                idx[k] = n
    return idx


def resolve(g: dict | None, text: str | None) -> dict | None:
    """The node named exactly by text (an id, acronym or name)."""
    if not g or not text:
        return None
    return _index(g).get(_norm(text))


# Short labels that are also everyday words; they only count when written in capitals (e.g. "CL", "GO", "HED").
COMMON = {"go", "cl", "hed", "mf", "nd", "json", "yaml", "tiff", "mp4", "gin", "bil", "sparc", "ember", "pro", "cas", "nix", "cdes"}


def mentioned(g: dict | None, text: str) -> dict | None:
    """The resource a question is about: the longest node name it contains (whole words)."""
    if not g or not text:
        return None
    t = f" {_norm(text)} "
    best = None
    for key, n in _index(g).items():
        if len(key) < 2 or f" {key} " not in t:
            continue
        if key in COMMON and not re.search(rf"\b{re.escape(n['label'])}\b", text):
            continue
        if best is None or len(key) > len(best[0]):
            best = (key, n)
    return best[1] if best else None


def is_connection_question(text: str) -> bool:
    return bool(INTENT.search(text or ""))


def relation_text(g: dict, r: dict, names: dict[str, str]) -> str:
    verb = (g.get("relations") or {}).get(r["relation"]) or r["relation"].replace("_", " ")
    return f"{names[r['from']]} {verb} {names[r['to']]}"


def source_text(r: dict) -> str:
    if r.get("origin") == "neuroschema":
        return "NeuroSchema evaluation"
    s = ", ".join(SOURCE_LABEL.get(x, x) for x in r.get("sources") or [])
    v = (" · verified" if r.get("verified") else " · not yet verified") if "curated" in (r.get("sources") or []) else ""
    conf = f" · {r.get('confidence')} confidence" if r.get("confidence") else ""
    return f"BBQS paper ({s}){conf}{v}"


def connections(g: dict, node_id: str, kind: str | None = None) -> list[dict]:
    """Everything linked to node_id, bridges first: the other resource, the scope and each relation in words."""
    names = {n["id"]: n["label"] for n in g["nodes"]}
    by_id = {n["id"]: n for n in g["nodes"]}
    layers = KIND_LAYERS.get(kind or "")
    out = []
    for e in g["edges"]:
        if node_id not in (e["s"], e["t"]):
            continue
        other = by_id[e["t"] if e["s"] == node_id else e["s"]]
        if layers and other["layer"] not in layers:
            continue
        out.append({
            "id": other["id"], "label": other["label"], "name": other["name"], "entry": other.get("entry"), "homepage": other.get("homepage"),
            "layer": other["layer"], "community": other["communities"][0], "bbqs": other.get("bbqs", False),
            "scope": e["scope"], "scopeLabel": SCOPE_LABEL[e["scope"]],
            "relations": [{"text": relation_text(g, r, names), "relation": r["relation"], "origin": r["origin"], "source": source_text(r),
                           "evidence": r.get("evidence") if r.get("origin") == "bbqs" else None} for r in e["rels"]],
        })
    out.sort(key=lambda x: (SCOPE_ORDER[x["scope"]], x["label"].lower()))
    return out


def overview(g: dict, kind: str | None = None) -> dict:
    """The whole graph in numbers, for "what standards are there and how do they connect?": totals, resources per
    layer and community, the most connected resources (bridges count double) and the bridges between communities."""
    layers = KIND_LAYERS.get(kind or "")
    by_id = {n["id"]: n for n in g["nodes"]}
    comm = {c["id"]: c["label"] for c in g.get("communities") or []}
    layer = {l["id"]: l["label"] for l in g.get("layers") or []}
    deg: dict[str, list[int]] = {n["id"]: [0, 0] for n in g["nodes"]}
    for e in g["edges"]:
        for x in (e["s"], e["t"]):
            deg[x][0] += 1
            deg[x][1] += e["scope"] == "bridge"
    pool = [n for n in g["nodes"] if not layers or n["layer"] in layers]
    hubs = sorted(pool, key=lambda n: (-deg[n["id"]][0], -deg[n["id"]][1], n["label"].lower()))[:8]
    names = {n["id"]: n["label"] for n in g["nodes"]}
    bridges = [e for e in g["edges"] if e["scope"] == "bridge"]
    bridges.sort(key=lambda e: -(deg[e["s"]][0] + deg[e["t"]][0]))
    count = lambda key, labels: [{"label": labels.get(k, k), "count": v} for k, v in  # noqa: E731
                                 sorted(_tally(key(n) for n in g["nodes"]).items(), key=lambda kv: -kv[1])]
    return {
        "found": True, "overview": True,
        "nodes": len(g["nodes"]), "edges": len(g["edges"]), "bridges": len(bridges),
        "inCatalog": sum(1 for n in g["nodes"] if n.get("entry")),
        "paperOnly": sum(1 for n in g["nodes"] if not n.get("entry")),
        "layers": count(lambda n: n["layer"], layer),
        "communities": count(lambda n: n["communities"][0], comm),
        "hubs": [{**node_summary(n), "links": deg[n["id"]][0], "bridgeLinks": deg[n["id"]][1],
                  "communityLabel": comm.get(n["communities"][0], n["communities"][0])} for n in hubs],
        "topBridges": [{"text": relation_text(g, e["rels"][0], names),
                        "between": [comm.get(by_id[e["s"]]["communities"][0]), comm.get(by_id[e["t"]]["communities"][0])]} for e in bridges[:6]],
    }


def _tally(xs) -> dict:
    out: dict = {}
    for x in xs:
        out[x] = out.get(x, 0) + 1
    return out


def node_summary(n: dict) -> dict:
    return {"id": n["id"], "label": n["label"], "name": n["name"], "entry": n.get("entry"), "layer": n["layer"],
            "communities": n["communities"], "bbqs": n.get("bbqs", False), "homepage": n.get("homepage")}


async def connections_of(resource: str, kind: str | None = None) -> dict | None:
    """The API/MCP answer for one resource, or None if it isn't in the graph."""
    g = await graph()
    n = resolve(g, resource)
    if not n:
        return None
    links = connections(g, n["id"], kind)
    return {
        "resource": node_summary(n),
        "count": len(links),
        "byScope": {s: sum(1 for x in links if x["scope"] == s) for s in SCOPE_ORDER},
        "connections": links,
        "source": (g.get("source") or {}).get("repository"),
    }
