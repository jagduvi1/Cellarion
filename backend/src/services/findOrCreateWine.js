/**
 * findOrCreateWine service
 *
 * Resolves a wine definition from AI-extracted label data:
 *   0. Canonicalize the name — strip a redundant producer prefix
 *      ("Amisfield Pinot Noir" / "Amisfield" → "Pinot Noir")
 *   1. Exact match by normalizedKey (producer:name:appellation)
 *   1b. Unique producer+name sibling match (appellation-agnostic)
 *   2. Fuzzy similarity search using Meilisearch + scoring
 *   3. If no match above threshold: create wine + any missing taxonomy records
 *
 * Taxonomy helpers (findOrCreateCountry, findOrCreateRegion, findOrCreateGrapes)
 * use find-by-normalizedName before inserting to prevent duplicates.
 */

const WineDefinition = require('../models/WineDefinition');
const Country = require('../models/Country');
const Region = require('../models/Region');
const Grape = require('../models/Grape');
const Appellation = require('../models/Appellation');
const searchService = require('./search');
const { generateWineKey, pendingProducerKey, pendingWineKey, draftWineKey, uncheckedWineKey, normalizeString, normalizeWineName, normalizeAppellation, normalizeAppellationKey, normalizeClassification, stripTrailingVintage, resolveGrapeName, resolveCountryName, isRecognizedCountry, isUnknownName, isIdentitySentinel, isImplausibleIdentity, isJunkGrapeName, sanitizeTaxonomyName } = require('../utils/normalize');
const { assignClassification } = require('./classificationOps');

// A private draft's untouched clock (models/WineDefinition.draftExpiresAt):
// reset by every edit and bottle add, swept hourly by services/wineDraftExpiryJob.
const DRAFT_TTL_DAYS = 7;
const DRAFT_TTL_MS = DRAFT_TTL_DAYS * 24 * 60 * 60 * 1000;
const { scoreAllMatches } = require('./wineMatching');
const { canonicalizeWineName } = require('../utils/producerPrefix');
const { computeCanonicalKey, canonicalSiblingPrefix } = require('../utils/wineIdentity');
const { WINE_COLOURS } = require('../utils/wineColour');
const { buildSurfaceForms, inferGrapeIds } = require('./grapeInference');
const { isLabelVariant, grapeTokenSet } = require('./labelVariantMatch');
const { resolveCanonicalProducerSpelling } = require('./producerSpelling');
const { currentProducerName } = require('./producerNames');
const { resolveCanonicalAppellation, candidateKeys } = require('./appellationResolve');
const { conflictingStyleTerms, sweetnessStated, pradikatOnlyValue, pradikatContradictsName } = require('../utils/styleTerms');
const { splitChampagneCru } = require('../utils/champagneCru');
const { escapeRegex } = require('../utils/sanitize');

// Auto-match when combined score >= SIMILARITY_THRESHOLD (near-identical — e.g.
// token-order or punctuation differences the exact normalizedKey match missed).
// In the SOFT_ZONE_MIN..SIMILARITY_THRESHOLD band, surface candidates to the
// user ("did you mean one of these?") instead of silently creating a new wine.
// Below SOFT_ZONE_MIN the wines aren't close enough to be worth asking, so we
// just create. The soft-zone floor is deliberately high: a "did you mean?"
// prompt for a loose match (e.g. a Brut vs a Blanc de Blancs at ~50%) is noise.
const SIMILARITY_THRESHOLD = 0.95;
const SOFT_ZONE_MIN = 0.85;
const SOFT_ZONE_TOP_N = 5;
// labelSweetness rides along so the style guard reads a candidate's recorded
// term, not only its name (utils/styleTerms.styleOf). The sweetness style is
// not read here (the guard never reads it, and nothing here asks for it).
const POPULATE = ['country', 'region', 'grapes', { path: 'labelSweetness', select: 'name band scale regulated -_id' }];

// ── Pending identity ─────────────────────────────────────────────────────────
//
// The pending key namespace (PENDING_KEY_PREFIX / pendingProducerKey /
// pendingWineKey) lives in utils/normalize.js, beside generateWineKey — the
// curation queue (services/pendingWineOps) has to build the same key and must
// not drag this module's dependency tree along to do it. The two key helpers
// are re-exported below for importers of this module.

// ── Taxonomy helpers ─────────────────────────────────────────────────────────

async function findOrCreateCountry(name, userId) {
  // "Unknown"/placeholder → null, never a Country doc named "Unknown". The
  // caller treats a null country as a 400 — honest, since country is required.
  if (isUnknownName(name)) return null;
  // Resolve alias → canonical name before lookup (e.g. "USA" → "United States",
  // "Tyskland" → "Germany") so localized/abbreviated AI output can't mint a
  // duplicate Country — mirrors the resolveGrapeName pattern below.
  const canonicalName = resolveCountryName(name);
  const normalizedName = normalizeString(canonicalName);
  let country = await Country.findOne({ normalizedName });
  if (country) return country;
  // Mint gate: a garbled label scan can produce a country like "Espalda" (a
  // misread "España"), and minting it would let any user's add pollute the
  // shared taxonomy. Only a recognized real-world country may be minted;
  // everything else is rejected loudly so the caller can correct it, instead
  // of silently growing a junk Country the whole registry then trusts.
  // Existing docs (matched above) are unaffected.
  if (!isRecognizedCountry(canonicalName)) {
    const err = new Error(
      `Unrecognized country "${String(name).trim().slice(0, 80)}" — use the country's English name (e.g. "Spain")`
    );
    err.status = 400;
    throw err;
  }
  country = new Country({ name: canonicalName.trim(), normalizedName, createdBy: userId });
  await country.save();
  return country;
}

// Cap stored/compared field lengths at this single create chokepoint (covers
// the find-or-create route, CSV import, cellar-format import and label-scan).
// This bounds both the fuzzy-match cost and the persisted document size WITHOUT
// a schema maxlength validator — a validator re-runs on every .save() (full-
// document validation) and would make legacy rows that predate the cap
// un-editable. Module scope, not function scope: the taxonomy helpers below are
// called from the import paths too and need the same bound.
const MAX_FIELD = 200;

// Mirrors the route's cap so the import callers, which have none, get it too.
const MAX_GRAPES = 20;

/**
 * The curated Appellation that a REGION-column string actually names, if any.
 *
 * Imports and label scans put appellations in the region column all the time
 * ("Pauillac", "Fleurie", "Prosecco", "Cerasuolo d'Abruzzo"): the exporting
 * app had one geography field, or the model thought at appellation
 * granularity, so an unchecked region mint fills the taxonomy with
 * appellations. Country-scoped, canonical name or synonym, same key fold as the
 * appellation resolver. Match-only: this never mints an Appellation.
 */
async function appellationInRegionColumn(rawName, countryId) {
  const name = sanitizeTaxonomyName(rawName);
  if (!name || isUnknownName(name) || !countryId) return null;
  const key = normalizeAppellationKey(name);
  if (!key) return null;
  // Same ambiguity doctrine as regionForAppellation: TWO docs answering one
  // key (a synonym collision) means the taxonomy holds a duplicate — never
  // pick one arbitrarily; fall through to the ordinary region path instead.
  const hits = await Appellation.find({
    country: countryId,
    $or: [{ normalizedName: key }, { normalizedSynonyms: key }],
  }).limit(2).lean();
  return hits.length === 1 ? hits[0] : null;
}

async function findOrCreateRegion(rawName, countryId, userId) {
  const name = sanitizeTaxonomyName(rawName);
  // "Unknown"/placeholder → null region (the schema's representation of unknown)
  if (!name || isUnknownName(name) || !countryId) return null;
  const normalizedName = normalizeString(name);
  // Match the canonical name OR a per-document synonym ("Piemonte" finds the
  // Piedmont doc) — same design as the Grape lookup below, so a merged
  // duplicate region can't be re-minted by the next label scan.
  let region = await Region.findOne({
    country: countryId,
    $or: [{ normalizedName }, { normalizedSynonyms: normalizedName }],
  });
  if (region) return region;
  // An appellation in the region column resolves to the region it belongs
  // to — "Fleurie" lands on Beaujolais, never on a new region called Fleurie.
  // An appellation the taxonomy has not placed yet yields null: the string IS
  // an appellation, so minting a region named after it would be wrong
  // regardless (see appellationInRegionColumn). The wine's appellation field
  // is filled by the create path, which knows whether it was empty.
  const appellation = await appellationInRegionColumn(name, countryId);
  if (appellation) {
    return appellation.region ? Region.findOne({ _id: appellation.region }) : null;
  }
  // Mint gates. A comma means the caller packed a hierarchy into one string
  // ("Bordeaux, Haut-Médoc", "Niagara Peninsula, Ontario") — never a region
  // name; and a region that IS a recognized country name belongs in the
  // country field, not here (a region "Scotland" under country "England"). A
  // null region is the honest state — the schema allows it, and an admin can
  // add real taxonomy deliberately. (Cost: a US wine can't auto-mint a
  // "Georgia" region — the one state that collides with a country name; an
  // existing doc still matches above.) Only the hand-kept country names count
  // (`intl: false`): this is a region field, and Moldavia is a region of
  // Romania before it is another language's name for Moldova.
  if (String(name).includes(',') || isRecognizedCountry(name, { intl: false })) return null;
  // createdByUser records WHERE this came from: a permanent fact, visible to
  // admins and never blocking the user. Whether a human has reviewed it
  // is a separate field — see models/Region.
  region = new Region({ name: name.trim(), normalizedName, country: countryId, createdBy: userId, createdByUser: true });
  await region.save();
  return region;
}

/**
 * Registry canon (region-granularity policy):
 * when the appellation itself names a region the taxonomy already has —
 * appellation "Hunter Valley" and a Hunter Valley Region doc under the same
 * country — the region field holds THAT region, the most specific
 * granularity, regardless of what the caller supplied ("New South Wales",
 * the producer's home region, or nothing). Import AI and label scans return
 * region at whatever granularity they happen to think in, which would mint
 * the same producer's wines under both "Hunter Valley" and "New South Wales"
 * — all with appellation Hunter Valley.
 *
 * MATCH-ONLY by design: an appellation string never MINTS a Region.
 * Appellations are unvalidated free text, so only an existing doc (canonical
 * name or synonym, country-scoped) may adopt the row; anything else falls
 * back to the caller-supplied region via findOrCreateRegion.
 */
async function regionForAppellation(appellationName, countryId) {
  if (!appellationName || !countryId) return null;
  const normalizedName = normalizeString(appellationName);
  if (!normalizedName) return null;
  // TWO docs answering one key means the taxonomy holds a duplicate — never
  // pick one arbitrarily, as a bare findOne would (whichever doc natural order
  // yields). Same doctrine as the canonical-identity match stages, and the
  // same rows the batch normalize script holds out and reports. Falling back
  // to the caller-supplied region is the honest state until the taxonomy is
  // fixed.
  const hits = await Region.find({
    country: countryId,
    $or: [{ normalizedName }, { normalizedSynonyms: normalizedName }],
  }).limit(2);
  return hits.length === 1 ? hits[0] : null;
}

/**
 * Keep only the provenance entries whose field this mint actually SET.
 *
 * A caller reports where each value would have come from; the mint decides
 * which values survive normalization (an unresolvable region becomes null, a
 * junk grape list becomes empty). Recording "grapes: model" on a wine with no
 * grapes would be a second kind of lie — a curator would see a provenance
 * marker and look for a value that is not there.
 *
 * @param {Object<string,string>} provenance field → 'file' | 'model' | …
 * @param {Object} stored the values as they are about to be written
 * @returns {Object<string,string>|undefined} undefined when nothing qualifies
 */
function pickProvenance(provenance, stored) {
  const out = {};
  for (const [field, source] of Object.entries(provenance || {})) {
    if (!source) continue;
    const value = stored[field];
    if (value === undefined || value === null || value === '') continue;
    out[field] = source;
  }
  return Object.keys(out).length ? out : undefined;
}

async function findOrCreateGrapes(rawNames, userId) {
  if (!Array.isArray(rawNames) || rawNames.length === 0) return [];
  // Same chokepoint argument as findOrCreateRegion: the route caps the count and
  // each name, the import callers cap neither. Non-strings are dropped rather
  // than coerced — one reaching isJunkGrapeName's .trim() is a 500.
  const names = rawNames.map(sanitizeTaxonomyName).filter(Boolean).slice(0, MAX_GRAPES);
  const ids = [];
  const seen = new Set(); // deduplicate within the same call (e.g. AI returns "Shiraz" + "Syrah")
  for (const name of names) {
    // Placeholders and descriptions-instead-of-varietals ("unknown", "blend -
    // specific varieties unknown") are dropped — a blend is represented by its
    // actual varieties or an empty array, never a junk Grape document.
    if (isJunkGrapeName(name)) continue;
    // Resolve synonym → canonical name before lookup (e.g. "Shiraz" → "Syrah")
    const canonicalName = resolveGrapeName(name);
    const normalizedName = normalizeString(canonicalName);
    if (!normalizedName) continue; // e.g. a bare percentage stripped to ''
    if (seen.has(normalizedName)) continue; // skip intra-call duplicates
    seen.add(normalizedName);
    // Match the canonical name OR a per-document synonym ("Tinta Roriz" finds
    // the Tempranillo doc when the admin lists it as a synonym) — local names
    // resolve to one variety instead of minting a duplicate Grape.
    let grape = await Grape.findOne({
      $or: [{ normalizedName }, { normalizedSynonyms: normalizedName }],
    });
    if (!grape) {
      // createdByUser records WHERE this came from: a permanent fact, visible to admins,
      // never blocking the user. Same rule as findOrCreateRegion above.
      // Unflagged mints would put "Honey" (a mead) or "Alvarão" (a typo of
      // Alvarinho the synonym lookup can't bridge) into the globally
      // shared taxonomy; the curator queue is where
      // a near-miss gets merged instead of silently substituted.
      grape = new Grape({ name: canonicalName, normalizedName, createdBy: userId, createdByUser: true });
      await grape.save();
    }
    if (!ids.some(id => String(id) === String(grape._id))) ids.push(grape._id); // two synonyms may resolve to one doc

  }
  return ids;
}

// ── Main find-or-create ──────────────────────────────────────────────────────

/**
 * Find an existing WineDefinition or create a new one.
 *
 * Three return shapes:
 *   { wine, created: false }                   — exact or auto-fuzzy match (>= SIMILARITY_THRESHOLD)
 *   { wine: null, candidates: [...] }          — soft zone: similar wines exist but not enough to auto-match.
 *                                                Caller (UI) should show a "did you mean?" prompt.
 *   { wine, created: true }                    — no match, new wine created
 *
 * Pass `confirmCreate: true` to bypass the soft-zone gate and force creation
 * — used when the user has explicitly confirmed "no, none of those, make a new one".
 *
 * @param {Object} wineData   - { name, producer, country, region, appellation, type, grapes[], classification? }
 *   `classification` (e.g. "Grand Cru Classé en 1855") is stored verbatim on a CREATE and
 *   plays no part in matching or keys — the scan path extracts it so classification lines
 *   stop landing in the name field.
 * @param {string} userId     - ObjectId string of the authenticated user (for createdBy)
 * @param {Object} [opts]
 * @param {boolean} [opts.confirmCreate=false] - Skip soft-zone candidate return and create directly
 * @param {boolean} [opts.skipSiblingMatch=false] - Skip step 1b. Pass when the user has
 *   explicitly rejected the suggested matches (find-or-create route with confirmCreate),
 *   so their "create anyway" isn't silently overridden by an appellation-variant sibling.
 * @param {boolean} [opts.matchOnly=false] - Never create. Resolve only to an existing
 *   registry wine (exact/sibling/fuzzy>=threshold); if nothing confident matches, return
 *   { wine: null, noMatch: true } instead of minting a WineDefinition + taxonomy.
 *   Consumers: the registry-safe ephemeral-demo clone (so a throwaway account can't pollute
 *   the shared registry), POST /api/wines/identify-text, the MCP resolve_wine tool, and
 *   POST /api/wines/find-or-create, which resolves in step 1 of the add flows and
 *   leaves creation to the bottle/wishlist commit (services/wineCommit), and POST
 *   /api/bottles with an API token once the day's allowance of new wines is used up
 *   (services/apiNewWines), where noMatch answers 429, and services/wineCheck, which
 *   only asks about a wine.
 *   ⚠️ Combine with confirmCreate only where noMatch means "nothing is created" to the
 *   caller (the demo clone; the token add past its allowance, whose caller confirmed a
 *   create; the wine check, whose caller said that no candidate is the wine). The
 *   soft-zone candidate return sits ABOVE the matchOnly gate, so confirmCreate
 *   collapses every 0.85–0.95 near-match into noMatch — for identify-text that would
 *   hide exactly the existing wines the user should have picked, the duplication a
 *   read-only lookup exists to prevent.
 *   ⚠️ Not throw-free: the .trim() on name/producer runs before any option is consulted, so
 *   callers passing model output must normalize types first (identify-text does).
 * @param {boolean} [opts.allowPending=false] - COMMIT paths only. When the identity is
 *   incomplete — producer missing, a sentinel ("Unknown", "N/A", "-"), unusable, or a
 *   geography typed into the producer box — mint a pendingIdentity row instead of throwing
 *   400, so the user's bottle SAVES and a curator completes the wine later. Passed by
 *   services/wineCommit (bottle + wishlist + MCP add), routes/import.js /confirm and
 *   services/cellarImport. NEVER passed by the deliberate shared-registry curation
 *   surfaces (routes/admin/wines.js, routes/admin/wineRequests.js, MCP
 *   admin_add_registry_wine): a curator typing "Bordeaux" as producer SHOULD be told.
 * @param {boolean} [opts.nonWine=false] - A row this call MINTS is born with the
 *   non-wine flag (WineDefinition.nonWine), so the one index call below removes it
 *   instead of adding it. A match is returned untouched. Passed by routes/import.js
 *   /confirm for a row the file marked as a spirit; flagging after the mint would race
 *   that fire-and-forget index call and could leave the row publicly searchable.
 */
// ── Estate-name pollution guard ─────────────────────────────────────────────
//
// A Bordeaux classed growth can arrive as name "Grand Cru Classé (de
// Graves)" / "Margaux" with the château in the producer field: the identify
// prompts' "never repeat the producer in the name" rule leaves the model
// nothing else on an estate label to reach for, so it grabs the
// classification or the appellation. Two NARROW, high-precision shapes only:
//
//   (a) the ENTIRE name is a Bordeaux classed-growth phrase. No real wine is
//       named "Grand Cru Classé" — the phrase moves to classification (when
//       that is empty) and the name falls back to the estate. Deliberately
//       narrow vocabulary: "Reserva"/"Riserva"/bare "Premier Cru" are real
//       name material elsewhere (Rioja, Champagne co-op cuvées) and are NOT
//       matched.
//   (b) a CHÂTEAU producer whose "name" resolves to a curated appellation.
//       Château wines are named by the estate; the appellation belongs in its
//       own field. Gated on the château word deliberately — for négociants
//       (Jadot, Drouhin) and Burgundy domaines an appellation IS the wine's
//       legitimate name, so 'domaine'/plain producers never match.
//
// Both shapes end in the estate convention name === producer (the ~139-row
// legitimate cohort in utils/nameChecks name-equals-producer-estate.v1).
// Shared with scripts/fix-classification-polluted-names.js so the mint guard
// and the backfill cannot drift.
const CLASSIFICATION_ONLY_NAME_RX =
  /^(?:(?:grand|premier|deuxi[eè]me|troisi[eè]me|quatri[eè]me|cinqui[eè]me|1er|[2-5][eè]?me)\s+)?(?:grand\s+)?cru\s+(?:class[ée]|bourgeois)(?:\s+(?:de\s+graves|de\s+saint[- ][ée]milion|sup[ée]rieur|exceptionnel|en\s+\d{4}))?$/i;

/**
 * @returns {Promise<{name, appellation, classification, changed: false|'classification_as_name'|'appellation_as_name'}>}
 *   Field values with the pollution shifted out, or the inputs untouched.
 *   `appellation` comes back canonicalised (curated spelling) when set by (b).
 */
async function unpolluteEstateName({ name, producer, appellation, classification }) {
  const unchanged = { name, appellation, classification, changed: false };
  if (!producer || !name) return unchanged;
  if (normalizeString(name) === normalizeString(producer)) return unchanged; // already the estate form

  // (a) classification-only name — any producer shape.
  if (CLASSIFICATION_ONLY_NAME_RX.test(name)) {
    return {
      name: producer,
      appellation,
      classification: (typeof classification === 'string' && classification.trim()) ? classification : name,
      changed: 'classification_as_name',
    };
  }

  // (b) château producer + a name that IS a curated appellation.
  if ((normalizeString(producer).split(' ')[0] || '') !== 'chateau') return unchanged;
  const nameKey = normalizeAppellationKey(normalizeAppellation(name) || name);
  if (!nameKey) return unchanged;
  const keys = candidateKeys(nameKey);
  const hit = await Appellation.exists({
    $or: [{ normalizedName: { $in: keys } }, { normalizedSynonyms: { $in: keys } }],
  });
  if (!hit) return unchanged;
  const resolved = await resolveCanonicalAppellation(normalizeAppellation(name) || name);
  return {
    name: producer,
    appellation: (typeof appellation === 'string' && appellation.trim()) ? appellation : resolved,
    classification,
    changed: 'appellation_as_name',
  };
}

// `draft`: mint the row as the creator's PRIVATE DRAFT
// (models/WineDefinition.draft). The resolve stages run as usual —
// an already-published wine still wins over minting a draft, and the soft
// zone still asks "did you mean" — but the producer gates are SKIPPED on the
// create path (the row is private and freely editable; services/wineDraftOps
// re-runs them at publish), and the row keys into the per-creator 'draft~'
// namespace. `excludeId`: the publish-time re-check passes the draft's own id
// so no stage can match the draft against itself.
//
// `unchecked`: a row this call MINTS is born waiting for a curator's check
// (models/WineDefinition.uncheckedIdentity): hidden like a pending row and
// keyed in the per-creator 'unchecked~' namespace, or in the pending one when
// it has no producer. Nothing else changes: every resolve stage runs, so a
// published wine still wins over a mint, and the producer gates behave as
// `allowPending` makes them (pass both). For the surfaces that take a wine
// from a member's own data without anyone having read it.
async function findOrCreateWine({ name, producer, country, region, appellation, type, colour, grapes, classification }, userId, { confirmCreate = false, skipSiblingMatch = false, matchOnly = false, createdVia = null, allowPending = false, provenance = null, draft = false, excludeId = null, nonWine = false, unchecked = false } = {}) {
  // Internal whitespace collapses too, not just the ends: a double space is
  // invisible in every UI and every normalized key, so "Wrights  Estate" and
  // "Wrights Estate" would otherwise coexist as two display spellings forever.
  // Whether a row this call mints waits for a curator's check. Never a draft
  // (its creator publishes it) and never a drink that is not wine: that one
  // stays outside the wine registry for good, so there is nothing to check,
  // and the queue does not list it.
  const waitsForCheck = unchecked === true && !draft && nonWine !== true;
  let trimmedName = name.trim().replace(/\s+/g, ' ').slice(0, MAX_FIELD);
  // A sentinel producer is MISSING information, not a producer — storing
  // "Unknown" would put it in the shared registry for everyone else's wines to
  // match against. Only consulted when the caller allows pending; every other
  // caller goes straight to the `.trim()` below, non-strings included.
  let producerMissing = allowPending && isIdentitySentinel(producer);
  let trimmedProducer = producerMissing
    ? ''
    : producer.trim().replace(/\s+/g, ' ').slice(0, MAX_FIELD);
  // Canonicalize the appellation (strip a trailing DOCG/DOC/AOC/… tier) so
  // "Barolo" and "Barolo DOCG" resolve to / create ONE registry appellation
  // instead of two. The tier belongs in classification.
  // Then adopt the curated spelling when the Appellation taxonomy knows this
  // one — BEFORE key generation, so a synonym ("Chateauneuf du Pape")
  // produces the same normalizedKey as the canonical form and the
  // exact-match stage collapses them instead of minting a sibling.
  // A ripeness Prädikat is not a place: a bare "Kabinett"/"Auslese" typed or
  // scanned as the appellation must not become one, whichever path mints the
  // wine, the import paths included. Same rule for every mint: the word
  // leaves the appellation, and moves to classification only when the name
  // does not contradict it (a Trockenbeerenauslese on a "Trocken" is dropped).
  let appellationIn = typeof appellation === 'string' ? appellation.trim() : '';
  const pradikat = pradikatOnlyValue(appellationIn);
  if (pradikat) {
    appellationIn = '';
    if (!(typeof classification === 'string' && classification.trim()) && !pradikatContradictsName(pradikat, trimmedName)) {
      classification = pradikat;
    }
  }
  let trimmedAppellation = await resolveCanonicalAppellation(
    normalizeAppellation(appellationIn).slice(0, MAX_FIELD)
  );

  // 0. Registry canon: the registry is vintage-neutral — a trailing year on
  // the name ("Reserve Cabernet Sauvignon 2023") belongs on the user's
  // Bottle.vintage, never on the shared wine. BEFORE the producer strip, so "Pinot Noir
  // Amisfield 2019" sheds the year first and the suffix strip still sees the
  // producer at the tail.
  trimmedName = stripTrailingVintage(trimmedName);

  // Registry canon: a wine's name never embeds its producer. Cellar-format
  // imports and the occasional non-compliant AI response arrive as
  // name "Amisfield Pinot Noir" + producer "Amisfield" — or as a SUFFIX,
  // "Fiano di Avellino Mastroberardino" — canonicalize BEFORE any matching so
  // that input resolves to (or creates) the producer-free entry instead of
  // minting a producer-in-name duplicate the admin tool has to clean up later.
  // The key-prefix twin also catches producer VARIANTS — name "Felton Road
  // Block 3 Pinot Noir" with producer "Felton Road Wines Ltd" — a common
  // duplicate shape the exact-string strip can't see.
  trimmedName = canonicalizeWineName(trimmedName, trimmedProducer);

  // A former or a second name of a producer stands for the name its wines are stored under.
  // Here, so that every key below is made with that one, and after the strip above, which
  // needs the name as it was typed.
  if (trimmedProducer) trimmedProducer = await currentProducerName(trimmedProducer, { countryName: country });

  // Registry canon, name-field twin of the misplaced-producer gate below:
  // shift a classification/appellation out of the name BEFORE any matching,
  // so the corrected identity drives dedup keys instead of minting a wine
  // named "Grand Cru Classé". See unpolluteEstateName.
  if (!producerMissing && trimmedProducer) {
    const shifted = await unpolluteEstateName({
      name: trimmedName, producer: trimmedProducer,
      appellation: trimmedAppellation, classification,
    });
    if (shifted.changed) {
      trimmedName = shifted.name.slice(0, MAX_FIELD);
      trimmedAppellation = shifted.appellation || trimmedAppellation;
      classification = shifted.classification;
    }
  }

  // An appellation typed in the REGION column fills an empty appellation
  // field ("Fleurie" in region, nothing in appellation → appellation Fleurie;
  // the region itself resolves to Beaujolais in findOrCreateRegion). Done
  // BEFORE matching so the corrected identity drives the dedup keys: the
  // same row imported twice must land on one record. Read-only country
  // lookup — a country the taxonomy lacks has no appellations to match.
  if (!trimmedAppellation && typeof region === 'string' && region.trim() && typeof country === 'string' && country.trim()) {
    const countryForAppellation = await Country.findOne({ normalizedName: normalizeString(resolveCountryName(country.trim())) });
    const fromRegionColumn = countryForAppellation
      ? await appellationInRegionColumn(region, countryForAppellation._id)
      : null;
    if (fromRegionColumn) {
      trimmedAppellation = fromRegionColumn.name;
      // The value came from the region column, so the appellation's
      // provenance is the region's — whatever the caller claimed for an
      // appellation it never had ('model' is the import's default).
      if (provenance && provenance.region) {
        provenance = { ...provenance, appellation: provenance.region };
      }
    }
  }

  // Champagne: Premier Cru and Grand Cru rate the village, so a cru form
  // ("Champagne Grand Cru") is the appellation Champagne plus a tier
  // (utils/champagneCru). Split BEFORE matching, like the Prädikat above: the
  // keys, the scorer and the region canon below all read "Champagne", and an
  // add typed with the cru lands on the wine stored without it.
  const champagne = splitChampagneCru(trimmedAppellation, classification);
  if (champagne.cru) {
    // A tier read out of the appellation carries the appellation's
    // provenance, unless the caller stated a classification of its own.
    if (provenance && provenance.appellation && !(typeof classification === 'string' && classification.trim())) {
      provenance = { ...provenance, classification: provenance.appellation };
    }
    trimmedAppellation = champagne.appellation;
    classification = champagne.classification;
  }

  // Different-country guard for every non-exact auto-link below: an identical
  // canonical producer+name can still be two wineries (Domaine Chandon, Napa
  // vs Bodegas Chandon, Mendoza — the "Garden Spritz" false positive). When
  // BOTH sides state a country and they disagree, never link silently — fall
  // through so the soft zone (or creation) decides.
  const queryCountryKey = (typeof country === 'string' && country.trim() && !isUnknownName(country))
    ? normalizeString(resolveCountryName(country))
    : '';
  const conflictsCountry = (candidate) => {
    if (!queryCountryKey) return false;
    const candidateCountry = candidate && candidate.country && candidate.country.name
      ? normalizeString(candidate.country.name)
      : '';
    return Boolean(candidateCountry && candidateCountry !== queryCountryKey);
  };

  // Different-style guard, the same shape as the country one and for the same
  // reason: a scanned Mosel range — "… Riesling Spätlese Alte
  // Reben", "… Riesling Auslese", "… Riesling Spätlese Trocken" — shares one
  // producer and one vineyard, so 0.55 of the composite is settled before the
  // name is read and every sibling scores 0.83–0.90 against every other. Where
  // both names STATE a Prädikat or a sweetness and the two disagree, that is
  // not a spelling variant, it is the next bottle in the range. Never link it
  // silently; fall through and let the soft zone ask.
  // The candidate is passed WHOLE: the guard reads its labelSweetness record
  // where it has one and its name where it does not (utils/styleTerms.styleOf),
  // so it stays sighted once the word has left the names.
  const queryStyle = { name: trimmedName };
  const conflictsStyle = (candidate) =>
    Boolean(candidate && conflictingStyleTerms(queryStyle, candidate));
  // One side states a sweetness and the other none — the plain Spätlese
  // against a registry "Spätlese" that records trocken. Not a contradiction
  // (an empty value is a wildcard for the migration and the merge queue), but
  // never a SILENT link either: the two may well be two wines, and the one who
  // knows is the member. So every stage that would link without asking falls
  // through to the soft zone instead. The guard may refuse a match, never
  // cause one.
  const sweetnessOneSided = (candidate) =>
    Boolean(candidate && sweetnessStated(queryStyle) !== sweetnessStated(candidate));
  const linksSilently = (candidate) =>
    !conflictsCountry(candidate) && !conflictsStyle(candidate) && !sweetnessOneSided(candidate);
  // A sole hit refused ONLY for a one-sided sweetness is not dropped: it is
  // carried to the soft zone so the member is asked (score 1 — the identity is
  // the same, only the term differs). Dropped, it would leave the add to create
  // a twin whenever search is down and the fuzzy stage never sees the row.
  const askAbout = [];
  const consider = (candidate) => {
    if (!candidate || conflictsCountry(candidate) || conflictsStyle(candidate) || !sweetnessOneSided(candidate)) return;
    // Once per row: the canonical and the sibling stage can meet the same one.
    if (!askAbout.some((w) => String(w._id) === String(candidate._id))) askAbout.push(candidate);
  };

  // Pending-identity ISOLATION. A pending row is invisible to everyone but its
  // creator and curation, and that has to hold in the RESOLVER too — otherwise
  // user B's add silently attaches to user A's half-identified wine and the
  // registry quietly merges two strangers' records. Every match stage below is
  // gated on this predicate; the SAME creator still matches their own pending
  // row, which is what makes a retry (or a second bottle of the same wine)
  // resolve instead of minting again.
  // A private draft is pending too, so a stranger's draft is blocked here by
  // the same predicate. `excludeId` (the publish-time re-check) treats the
  // row being published as blocked at every stage: it must never match itself.
  const pendingBlocked = (candidate) =>
    !!candidate && (
      (excludeId != null && String(candidate._id) === String(excludeId)) ||
      (candidate.pendingIdentity === true && String(candidate.createdBy) !== String(userId))
    );
  // The same isolation as a QUERY clause, for the capped stages below: a
  // `.limit(2)` that ran BEFORE the post-filter could be filled by two
  // strangers' drafts of the same canonical identity — a draft keeps a
  // producer, so it shares the published wine's canonicalKey — and the real
  // published row would never be fetched, sending the add on to fuzzy scoring
  // and a duplicate mint. With the clause, blocked rows never reach the cap;
  // the post-filter stays as the belt to this brace.
  const isolation = {
    $or: [{ pendingIdentity: { $ne: true } }, { pendingIdentity: true, createdBy: userId }],
    ...(excludeId != null ? { _id: { $ne: excludeId } } : {}),
  };

  // 0. A DRAFT add resolves to the creator's own draft of the same identity
  // first (a retry, or a second bottle of a wine still being finished) — the
  // key is per-creator, so this can only ever find their own row.
  if (draft) {
    const ownDraft = await WineDefinition.findOne({
      normalizedKey: draftWineKey(trimmedName, trimmedProducer, userId, trimmedAppellation),
      draft: true,
    }).populate(POPULATE);
    if (ownDraft) return { wine: ownDraft, created: false, draft: true };
  }

  // 1. Exact match by normalizedKey
  const normalizedKey = producerMissing
    ? pendingWineKey(trimmedName, userId, trimmedAppellation)
    : generateWineKey(trimmedName, trimmedProducer, trimmedAppellation);
  let wine = await WineDefinition.findOne({ normalizedKey }).populate(POPULATE);
  if (wine && !pendingBlocked(wine)) return { wine, created: false };

  // 1'. For a mint that would wait for a check: the creator's own waiting row
  // of this identity (a second bottle, a retry, the same file imported again).
  // The key is per-creator, so this can only find their own row. AFTER the
  // exact match on purpose: once the wine is published, a later import lands
  // on the published row, not on the member's private one.
  if (waitsForCheck && !producerMissing) {
    const ownUnchecked = await WineDefinition.findOne({
      normalizedKey: uncheckedWineKey(trimmedName, trimmedProducer, userId, trimmedAppellation),
      uncheckedIdentity: true,
    }).populate(POPULATE);
    if (ownUnchecked) return { wine: ownUnchecked, created: false, unchecked: true };
  }

  // 1a. Canonical-identity match: collapses producer spelling variants,
  // producer-in-name embeds and appellation tiers, so ANY spelling of an
  // already-registered wine lands here before fuzzy scoring ever runs — a
  // canonical duplicate cannot be minted because this lookup finds the
  // original first. ≥2 hits mean the registry ALREADY holds a duplicate
  // cluster for this identity — never pick one arbitrarily; fall through so
  // the soft zone / admin queue handles it.
  // Deliberately not gated on skipSiblingMatch: like the exact key above, an
  // identity-level hit is the same wine (the different-country guard covers
  // the distinct-winery collisions).
  const canonicalKey = computeCanonicalKey(trimmedName, trimmedProducer, trimmedAppellation);
  // canonicalKey carries NO pending marker (it is computed by the model hook,
  // which cannot know the caller): a producerless row keys ':name:app'. That is
  // harmless because it is non-unique — but it does mean another creator's
  // pending row can land here, so the isolation gate is load-bearing, not
  // defensive. Filtered BEFORE the length check so a blocked row doesn't make a
  // real single hit look ambiguous.
  const canonicalHits = (await WineDefinition.find({ canonicalKey, ...isolation })
    .limit(2)
    .populate(POPULATE)).filter((c) => !pendingBlocked(c));
  if (canonicalHits.length === 1 && linksSilently(canonicalHits[0])) {
    return { wine: canonicalHits[0], created: false };
  }
  if (canonicalHits.length === 1) consider(canonicalHits[0]);

  // 1b. Sibling match: same producer + same canonical name, ANY appellation.
  // Import files and AI output often carry a different appellation granularity
  // than the registry ("Cromwell" vs the registry's "Central Otago") — the
  // full-key match above misses and the fuzzy score lands around 0.90, below
  // the auto-match threshold, so without this step a non-interactive caller
  // (confirmCreate) would mint a near-duplicate. A UNIQUE hit is overwhelmingly
  // the same wine; with several siblings we fall through to the fuzzy scorer so
  // the soft zone can disambiguate instead of picking one arbitrarily.
  // Canonical prefix first (variant-tolerant); the raw normalizedKey prefix is
  // kept as a fallback for rows that predate canonicalKey on instances that
  // haven't run the backfill. Convergence is NOT organic beyond that: the
  // pre-validate hook rekeys a row only when name/producer/appellation change,
  // so after any change to key DERIVATION (e.g. the Saint fold or the year
  // strip) stored keys stay stale until backfill-canonical-key.js --apply is
  // rerun — until then new-style lookups can only MISS old rows, never
  // mis-match them (folded query keys are a strict subset of fold-class
  // spellings).
  if (!skipSiblingMatch) {
    // Same isolation gate as the two stages above — a sibling scan on a
    // producerless query keys ':name:' and would otherwise sweep in every other
    // creator's producerless row of the same name.
    const canonicalSiblings = (await WineDefinition.find({
      canonicalKey: new RegExp(`^${escapeRegex(canonicalSiblingPrefix(trimmedName, trimmedProducer))}`),
      ...isolation,
    })
      .limit(2)
      .populate(POPULATE)).filter((c) => !pendingBlocked(c));
    // The sibling prefix (producer:name:) matches a row whose key carries a
    // sweetness suffix too — linksSilently is what keeps "Spätlese" from
    // landing on the recorded "Spätlese" trocken without a word to the member.
    if (canonicalSiblings.length === 1 && linksSilently(canonicalSiblings[0])) {
      return { wine: canonicalSiblings[0], created: false };
    }
    if (canonicalSiblings.length === 1) consider(canonicalSiblings[0]);
    if (canonicalSiblings.length === 0) {
      // The name part is keyed like every stored key (normalizeWineName):
      // normalizeString drops a star grade, so "Auslese***" would probe the
      // plain "Auslese" row's prefix and land on it.
      const siblingPrefix = producerMissing
        ? `${pendingProducerKey(userId)}:${normalizeWineName(trimmedName)}:`
        : `${normalizeString(trimmedProducer)}:${normalizeWineName(trimmedName)}:`;
      const siblings = (await WineDefinition.find({ normalizedKey: new RegExp(`^${escapeRegex(siblingPrefix)}`), ...isolation })
        .limit(2)
        .populate(POPULATE)).filter((c) => !pendingBlocked(c));
      if (siblings.length === 1 && linksSilently(siblings[0])) {
        return { wine: siblings[0], created: false };
      }
      if (siblings.length === 1) consider(siblings[0]);
    }
  }

  // The same identity, with a sweetness stated on one side only: ask. The
  // candidates come first, as at the fuzzy stage below — every match-only
  // caller (a draft publish, the admin create, a wine-request approval,
  // resolve_wine, bulk_add) relies on them to show its "similar" step; a
  // match-only caller that already confirmed the create gets no match (it
  // never links what a member has not confirmed), and every other confirmed
  // caller goes on to create.
  if (askAbout.length) {
    if (!confirmCreate) return { wine: null, candidates: askAbout.map((wine) => ({ wine, score: 1 })) };
    if (matchOnly) return { wine: null, noMatch: true };
  }

  // 2. Fuzzy similarity search
  const searchQuery = `${trimmedName} ${trimmedProducer}`.trim();
  let candidates = [];

  if (searchService.getIsAvailable()) {
    try {
      const { ids } = await searchService.search(searchQuery, { limit: 20 });
      if (ids.length > 0) {
        candidates = await WineDefinition.find({ _id: { $in: ids } }).populate(POPULATE);
      }
    } catch (err) {
      console.warn('Meilisearch unavailable in findOrCreateWine:', err.message);
    }
  }

  // MongoDB text-search fallback. A quarantined non-wine is out of the index
  // and must not come back through here either: the
  // exact-key stage above is the one place its owner's add still reaches it.
  if (candidates.length === 0) {
    try {
      candidates = await WineDefinition.find({ $text: { $search: searchQuery }, nonWine: { $ne: true } })
        .populate(POPULATE)
        .limit(20);
    } catch {
      // No text-index match — proceed to creation
    }
  }

  // Pending rows are not in Meilisearch at all, but the MongoDB $text fallback
  // above reads the collection directly — drop them here so neither the
  // auto-match nor the soft-zone "did you mean?" list can ever show a stranger
  // one (the soft zone would leak the row's existence even without linking it).
  candidates = candidates.filter((c) => !pendingBlocked(c));

  // When creation proceeds PAST a soft-zone-level top candidate (confirmCreate
  // callers skip the "did you mean?" gate), report that near-miss back so
  // non-interactive callers (cellar import) can audit-log it for later review.
  let nearMiss = null;

  if (candidates.length > 0) {
    const ranked = scoreAllMatches(
      { name: trimmedName, producer: trimmedProducer, appellation: trimmedAppellation },
      candidates,
      { redistribute: false }
    );

    // Auto-match: best confident hit that doesn't conflict on country or on
    // stated style. A conflicting >=0.95 candidate falls through to the soft
    // zone below, so the caller/user still sees it — it just never links
    // silently.
    const autoHit = ranked.find(r => r.score >= SIMILARITY_THRESHOLD && linksSilently(r.wine));
    if (autoHit) {
      return { wine: autoHit.wine, created: false };
    }

    // Soft zone: top score is suggestive but not confident. Surface up to N
    // candidates and let the user choose, unless the caller has already
    // confirmed they want to create regardless.
    if (!confirmCreate && ranked[0].score >= SOFT_ZONE_MIN) {
      const softCandidates = ranked
        .filter(r => r.score >= SOFT_ZONE_MIN)
        .slice(0, SOFT_ZONE_TOP_N)
        .map(r => ({ wine: r.wine, score: Math.round(r.score * 100) / 100 }));
      return { wine: null, candidates: softCandidates };
    }

    if (ranked[0].score >= SOFT_ZONE_MIN) {
      nearMiss = {
        wineId: ranked[0].wine._id,
        name: ranked[0].wine.name,
        producer: ranked[0].wine.producer,
        score: Math.round(ranked[0].score * 100) / 100,
      };
    }
  }

  // Match-only callers (the registry-safe demo clone) never create: if no
  // confident match was found above, report no-match so the caller can skip the
  // item instead of minting a WineDefinition + taxonomy per use.
  if (matchOnly) return { wine: null, noMatch: true };

  // 3. Create new wine — producer sanity gate first: a producer that IS a
  // place is never right — an import's comma-split can write "Bordeaux" /
  // "California" / "Tuscany" into the producer field, and every add matching
  // such a string would compound it. Exact normalized full-string match only,
  // so "Marchesi di Barolo" and "La Rioja Alta" pass while bare "Barolo" /
  // "La Rioja" do not. Mint-time only (like the country gate): existing rows
  // keep resolving above until a data cleanup re-points them.
  //
  // With allowPending each of these gates has a SECOND outcome: instead of
  // 400-ing away the user's bottle, the wine mints pendingIdentity and a
  // curator finishes it. Without allowPending the gates throw a 400 with the
  // messages below — the deliberate shared-registry curation surfaces must be
  // told.
  let producerNorm = normalizeString(trimmedProducer);
  // KNOWN LIMIT — a NON-LATIN producer ("Мукузани", "獺祭", "ქართული ღვინო")
  // reaches this gate with producerNorm === '' and is therefore filed pending,
  // even though isIdentitySentinel correctly says it is real information.
  // That is deliberate, not an oversight: the registry's normalizedKey is
  // `normalizeString(producer):…`, so STORING such a producer would key it as
  // `:<name>:<appellation>` — indistinguishable from every other non-Latin
  // producer of a same-named wine, and the E11000 recovery below would then
  // silently attach one user's wine to another's.
  // The pending namespace is per-creator and has no such collision. Promotion
  // works correctly (the model hook consults isIdentitySentinel alone), so a
  // curator CAN complete these rows; storing the original at mint needs a
  // script-aware key namespace, which is a registry-wide change.
  // DRAFT: every producer gate below is skipped — the string is stored
  // verbatim on a private row nobody else can see or attach to, and
  // services/wineDraftOps.checkPublishIdentity runs the same gates when the
  // creator publishes. (Country stays recognised-only; taxonomy behaviour is
  // unchanged.)
  if (!draft && !producerMissing && producerNorm.length < 2) {
    if (!allowPending) {
      const err = new Error(`"${trimmedProducer}" is not a usable producer name`);
      err.status = 400;
      throw err;
    }
    // A producer that normalizes to nothing carries no information — the same
    // state as an absent one. Never stored.
    producerMissing = true;
    trimmedProducer = '';
    producerNorm = '';
  }
  if (!draft && !producerMissing) {
    const [placeCountry, placeRegion, placeAppellation] = await Promise.all([
      Country.exists({ normalizedName: producerNorm }),
      Region.exists({ $or: [{ normalizedName: producerNorm }, { normalizedSynonyms: producerNorm }] }),
      // Appellation keys fold hyphens to spaces (normalizeAppellationKey) —
      // querying with plain normalizeString would MISS every hyphenated
      // appellation doc ("Châteauneuf-du-Pape") and silently reopen the
      // place-as-producer hole for exactly the places the seed script promotes.
      // Both keys queried: legacy docs may still carry the old fold until
      // scripts/backfill-appellation-keys.js has run.
      Appellation.exists({ normalizedName: { $in: [producerNorm, normalizeAppellationKey(trimmedProducer)] } }),
    ]);
    if (placeCountry || placeRegion || placeAppellation) {
      if (!allowPending) {
        const err = new Error(
          `"${trimmedProducer}" is a wine region, not a producer — put the actual winery in the producer field`
        );
        err.status = 400;
        throw err;
      }
      // The user did not invent data — they put a real place in the wrong box.
      // MOVE it to the box it belongs in when that one is empty (the commonest
      // shape by far: an import column mapped one field left), otherwise just
      // drop it. Either way the producer is now missing → pending.
      const misplaced = trimmedProducer;
      if (placeCountry) {
        if (!(typeof country === 'string' && country.trim()) || isUnknownName(country)) country = misplaced;
      } else if (placeRegion) {
        if (!(typeof region === 'string' && region.trim()) || isUnknownName(region)) region = misplaced;
      } else if (!trimmedAppellation) {
        // Same canonicalisation the appellation field got at the top, so the
        // moved value keys identically to a typed one.
        trimmedAppellation = await resolveCanonicalAppellation(
          normalizeAppellation(misplaced).slice(0, MAX_FIELD)
        );
      }
      producerMissing = true;
      trimmedProducer = '';
      producerNorm = '';
    }
  }

  // Producer SHAPE gate — the same predicate the auto-promote hook uses
  // (utils/normalize.isImplausibleIdentity), so mint, promote and curation
  // share ONE definition, with the same two outcomes as the gates above:
  // pending for commit paths, a 400 for the deliberate curation surfaces.
  //
  // DELIBERATELY ALMOST EMPTY. Refusing producer == name or house-word-stripped
  // containment would condemn Château Margaux, Petrus, Krug, Domaine de la
  // Romanée-Conti / "Romanée-Conti" and many other real wines — see the
  // predicate's own comment. What it refuses is the all-house-words producer
  // ("Domaine", "The Wine Estate"); the sub-2-char case is already refused by
  // the length gate above with its own message. The echo is a cross-field
  // FLAG (producer-echoes-name.v1), reviewed by a human with the label in
  // front of them, never a refusal.
  if (!draft && !producerMissing && isImplausibleIdentity(trimmedProducer, trimmedName)) {
    if (!allowPending) {
      const err = new Error(
        `"${trimmedProducer}" is not a usable producer name — it is only house words (Domaine, Casa, Estate) with no winery attached to them`
      );
      err.status = 400;
      throw err;
    }
    producerMissing = true;
    trimmedProducer = '';
    producerNorm = '';
  }

  // CROSS-FIELD producer gate — the mint-time half of what the curation queue
  // already refuses (services/pendingWineOps.applyPendingFix), running the SAME
  // six rules the same DB-backed way
  // (utils/crossFieldChecks.IDENTITY_BLOCKING_CROSS_FIELD_CHECK_IDS).
  //
  // WHY, when the place gate above already asks three of these questions: a
  // wrong but COMPLETE-LOOKING extraction (producer "Pays d'Oc Organic Wine",
  // name "Chardonnay Reserve") gives the gates above nothing to complain
  // about — a missing producer is caught, a nonsense one is not. The rules
  // close that: they read the taxonomy's SYNONYMS as well as its canonical
  // names (the place gate reads only normalizedName), and they add three
  // shapes the gates above never ask about — a grape, a style term ("Roșu
  // Demidulce"), and the multi-word placeholders ("Domaine unknown") that
  // isIdentitySentinel does not cover.
  //
  // ONE evaluation, on the CREATE path only: every resolve stage returns above
  // this line, so an add that matches an existing wine pays nothing. The
  // evaluation reads the four taxonomy collections (services/crossFieldScan
  // .loadContext) — the same cost the queue pays per fix, and a mint is rare.
  //
  // Same two outcomes as every gate above it: pending for the commit paths, an
  // untouched 400 for the deliberate curation surfaces.
  let producerRejected = null;
  if (!draft && !producerMissing) {
    // Lazy require, mirroring pendingWineOps' call site: the scan service pulls
    // the whole taxonomy + registry model tree, and this module is required at
    // boot by every write path.
    const { detectBlockingProducerIssue } = require('./crossFieldScan');
    const blocking = await detectBlockingProducerIssue({
      name: trimmedName,
      producer: trimmedProducer,
      appellation: trimmedAppellation,
    });
    if (blocking) {
      if (!allowPending) {
        const err = new Error(
          `"${trimmedProducer}" is not a usable producer name — cross-field rule ${blocking.check} ` +
          `matched "${blocking.detail}", which belongs in a different field`
        );
        err.status = 400;
        throw err;
      }
      // Never STORED, exactly like every other unusable producer on this path:
      // the row keys into the pending namespace with producer '' and a curator
      // writes the real one from the label photo. The string itself is handed
      // BACK to the caller so it survives in the audit log (services/wineCommit
      // puts it on the wine.create entry) — the pending queue has no field for
      // a rejected value, and losing it entirely would leave a curator with one
      // less clue than the user had.
      producerRejected = { producer: trimmedProducer, check: blocking.check, detail: String(blocking.detail) };
      producerMissing = true;
      trimmedProducer = '';
      producerNorm = '';
    }
  }

  // Resolve the country FIRST: the spelling stage below fences its wider
  // (decoration-variant) adoption by country, so the id has to exist before
  // the producer string is settled. Creating the Country doc marginally
  // earlier is harmless — the same request would create it either way.
  const countryDoc = await findOrCreateCountry(country, userId);
  if (!countryDoc) {
    const err = new Error('Country is required to create a wine');
    err.status = 400;
    throw err;
  }

  // Adopt the registry's spelling for this producer — accent/case/punctuation
  // variants ("Cave de Ribeauville" → "Cave de Ribeauvillé") and, same country
  // only, decoration variants ("Philipp Kuhn" → "Weingut Philipp Kuhn").
  // SILENT and fail-open by contract: on any ambiguity the typed spelling is
  // kept and the add proceeds — this stage can only ever change what string
  // is stored, never whether the bottle saves.
  const producerToStore = producerMissing
    ? ''
    : await resolveCanonicalProducerSpelling(trimmedProducer, producerNorm, { countryId: countryDoc._id });

  // The key may have moved since step 1: a geography-as-producer MOVE changes
  // both the producer segment (→ pending) and possibly the appellation one —
  // and a DECORATION adoption above changes the producer segment too
  // ("philipp kuhn:…" → "weingut philipp kuhn:…"), unlike the same-string
  // stage, which is fold-invariant. Recompute from the string actually being
  // stored, so the row lands under the key a repeat submission will look it
  // up by (and so the E11000 recovery below re-queries the right one).
  const mintKey = draft
    ? draftWineKey(trimmedName, producerToStore, userId, trimmedAppellation)
    : producerMissing
      ? pendingWineKey(trimmedName, userId, trimmedAppellation)
      : waitsForCheck
        ? uncheckedWineKey(trimmedName, producerToStore, userId, trimmedAppellation)
        : generateWineKey(trimmedName, producerToStore, trimmedAppellation);

  // ── Label-variant stage ───────────────────────────────────────────────────
  //
  // Last chance to NOT create a duplicate. The same wine often arrives under
  // variant names — "Bin 389" and "Bin 389 Cabernet Shiraz", "Kangarilla" and
  // "Old Vines Grenache Kangarilla" — and nothing above catches them:
  // normalizedKey is exact, and such pairs score BELOW the 0.85 soft-zone
  // floor, so the fuzzy stage never even offers them as candidates. See
  // services/labelVariantMatch for the measurements and the guard that stops
  // a multi-varietal range collapsing.
  //
  // Producer-scoped so the scan is small, and it only ever LINKS to an
  // existing row — never merges, never deletes. Getting this wrong costs a
  // bottle on a near-identical wine; getting the absence of it wrong is the
  // duplicate registry this stage exists to prevent.
  //
  // DELIBERATELY NOT GATED ON skipSiblingMatch, same as the canonical-key
  // stage above, and for a sharper reason. skipSiblingMatch is set from
  // confirmCreate, which means "the user reviewed the suggested matches and
  // rejected them" — but the suggestions come from the soft zone, floor 0.85.
  // This detector exists precisely because label variants score BELOW that:
  // measured on the pairs a curator merged by hand, 0.58 to 0.85. So the row
  // it finds was never offered, and a user cannot have rejected what they were
  // never shown.
  if (!producerMissing) {
    try {
      const siblings = (await WineDefinition.find({ producer: producerToStore, nonWine: { $ne: true }, ...isolation })
        .limit(60).populate(POPULATE)).filter((c) => !pendingBlocked(c));
      if (siblings.length > 0) {
        const grapeDocs = await Grape.find({}).select('name normalizedName normalizedSynonyms').lean();
        const gTokens = grapeTokenSet(buildSurfaceForms(grapeDocs));
        // isLabelVariant compares grape IDS (the candidate is populated); the
        // caller sends grape NAMES. Resolve them the way findOrCreateGrapes
        // does, without minting: a name the taxonomy doesn't know is dropped,
        // so it counts as silence rather than as a disagreement.
        const grapeIdByKey = new Map();
        for (const g of grapeDocs) {
          grapeIdByKey.set(g.normalizedName, String(g._id));
          for (const s of g.normalizedSynonyms || []) grapeIdByKey.set(s, String(g._id));
        }
        const queryGrapeIds = [...new Set((Array.isArray(grapes) ? grapes : [])
          .map(sanitizeTaxonomyName).filter(Boolean)
          .map((n) => grapeIdByKey.get(normalizeString(resolveGrapeName(n))))
          .filter(Boolean))];
        const query = { name: trimmedName, appellation: trimmedAppellation, grapes: queryGrapeIds };
        for (const cand of siblings) {
          // The sweetness rules that gate every other link gate this one: a
          // row that records a term the add does not state (or the reverse)
          // is not a variant of the same label — it may be the next wine in
          // the range, and this stage runs where nobody is asked.
          if (conflictsCountry(cand) || conflictsStyle(cand) || sweetnessOneSided(cand)) continue;
          const verdict = isLabelVariant(query, cand, gTokens);
          if (verdict.match) {
            console.log(`[findOrCreateWine] label variant: "${trimmedName}" → existing "${cand.name}" (${verdict.reason})`);
            return { wine: cand, created: false, labelVariantOf: cand.name };
          }
        }
      }
    } catch (err) {
      // Never block a create on the detector failing — a missing dedup is
      // recoverable, a failed add is not.
      console.warn('[findOrCreateWine] label-variant stage failed:', err.message);
    }
  }

  // Region canon: the appellation's own region wins when the taxonomy knows
  // it (see regionForAppellation) — this is what keeps one producer's wines
  // from splitting across "Hunter Valley" and "New South Wales" depending on
  // which granularity the AI/import happened to supply per row. Only when the
  // appellation names no known region does the supplied region string count.
  let regionDoc = await regionForAppellation(trimmedAppellation, countryDoc._id);
  if (!regionDoc) regionDoc = await findOrCreateRegion(region, countryDoc._id, userId);
  let grapeIds = await findOrCreateGrapes(grapes, userId);

  // When no grapes were supplied, infer them from the name
  // ("… Pinot Noir" → Pinot Noir) so the wine still counts in the Statistics
  // by-grape breakdown and the grapes= filter. trimmedName already has the
  // producer stripped (step 0). Only tags grapes already in the taxonomy —
  // never mints one — and stays silent when nothing matches.
  if (grapeIds.length === 0) {
    const grapeDocs = await Grape.find({}).select('name normalizedName normalizedSynonyms').lean();
    grapeIds = inferGrapeIds(trimmedName, trimmedAppellation, buildSurfaceForms(grapeDocs));
  }

  const validTypes = ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'];
  // A drink that is not wine (opts.nonWine — the Other category) has no wine
  // type at all: its pill reads "Other" and nothing infers a colour from it.
  // A wine taken from a file, or sent by a program through the API, with no
  // stated type stores none, whether it waits for a curator's check or is
  // published at once: a white counted as red is wrong for its owner and for
  // everyone who finds it, and a wrong value does not prompt a curator to look
  // the way an absent one does (models/WineDefinition.type).
  const noTypeDefault = waitsForCheck || createdVia === 'import' || createdVia === 'api';
  const wineType = nonWine === true ? null : (validTypes.includes(type) ? type : (noTypeDefault ? undefined : 'red'));
  // A stated colour (sparkling/dessert/fortified only — the model hook drops it
  // on any other type, and infers rosé from the name when none is stated).
  // Stored on creates only, like classification: never matched or keyed on.
  const wineColour = WINE_COLOURS.includes(colour) ? colour : null;

  // Classification is display/curation data, not identity: stored on creates
  // only, never matched or keyed on. Same whitespace fold + cap as the
  // identity fields, so a scanned "Grand  Cru Classé" can't store raggedly.
  // The appellation's regulatory mark (DOCG, AOC, …) is no tier: dropped here
  // (and again by the model hook), so a scan that read "DOCG" off the label
  // stores no classification at all.
  const trimmedClassification = (typeof classification === 'string' && classification.trim())
    ? normalizeClassification(classification.trim().replace(/\s+/g, ' ').slice(0, MAX_FIELD))
    : null;

  const newWine = new WineDefinition({
    name: trimmedName,
    producer: producerToStore,
    country: countryDoc._id,
    region: regionDoc?._id || null,
    appellation: trimmedAppellation || null,
    classification: trimmedClassification,
    type: wineType,
    colour: wineColour,
    grapes: grapeIds,
    normalizedKey: mintKey,
    createdBy: userId,
    // Surface provenance ('mcp' = minted by a connected AI) — reviewable as a
    // class by admins; see WineDefinition.createdVia.
    createdVia,
    // Per-field provenance, when the caller can distinguish a stated value
    // from a supplied one. Only recorded for fields this mint actually set —
    // claiming a source for an empty field would be a second kind of lie.
    // See WineDefinition.identityProvenance.
    ...(provenance ? { identityProvenance: pickProvenance(provenance, {
      name: trimmedName, producer: producerToStore, country: countryDoc?._id,
      region: regionDoc?._id, appellation: trimmedAppellation,
      classification: trimmedClassification, type: wineType,
      grapes: grapeIds?.length ? grapeIds : null,
    }) } : {}),
    // Hidden from everyone but its creator and curation until a somm completes
    // the identity (models/WineDefinition.pendingIdentity). The model's
    // pre-validate hook promotes it automatically once producer + name are both
    // real, so nothing has to remember to clear this.
    pendingIdentity: producerMissing || draft || waitsForCheck,
    // Waiting for a curator's check; pending by invariant, like a draft. Set
    // only for such a mint: every other create carries no such field.
    ...(waitsForCheck ? { uncheckedIdentity: true } : {}),
    // A private draft is pending by invariant (the hook sets it anyway) and
    // carries its 7-day untouched clock (services/wineDraftExpiryJob).
    draft,
    draftExpiresAt: draft ? new Date(Date.now() + DRAFT_TTL_MS) : null,
    // Only when the caller asked: every other create carries no nonWine field.
    ...(nonWine === true ? { nonWine: true } : {}),
  });

  try {
    // The write rule: the cleaned string resolves to taxonomy rows and the
    // stored string follows them (services/classificationOps). Lenient here:
    // a member's, a scan's or an import's word the taxonomy lacks is kept as
    // the string, never refused at the mint.
    await assignClassification(newWine, { classification: trimmedClassification, countryId: countryDoc._id });
    await newWine.save();
  } catch (err) {
    if (err.code === 11000) {
      // Race condition: another request created the same wine concurrently
      wine = await WineDefinition.findOne({ normalizedKey: mintKey }).populate(POPULATE);
      // A raced row that is someone ELSE's pending wine must not be handed
      // over (the pending key namespace makes this unreachable — the creator id
      // is in the key — but the caller's 409-and-retry is the right answer if
      // it ever became reachable, not a silent cross-user attach).
      if (pendingBlocked(wine)) return { wine: null, created: false };
      return { wine, created: false };
    }
    throw err;
  }

  await newWine.populate(POPULATE);

  // Sync to Meilisearch (fire-and-forget). Called unconditionally, exactly like
  // the nonWine quarantine: indexWine owns index MEMBERSHIP and removes a
  // hidden row rather than adding it, so a later promotion re-adding the row is
  // the same one call.
  searchService.indexWine(newWine._id);

  const created = { wine: newWine, created: true };
  if (nearMiss) created.nearMiss = nearMiss;
  if (producerMissing) created.pendingIdentity = true;
  if (draft) created.draft = true;
  if (waitsForCheck) created.unchecked = true;
  // The producer string the cross-field rules refused, for the caller's audit
  // entry. Only ever set on a create, and only when a rule actually fired.
  if (producerRejected) created.producerRejected = producerRejected;
  return created;
}

module.exports = {
  findOrCreateWine,
  findOrCreateCountry,
  findOrCreateRegion,
  findOrCreateGrapes,
  regionForAppellation,
  appellationInRegionColumn,
  pendingProducerKey,
  pendingWineKey,
  draftWineKey,
  DRAFT_TTL_MS,
  unpolluteEstateName,
};
