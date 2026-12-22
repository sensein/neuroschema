"""Contributor credit: who added and updated each catalog entry (the entries' "contributors" list).

The per-person index mirrors contributorIndex in scripts/contributors-lib.mjs, so the API, the MCP tool, the chat and
the /contributors/ page agree. Used by app.py (/api/contributors), mcp_server.py (get_contributors) and chat.py
("who added NIfTI?", "what has Yaroslav contributed?", "who are the contributors?").
"""
from __future__ import annotations

import json
import re
from datetime import date

from . import store
from .ecosystem import COMMON, _norm


def _slug(p: dict) -> str:
    if p.get("github"):
        return p["github"].lower()
    if p.get("orcid"):
        return f"orcid-{p['orcid']}"
    return re.sub(r"[^a-z0-9]+", "-", (p.get("name") or "").lower()).strip("-")


def _same(a: dict, b: dict) -> bool:
    if a.get("github") and b.get("github"):
        return a["github"].lower() == b["github"].lower()
    if a.get("orcid") and b.get("orcid"):
        return a["orcid"] == b["orcid"]
    return _slug(a) == _slug(b)


def display(p: dict) -> str:
    name, gh = p.get("name"), p.get("github")
    return f"{name} (@{gh})" if name and gh else name or f"@{gh}"


def fmt_date(d: str | None) -> str:
    try:
        x = date.fromisoformat((d or "")[:10])
        return f"{x.day} {x.strftime('%b')} {x.year}"
    except ValueError:
        return ""


def _build(rows: list[dict]) -> dict:
    entries, people = {}, []
    for r in rows:
        e = json.loads(r["data"])
        entries[e["id"]] = {"id": e["id"], "label": e.get("acronym") or e["name"], "name": e["name"], "acronym": e.get("acronym"),
                            "kind": e.get("kind"), "category": e.get("category"), "maintainer": e.get("maintainer"),
                            "score": r["score"], "grade": r["grade"], "contributors": e.get("contributors") or []}
        for c in e.get("contributors") or []:
            p = next((x for x in people if _same(x, c)), None)
            if p is None:
                p = {"github": c.get("github"), "name": c.get("name"), "orcid": c.get("orcid"), "added": [], "updated": [], "first": None, "last": None}
                people.append(p)
            for k in ("github", "name", "orcid"):
                p[k] = p[k] or c.get(k)
            bucket = p["added"] if (c.get("role") or "added") == "added" else p["updated"]
            if e["id"] not in bucket:
                bucket.append(e["id"])
            if c.get("date"):
                p["first"] = min(filter(None, [p["first"], c["date"]]))
                p["last"] = max(filter(None, [p["last"], c["date"]]))
    for p in people:
        p["slug"] = _slug(p)
        p["profile"] = f"/contributors/#{p['slug']}"
        scores = [entries[i]["score"] for i in p["added"] if entries[i]["score"] is not None]
        p["averageScoreOfAdded"] = round(sum(scores) / len(scores)) if scores else None
        p["categories"] = sorted({entries[i]["category"] for i in p["added"] + p["updated"]})
    people.sort(key=lambda p: (-(len(p["added"]) + len(p["updated"])), (p.get("name") or p.get("github") or "").lower()))
    return {"entries": entries, "people": people}


async def _index() -> dict:
    return await store._cached("contributors", "SELECT id, data, score, grade FROM entries ORDER BY position", _build)


async def summary() -> dict:
    """Everyone credited, most contributions first, with totals."""
    ix = await _index()
    ppl = ix["people"]
    return {
        "contributors": len(ppl),
        "resourcesCredited": sum(1 for e in ix["entries"].values() if e["contributors"]),
        "resources": len(ix["entries"]),
        "additions": sum(len(p["added"]) for p in ppl),
        "updates": sum(len(p["updated"]) for p in ppl),
        "people": ppl,
    }


async def person(query: str) -> dict | None:
    """One person by GitHub login, ORCID iD, name or slug (case ignored), with the resources they added and updated."""
    ix = await _index()
    q = _norm(query.lstrip("@"))
    p = next((x for x in ix["people"] if q in {_norm(x.get("github") or ""), _norm(x.get("orcid") or ""), _norm(x.get("name") or ""), _norm(x["slug"])} - {""}), None)
    if p is None:
        p = _find_person(ix, query)
    if p is None:
        return None
    return {**p, "resources": {k: [_brief(ix["entries"][i]) for i in p[k]] for k in ("added", "updated")}}


async def of_resource(query: str) -> dict | None:
    """Who is credited on one resource (id, acronym or name), oldest credit first."""
    ix = await _index()
    e = _resource_index(ix).get(_norm(query))
    if e is None:
        return None
    return {"resource": _brief(e), "maintainer": e.get("maintainer"), "credits": e["contributors"]}


def _brief(e: dict) -> dict:
    return {"id": e["id"], "label": e["label"], "name": e["name"], "kind": e["kind"], "category": e["category"], "score": e["score"], "grade": e["grade"]}


# ---------- finding people and resources in a question ----------
def _resource_index(ix: dict) -> dict[str, dict]:
    idx: dict[str, dict] = {}
    for e in ix["entries"].values():
        for k in (e["id"], e["label"], e["name"], e["id"].replace("-", " ")):
            k = _norm(k)
            if k and k not in idx:
                idx[k] = e
    return idx


def _find_resource(ix: dict, text: str) -> dict | None:
    """The catalog resource a question names: the longest id, acronym or name it contains (whole words)."""
    t = f" {_norm(text)} "
    best = None
    for key, e in _resource_index(ix).items():
        if len(key) < 2 or f" {key} " not in t:
            continue
        if key in COMMON and not re.search(rf"\b{re.escape(e['label'])}\b", text):
            continue
        if best is None or len(key) > len(best[0]):
            best = (key, e)
    return best[1] if best else None


def _person_keys(ix: dict) -> list[tuple[str, dict]]:
    """Ways to name a person: login, full name, and first or last names (4+ letters) that only one person has.
    A login also matches by its start ("yarik" → yarikoptic)."""
    keys: list[tuple[str, dict]] = []
    token_owner: dict[str, list[dict]] = {}
    for p in ix["people"]:
        for k in (p.get("github"), p.get("name")):
            if k:
                keys.append((_norm(k), p))
        for tok in _norm(p.get("name") or "").split():
            if len(tok) >= 4:
                token_owner.setdefault(tok, []).append(p)
    keys += [(tok, ps[0]) for tok, ps in token_owner.items() if len(ps) == 1]
    return keys


def _find_person(ix: dict, text: str) -> dict | None:
    t = " " + _norm(re.sub(r"'s\b", "", text)) + " "
    best = None
    for key, p in _person_keys(ix):
        if f" {key} " in t and (best is None or len(key) > len(best[0])):
            best = (key, p)
    if best:
        return best[1]
    for word in t.split():  # "yarik" for yarikoptic
        if len(word) >= 5:
            for p in ix["people"]:
                if p.get("github") and p["github"].lower().startswith(word):
                    return p
    return None


CREDIT_WORDS = r"(add(ed|s)?|creat\w*|contribut\w*|submitt?\w*|curat\w*|credit\w*|put|enter\w*|includ\w*|updat\w*|edit\w*|correct\w*|made|done)"
WHO_DID = re.compile(rf"\bwho\b.{{0,40}}\b{CREDIT_WORDS}\b|\b(contributors?|credits?|credited)\b.{{0,12}}\b(of|for|to|on|behind)\b|\b{CREDIT_WORDS}\s+by\s+(whom|who)\b", re.I)
PERSON_DID = re.compile(rf"\b{CREDIT_WORDS}\b|\bcontributions?\b|\bwork(ed)?\b|\bresources?\b|\bentries\b", re.I)
EVERYONE = re.compile(r"\b(contributors?|who contribut\w*|top contribut\w*|most active|who (is|are) behind|who (added|adds|submitted) (the )?most|how many (people|contributors|persons))\b", re.I)
PRONOUN_THING = re.compile(r"\b(it|its|this|that|this one|that one)\b", re.I)
PRONOUN_PERSON = re.compile(r"\b(they|them|their|he|him|his|she|her|that person|this person)\b", re.I)
KIND_WORDS = {"ontology": r"ontolog(y|ies)", "schema": r"schemas?", "vocabulary": r"vocabular(y|ies)", "atlas": r"atlas(es)?",
              "data-standard": r"(data )?standards?", "knowledge-base": r"knowledge[- ]bases?"}
# People use these words loosely ("schemas" for data standards), so each asks for its group.
KIND_GROUP = {"ontology": ("ontology", "vocabulary"), "vocabulary": ("vocabulary", "ontology"), "schema": ("schema", "data-standard"),
              "data-standard": ("data-standard", "schema"), "atlas": ("atlas",), "knowledge-base": ("knowledge-base",)}
KIND_WORD = {"ontology": "ontologies and vocabularies", "vocabulary": "ontologies and vocabularies", "schema": "schemas and data standards",
             "data-standard": "schemas and data standards", "atlas": "atlases", "knowledge-base": "knowledge bases"}


async def question(text: str, history: list[str] | None = None) -> dict | None:
    """If the question is about credit, what it asks: {"mode": "resource" | "person" | "everyone", ...}; else None.

    "Who added NIfTI?" → resource. "What has Yaroslav contributed?" → person. "Who are the contributors?" → everyone.
    Follow-ups use earlier messages: "who added it?" (the resource named before), "what else did they add?" (the
    person named before, or the first person credited on the resource named before)."""
    ix = await _index()
    if not ix["people"]:
        return None
    t = text or ""
    hist = list(reversed(history or []))[:3]
    person_ = _find_person(ix, t)
    resource = _find_resource(ix, t)
    kind = next((k for k, rx in KIND_WORDS.items() if re.search(rf"\b{rx}\b", t, re.I)), None)

    if resource and WHO_DID.search(t) and not person_:
        return {"mode": "resource", "resource": resource}
    if person_ and PERSON_DID.search(t):
        return {"mode": "person", "person": person_, "kind": kind}
    if not resource and not person_:
        if PRONOUN_THING.search(t) and WHO_DID.search(t):
            for h in hist:
                if r := _find_resource(ix, h):
                    return {"mode": "resource", "resource": r}
        if PRONOUN_PERSON.search(t) and PERSON_DID.search(t) and re.search(r"\b(what|which|else|other|more|list|show)\b", t, re.I):
            for h in hist:
                if p := _find_person(ix, h):
                    return {"mode": "person", "person": p, "kind": kind}
                if (r := _find_resource(ix, h)) and r["contributors"]:
                    first = next((x for x in ix["people"] if _same(x, r["contributors"][0])), None)
                    if first:
                        return {"mode": "person", "person": first, "kind": kind, "via": r}
        if EVERYONE.search(t):
            return {"mode": "everyone"}
    return None


# ---------- answers (exact records; the same with or without the chat model) ----------
def _names(ids: list[str], ix: dict, n: int = 8) -> str:
    labels = [ix["entries"][i]["label"] for i in ids]
    return ", ".join(labels[:n]) + (f" and {len(labels) - n} more" if len(labels) > n else "")


def _ref(c: dict) -> str:
    if c.get("pr"):
        return f" in pull request #{c['pr']}"
    if c.get("issue"):
        return f" through issue #{c['issue']}"
    return ""


async def answer(q: dict) -> dict:
    """The answer text, the resources to show (ids) and the people, for a question() result."""
    ix = await _index()
    if q["mode"] == "resource":
        e = q["resource"]
        credits = e["contributors"]
        if not credits:
            text = f"No one is credited for {e['label']} in the catalog yet."
        else:
            added = [c for c in credits if (c.get("role") or "added") == "added"]
            updated = [c for c in credits if c.get("role") == "updated"]
            parts = []
            if added:
                first = added[0]
                others = [display(c) for c in added[1:]]
                parts.append(f"{e['label']} was added to the catalog by {display(first)}{' with ' + ', '.join(others) if others else ''}"
                             f"{' on ' + fmt_date(first.get('date')) if first.get('date') else ''}{_ref(first)}.")
            if updated:
                parts.append("It was updated by " + "; ".join(f"{display(c)}{' on ' + fmt_date(c.get('date')) if c.get('date') else ''}{_ref(c)}" for c in updated) + ".")
            text = " ".join(parts)
        if e.get("maintainer"):
            text += f" The resource itself is maintained by {e['maintainer']}."
        ppl = [p for p in ix["people"] if any(_same(p, c) for c in credits)]
        return {"text": text, "ids": [e["id"]], "people": ppl, "resource": _brief(e), "why": {e["id"]: [_credit_line(c) for c in credits][:3]}}

    if q["mode"] == "person":
        p = q["person"]
        kind = q.get("kind")
        kinds = KIND_GROUP.get(kind, (kind,)) if kind else None
        added = [i for i in p["added"] if not kinds or ix["entries"][i]["kind"] in kinds]
        updated = [i for i in p["updated"] if not kinds or ix["entries"][i]["kind"] in kinds]
        lead = f"{display(p)}"
        if q.get("via"):
            lead = f"{q['via']['label']} was added by {display(p)}, who"
        if not added and not updated:
            text = f"{lead} has no contributions among the {KIND_WORD.get(kind, 'resources')} in the catalog." if kind else f"{lead} has no contributions in the catalog."
        else:
            bits = []
            if added:
                noun = KIND_WORD.get(kind) if kind else f"resource{'s' if len(added) != 1 else ''}"
                bits.append(f"added {len(added)} {noun} ({_names(added, ix)})")
            if updated:
                bits.append(f"updated {len(updated)} ({_names(updated, ix)})")
            text = f"{lead} {' and '.join(bits)}."
            extra = []
            if p.get("first"):
                extra.append(f"contributing since {fmt_date(p['first'])}")
            scored = [ix["entries"][i]["score"] for i in added if ix["entries"][i]["score"] is not None]
            if scored and not kind:
                avg = round(sum(scored) / len(scored))
                extra.append(f"the {'one' if len(scored) == 1 else f'{len(scored)}'} they added that {'is' if len(scored) == 1 else 'are'} evaluated "
                             f"{'scores' if len(scored) == 1 else 'average'} {avg}/100")
            if p.get("categories") and not kind:
                extra.append(f"across {len(p['categories'])} categor{'ies' if len(p['categories']) != 1 else 'y'}")
            if extra:
                s = "; ".join(extra)
                text += " " + s[0].upper() + s[1:] + "."
        ids = sorted(added, key=lambda i: -(ix["entries"][i]["score"] or -1)) + sorted(updated, key=lambda i: -(ix["entries"][i]["score"] or -1))
        why = {i: ["Added" if i in p["added"] else "Updated"] for i in ids}
        return {"text": text, "ids": ids[:12], "people": [p], "why": why}

    s = await summary()
    top = s["people"][:5]
    text = (f"{s['contributors']} {'person is' if s['contributors'] == 1 else 'people are'} credited on {s['resourcesCredited']} of the "
            f"{s['resources']} resources in the catalog: {s['additions']} additions and {s['updates']} updates. "
            + "Most contributions: " + "; ".join(f"{display(p)}, {len(p['added'])} added{f', {len(p['updated'])} updated' if p['updated'] else ''}" for p in top) + ".")
    recent = sorted((c for e in ix["entries"].values() for c in e["contributors"] if c.get("date")), key=lambda c: c["date"], reverse=True)[:1]
    if recent:
        text += f" Most recent: {display(recent[0])}, {fmt_date(recent[0]['date'])}."
    return {"text": text, "ids": [], "people": s["people"][:8]}


def _credit_line(c: dict) -> str:
    return f"{'Updated' if c.get('role') == 'updated' else 'Added'} by {c.get('name') or '@' + str(c.get('github'))}{' · ' + fmt_date(c.get('date')) if c.get('date') else ''}"


def public(p: dict) -> dict:
    """A person for the chat's people cards."""
    return {k: p.get(k) for k in ("github", "name", "orcid", "slug", "profile", "first", "averageScoreOfAdded")} | {"added": len(p["added"]), "updated": len(p["updated"])}
