// Conversation state for follow-ups: the domain of the last turn (contributors, evaluation, resources), ordered
// displayed IDs ("compare the first two"), the people shown ("any other" after contributors), the complete match IDs
// ("of those, only OWL"), shown IDs ("show others"), the last valid plan, the current metric and selected entities,
// a compact log of recent turns (per mode), and the snapshot revision they refer to. Sessions are immutable values: a turn builds the next one, and the
// controller commits it only when the turn succeeded and is not stale.

export function emptySession(snap) {
  return Object.freeze({
    rev: 0, buildId: snap?.buildId || null, run: snap?.run?.id || null, rubric: snap?.rubric || null,
    displayIds: [], matchIds: [], shownIds: [], lastPlan: null, metric: null, selected: [], pending: null,
    mode: null, turns: 0, domain: null, people: [], log: [],
  });
}

// References from another data revision are dropped rather than reinterpreted.
export function forSnapshot(session, snap) {
  if (session.buildId === snap.buildId) return session;
  return emptySession(snap);
}

const LOG_TURNS = 6;
// info: { question, summary, counts } for the turn log the planner reads (compact; never the full answer text).
export function nextSession(session, result, plan, mode, info = null) {
  if (!result || result.status === "error") return session;
  const s = { ...session, rev: session.rev + 1, turns: session.turns + 1, mode };
  const domain = plan?.kind === "query" ? plan.domain || null : plan?.kind === "site" || plan?.kind === "help" ? "about" : session.domain;
  s.domain = domain;
  s.people = domain === "contributors" ? (result.people || session.people || []) : [];
  if (info) {
    const shown = domain === "contributors" ? s.people : (result.displayIds || []);
    const entry = {
      mode, user: String(info.question || "").slice(0, 300), domain,
      operation: plan?.kind === "query" ? plan.actions.join("+") : plan?.kind === "site" ? `about:${plan.topic}` : plan?.kind === "clarify" ? `clarify:${plan.reason}` : plan?.kind || null,
      plan: plan?.kind === "query" ? compactPlan(plan) : null,
      displayed: shown.slice(0, 12), counts: info.counts || null, summary: String(info.summary || "").slice(0, 200),
    };
    s.log = [...(session.log || []), entry].slice(-LOG_TURNS);
  }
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

// The plan without empty keys, for the planner's compact turn log.
function compactPlan(p) {
  const o = { domain: p.domain, actions: p.actions, scope: p.scope };
  if (p.ids?.length) o.ids = p.ids;
  if (p.ordinals?.length) o.ordinals = p.ordinals;
  if (p.filters?.length) o.filters = p.filters;
  if (p.order) o.order = p.order;
  if (p.limit) o.limit = p.limit;
  if (p.text) o.text = p.text;
  return o;
}

// What the planner reads each turn. The conversation is the compact log of recent turns answered in the current
// mode only: when the mode changes, earlier turns (for example ones held with a local model) are not sent to the
// new mode's planner, which starts from the session state instead.
export function sessionContext(session, snap, mode = session.mode) {
  const shown = session.displayIds.slice(0, 10).map((id, i) => `${i + 1}. ${id}${snap?.byId.get(id)?.acronym ? ` (${snap.byId.get(id).acronym})` : ""}`);
  return {
    conversation: (session.log || []).filter((t) => t.mode === mode).slice(-LOG_TURNS).map(({ mode: _m, ...t }) => t),
    state: {
      lastDomain: session.domain,
      displayed: shown,
      peopleShown: session.people || [],
      previousMatches: session.matchIds.length,
      lastPlan: session.lastPlan ? compactPlan(session.lastPlan) : null,
      filters: session.lastPlan?.filters || [],
      metric: session.metric,
      pending: session.pending,
    },
  };
}
