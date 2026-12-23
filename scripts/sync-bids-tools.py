#!/usr/bin/env python3
"""Vendor the BIDS website's list of converters into data/tools/bids-converters.json.

The BIDS website lists the tools that convert data to BIDS
(https://bids.neuroimaging.io/tools/converters.html), from data/tools/converters.yml
in https://github.com/bids-standard/bids-website. This copies that list, pinned to a
commit, so that the BIDS page here shows the same converters. Corrections and new
converters go to that file, not here.

  python3 scripts/sync-bids-tools.py                     # the latest commit on bids-website's main
  python3 scripts/sync-bids-tools.py --ref <sha|branch>  # a given commit
  python3 scripts/sync-bids-tools.py --file path/to/converters.yml --commit <sha>  # a local checkout, offline

scripts/refresh.sh runs it before the build. Needs PyYAML (requirements.txt).
GITHUB_TOKEN, if set, is sent to the GitHub API to avoid its 60 requests/hour limit.
"""

import argparse
import datetime
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

try:
    import yaml
except ImportError:
    sys.exit("PyYAML is needed: pip install -r requirements.txt")

REPO = "bids-standard/bids-website"
PATH = "data/tools/converters.yml"
PAGE = "https://bids.neuroimaging.io/tools/converters.html"
OUT = Path(__file__).resolve().parent.parent / "data" / "tools" / "bids-converters.json"
# Placeholders the YAML uses for "not known yet".
UNKNOWN = {"", "?", "??", "???", "none", "null", "n/a", "na", "tbd"}


def get(url, accept=None):
    req = urllib.request.Request(url, headers={"User-Agent": "neuroschema-sync"})
    if accept:
        req.add_header("Accept", accept)
    token = os.environ.get("GITHUB_TOKEN")
    if token and url.startswith("https://api.github.com/"):
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8")


def text(v):
    """A YAML scalar as one line of text, or None if it is empty or a placeholder."""
    if v is None or isinstance(v, (list, dict)):
        return None
    s = re.sub(r"\s+", " ", str(v)).strip()
    return None if s.lower() in UNKNOWN else s


def texts(v):
    """A YAML list (or a single scalar) as a list of texts, placeholders dropped."""
    items = v if isinstance(v, list) else [v]
    out = []
    for x in items:
        s = text(x)
        if s and s not in out:
            out.append(s)
    return out


def web(v):
    s = text(v)
    return s if s and re.match(r"^https?://", s) else None


def converter(c):
    name = text(c.get("name"))
    url = web(c.get("repo_url")) or web(c.get("documentation"))
    if not name or not url:
        return None
    t = {"name": name, "url": url}
    docs = web(c.get("documentation"))
    if docs and docs != url:
        t["documentation"] = docs
    status = text(c.get("status"))
    if status:
        t["status"] = status.lower()
    for key, field in (("dataTypes", "data_types"), ("input", "expected_input"), ("language", "language")):
        vals = texts(c.get(field))
        if vals:
            t[key] = vals
    for key, field in (("license", "license"), ("note", "comment")):
        s = text(c.get(field))
        if s:
            t[key] = s
    return t


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--ref", default="main", help="bids-website commit, branch or tag (default: main)")
    ap.add_argument("--file", help="read converters.yml from this path instead of GitHub")
    ap.add_argument("--commit", help="with --file: the bids-website commit the file comes from")
    args = ap.parse_args()

    if args.file:
        if not args.commit:
            ap.error("--file needs --commit, so the copy says where it came from")
        sha, raw = args.commit, Path(args.file).read_text(encoding="utf-8")
    else:
        sha = json.loads(get(f"https://api.github.com/repos/{REPO}/commits/{args.ref}", "application/vnd.github+json"))["sha"]
        raw = get(f"https://raw.githubusercontent.com/{REPO}/{sha}/{PATH}")

    listed = yaml.safe_load(raw) or []
    if not isinstance(listed, list):
        sys.exit(f"{PATH}: expected a list of converters, got {type(listed).__name__}")
    tools, skipped = [], []
    for c in listed:
        t = converter(c) if isinstance(c, dict) else None
        if t:
            tools.append(t)
        else:
            skipped.append(text(c.get("name")) if isinstance(c, dict) else repr(c))
    tools.sort(key=lambda t: t["name"].casefold())

    out = {
        "id": "bids-converters",
        "entry": "bids",
        "title": "Converters",
        "description": "Tools that convert data to BIDS, or BIDS to other formats, as listed on the BIDS website.",
        "source": {
            "name": "BIDS website",
            "page": PAGE,
            "repository": f"https://github.com/{REPO}",
            "path": PATH,
            "commit": sha,
            "syncedAt": datetime.date.today().isoformat(),
        },
        "tools": tools,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    active = sum(t.get("status") != "archived" for t in tools)
    print(f"{OUT.relative_to(OUT.parent.parent.parent)}: {len(tools)} converters ({active} not archived) from {REPO}@{sha[:7]}")
    if skipped:
        print(f"skipped (no name or http(s) URL): {', '.join(map(str, skipped))}", file=sys.stderr)


if __name__ == "__main__":
    main()
