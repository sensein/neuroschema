// Plausible-but-imperfect model plans for `node scripts/assistant-eval.mjs --mode=mock-realistic`. Each entry mimics
// a mistake a real provider made or could make (gpt-5.5 returned the first one twice); the controller's validation
// must recover every one. Keys are lower-cased questions; `when` optionally requires the previous turn's domain.
const base = { scope: "catalog", ids: [], ordinals: [], filters: [], order: null, limit: null, fields: [], text: null, ties: false, unresolved: [] };
export const REALISTIC = {
  // The common noun read as an unrecorded name, under the site "people" topic.
  "list all contributors": { kind: "site", topic: "people", mention: "contributors" },
  // "any other" with the previous domain lost: a generic missing-target clarify.
  "any other": { kind: "clarify", reason: "missing_target", mention: null, candidates: [], kept: [] },
  // A relationship word as the unrecorded thing.
  "who are the people who contributed to the catalog?": { kind: "unsupported", reason: "not_recorded", mention: "people" },
  // Relationships mixed up: the maintainer action under the contributors domain.
  "who maintains bids?": { kind: "query", domain: "contributors", ...base, scope: "ids", ids: ["bids"], actions: ["maintainer"] },
  // The wrong domain, and the relationship word left unresolved.
  "who uses cl?": { kind: "query", domain: "evaluation", ...base, scope: "ids", ids: ["cl"], actions: ["adopters"], unresolved: ["users"] },
  // A follow-up after a non-resource answer read as a missing target.
  "tell me more": { kind: "clarify", reason: "missing_target", mention: null, candidates: [], kept: [] },
  // People synonyms read as unrecorded things, a typo read as an unknown resource, and the resource-scoped case
  // read as a plain maintainer question with the noun left unresolved.
  "list all authors": { kind: "unsupported", reason: "not_recorded", mention: "authors" },
  "who are the authors": { kind: "site", topic: "people", mention: "authors" },
  "autors list": { kind: "clarify", reason: "unknown_id", mention: "autors", candidates: [], kept: [] },
  "authors of the cell ontology": { kind: "query", domain: "contributors", ...base, scope: "ids", ids: ["cl"], actions: ["credits"], unresolved: ["authors"] },
  "who maintains uberon": { kind: "query", domain: "contributors", ...base, scope: "ids", ids: ["uberon"], actions: ["maintainer"] },
  // An older plan shape with no domain (fails validation: the rules take over once).
  "who scored it?": { kind: "query", ...base, scope: "previous", actions: ["evaluator"] },
};
