#!/bin/sh
# Keeps the live site in step with GitHub: every SYNC_SECONDS, fast-forwards this server's checkout of the
# repository to the branch on GitHub and, when data/ changed, loads it into the database (catalog_api.ingest).
# The site server notices the new data within a minute and re-renders, so merged submissions, contributor
# credits and evaluation runs go live without anyone logging in to the server.
#
#   sync.sh loop     watch and sync (the sync service's command)
#   sync.sh once     sync now, e.g.: docker compose ... exec sync sync.sh once
#   sync.sh status   show what is checked out and what was last loaded
#
# Only fast-forwards: if the checkout has local commits or uncommitted changes to tracked files, it logs that and
# changes nothing. Code changes (anything outside data/) are pulled but need a rebuild to run; it says so.
# If an ingest fails, the site keeps the previous data and the next pass tries again.
set -u

REPO=${SYNC_REPO_DIR:-/repo}
BRANCH=${SYNC_BRANCH:-main}
EVERY=${SYNC_SECONDS:-300}
# The checkout's origin is often an SSH URL this container has no key for; fetch the public URL by default.
REMOTE=${SYNC_REMOTE:-$(python -c "import json;print(json.load(open('$REPO/site.config.json')).get('repository','').rstrip('/') + '.git')" 2>/dev/null)}
MARK="$REPO/.local/sync-ingested"   # the commit whose data/ is in the database

log() { echo "$(date -u +%FT%TZ) sync: $*"; }

once() {
  cd "$REPO" 2>/dev/null || { log "no repository at $REPO"; return 1; }
  [ -n "$REMOTE" ] && [ "$REMOTE" != ".git" ] || { log "no remote: set SYNC_REMOTE or \"repository\" in site.config.json"; return 1; }
  mkdir -p "$REPO/.local"
  # First run: the ingest service has just loaded the checkout as it is.
  [ -s "$MARK" ] || git rev-parse HEAD > "$MARK"

  if git fetch --quiet "$REMOTE" "$BRANCH" 2>/tmp/sync-fetch.err; then
    old=$(git rev-parse HEAD)
    new=$(git rev-parse FETCH_HEAD)
    if [ "$old" != "$new" ]; then
      if ! git merge-base --is-ancestor "$old" "$new"; then
        log "the checkout has commits that are not on $BRANCH; not syncing (resolve by hand)"
      elif [ -n "$(git status --porcelain --untracked-files=no)" ]; then
        log "the checkout has uncommitted changes; not syncing (commit, stash or discard them)"
      elif git merge --ff-only --quiet "$new"; then
        code=$(git diff --name-only "$old" "$new" -- . ':(exclude)data' | wc -l | tr -d ' ')
        log "updated $(git rev-parse --short "$old")..$(git rev-parse --short "$new")"
        [ "$code" -gt 0 ] && log "$code code file(s) changed: rebuild to run them (docker compose ... up -d --build)"
      else
        log "fast-forward failed; not syncing"
      fi
    fi
  else
    log "fetch from $REMOTE failed: $(tr '\n' ' ' < /tmp/sync-fetch.err)"
  fi

  # Load data/ whenever it differs from what is in the database (also retries a failed ingest).
  head=$(git rev-parse HEAD)
  done_at=$(cat "$MARK")
  if [ "$head" != "$done_at" ]; then
    if ! git cat-file -e "$done_at^{commit}" 2>/dev/null || [ -n "$(git diff --name-only "$done_at" "$head" -- data)" ]; then
      log "data/ changed; loading it"
      if (cd /app/backend && python -m catalog_api.ingest); then
        echo "$head" > "$MARK"
        log "loaded $(git rev-parse --short "$head"); the site updates within a minute"
      else
        log "ingest failed; the site keeps the previous data (retrying next pass)"
        return 1
      fi
    else
      echo "$head" > "$MARK"
    fi
  fi
}

case "${1:-loop}" in
  once) once ;;
  status)
    cd "$REPO" && log "checked out $(git rev-parse --short HEAD) ($(git log -1 --format=%cd --date=iso-strict)); data loaded from $(cut -c1-7 "$MARK" 2>/dev/null || echo '?'); remote $REMOTE $BRANCH every ${EVERY}s" ;;
  loop)
    log "watching $REMOTE $BRANCH every ${EVERY}s"
    while :; do
      once
      sleep "$EVERY"
    done ;;
  *) echo "usage: sync.sh loop|once|status" >&2; exit 2 ;;
esac
