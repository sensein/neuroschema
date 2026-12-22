// A small labeled set for the recommender's retrieval: query → the catalog ids a person would accept in the top 3.
// Used by scripts/engine.test.mjs (precision@3 against the real catalog in dist/assist.json).
export const LABELED = [
  { q: "describe datasets", ok: ["openminds", "dandi-schema", "bican-metadata-schemas", "sparc-sds", "psych-ds", "bids", "nix", "odml", "neuroblueprint", "reproschema"] },
  { q: "schema to describe research datasets", ok: ["openminds", "dandi-schema", "bican-metadata-schemas", "reproschema", "neuroshapes", "bican-models", "sparc-sds", "psych-ds", "bids"] },
  { q: "cell types", ok: ["cl", "pcl", "npo", "cas", "ccn"] },
  { q: "brain regions mouse", ok: ["mba", "dmba", "ccfv3", "uberon", "homba"] },
  { q: "EEG data format", ok: ["bids", "hed", "nwb", "nix", "epso", "neuroblueprint"] },
  { q: "electrophysiology recordings", ok: ["nwb", "nix", "odml", "neuroblueprint", "dandi-schema"] },
  { q: "MRI data organization", ok: ["bids", "nifti", "nidm", "whs-rat"] },
  { q: "gene function", ok: ["go", "syngo"] },
  { q: "synapse genes", ok: ["syngo", "go"] },
  { q: "psychiatric disorders", ok: ["mfomd", "addicto", "mondo", "hp"] },
  { q: "neurodegenerative disease", ok: ["ado", "pdon", "mondo", "nd"] },
  { q: "behavior experiments", ok: ["nbo", "psych-ds", "cogpo", "cogat", "nwb", "neuroblueprint"] },
  { q: "cognitive tasks", ok: ["cogat", "cogpo", "mf"] },
  { q: "zebrafish anatomy", ok: ["zfa", "uberon"] },
  { q: "computational models simulation", ok: ["neuroml", "bican-models"] },
  { q: "knowledge graph metadata", ok: ["openminds", "neuroshapes", "bican-models", "dandi-schema", "bican-metadata-schemas"] },
  { q: "questionnaires and assessments", ok: ["reproschema"] },
];
// Questions that have nothing to do with anatomy: UBERON must not be in their top 3.
export const NON_ANATOMY = ["describe datasets", "cell types", "EEG data format", "gene function", "psychiatric disorders",
  "neurodegenerative disease", "behavior experiments", "cognitive tasks", "computational models simulation", "knowledge graph metadata",
  "questionnaires and assessments", "MRI data organization", "electrophysiology recordings", "synapse genes", "chemistry of neurotransmitters",
  "provenance of results", "seizure annotation", "an open license schema for datasets", "file format for volumetric images", "term registry identifiers"];
