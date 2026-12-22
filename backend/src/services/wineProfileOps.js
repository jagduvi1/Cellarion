/**
 * Curator edits to a wine's tasting profile (WineDefinition.aiProfile).
 *
 * Why this exists: the AI enrichment generator can write confident prose for
 * wines it only half-knows rather than abstaining — e.g. a Vintage Port
 * described as "built for immediate drinking", which inverts the single most
 * important fact about the style. A sommelier
 * working the maturity queue is already researching that wine's drink window,
 * so they are the right person to correct the profile, and correcting it in
 * the same pass is the difference between the fix landing and the curator
 * silently working around bad data forever.
 *
 * THE one implementation, shared by the REST route (routes/somm/wineProfile.js)
 * and the MCP tool (mcp/tools/somm.js set_wine_profile) so the two surfaces
 * cannot drift on validation, provenance or the undo snapshot — the same
 * reason bottleOps/rackOps exist.
 *
 * A curator edit sets aiProfile.source='curator', which enrichmentJob filters
 * out of BOTH its modes: the correction is permanent until another human
 * changes it.
 */

const { stripMarkdown } = require('../utils/stripMarkdown');
const { WINE_COLOURS, stateColour } = require('../utils/wineColour');
const { proseSignature, dropLocalizedIfProseChanged } = require('../utils/profileLanguage');
const {
  LEVEL_MIN, LEVEL_MAX, LEVEL_AXES, LEVEL_FIELDS, levelField, isLevel, levelFitsWord, wordsOfLevel, wordBesideLevel, stepName,
} = require('../config/profileLevels');

// Mirrors the value sets the enrichment prompt is told to emit
// (config/aiConfig.js) — an editable field must not accept a value the
// generator itself could never produce, or the UI's pickers and the embedding
// text drift apart.
const PROFILE_ENUMS = {
  body:      ['light', 'medium', 'full'],
  tannin:    ['low', 'medium', 'high'],
  acidity:   ['low', 'medium', 'high'],
  sweetness: ['dry', 'off-dry', 'sweet'],
  // Whether the wine needs air when young; the page turns it into decanting
  // advice against the vintage's phase today (utils/servingUtils).
  needsAir:  ['long', 'short', 'none'],
};

// The serving temperature, °C, as a pair: both or neither, min ≤ max. Stored
// on the profile as a trait; null means the style's default applies.
const SERVING_FIELDS = ['servingTempMin', 'servingTempMax'];
// The serving trait as a whole: the range and the air need. A fact about how
// the wine is served, not a verdict on the tasting prose (see applyProfilePatch).
const SERVING_TRAIT_FIELDS = [...SERVING_FIELDS, 'needsAir'];
const { SERVING_TEMP_MIN_C, SERVING_TEMP_MAX_C } = require('../utils/servingUtils');

const LIST_FIELDS = {
  flavors:      { max: 10, maxLen: 40 },
  foodPairings: { max: 8,  maxLen: 60 },
};

const DESCRIPTION_MAX = 1000;

/** Every field a curator may write. confidence/model/generatedAt are NOT here:
 *  they describe the generator's run, and a hand-written profile has no
 *  meaningful model confidence. producerSuspect/producerNote stay AI-owned too
 *  — they feed the separate admin low-confidence queue. */
const EDITABLE_FIELDS = [
  ...Object.keys(PROFILE_ENUMS),
  ...Object.keys(LIST_FIELDS),
  'description',
  ...SERVING_FIELDS,
  ...LEVEL_FIELDS,
];

// The fields that say what the wine tastes like in words: writing one is a
// verdict on the profile (see applyProfilePatch). The serving trait is not,
// and neither is a 1–5 level that fits the word already stored: it only
// places the wine more closely on that word's scale. A level that changes
// the word is a verdict like the word itself (patchIsVerdict).
const VERDICT_FIELDS = EDITABLE_FIELDS.filter((f) => !SERVING_TRAIT_FIELDS.includes(f) && !LEVEL_FIELDS.includes(f));

// Structural RECORD fields a curator may also correct (a vin jaune typed
// "fortified" is a serving/storage hazard, and the prose alone cannot fix
// it). Both are closed vocabularies and neither is a merge/join
// key, which is exactly why they are safe here while producer/name/region/
// appellation are not. They live on the wine document itself, NOT inside
// aiProfile, and touching them alone does not claim the tasting profile was
// verified.
//
// Mirrors the WineDefinition schema enum — pinned by a drift test in
// wineProfileOps.test.js rather than read from the schema at require time,
// because test suites mock the model as a bare object.
const WINE_TYPES = ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'];
const GRAPES_MAX = 20;      // mirrors findOrCreateWine's MAX_GRAPES cap
const GRAPE_NAME_MAX = 60;
// colour: the colour of a sparkling/dessert/fortified wine (utils/wineColour).
// Same closed-vocabulary, non-key reasoning as type; the model hook drops it on
// any wine whose type is itself a colour.
const RECORD_FIELDS = ['type', 'colour', 'grapes'];

function normalizeList(raw, { max, maxLen }) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const v = item.trim().replace(/\s+/g, ' ');
    if (!v) continue;
    if (v.length > maxLen) return null;
    const key = v.toLowerCase();
    if (seen.has(key)) continue; // a curator pasting a list shouldn't create dupes
    seen.add(key);
    out.push(v);
    if (out.length > max) return null;
  }
  return out;
}

/**
 * Validate a patch and return the cleaned values.
 *
 * Absent key = leave the field alone. Explicit null = clear it. That
 * distinction is the point: abstention is FIELD-LEVEL, so a
 * curator must be able to null the prose they don't trust while keeping the
 * structured descriptors that are correct (and that, unlike the prose, feed
 * the embedding text).
 *
 * @param {object} patch - raw input, already parsed from JSON
 * @returns {{ok: true, clean: object}|{ok: false, error: string}}
 */
function validateProfilePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, error: 'Profile patch must be an object' };
  }
  const allFields = [...EDITABLE_FIELDS, ...RECORD_FIELDS];
  const touched = allFields.filter(f => patch[f] !== undefined);
  if (touched.length === 0) {
    return { ok: false, error: `Nothing to update — supply at least one of: ${allFields.join(', ')}` };
  }

  const clean = {};
  for (const field of touched) {
    const value = patch[field];

    if (field === 'type') {
      // Every wine HAS a type (schema enum with a default) — there is no
      // cleared state to return to, so null is a mistake, not an abstention.
      if (value === null) {
        return { ok: false, error: 'type cannot be cleared — pass the corrected value instead' };
      }
      if (typeof value !== 'string' || !WINE_TYPES.includes(value)) {
        return { ok: false, error: `type must be one of: ${WINE_TYPES.join(', ')}` };
      }
      clean.type = value;
      continue;
    }

    if (field === 'colour') {
      // Unlike type, colour HAS a cleared state: null = "not stated", which is
      // what most white sparkling wines are.
      if (value !== null && (typeof value !== 'string' || !WINE_COLOURS.includes(value))) {
        return { ok: false, error: `colour must be one of: ${WINE_COLOURS.join(', ')} (or null to clear)` };
      }
      clean.colour = value;
      continue;
    }

    if (field === 'grapes') {
      // Validated here as NAMES (shape only); the caller resolves them to
      // taxonomy ids with resolveGrapeIdsStrict before applyProfilePatch.
      if (value === null) { clean.grapes = []; continue; }
      const list = normalizeList(value, { max: GRAPES_MAX, maxLen: GRAPE_NAME_MAX });
      if (list === null) {
        return { ok: false, error: `grapes must be an array of at most ${GRAPES_MAX} variety names, each ≤ ${GRAPE_NAME_MAX} characters (or null to clear)` };
      }
      clean.grapes = list;
      continue;
    }

    if (value === null) { clean[field] = field in LIST_FIELDS ? [] : null; continue; }

    if (field in PROFILE_ENUMS) {
      if (typeof value !== 'string' || !PROFILE_ENUMS[field].includes(value)) {
        return { ok: false, error: `${field} must be one of: ${PROFILE_ENUMS[field].join(', ')} (or null)` };
      }
      clean[field] = value;
      continue;
    }

    if (LEVEL_FIELDS.includes(field)) {
      if (!isLevel(value)) {
        return { ok: false, error: `${field} must be a whole number from ${LEVEL_MIN} to ${LEVEL_MAX} (or null to clear)` };
      }
      clean[field] = value;
      continue;
    }

    if (field in LIST_FIELDS) {
      const list = normalizeList(value, LIST_FIELDS[field]);
      if (list === null) {
        const { max, maxLen } = LIST_FIELDS[field];
        return { ok: false, error: `${field} must be an array of at most ${max} strings, each ≤ ${maxLen} characters` };
      }
      clean[field] = list;
      continue;
    }

    if (SERVING_FIELDS.includes(field)) {
      if (!Number.isInteger(value) || value < SERVING_TEMP_MIN_C || value > SERVING_TEMP_MAX_C) {
        return { ok: false, error: `${field} must be a whole number of °C between ${SERVING_TEMP_MIN_C} and ${SERVING_TEMP_MAX_C} (or null to clear)` };
      }
      clean[field] = value;
      continue;
    }

    // description
    if (typeof value !== 'string') {
      return { ok: false, error: 'description must be a string (or null)' };
    }
    // Strip markdown at the write point for the same reason enrichmentJob does:
    // this string is served verbatim by MCP get_wine and by surfaces that do
    // not render markdown, so emphasis leaks as literal asterisks.
    const text = stripMarkdown(value).trim();
    if (text.length > DESCRIPTION_MAX) {
      return { ok: false, error: `description must be ${DESCRIPTION_MAX} characters or fewer` };
    }
    clean[field] = text || null;
  }

  // The serving temperature is a range: both ends travel together, and a
  // half-range would read as the style's default anyway (utils/servingUtils).
  const [lo, hi] = SERVING_FIELDS;
  if ((lo in clean) !== (hi in clean)) {
    return { ok: false, error: `${lo} and ${hi} go together — set both, or clear both with null` };
  }
  if (lo in clean && (clean[lo] === null) !== (clean[hi] === null)) {
    return { ok: false, error: `${lo} and ${hi} go together — set both, or clear both with null` };
  }
  if (lo in clean && clean[lo] !== null && clean[lo] > clean[hi]) {
    return { ok: false, error: `${lo} must not be above ${hi}` };
  }

  // A level and its word are one statement, never two that disagree: a word
  // sent with a level must be one the level fits (config/profileLevels).
  for (const axis of LEVEL_AXES) {
    const field = levelField(axis);
    if (!isLevel(clean[field]) || !(axis in clean)) continue;
    if (!levelFitsWord(axis, clean[field], clean[axis])) {
      const words = wordsOfLevel(axis, clean[field]).map((word) => `"${word}"`).join(' or ');
      return {
        ok: false,
        error: `${field} ${clean[field]} is "${stepName(axis, clean[field])}", which goes with ${axis} ${words}: leave ${axis} out, or send ${words}`,
      };
    }
  }

  return { ok: true, clean };
}

/**
 * The axes whose word a patch's level changes on this wine, also from no
 * word: ['tannin']. A level the stored word fits changes nothing.
 */
function wordsChangedByLevel(wine, clean) {
  const ap = wine.aiProfile || {};
  return LEVEL_AXES.filter((axis) => {
    const level = clean[levelField(axis)];
    if (!isLevel(level)) return false;
    const after = axis in clean ? clean[axis] : wordBesideLevel(axis, level, ap[axis]);
    return after !== (ap[axis] ?? null);
  });
}

/**
 * Whether a validated patch says something about what the wine tastes like:
 * it writes a word, the flavours, the pairings or the prose (a clear counts),
 * or a level that changes its axis's word. Such a write is a curation
 * (applyProfilePatch stamps it); levels that fit the words already stored
 * and the serving trait are not. Ask BEFORE applying the patch: it compares
 * with the wine as stored.
 * Callers: applyProfilePatch, and MCP set_wine_profile for what it reports.
 * Returns a boolean.
 */
function patchIsVerdict(wine, clean) {
  return VERDICT_FIELDS.some((f) => clean[f] !== undefined) || wordsChangedByLevel(wine, clean).length > 0;
}

/**
 * Resolve curator-supplied grape variety NAMES to Grape taxonomy ids.
 * MATCH-ONLY, deliberately: synonyms resolve ("Shiraz" finds the Syrah doc,
 * same lookup findOrCreateGrapes uses) but an unknown name is an error, never
 * a new taxonomy row — a typo'd variety from a curation session must fail
 * loudly rather than silently mint junk the whole registry then trusts. A
 * genuinely new variety is an admin taxonomy add first.
 *
 * @param {string[]} names  cleaned names from validateProfilePatch
 * @returns {Promise<{ok:true, ids:any[], names:string[], substitutions:{from:string,to:string}[]}|{ok:false, unmatched:string[]}>}
 *          `names` echoes the CANONICAL display names, for response payloads.
 *          `substitutions` lists every input stored under a DIFFERENT name
 *          (synonym or static-map hop, e.g. "Tinta Roriz" → Tempranillo) —
 *          the write path must SAY when it overrides what the curator typed,
 *          so callers surface these in responses.
 *          Case/diacritic-only differences are not substitutions.
 */
async function resolveGrapeIdsStrict(names) {
  // Lazy requires, matching the module's load-lean convention: the pure
  // validators above stay importable without the model layer.
  const Grape = require('../models/Grape');
  const { resolveGrapeName, normalizeString } = require('../utils/normalize');
  const ids = [];
  const canonical = [];
  const unmatched = [];
  const substitutions = [];
  const seen = new Set();
  for (const raw of names) {
    const resolved = resolveGrapeName(raw);
    const normalizedName = normalizeString(resolved);
    // A name that normalizes to nothing (non-Latin scripts — normalizeString
    // strips non-ASCII word chars — or a bare percentage) is UNRESOLVABLE, not
    // ignorable: silently dropping it turned a set into a partial write, and an
    // all-such list into an accidental CLEAR of wine.grapes.
    if (!normalizedName) { unmatched.push(raw); continue; }
    if (seen.has(normalizedName)) continue;
    seen.add(normalizedName);
    const grape = await Grape.findOne({
      $or: [{ normalizedName }, { normalizedSynonyms: normalizedName }],
    }).select('_id name').lean();
    if (grape) {
      // Id-level dedupe: two DIFFERENT input names can resolve to one Grape
      // doc via DB synonyms ("Tempranillo" + "Tinta Roriz") — the seen-by-name
      // guard above only catches inputs folding to the same string, so without
      // this the same ObjectId was stored twice. A skipped duplicate records
      // no substitution either: nothing new gets stored under another name.
      if (ids.some((id) => String(id) === String(grape._id))) continue;
      ids.push(grape._id);
      canonical.push(grape.name);
      if (normalizeString(raw) !== normalizeString(grape.name)) {
        substitutions.push({ from: String(raw).trim(), to: grape.name });
      }
    } else {
      unmatched.push(raw);
    }
  }
  return unmatched.length ? { ok: false, unmatched } : { ok: true, ids, names: canonical, substitutions };
}

/** The fields an undo needs to put back, captured before mutation. */
function snapshotProfile(wine) {
  const ap = wine.aiProfile || {};
  const snap = {};
  for (const f of EDITABLE_FIELDS) {
    const v = ap[f];
    snap[f] = Array.isArray(v) ? [...v] : (v ?? null);
  }
  snap.source = ap.source || 'ai';
  snap.verifiedBy = ap.verifiedBy ? String(ap.verifiedBy) : null;
  snap.verifiedAt = ap.verifiedAt || null;
  snap.profileReviewedAt = wine.profileReviewedAt || null;
  // applyProfilePatch ends a hold, so the undo must be able to put it back.
  snap.heldAt = ap.heldAt || null;
  snap.heldReason = ap.heldReason || null;
  // Record fields (may hold populated docs — keep bare ids for the undo).
  snap.type = wine.type || null;
  snap.colour = wine.colour || null;
  snap.grapes = Array.isArray(wine.grapes) ? wine.grapes.map((g) => String(g && g._id ? g._id : g)) : [];
  return snap;
}

/**
 * Apply a validated patch to a wine document (does NOT save — the caller owns
 * the transaction boundary and any post-save side effects like re-indexing).
 * If the patch carries `grapes`, the caller must have already swapped the
 * names for taxonomy ids via resolveGrapeIdsStrict — the value here is
 * assigned to wine.grapes verbatim.
 *
 * Provenance (the part that controls enrichment):
 *   - A 1–5 level counts by what it does to its word: one that changes the
 *     word (also from none) is a set like the word itself; one that fits the
 *     stored word is no verdict at all, like the serving trait.
 *   - A write that SETS at least one profile value is a curation — it stamps
 *     source='curator' + verifiedBy/At, which permanently exempts the wine
 *     from enrichmentJob, and profileReviewedAt, which clears it from the
 *     admin low-confidence queue (a human looked at exactly what that queue
 *     asks a human to look at).
 *   - A write that ONLY CLEARS profile values is a reset signal — "this is
 *     wrong", not "this is verified". On an AI-sourced profile it clears the
 *     fields and touches NO provenance, so the wine stays eligible for
 *     re-enrichment (curator-freezing on a clear would lock exactly the
 *     worst-sourced rows out of the enrichment that would fix them). On an
 *     already-curator profile a clear is
 *     someone editing their own curated data and stays curator.
 *   - Record fields (type/grapes) live outside aiProfile and never claim the
 *     tasting profile was verified.
 */
function applyProfilePatch(wine, clean, userId, { now = new Date() } = {}) {
  if (!wine.aiProfile) wine.aiProfile = {};
  const profileEntries = Object.entries(clean).filter(([f]) => EDITABLE_FIELDS.includes(f));
  // Read before anything is assigned: a level is a correction when it changes the stored word.
  const correctedByLevel = wordsChangedByLevel(wine, clean).length > 0;
  const proseBefore = proseSignature(wine.aiProfile);
  for (const [field, value] of profileEntries) {
    wine.aiProfile[field] = value;
  }
  // A level and a word that do not fit are never stored together
  // (config/profileLevels): a level written keeps the word beside it where it
  // fits that word and otherwise sets the word its step reads as, and a word
  // written without a level drops a stored level that does not fit it.
  for (const axis of LEVEL_AXES) {
    const field = levelField(axis);
    if (isLevel(clean[field])) {
      wine.aiProfile[axis] = wordBesideLevel(axis, clean[field], wine.aiProfile[axis]);
    } else if (clean[axis] !== undefined && clean[field] === undefined) {
      const stored = wine.aiProfile[field];
      if (isLevel(stored) && !levelFitsWord(axis, stored, clean[axis])) wine.aiProfile[field] = null;
    }
  }
  // A curator write keeps generatedAt, so a translated copy of the old prose
  // would still look fresh: it goes when the prose changed.
  dropLocalizedIfProseChanged(wine.aiProfile, proseBefore);
  if (clean.type !== undefined) wine.type = clean.type;
  // stateColour, not a bare assignment: an explicit "none" sent with a retype
  // must not be re-inferred from the name by the model hook.
  if (clean.colour !== undefined) stateColour(wine, clean.colour);
  if (clean.grapes !== undefined) wine.grapes = clean.grapes;

  // The serving trait says how the wine is served, and a level that fits the
  // stored word where on that word's scale the wine sits, not whether the
  // tasting profile is right: written on their own they must not stamp the
  // profile curator-verified, end a hold or freeze regeneration. Only the
  // descriptors below carry that meaning, and a level that changed its word,
  // which corrects the profile as surely as writing the word would.
  const descriptorEntries = profileEntries.filter(([f]) => VERDICT_FIELDS.includes(f));
  const isClear = (v) => v === null || (Array.isArray(v) && v.length === 0);
  const pureClear = !correctedByLevel && descriptorEntries.length > 0 && descriptorEntries.every(([, v]) => isClear(v));
  if (descriptorEntries.length > 0 || correctedByLevel) {
    if (!pureClear || wine.aiProfile.source === 'curator') {
      wine.aiProfile.source = 'curator';
      wine.aiProfile.verifiedBy = userId || null;
      wine.aiProfile.verifiedAt = now;
      wine.profileReviewedAt = now;
    }
    // Either way the HOLD is over: a real write means a human supplied the
    // truth the hold was waiting for; a pure clear is the documented reset
    // signal ("this is wrong") and returns the wine to the enrichable pool —
    // where, if the model still doubts the identity, it simply holds again.
    wine.aiProfile.heldAt = null;
  }
  if (profileEntries.length > 0) wine.markModified('aiProfile');
  return wine;
}

/** Restore a snapshot verbatim (undo). Mirrors applyProfilePatch's surface,
 *  the hold it ends included. Record fields and the hold restore only when
 *  the snapshot carries them — ledger rows written before those were captured
 *  must not null a wine's type or re-hold / un-hold a wine. */
function restoreProfile(wine, snap) {
  if (!wine.aiProfile) wine.aiProfile = {};
  const proseBefore = proseSignature(wine.aiProfile);
  for (const f of EDITABLE_FIELDS) {
    wine.aiProfile[f] = Array.isArray(snap[f]) ? [...snap[f]] : (snap[f] ?? null);
  }
  // Same rule as applyProfilePatch: restored prose is not the prose a stored
  // translation was made from.
  dropLocalizedIfProseChanged(wine.aiProfile, proseBefore);
  wine.aiProfile.source = snap.source || 'ai';
  wine.aiProfile.verifiedBy = snap.verifiedBy || null;
  wine.aiProfile.verifiedAt = snap.verifiedAt || null;
  wine.profileReviewedAt = snap.profileReviewedAt || null;
  if (Object.prototype.hasOwnProperty.call(snap, 'heldAt')) {
    wine.aiProfile.heldAt = snap.heldAt ? new Date(snap.heldAt) : null;
    wine.aiProfile.heldReason = snap.heldReason || null;
  }
  if (typeof snap.type === 'string' && snap.type) wine.type = snap.type;
  // Only when the snapshot carries the key: ledger rows written before colour
  // existed must not clear one set since.
  if (Object.prototype.hasOwnProperty.call(snap, 'colour')) stateColour(wine, snap.colour);
  if (Array.isArray(snap.grapes)) wine.grapes = [...snap.grapes];
  wine.markModified('aiProfile');
  return wine;
}

module.exports = {
  PROFILE_ENUMS,
  LIST_FIELDS,
  SERVING_FIELDS,
  EDITABLE_FIELDS,
  VERDICT_FIELDS,
  RECORD_FIELDS,
  WINE_TYPES,
  GRAPES_MAX,
  GRAPE_NAME_MAX,
  DESCRIPTION_MAX,
  validateProfilePatch,
  patchIsVerdict,
  resolveGrapeIdsStrict,
  applyProfilePatch,
  snapshotProfile,
  restoreProfile,
};
