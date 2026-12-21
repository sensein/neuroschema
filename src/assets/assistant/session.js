// Conversation state for follow-ups: ordered displayed IDs ("compare the first two"), the complete match IDs
// ("of those, only OWL"), shown IDs ("show others"), the last valid plan, the current metric and selected entities,
// and the snapshot revision they refer to. Sessions are immutable values: a turn builds the next one, and the
// controller commits it only when the turn succeeded and is not stale.

export function emptySession(snap) {
  return Object.freeze({
    rev: 0, buildId: snap?.buildId || null, run: snap?.run?.id || null, rubric: snap?.rubric || null,
    displayIds: [], matchIds: [], shownIds: [], lastPlan: null, metric: null, selected: [], pending: null,
    mode: null, turns: 0,
  });
}

// References from another data revision are dropped rather than reinterpreted.
export function forSnapshot(session, snap) {
  if (session.buildId === snap.buildId) return session;
  return emptySession(snap);
}

export function nextSession(session, result, plan, mode) {
  if (!result || result.status === "error") return session;
  const s = { ...session, rev: session.rev + 1, turns: session.turns + 1, mode };
  if (result.status === "clarify") s.pending = { reason: result.clarify?.reason || null, kept: result.clarify?.kept || [] };
  else s.pending = null;
  if (result.status === "answer" || result.status === "empty") {
    if (result.matchIds) s.matchIds = result.matchIds;
    if (result.displayIds) { s.displayIds = result.displayIds; s.shownIds = result.more ? [...new Set([...session.shownIds, ...result.displayIds])] : result.displayIds; }
    if (plan?.kind === "query") s.lastPlan = plan;
    if (result.metric) s.metric = result.metric;
    if (result.selected) s.selected = result.selected;
  }
  if (result.status === "delegate" && result.displayIds) { s.displayIds = result.displayIds; s.matchIds = result.matchIds || result.displayIds; s.shownIds = result.displayIds; s.lastPlan = plan?.kind === "query" ? plan : s.lastPlan; }
  return Object.freeze(s);
}

// What the planner is told about the session: ids and the last plan only, never earlier conversation text, so
// switching to a remote provider does not send prior local conversations.
export function sessionContext(session, snap) {
  const shown = session.displayIds.slice(0, 10).map((id, i) => `${i + 1}. ${id}${snap?.byId.get(id)?.acronym ? ` (${snap.byId.get(id).acronym})` : ""}`);
  return {
    displayed: shown,
    previousMatches: session.matchIds.length,
    lastPlan: session.lastPlan,
    metric: session.metric,
    pending: session.pending,
  };
}
