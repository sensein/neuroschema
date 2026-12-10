"""Recommendation chat, built for a small CPU-only server.

1. The user's words become filters with simple rules (areas, types, formats and must-haves are matched by name); no
   model call is needed for this step.
2. The recommender (recommend.py) returns ranked candidates with reasons.
3. A small instruction model (Ollama, LLM_MODEL) writes a short answer that may only use those candidates. The prompt
   is kept to a few hundred tokens and the answer is capped, and only LLM_CONCURRENCY answers are generated at once.

Without a model (LLM_URL empty, the server unreachable or busy) the chat still answers with the ranked matches.
Responses stream as NDJSON events: filters, results, token…, done.
"""
from __future__ import annotations

import asyncio
import json
import re
import time
from typing import AsyncIterator

import httpx

from . import recommend, settings, store

_slots = asyncio.Semaphore(max(1, settings.LLM_CONCURRENCY))
_status = {"at": 0.0, "ok": False}


async def available() -> bool:
    """Whether the model server answers (checked at most every 30 s)."""
    if not settings.LLM_URL:
        return False
    if time.monotonic() - _status["at"] < 30:
        return _status["ok"]
    try:
        async with httpx.AsyncClient(timeout=3) as c:
            r = await c.get(f"{settings.LLM_URL}/api/tags")
            names = [m.get("name") for m in r.json().get("models", [])]
            ok = r.status_code == 200 and any(n == settings.LLM_MODEL or n.split(":")[0] == settings.LLM_MODEL for n in names)
    except Exception:
        ok = False
    _status.update(at=time.monotonic(), ok=ok)
    return ok


# ---------- 1. words → filters (rules, no model) ----------
NEEDS = {
    "maintained": r"\b(maintained|active(ly)?|up[- ]to[- ]date|recent(ly)?|current|alive|updated)\b",
    "open_license": r"\b(open[- ]?(licen[cs]e|source|access)?|free(ly)? (to )?(use|reuse)|cc0|cc[- ]by|permissive|reusable)\b",
    "used": r"\b(widely used|popular|adopted|community|used by|established|well[- ]known|standard choice)\b",
}
# "best" is not a filter (ranking already prefers high scores); only an explicit quality ask is.
GRADE_WORDS = r"\b(high[- ]quality|high[- ]grade|grade [ab]|well[- ]evaluated)\b"
# "Best rated" orders the relevant results by grade (relevance still decides what is relevant).
SORT_WORDS = r"\b(best[- ]rated|top[- ]rated|highest[- ](rated|scor\w*|grade\w*)|best[- ](scor\w*|grade\w*)|by (score|grade))\b"
# People say "vocabulary" or "standard" loosely, so only these types become a hard filter.
STRICT_KINDS = {"ontology", "schema", "atlas", "knowledge-base"}


async def parse(text: str, history: list[str] | None = None) -> dict:
    """Filters from the user's latest message (with earlier user messages as context for follow-ups)."""
    opts = await recommend.options()
    t = text.lower()
    ctx = " ".join([*(history or [])[-3:], text]).lower()
    f: dict = {}
    for a in opts["areas"]:
        names = {a["id"].lower(), a["name"].lower(), a["name"].lower().split(" & ")[0], a["name"].lower().split(",")[0]}
        if any(n and len(n) > 3 and re.search(rf"\b{re.escape(n)}\b", ctx) for n in names):
            f["category"] = a["id"]
            break
    for k in [k for k in opts["kinds"] if k["id"] in STRICT_KINDS]:
        stem = k["id"].split("-")[0]
        stem = stem[:-1] if stem.endswith("y") else stem  # ontology → ontolog(y|ies)
        if re.search(rf"\b{re.escape(k['name'].lower())}s?\b|\b{re.escape(stem)}(s|ies|y|es)?\b", t) and stem not in ("data",):
            f["kind"] = k["id"]
            break
    for fm in opts["formats"]:
        if re.search(rf"(?<![\w-]){re.escape(fm['id'].lower())}(?![\w-])", ctx):
            f["format"] = fm["id"]
            break
    for key, rx in NEEDS.items():
        if re.search(rx, ctx):
            f[key] = True
    if re.search(GRADE_WORDS, t):
        f["min_grade"] = "B"
    if re.search(SORT_WORDS, t):
        f["sort"] = "score"
    # Connection questions: "Which ontologies does BIDS use?" (one resource), "and what connects to it?" (the
    # resource from an earlier message), "what standards are there and how do they connect?" (the whole graph).
    from . import ecosystem

    if ecosystem.is_connection_question(text):
        g = await ecosystem.graph()
        if g:
            n = ecosystem.mentioned(g, text)
            if not n and re.search(r"\b(it|its|this|that|them|those|these)\b", t):
                for h in reversed(history or []):
                    if n := ecosystem.mentioned(g, h):
                        break
            # Only this message's own words count: filters from earlier, unrelated questions would hide links.
            f = {k: v for k, v in f.items() if k in ("kind", "sort")}
            for key, rx in NEEDS.items():
                if re.search(rx, t):
                    f[key] = True
            if n:
                f["connects"] = n["id"]
            else:
                f["overview"] = True
    return f


# ---------- 3. the answer (model) ----------
def _brand() -> str:
    cfg = settings.site_config()
    return cfg.get("brand") or cfg.get("name") or "the catalog"


def connection_prompt(question: str, items: list[dict], conn: dict) -> list[dict]:
    """For "what connects to X?": the links themselves are the facts, catalog resources first, then the others."""
    r = conn["resource"]
    lines = []
    for i, x in enumerate(items[:6], 1):
        rels = "; ".join(f"{z['text']} [{z['source']}]" for z in (x.get("link") or {}).get("relations", [])[:2])
        lines.append(f"{i}. {x.get('acronym') or x['name']} | grade {x.get('grade') or 'not evaluated'}"
                     f"{f' ({x['score']}/100)' if x.get('score') is not None else ''} | {rels}")
    others = [f"- {o['label']}: {'; '.join(o['relations'])} [{o['source']}]" for o in conn.get("others", [])[:6]]
    # The exact links are written after this text by code (_connection_answer), because small models swap who
    # uses whom. The model only sums up, in its own words, what kinds of resources these are.
    system = (
        f"You explain how standards connect, using {_brand()}'s ecosystem graph. Using only the LINKS given, write one "
        f"or two sentences that sum up what kinds of resources {r['label']} connects to and how (for example: archives "
        "that accept its files, vocabularies it uses for annotation). Do not list the links one by one and do not "
        "state who uses whom: the exact list is shown right after your text. Never invent links. At most 50 words, plain text."
    )
    user = (f"QUESTION: {question}\n\n{r['label']} ({r['name']}) has {conn['count']} links.\n\nLINKS (in the catalog):\n"
            + ("\n".join(lines) or "(none)") + ("\n\nOTHER (not in the catalog):\n" + "\n".join(others) if others else ""))
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


KIND_PLURAL = {"ontology": "ontologies and vocabularies", "vocabulary": "ontologies and vocabularies", "atlas": "ontologies and atlases",
               "knowledge-base": "knowledge bases and ontologies", "schema": "schemas and standards", "data-standard": "data standards"}


def _connection_answer(items: list[dict], conn: dict) -> str:
    """The connection answer without a model: the links, in words."""
    if not conn.get("found"):
        return f"I couldn't find “{conn.get('query')}” in the ecosystem graph. Try its acronym or full name."
    r = conn["resource"]["label"]
    if not conn["count"]:
        return f"No links to {r} are recorded yet."
    parts = [f"{r} has {conn['count']} recorded link{'s' if conn['count'] != 1 else ''}"
             + (f"; these are the {KIND_PLURAL.get(conn['kind'], conn['kind'])} among them." if conn.get("kind") else ".")]
    if items:
        parts.append("In the catalog: " + "; ".join(
            f"{x.get('acronym') or x['name']} ({((x.get('link') or {}).get('relations') or [{}])[0].get('text', 'linked')})" for x in items[:5]) + ".")
    if conn.get("others"):
        parts.append("Also linked, not in the catalog: " + ", ".join(o["label"] for o in conn["others"][:8]) + ".")
    return " ".join(parts)


def overview_prompt(question: str, ov: dict) -> list[dict]:
    """For "what standards are there and how do they connect?": a short framing; the facts follow (_overview_answer)."""
    hubs = "; ".join(f"{h['label']} ({h['links']} links, {h['bridgeLinks']} bridges, {h['communityLabel']})" for h in ov["hubs"][:6])
    system = (
        f"You explain the neuroscience data standards ecosystem, using {_brand()}'s ecosystem graph. Using only the FACTS, "
        "write two or three sentences on how the ecosystem fits together: archives accept data in file and dataset "
        "standards, which use ontologies and vocabularies for annotation; name the most connected resources. Do not "
        "invent resources or links; the exact numbers are shown after your text. At most 70 words, plain text."
    )
    tally = lambda xs: ", ".join("%s (%d)" % (x["label"], x["count"]) for x in xs)  # noqa: E731
    user = (f"QUESTION: {question}\n\nFACTS: {ov['nodes']} resources, {ov['edges']} links, {ov['bridges']} bridges between communities.\n"
            f"Layers: {tally(ov['layers'])}.\nCommunities: {tally(ov['communities'])}.\nMost connected: {hubs}.")
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def _overview_answer(ov: dict) -> str:
    """The overview without a model: the graph in numbers, the hubs and the main bridges."""
    parts = [f"The ecosystem graph has {ov['nodes']} resources ({ov['inCatalog']} in the catalog, {ov['paperOnly']} only in the BBQS "
             f"standards paper) and {ov['edges']} links, {ov['bridges']} of them bridges between research communities.",
             "By layer: " + ", ".join(f"{x['label'].lower()} {x['count']}" for x in ov["layers"]) + ".",
             "Most connected: " + ", ".join(f"{h['label']} ({h['links']} links)" for h in ov["hubs"][:6]) + "."]
    if ov["topBridges"]:
        parts.append("Bridges include: " + "; ".join(b["text"] for b in ov["topBridges"][:3]) + ".")
    return " ".join(parts)


def prompt(question: str, items: list[dict], relaxed: list[str]) -> list[dict]:
    """A compact prompt: the question and up to five candidates, one line each."""
    lines = []
    for i, x in enumerate(items[:5], 1):
        lines.append(
            f"{i}. {x.get('acronym') or x['name']} ({x['name']}) | {x.get('kindLabel') or x.get('kind')} | grade {x.get('grade') or 'not evaluated'}"
            f"{f' ({x['score']}/100)' if x.get('score') is not None else ''} | used by {x.get('adopters') or 0} projects | "
            f"updated {(x.get('lastActivity') or 'unknown')[:7]} | license {x.get('license') or 'unknown'} | {x.get('description') or ''}"
        )
    note = f"\nNote: no exact match, so these filters were relaxed: {', '.join(relaxed)}." if relaxed else ""
    system = (
        f"You help researchers choose resources from {_brand()}, a catalog of evaluated ontologies, schemas and standards. "
        "Recommend only from the CANDIDATES list; never mention anything else. Pick the best one to three for the question. "
        "For each, give one short sentence on why it fits, using the facts given (grade, use, updates, license). "
        "Mention a trade-off if there is one. Only state facts that appear in the list; do not call a resource widely used "
        "unless it is used by several projects. Be brief: at most 110 words, plain text, no headings, no lists of fields, "
        "and do not mention the word CANDIDATES."
    )
    user = f"QUESTION: {question}\n\nCANDIDATES:\n" + ("\n".join(lines) or "(none)") + note
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


async def _generate(messages: list[dict]) -> AsyncIterator[str]:
    body = {
        "model": settings.LLM_MODEL, "messages": messages, "stream": True, "keep_alive": "30m",
        "options": {"temperature": 0.2, "num_predict": settings.LLM_MAX_TOKENS, "num_ctx": 2048, **({"num_thread": settings.LLM_THREADS} if settings.LLM_THREADS else {})},
    }
    async with httpx.AsyncClient(timeout=httpx.Timeout(settings.LLM_TIMEOUT, connect=5)) as c:
        async with c.stream("POST", f"{settings.LLM_URL}/api/chat", json=body) as r:
            r.raise_for_status()
            async for line in r.aiter_lines():
                if not line:
                    continue
                d = json.loads(line)
                if d.get("message", {}).get("content"):
                    yield d["message"]["content"]
                if d.get("done"):
                    break


def _plain_answer(items: list[dict], relaxed: list[str]) -> str:
    """The answer when no model is available: the top matches with their strongest reasons."""
    if not items:
        return "I couldn't find a matching resource. Try fewer or different words, or browse the catalog."
    top = items[:3]
    parts = [f"{x.get('acronym') or x['name']}: {'; '.join(x['why'][:3])}." for x in top]
    lead = f"No exact match ({', '.join(relaxed)} relaxed), but these come closest. " if relaxed else "Best matches: "
    return lead + " ".join(parts)


async def stream(messages: list[dict], user_id: int | None = None, chat_id: str | None = None, log: bool = True,
                 session: str | None = None, sort: str | None = None) -> AsyncIterator[bytes]:
    """NDJSON events for one chat turn. Signed in (user_id): the turn is saved to chat_id, or to a new chat.
    With `log`, the turn also goes to the anonymous chat log (no identity), and a `log` event carries its id for feedback."""
    def ev(**d) -> bytes:
        return (json.dumps(d, ensure_ascii=False) + "\n").encode()

    users = [m["content"] for m in messages if m.get("role") == "user" and m.get("content")]
    question = users[-1].strip()[:600]
    if user_id:
        from . import chats

        if not chat_id or not await chats.owned(user_id, chat_id):
            c = await chats.start(user_id, question)
            chat_id = c["id"]
            yield ev(type="chat", id=chat_id, title=c["title"], new=True)
        else:
            yield ev(type="chat", id=chat_id, new=False)
    # Credit questions ("who added NIfTI?", "what has Yaroslav contributed?", "who are the contributors?") are answered
    # from the entries' contributor records, exactly, with or without the model: there is nothing for it to add.
    from . import contributors
    from .contributors import public as _public

    cq = await contributors.question(question, users[:-1])
    if cq:
        a = await contributors.answer(cq)
        items = await store.summaries(a["ids"])
        for x in items:
            x["why"] = a.get("why", {}).get(x["id"], []) + [f"Grade {x['grade']} ({x['score']}/100)" if x.get("grade") else "Not evaluated yet"]
        credits = {"mode": cq["mode"], "people": [_public(p) for p in a["people"]], **({"resource": a["resource"]} if a.get("resource") else {})}
        filters_ = {"contributors": cq["mode"]}
        yield ev(type="filters", filters=filters_, relaxed=[], words=[])
        yield ev(type="results", items=items)
        yield ev(type="contributors", credits=credits)
        yield ev(type="token", text=a["text"])
        lid = None
        if log:
            from . import chatlog

            lid = await chatlog.log_turn(session, question, filters_, [x["id"] for x in items], a["text"], None)
            yield ev(type="log", id=lid)
        if user_id and chat_id:
            from . import chats

            await chats.add_turn(chat_id, question, a["text"], {"items": items, "filters": filters_, "relaxed": [], "words": [], "model": None,
                                                              "logId": lid, "credits": credits})
        yield ev(type="done", model=None)
        return

    filters = await parse(question, users[:-1])
    sort = filters.pop("sort", None) or sort
    if filters.pop("overview", False):
        # The whole graph: its most connected catalog resources are the results, in that order.
        from . import ecosystem

        conn = ecosystem.overview(await ecosystem.graph(), filters.get("kind"))
        hubs = {h["entry"]: h for h in conn["hubs"] if h.get("entry")}
        rec = await recommend.recommend(None, limit=6, sort=sort, _ids=list(hubs), **{k: v for k, v in filters.items() if k != "kind"})
        order = list(hubs)
        rec["items"].sort(key=lambda x: order.index(x["id"]) if x["id"] in order else 99)
        for x in rec["items"]:
            h = hubs.get(x["id"])
            if h:
                x["why"] = [f"{h['links']} links in the ecosystem graph, {h['bridgeLinks']} bridging communities"] + x["why"]
        rec["filters"] = {**rec["filters"], "overview": True}
    else:
        rec = await recommend.recommend(question, limit=6, sort=sort, **filters)
        conn = rec.get("connects")
    yield ev(type="filters", filters=rec["filters"], relaxed=rec["relaxed"], words=rec["words"])
    yield ev(type="results", items=rec["items"])
    if conn:
        yield ev(type="connections", connects=conn)
    model = None
    answer: list[str] = []
    is_overview = bool(conn and conn.get("overview"))
    if is_overview:
        plain = lambda: _overview_answer(conn)  # noqa: E731
    elif conn:
        plain = lambda: _connection_answer(rec["items"], conn)  # noqa: E731
    else:
        plain = lambda: _plain_answer(rec["items"], rec["relaxed"])  # noqa: E731
    has_facts = bool(rec["items"] or (conn and (conn.get("others") or is_overview)))
    if has_facts and await available() and not _slots.locked():
        async with _slots:
            try:
                model = settings.LLM_MODEL
                got = False
                if is_overview:
                    msgs = overview_prompt(question, conn)
                elif conn and conn.get("found"):
                    msgs = connection_prompt(question, rec["items"], conn)
                else:
                    msgs = prompt(question, rec["items"], rec["relaxed"])
                async for piece in _generate(msgs):
                    got = True
                    answer.append(piece)
                    yield ev(type="token", text=piece)
                if not got:
                    raise RuntimeError("empty answer")
                if conn and conn.get("found"):  # the links themselves, exactly as recorded
                    tail = "\n\n" + plain()
                    answer.append(tail)
                    yield ev(type="token", text=tail)
            except Exception:
                _status.update(at=time.monotonic(), ok=False)
                model = None
                answer[:] = [plain()]
                yield ev(type="token", text=answer[0])
    else:
        if has_facts and settings.LLM_URL and _slots.locked():
            yield ev(type="notice", text="The assistant is busy, so here are the best matches directly.")
        answer[:] = [plain()]
        yield ev(type="token", text=answer[0])
    lid = None
    if log:
        from . import chatlog

        lid = await chatlog.log_turn(session, question, {**rec["filters"], **({"sort": sort} if sort else {})},
                                     [x["id"] for x in rec["items"]], "".join(answer), model)
        yield ev(type="log", id=lid)
    if user_id and chat_id:
        from . import chats

        data = {"items": rec["items"], "filters": rec["filters"], "relaxed": rec["relaxed"], "words": rec["words"], "model": model, "logId": lid,
                **({"connects": conn} if conn else {})}
        await chats.add_turn(chat_id, question, "".join(answer), data)
    yield ev(type="done", model=model)


def status() -> dict:
    return {"configured": bool(settings.LLM_URL), "model": settings.LLM_MODEL if settings.LLM_URL else None}


async def _store_ok() -> bool:  # used by tests
    return bool(await store.stats())
