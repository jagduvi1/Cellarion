/**
 * pendingWineOps — the pending-identity curation queue, ONE implementation for
 * the REST somm routes (routes/somm/pendingWines.js) and the MCP somm tools
 * (mcp/tools/somm/pendingWines.js), so the two surfaces cannot drift on projection,
 * anonymisation, taxonomy resolution or conflict semantics. Same shape as
 * services/ownerInquiryOps and services/wineProfileOps.
 *
 * What is in the queue: WineDefinitions minted at bottle-commit from an
 * incomplete identity — no producer, a sentinel producer, or a geography typed
 * into the producer box (models/WineDefinition.pendingIdentity). They are
 * invisible to everyone but their creator until a curator completes them.
 * Also in it: wines taken from a member's own data that no curator has
 * checked yet (models/WineDefinition.uncheckedIdentity). Those usually have a
 * complete identity and leave the queue on a fix that sends identityChecked.
 * A wine of either kind is left out of the list while nobody holds a bottle of
 * it and one can still be restored (findNotHeldPendingIds); every by-id
 * operation here still takes it.
 * And wines a member told Cellarion about, of which nobody need have a bottle
 * (services/wineTips): told by several, a wine is listed once.
 *
 * ANONYMISED, deliberately: the row carries the wine, its bottle count, how many
 * people told it and its IMAGES — never anybody's id, username or email. A curator
 * fixes a record; who owns the bottle is not part of that judgement, and the queue is
 * reachable over MCP, where the payload leaves the building.
 *
 * The FIX is a plain field write. Promotion is not done here and must not be:
 * the WineDefinition pre-validate hook flips pendingIdentity off as soon as
 * producer + name are both real, so every write path promotes identically.
 * (An unchecked wine is held back by its own flag; the fix clears that flag
 * on identityChecked and the same hook then promotes.)
 * What IS done here is the follow-through a promotion needs — search index,
 * embeddings, maturity queue, IndexNow — because a row that was excluded from
 * all four while pending has to be let back in exactly once.
 */
const mongoose = require('mongoose');
const WineDefinition = require('../models/WineDefinition');
const BottleImage = require('../models/BottleImage');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const DeletedBottle = require('../models/DeletedBottle');
const Country = require('../models/Country');
// pendingWineKey comes from utils/normalize (beside generateWineKey), NOT from
// services/findOrCreateWine: one definition of the key shape, and no dependency
// from the curation queue onto the resolver's module tree to build a string.
const { generateWineKey, pendingWineKey, uncheckedWineKey, normalizeAppellation, normalizeString, resolveCountryName, isIdentitySentinel, isImplausibleIdentity } = require('../utils/normalize');
const { assignClassification } = require('./classificationOps');
const { IDENTITY_BLOCKING_CROSS_FIELD_CHECK_IDS, resolveCrossFieldCheck } = require('../utils/crossFieldChecks');
// Top-level: labelScanAccess requires nothing at load (its own model require is
// lazy), so it adds no module tree to the curation queue.
const { stampPromotedScanRetention } = require('./labelScanAccess');
const { isValidId } = require('../utils/validation');
const { labelPhotoAddress } = require('../utils/labelPhotoAddress');
const { logAudit } = require('./audit');
const { DRAFT_EXCLUDED } = require('./wineVisibility');
const { toldInQueue, settleTips } = require('./wineTips');
// Not curation work either: a row quarantined as not wine (the Other
// category) keeps pendingIdentity but never gets an identity completed,
// so without this filter it stays on the curators' list for good.
// Spread beside DRAFT_EXCLUDED at every site: the draft-gates
// guard reads the word next to each pendingIdentity filter.
const NOT_WINE_EXCLUDED = { nonWine: { $ne: true } };
// Same reasoning: appellationResolve requires only the Appellation model and
// utils/normalize, so the curation queue keeps its light module tree.
const { resolveCanonicalAppellation } = require('./appellationResolve');
const { resolveGrapeIdsStrict, GRAPES_MAX, GRAPE_NAME_MAX, WINE_TYPES } = require('./wineProfileOps');
const { WINE_COLOURS, stateColour, colourTypeConflict } = require('../utils/wineColour');

// Fields a curator may set. `producer` and `name` are the two that promote the
// row; the rest ride along so one pass can fix everything the misread label
// got wrong. Deliberately NOT here: type-only/profile fields (set_wine_profile
// owns those), nonWine (a quarantine proposal), and anything about the bottle.
//
// `identityChecked` is the curator's check of a wine taken from a member's own
// data (models/WineDefinition.uncheckedIdentity): "the identity is right as it
// stands after this write". It is what lets such a row leave the queue; sent
// alone it confirms the record unchanged.
const FIXABLE_FIELDS = ['producer', 'name', 'appellation', 'classification', 'regionName', 'countryName', 'grapeNames', 'type', 'colour', 'identityUnavailable', 'identityChecked'];
/**
 * Not a field — an explicit, audited OVERRIDE of the cross-field refusal below.
 *
 * Why it has to exist: the gate refuses a producer that matches a
 * Region or Appellation document, and users can MINT those. A junk Region
 * called "Ferreirinha" or an appellation promoted from a misread label makes
 * that real producer's name permanently unwritable — and the only escape the
 * curator had left was `identityUnavailable`, i.e. RECORDING A FALSEHOOD ("the
 * label prints no producer") about a wine whose label prints it plainly. A hard
 * refusal with no override is how a data-quality rule starts manufacturing bad
 * data.
 *
 * Deliberately separate from FIXABLE_FIELDS: it writes nothing, it is never
 * echoed back as a value, and it must not count towards "did the curator send
 * anything to change?".
 */
const CROSS_FIELD_OVERRIDE_FIELD = 'crossFieldOverride';
const FIELD_MAX = 200;
// Up to three bottle photos per wine — enough for a curator to cross-read a
// label, small enough to keep an MCP image response inside its size cap.
const MAX_BOTTLE_IMAGES = 3;

/** Provenance values worth filtering a burst by (the createdVia enum minus null and
 * 'bridge', whose wines come from another server's registry, not a member's add). */
const CREATED_VIA_FILTERS = ['ui', 'import', 'mcp', 'ai', 'api'];

/**
 * The order the wines waiting for a check are worked in, as one aggregation
 * page:
 *   1. the wines nobody has deferred (deferPendingCheck) before the deferred
 *      ones, so a pass from the top reaches wines nobody has tried yet;
 *   2. within each, the wines with a bottle still in a cellar first: their
 *      owners open those bottles and wait for a profile and a drink window,
 *      while a wine whose bottles were all drunk (a history import) needs
 *      neither soon. Between the two, the wines that members told Cellarion
 *      about and have no bottle of, the ones most people told first;
 *   3. then oldest first (owners wait in the order they imported), the
 *      deferred ones least recently deferred first.
 * `toldBy` is what toldInQueue answers (services/wineTips).
 */
function waitingOrderPipeline(filter, offset, limit, toldBy) {
  const told = [...toldBy.keys()].map((id) => new mongoose.Types.ObjectId(id));
  return [
    { $match: filter },
    {
      $lookup: {
        from: Bottle.collection.name, localField: '_id', foreignField: 'wineDefinition',
        pipeline: [{ $match: { status: 'active' } }, { $limit: 1 }, { $project: { _id: 1 } }],
        as: 'cellarProbe',
      },
    },
    {
      $addFields: {
        deferredRank: { $cond: [{ $ifNull: ['$checkDeferral.at', false] }, 1, 0] },
        // How many people told it; more than any number for one with a bottle in a cellar.
        wanted: {
          $cond: [
            { $gt: [{ $size: '$cellarProbe' }, 0] },
            Infinity,
            { $let: {
              vars: { at: { $indexOfArray: [told, '$_id'] } },
              in: { $cond: [{ $eq: ['$$at', -1] }, 0, { $arrayElemAt: [[...toldBy.values()], '$$at'] }] },
            } },
          ],
        },
      },
    },
    { $sort: { deferredRank: 1, wanted: -1, 'checkDeferral.at': 1, createdAt: 1, _id: 1 } },
    { $skip: offset },
    { $limit: limit },
    { $project: { cellarProbe: 0, deferredRank: 0, wanted: 0 } },
  ];
}

/**
 * Ids of the pending wines (no draft, no non-wine) nobody holds but whose
 * bottles can still come back: no bottle of any status outside a soft-deleted
 * cellar, and one in such a cellar or in "Recently deleted". Called by
 * listableNow, which leaves them out; computed on every read, so a restore
 * lists the wine again by itself.
 */
async function findNotHeldPendingIds() {
  const deletedCellars = await Cellar.distinct('_id', { deletedAt: { $type: 'date' } });
  const [inDeletedCellar, recentlyDeleted] = await Promise.all([
    deletedCellars.length ? Bottle.distinct('wineDefinition', { cellar: { $in: deletedCellars } }) : [],
    DeletedBottle.distinct('wineDefinition'),
  ]);
  const restorable = [...inDeletedCellar, ...recentlyDeleted].filter(Boolean);
  if (!restorable.length) return [];

  const pending = await WineDefinition.distinct('_id', {
    _id: { $in: restorable }, pendingIdentity: true, ...DRAFT_EXCLUDED, ...NOT_WINE_EXCLUDED,
  });
  if (!pending.length) return [];

  // $nin, not a look-up of the live cellars: a bottle whose cellar document is
  // missing counts as held; only a cellar known to be deleted lets a wine go.
  const held = await Bottle.distinct('wineDefinition', { wineDefinition: { $in: pending }, cellar: { $nin: deletedCellars } });
  const heldIds = new Set(held.map(String));
  return pending.filter((id) => !heldIds.has(String(id)));
}

/**
 * Every wine the queue may list now, as a filter, with who told which
 * (services/wineTips toldInQueue) and how many wines are left out because
 * nobody holds them.
 */
async function listableNow() {
  const { toldBy, notHeld, twins } = await toldInQueue(await findNotHeldPendingIds());
  const leftOut = [...notHeld, ...twins];
  // A private draft is pending too (model invariant) but is NOT curation
  // work — it is hidden from curators until its creator publishes it.
  const filter = {
    pendingIdentity: true, ...DRAFT_EXCLUDED, ...NOT_WINE_EXCLUDED,
    ...(leftOut.length ? { _id: { $nin: leftOut } } : {}),
  };
  return { filter, toldBy, notHeldTotal: notHeld.length };
}

/** Of those, the ones that wait for a curator's check. */
const waitingFilter = (listable) => ({ ...listable, uncheckedIdentity: true, identityUnavailable: { $ne: true } });

/**
 * How many wines wait for a curator's check: the same figure as
 * queryPendingWines' uncheckedTotal, without a page. Called by
 * GET /api/admin/settings/import-policy, whose figure is shown above the list.
 */
async function countWaitingForCheck() {
  return WineDefinition.countDocuments(waitingFilter((await listableNow()).filter));
}

/**
 * One queue page, newest first.
 *
 * The page and every total but notHeldTotal cover only the listable wines
 * (listableNow): the ones nobody holds are left out whatever the filters, and
 * notHeldTotal says how many they are over the whole pending queue.
 *
 * @param {object} [opts]
 * @param {number} [opts.limit=20]
 * @param {number} [opts.offset=0]
 * @param {boolean} [opts.includeUnavailable=false] show the rows a curator has
 *   dispositioned "no producer on the label"
 *   (models/WineDefinition.identityUnavailable). Excluded by default because
 *   this queue is a list of WORK and those rows have none left; they are still
 *   pending, still hidden from the registry, and one filter click away — the
 *   disposition is reversible and must stay visible to be reversed.
 * @param {string} [opts.createdVia] one of CREATED_VIA_FILTERS — the filter
 *   that makes a big import burst workable: 500 rows from one CSV are one
 *   `createdVia:'import'` sweep, and a curator can leave them for a batch
 *   session while still clearing the trickle of 'ui' scans. (Grouping by
 *   import session was the alternative; an ImportSession drops its rows the
 *   moment an import finishes, so there would be nothing left to group by.)
 * @param {'needs_check'|'needs_identity'} [opts.kind] one half of the queue:
 *   the wines taken from a member's own data that wait for a curator's check
 *   (models/WineDefinition.uncheckedIdentity), in the order of
 *   waitingOrderPipeline; or the rows with an incomplete identity only.
 *   Omitted: both, newest first.
 * @param {boolean} [opts.deferred] true = only the waiting wines a curator
 *   has deferred, false = only the ones nobody has; omitted = both. What the
 *   curator who asks the owners works from: the wines the checking pass could
 *   not settle, each with its reason.
 * @returns {{ rows, total, pendingTotal, unavailableTotal, uncheckedTotal, deferredTotal, notHeldTotal }}
 */
async function queryPendingWines({ limit = 20, offset = 0, createdVia = null, includeUnavailable = false, kind = null, deferred = null } = {}) {
  const { filter: LISTABLE, toldBy, notHeldTotal } = await listableNow();
  const filter = { ...LISTABLE };
  if (!includeUnavailable) filter.identityUnavailable = { $ne: true };
  const needsCheck = kind === 'needs_check';
  if (needsCheck) filter.uncheckedIdentity = true;
  else if (kind === 'needs_identity') filter.uncheckedIdentity = { $ne: true };
  if (deferred === true || deferred === false) filter['checkDeferral.at'] = { $exists: deferred };
  // Literal from the static array, never raw input (CodeQL query-injection
  // rule, the aiBudgetRequests pattern).
  const viaIdx = CREATED_VIA_FILTERS.indexOf(String(createdVia || ''));
  if (viaIdx !== -1) filter.createdVia = CREATED_VIA_FILTERS[viaIdx];

  const WAITING = waitingFilter(LISTABLE);
  const POPULATE = [
    { path: 'country', select: 'name' },
    { path: 'region', select: 'name' },
    { path: 'grapes', select: 'name' },
  ];
  const [wines, total, pendingTotal, unavailableTotal, uncheckedTotal, deferredTotal] = await Promise.all([
    needsCheck
      ? WineDefinition.aggregate(waitingOrderPipeline(filter, offset, limit, toldBy)).then((docs) => WineDefinition.populate(docs, POPULATE))
      : WineDefinition.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(offset)
        .limit(limit)
        .populate(POPULATE)
        .lean(),
    WineDefinition.countDocuments(filter),
    // The WORK figure: rows still awaiting an identity, excluding the ones a
    // curator has already dispositioned. Counted separately below so the UI can
    // still say how many of those there are.
    WineDefinition.countDocuments({ ...LISTABLE, identityUnavailable: { $ne: true } }),
    WineDefinition.countDocuments({ ...LISTABLE, identityUnavailable: true }),
    WineDefinition.countDocuments(WAITING),
    WineDefinition.countDocuments({ ...WAITING, 'checkDeferral.at': { $exists: true } }),
  ]);

  const ids = wines.map((w) => w._id);
  // Bottles first: they give the count AND the id set the photos hang off.
  // Photos are matched BOTH ways — some upload paths stamp wineDefinition on
  // the image, the plain AddBottle flow only links it to the bottle — because
  // a curator missing the one photo that shows the label defeats the queue.
  const bottles = ids.length
    ? await Bottle.find({ wineDefinition: { $in: ids } }).select('_id wineDefinition status').lean()
    : [];
  const wineByBottle = new Map(bottles.map((b) => [String(b._id), String(b.wineDefinition)]));
  const countBy = new Map();
  const inCellarBy = new Map();
  for (const b of bottles) {
    const key = String(b.wineDefinition);
    countBy.set(key, (countBy.get(key) || 0) + 1);
    if (b.status === 'active') inCellarBy.set(key, (inCellarBy.get(key) || 0) + 1);
  }

  const bottleImages = ids.length
    ? await BottleImage.find({
      kind: { $ne: 'label-scan' },
      $or: [
        { wineDefinition: { $in: ids } },
        ...(bottles.length ? [{ bottle: { $in: bottles.map((b) => b._id) } }] : []),
      ],
    })
      .select('wineDefinition bottle createdAt originalUrl processedUrl')
      .sort({ createdAt: -1 })
      .limit(ids.length * MAX_BOTTLE_IMAGES * 4)
      .lean()
    : [];

  const imagesBy = new Map();
  for (const img of bottleImages) {
    const key = img.wineDefinition
      ? String(img.wineDefinition)
      : wineByBottle.get(String(img.bottle));
    if (!key) continue;
    const list = imagesBy.get(key) || [];
    if (list.length < MAX_BOTTLE_IMAGES) list.push(img);
    imagesBy.set(key, list);
  }

  // Scan images are fetched separately: the wine points AT them, so there is no
  // wineDefinition/bottle link to find them by. Both faces in one query — a
  // wine added through the back-label rescue carries a front frame and a back
  // frame, and the curator needs to see the one that actually names the
  // producer.
  const scanIds = wines.flatMap((w) => [w.scanImage, w.scanImageBack]).filter(Boolean);
  const scans = scanIds.length
    ? await BottleImage.find({ _id: { $in: scanIds } }).select('originalUrl processedUrl').lean()
    : [];
  // id → address, for the WEB queue's thumbnails. The bytes are served without a
  // sign-in, a label scan's to the address made here (utils/labelPhotoAddress), so
  // an <img> can render them directly — this map exists because an id alone cannot. The MCP
  // projection drops it: a model gets pixels from get_pending_wine_images, and
  // a URL it cannot fetch would be noise in the payload.
  const imageUrls = {};
  for (const img of [...scans, ...bottleImages]) {
    const url = img.originalUrl || img.processedUrl;
    if (url) imageUrls[String(img._id)] = labelPhotoAddress(url);
  }

  const rows = wines.map((w) => {
    const bottleImageIds = (imagesBy.get(String(w._id)) || []).map((i) => String(i._id));
    const scanImageId = w.scanImage ? String(w.scanImage) : null;
    const scanImageBackId = w.scanImageBack ? String(w.scanImageBack) : null;
    // Scoped to THIS row's ids — a shared map repeated on 25 rows is 25 copies
    // of the same payload.
    const urls = {};
    for (const id of [scanImageId, scanImageBackId, ...bottleImageIds]) {
      if (id && imageUrls[id]) urls[id] = imageUrls[id];
    }
    return {
      _id: w._id,
      name: w.name,
      // '' is how a missing producer is stored — surfaced as null so no client
      // renders an empty quoted string as if it were a value.
      producer: w.producer || null,
      appellation: w.appellation || null,
      regionName: w.region?.name || null,
      countryName: w.country?.name || null,
      grapeNames: (w.grapes || []).map((g) => g.name).filter(Boolean),
      type: w.type || null,
      // What tells two entries of one name apart: a Riserva, a rosé.
      classification: w.classification || null,
      colour: w.colour || null,
      identityUnavailable: w.identityUnavailable === true,
      // true = taken from a member's own data and waiting for a check: the
      // identity is usually complete, and the row leaves the queue only on a
      // fix that sends identityChecked.
      unchecked: w.uncheckedIdentity === true,
      // A curator's earlier "could not settle it" (deferPendingCheck): when,
      // how often and why, so the next curator starts from it.
      checkDeferral: w.checkDeferral && w.checkDeferral.at
        ? { at: w.checkDeferral.at, count: w.checkDeferral.count || 1, reason: w.checkDeferral.reason || null }
        : null,
      createdAt: w.createdAt,
      createdVia: w.createdVia || null,
      bottleCount: countBy.get(String(w._id)) || 0,
      // Bottles still in a cellar (not drunk, not on order): the ones whose
      // owners wait for this wine's profile and drink window.
      bottlesInCellar: inCellarBy.get(String(w._id)) || 0,
      // How many people told Cellarion about the wine (services/wineTips), also
      // when some of them did so on a row this one speaks for.
      toldBy: toldBy.get(String(w._id)) || 0,
      // The point of the whole feature: the label the curator has to read.
      scanImageId,
      // The optional BACK label, when the front scan came back incomplete and
      // the owner took the rescue photo. Usually the one that names the
      // importer, the full appellation and the blend.
      scanImageBackId,
      // What the two labels disagreed about, front value kept. Empty for every
      // row that has only one frame.
      scanFieldConflicts: (w.scanFieldConflicts || []).map((c) => ({
        field: c.field, front: c.front, back: c.back,
      })),
      bottleImageIds,
      imageUrls: urls,
      // NO creator field, by design — see the module header.
    };
  });

  return { rows, total, pendingTotal, unavailableTotal, uncheckedTotal, deferredTotal, notHeldTotal };
}

/**
 * Validate a curator's patch. Returns { ok, clean } or { ok:false, error }.
 * Shape-only — taxonomy names are resolved in applyPendingFix, which needs the
 * wine document.
 */
function validatePendingFix(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, error: 'A patch object is required' };
  }
  const clean = {};
  for (const field of FIXABLE_FIELDS) {
    if (patch[field] === undefined) continue;
    if (field === 'grapeNames') {
      const g = patch.grapeNames;
      if (!Array.isArray(g) || g.length > GRAPES_MAX) {
        return { ok: false, error: `grapeNames must be an array of at most ${GRAPES_MAX} variety names` };
      }
      if (g.some((n) => typeof n !== 'string' || !n.trim() || n.length > GRAPE_NAME_MAX)) {
        return { ok: false, error: `each grape name must be a non-empty string of at most ${GRAPE_NAME_MAX} characters` };
      }
      clean.grapeNames = g.map((n) => n.trim());
      continue;
    }
    if (field === 'type') {
      if (!WINE_TYPES.includes(patch.type)) {
        return { ok: false, error: `type must be one of: ${WINE_TYPES.join(', ')}` };
      }
      clean.type = patch.type;
      continue;
    }
    if (field === 'colour') {
      // The colour of a sparkling/dessert/fortified wine; null or '' clears it.
      // Whether the type can carry one is the model hook's call — it drops the
      // value on a red/white/rosé wine, whose type already is the colour.
      const c = patch.colour;
      if (c !== null && c !== '' && !WINE_COLOURS.includes(c)) {
        return { ok: false, error: `colour must be one of: ${WINE_COLOURS.join(', ')} (or null to clear)` };
      }
      clean.colour = c || null;
      continue;
    }
    if (field === 'identityUnavailable') {
      // A disposition, not a value — strictly boolean so `false` (the UNDO)
      // survives the loop instead of being read as "unset".
      if (typeof patch.identityUnavailable !== 'boolean') {
        return { ok: false, error: 'identityUnavailable must be true or false' };
      }
      clean.identityUnavailable = patch.identityUnavailable;
      continue;
    }
    if (field === 'identityChecked') {
      // Only `true`: a check is given, never taken back. A checked wine that
      // turns out wrong is corrected like any registry wine.
      if (patch.identityChecked !== true) {
        return { ok: false, error: 'identityChecked must be true (leave it out to keep the wine waiting)' };
      }
      clean.identityChecked = true;
      continue;
    }
    if (typeof patch[field] !== 'string') {
      return { ok: false, error: `${field} must be a string` };
    }
    const v = patch[field].trim().replace(/\s+/g, ' ');
    if (v.length > FIELD_MAX) {
      return { ok: false, error: `${field} must be at most ${FIELD_MAX} characters` };
    }
    // An empty string clears an optional field; producer and name cannot be
    // cleared — clearing them is what the row already is.
    if (!v && (field === 'producer' || field === 'name')) {
      return { ok: false, error: `${field} cannot be emptied — this queue exists to FILL it` };
    }
    clean[field] = v;
  }
  if (Object.keys(clean).length === 0) {
    return { ok: false, error: `Nothing to change — send at least one of: ${FIXABLE_FIELDS.join(', ')}` };
  }
  // Checked AFTER the "nothing to change" test on purpose: an override on its
  // own changes nothing and is not a request.
  if (patch[CROSS_FIELD_OVERRIDE_FIELD] !== undefined) {
    if (typeof patch[CROSS_FIELD_OVERRIDE_FIELD] !== 'boolean') {
      return { ok: false, error: `${CROSS_FIELD_OVERRIDE_FIELD} must be true or false` };
    }
    if (patch[CROSS_FIELD_OVERRIDE_FIELD] === true && !clean.producer) {
      return {
        ok: false,
        error: `${CROSS_FIELD_OVERRIDE_FIELD} only applies to a producer write — send the producer it should override`,
      };
    }
    clean[CROSS_FIELD_OVERRIDE_FIELD] = patch[CROSS_FIELD_OVERRIDE_FIELD];
  }
  return { ok: true, clean };
}

/**
 * Apply a validated patch to a pending wine and run the promotion
 * follow-through when the identity became complete.
 *
 * Taxonomy is resolved with the SAME semantics as approving a correction
 * proposal (routes/admin/wineProposals.js): appellation normalized AND resolved
 * against the curated registry, country RESOLVED never minted, region through
 * the gated findOrCreateRegion, grapes
 * match-only against the taxonomy, normalizedKey regenerated when any of
 * name/producer/appellation moved.
 *
 * A promotion also settles what members told of the wine (services/wineTips);
 * `req` is for the audit rows of that.
 *
 * @returns {{ ok:true, wine, promoted, diff }} | {{ ok:false, code, message }}
 */
async function applyPendingFix(wine, clean, userId, { req = null } = {}) {
  // The words the wine was told in, before they are corrected (services/wineTips).
  const { _id, canonicalKey, name, producer, appellation, classification, country, type, colour } = wine;
  const toldAs = [{ _id, canonicalKey, name, producer, appellation, classification, country, type, colour }];
  const before = {
    producer: wine.producer || null,
    name: wine.name,
    appellation: wine.appellation || null,
    classification: wine.classification || null,
    type: wine.type || null,
    identityUnavailable: wine.identityUnavailable === true,
  };

  if (clean.name) wine.name = clean.name;
  if (clean.producer) wine.producer = clean.producer;
  // The "no producer on the label" disposition. Deliberately NOT a promotion:
  // pendingIdentity stays true and every exclusion it carries stays in force —
  // the row simply leaves the WORK list (see the field comment on
  // models/WineDefinition.identityUnavailable). Reversible with `false`.
  if (clean.identityUnavailable !== undefined) {
    // "The label prints no producer" cannot be said of a row that has one: it
    // would take a wine waiting for a check out of the queue with nobody left
    // to publish it.
    if (clean.identityUnavailable === true && !isIdentitySentinel(wine.producer)) {
      return {
        ok: false,
        code: 'invalid_input',
        message: 'This wine has a producer, so it cannot be recorded as having none on the label. Correct the record instead, or leave it waiting.',
      };
    }
    wine.identityUnavailable = clean.identityUnavailable;
  }
  // The curator's check of a wine taken from a member's own data
  // (models/WineDefinition.uncheckedIdentity). Clearing the flag is what lets
  // the pre-validate hook promote the row on the save below; without it the
  // fields are written and the row keeps waiting.
  const wasUnchecked = wine.uncheckedIdentity === true;
  if (clean.identityChecked === true) wine.uncheckedIdentity = false;
  // A check says the identity is right, so it needs one: refused here with the
  // reason, where the hook would leave the row in the queue with none.
  if (clean.identityChecked === true &&
      (isIdentitySentinel(wine.producer) || isIdentitySentinel(wine.name) || isImplausibleIdentity(wine.producer, wine.name))) {
    return {
      ok: false,
      code: 'invalid_input',
      message:
        'This wine cannot be checked as it stands: it has no usable producer or name. Send the producer and the ' +
        'name together with the check, or leave the check out to keep the wine waiting.',
    };
  }

  // SHAPE gate, before any DB work. The same predicate the auto-promote hook
  // uses, so a fix the hook would silently decline to promote is refused here
  // with a reason instead — a curator whose write "succeeded" but left the row
  // in the queue with no explanation is how the "Increíble"/"Increíble" class
  // gets retried rather than corrected.
  if ((clean.producer || clean.name) && isImplausibleIdentity(wine.producer, wine.name)) {
    return {
      ok: false,
      code: 'invalid_input',
      message:
        `"${wine.producer}" is not a usable producer for "${wine.name}" — it carries no winery distinct from the ` +
        'wine name, so nothing in the record says who made it. Read the label photo and write the winery as printed; ' +
        'if the label genuinely prints no producer, mark the row identity-unavailable instead of guessing.',
    };
  }
  if (clean.appellation !== undefined) {
    wine.appellation = clean.appellation
      ? await resolveCanonicalAppellation(normalizeAppellation(clean.appellation))
      : null;
  }
  // '' clears; a regulatory mark stores as none. The write rule is strict for
  // a curator (services/classificationOps): a tier the taxonomy lacks is
  // refused with the known tiers.
  if (clean.classification !== undefined) {
    const cls = await assignClassification(wine, { classification: clean.classification, strict: true });
    if (!cls.ok) return { ok: false, code: 'invalid_input', message: cls.message };
  }
  // Refused, not accepted-and-dropped by the model hook.
  const colourErr = colourTypeConflict(clean.type || wine.type, clean.colour);
  if (colourErr) return { ok: false, code: 'invalid_input', message: colourErr };
  if (clean.type) wine.type = clean.type;
  if (clean.colour !== undefined) stateColour(wine, clean.colour);

  let countryDoc = null;
  if (clean.countryName !== undefined && clean.countryName) {
    // Alias → canonical name → EXISTING Country doc. Unresolvable is a client
    // fault, never a minted Country: taxonomy grows deliberately, not through
    // a queue click (wineProposals approve, verbatim).
    countryDoc = await Country.findOne({ normalizedName: normalizeString(resolveCountryName(clean.countryName)) });
    if (!countryDoc) {
      return {
        ok: false,
        code: 'invalid_input',
        message: `Unknown country "${clean.countryName}" — add it in Admin → Taxonomy first, then fix this wine`,
      };
    }
    wine.country = countryDoc._id;
  }
  // The region is resolved further down, after every check that can refuse
  // this fix: findOrCreateRegion may MINT a Region, and a refused fix must
  // not leave one behind.
  let grapeNames = null;
  if (clean.grapeNames !== undefined) {
    if (clean.grapeNames.length === 0) {
      wine.grapes = [];
      grapeNames = [];
    } else {
      const resolved = await resolveGrapeIdsStrict(clean.grapeNames);
      if (!resolved.ok) {
        return {
          ok: false,
          code: 'invalid_input',
          message: `Not in the grape taxonomy: ${resolved.unmatched.join(', ')}. Synonyms resolve ("Shiraz" finds Syrah) — a genuinely new variety needs an admin taxonomy add first.`,
        };
      }
      wine.grapes = resolved.ids;
      grapeNames = resolved.names;
    }
  }

  // CROSS-FIELD gate — the half of "is this a real identity?" that needs the
  // taxonomy collections and therefore cannot live in the model's pre-validate
  // hook. "Tokaji", "Chablis", "Syrah", "Roșu Demidulce" and "Domaine unknown"
  // are all strings a label scan puts in the producer box, and a curator
  // completing the row from a bad OCR guess would put them in the SHARED
  // registry with a 45% dedup weight. The rules are the existing ones
  // (utils/crossFieldChecks), restricted to the producer-is-not-a-producer
  // family — see IDENTITY_BLOCKING_CROSS_FIELD_CHECK_IDS for why the
  // formatting rules stay review-only.
  //
  // Run when the producer was written, or when this save would PROMOTE (the
  // hook's own predicate, predicted here exactly as the key regen below does) —
  // never on an appellation-only touch-up of a row staying in the queue.
  const willPromote = wine.uncheckedIdentity !== true &&
    !isIdentitySentinel(wine.producer) && !isIdentitySentinel(wine.name) &&
    !isImplausibleIdentity(wine.producer, wine.name);
  //
  // OVERRIDABLE, explicitly and audibly. The rules read the LIVE
  // taxonomy, and users can mint Regions and Appellations — so a junk Region
  // doc bearing a real producer's name makes that producer permanently
  // unwritable, and the only remaining escape (identityUnavailable) records
  // something FALSE about a label that plainly prints it. A curator who can see
  // the label may say so with crossFieldOverride; the override is refused
  // unless a producer is actually being written, it is never a default, and the
  // caller logs it — see the audit metadata in routes/somm/pendingWines.js and
  // mcp/tools/somm/pendingWines.fix_pending_wine.
  let crossFieldOverridden = null;
  if (clean.producer !== undefined || willPromote) {
    // Lazy require, same reason as findOrCreateRegion above: keep the curation
    // queue off the resolver/search module tree at load time.
    const { detectCrossFieldForValues } = require('./crossFieldScan');
    const hits = await detectCrossFieldForValues({
      name: wine.name,
      producer: wine.producer,
      appellation: wine.appellation,
    }, IDENTITY_BLOCKING_CROSS_FIELD_CHECK_IDS);
    if (hits && hits.length) {
      const hit = hits[0];
      const check = resolveCrossFieldCheck(hit.check);
      if (clean[CROSS_FIELD_OVERRIDE_FIELD] !== true) {
        return {
          ok: false,
          code: 'invalid_input',
          message:
            `Refused by cross-field rule ${hit.check}: "${hit.detail}" is not a producer — it belongs in a different ` +
            `field${check ? ` (the flagged field is "${check.field}")` : ''}. Read the label photo and write the ` +
            'winery as printed; a place, a grape, a style term or a placeholder in the producer box would spread ' +
            'through the shared registry, where the producer is 45% of the duplicate score. If the label genuinely ' +
            'prints no producer, mark the row identity-unavailable instead. If the label DOES print this name and ' +
            'the taxonomy is what is wrong (a user-minted region or appellation carrying a real producer\'s name), ' +
            `resend with ${CROSS_FIELD_OVERRIDE_FIELD}: true — that is recorded against your account.`,
        };
      }
      // Returned to the caller so the override lands in the audit log with the
      // rule it overrode, not as a bare boolean nobody can interpret later.
      crossFieldOverridden = hits.map((h) => ({ check: h.check, detail: String(h.detail) }));
    }
  }

  // Region last among the refusable steps (the proposal approve does the same):
  // findOrCreateRegion may mint, and nothing above may refuse after a mint.
  // wine.region is not an input to the cross-field gate.
  if (clean.regionName !== undefined) {
    if (!clean.regionName) {
      wine.region = null;
    } else {
      // Lazy require: findOrCreateWine top-requires services/search → the
      // ESM-only meilisearch package jest cannot parse.
      const { findOrCreateRegion } = require('./findOrCreateWine');
      const regionDoc = await findOrCreateRegion(clean.regionName, countryDoc?._id || wine.country, userId);
      wine.region = regionDoc?._id || null;
    }
  }

  // Same rule as the admin PUT and the proposal approve: the dedup key follows
  // name/producer/appellation. Regenerating it here is also what moves a
  // promoted row OUT of the pending key namespace (pending~<creator>:…) and
  // into the ordinary one, where the unique index re-checks it.
  //
  // …but ONLY when the row is actually leaving. `wine.pendingIdentity` is still
  // true at this point (the pre-validate hook flips it during save below), so
  // this must PREDICT the hook with the hook's own predicate rather than read
  // the flag. Using generateWineKey unconditionally would drop the creator id
  // out of a STILL-PENDING row's key, breaking the documented namespace
  // invariant: two curator-renamed pending rows by different users could then
  // land on the same ordinary key and E11000 into a "merge them instead" 409
  // that is simply false. willPromote is computed once above (it also decides
  // whether the cross-field gate runs) and carries the hook's implausibility
  // term — a row the hook refuses to promote must keep its per-creator
  // pending key.
  //
  // A row that stays UNCHECKED keeps its own per-creator namespace, and the
  // pending one when it has no producer: the rule the mint applies
  // (services/findOrCreateWine). The check itself moves the key as well, with
  // no field written, because it is what takes the row out of that namespace.
  const checkedNow = wasUnchecked && wine.uncheckedIdentity !== true;
  if (clean.name || clean.producer || clean.appellation !== undefined || checkedNow) {
    if (willPromote) {
      wine.normalizedKey = generateWineKey(wine.name, wine.producer, wine.appellation);
    } else if (wine.uncheckedIdentity === true && !isIdentitySentinel(wine.producer)) {
      wine.normalizedKey = uncheckedWineKey(wine.name, wine.producer, wine.createdBy, wine.appellation);
    } else {
      wine.normalizedKey = pendingWineKey(wine.name, wine.createdBy, wine.appellation);
    }
  }

  // The pre-validate hook promotes; read the outcome rather than deciding it.
  try {
    await wine.save();
  } catch (err) {
    if (err.code === 11000) {
      // Which wine it collided with, so the caller can name it and offer the
      // merge (mergePendingInto). Best-effort: the refusal stands without it.
      let duplicate = null;
      try {
        const twin = await WineDefinition.findOne({ normalizedKey: wine.normalizedKey, _id: { $ne: wine._id } })
          .select('name producer appellation pendingIdentity draft nonWine').lean();
        if (twin && twin.draft !== true) {
          duplicate = {
            wineId: String(twin._id), name: twin.name, producer: twin.producer || null,
            appellation: twin.appellation || null,
            published: twin.pendingIdentity !== true && twin.nonWine !== true,
            // A record kept outside the wine registry (a spirit, a cider): it
            // can be neither completed nor merged into.
            nonWine: twin.nonWine === true,
          };
        }
      } catch { /* the conflict is the answer either way */ }
      return {
        ok: false,
        code: 'conflict',
        message: 'This fix would make the wine identical to an existing registry wine — merge them instead (the registry already holds that identity).',
        ...(duplicate ? { duplicate } : {}),
      };
    }
    if (err?.name === 'VersionError') {
      return { ok: false, code: 'conflict', message: 'The wine changed mid-write — retry.' };
    }
    throw err;
  }

  // The bottles' owners see this wine's new identity in their statistics and
  // bottle lists: move their data version so no read cache keeps the old one
  // (services/dataVersion). Lazy so the tests that mock Bottle without
  // `distinct` are unaffected — the helper never throws.
  require('./dataVersion').bumpWineOwners([wine._id]);

  const promoted = wine.pendingIdentity !== true;
  if (promoted) {
    await runPromotionFollowThrough(wine);
    settleTips(wine._id, { toldAs, req }); // not waited for, and it never throws
  }

  const after = {
    producer: wine.producer || null,
    name: wine.name,
    appellation: wine.appellation || null,
    classification: wine.classification || null,
    type: wine.type || null,
    identityUnavailable: wine.identityUnavailable === true,
  };
  const diff = {};
  for (const k of Object.keys(after)) {
    if (before[k] !== after[k]) diff[k] = { from: before[k], to: after[k] };
  }
  if (checkedNow) diff.identityChecked = { from: false, to: true };
  if (clean.countryName !== undefined) diff.country = { to: clean.countryName || null };
  if (clean.regionName !== undefined) diff.region = { to: clean.regionName || null };
  if (grapeNames !== null) diff.grapes = { to: grapeNames };

  return { ok: true, wine, promoted, diff, grapeNames, crossFieldOverridden };
}

/**
 * Everything a wine was excluded from while pending, let back in — exactly
 * once, right here, so no caller has to remember the list.
 *
 * All best-effort: the fix itself is committed, and none of these may fail it.
 */
async function runPromotionFollowThrough(wine) {
  // The label scan's clock starts HERE. While the row was pending the scan was
  // curation evidence with a live purpose; promotion ends that purpose, but not
  // instantly — a wrong completion has to be correctable against the label
  // (services/labelScanAccess). So the scan stays readable for
  // PROMOTED_SCAN_GRACE_DAYS and is then deleted, file and doc, by the daily
  // sweep. GDPR: this bounds retention — without a deadline a promoted wine's
  // scan would be kept indefinitely, reachable by nobody.
  //
  // The stamp itself lives on the TRANSITION — a post('save') hook on
  // WineDefinition — so a save that promotes stamps even if its caller forgot
  // this follow-through. Kept here as well, deliberately: the update matches
  // `retainUntil: null` and so cannot extend a live deadline, and this call is
  // what the curation path's own test asserts.
  await stampPromotedScanRetention(wine);
  const searchService = require('./search');
  // indexWine owns index membership in BOTH directions — this is the call that
  // ADDS the promoted row (it removed it while pending).
  searchService.indexWine(wine._id).catch?.(() => {});
  // Never embedded while pending — embed now, for the vintages that exist.
  require('./embeddingJob').reembedActiveVintages(wine._id).catch(() => {});
  // Never enriched while pending either (services/enrichmentJob) — the wine now
  // HAS a producer, so a tasting profile can finally be about something. No
  // budgetUserId: this is curation work, not a user action, so it is not
  // debited to whoever happened to add the bottle.
  //
  // Deliberately NOT passed trigger:'add': the enrichmentOnAdd
  // policy exists to stop paying for profiles on records nobody has looked
  // at, and this is the opposite — a curator has just supplied the identity
  // by hand. Same family as reenrichAfterRecordEdit: chosen, not incidental.
  //
  // …except under 'off', which means wine data is somm-owned and the AI
  // writes NOTHING automatically — reenrichAfterRecordEdit honours it too.
  // The draft-publish paths (services/wineDraftOps) run this same function,
  // so this one check covers them too.
  if (require('../config/aiConfig').get().enrichmentOnAdd !== 'off') {
    require('./enrichmentJob').enrichWineById(wine._id).catch?.(() => {});
  }
  // The maturity queue refused to seed this wine while pending; seed it from
  // the bottles that are already in cellars, so the drink windows the owners
  // are waiting for finally get curated.
  try {
    const { ensurePendingVintageProfile } = require('../utils/vintageProfile');
    // Bottles on order are left out: they are queued when they arrive
    // (bottleOps.markArrived) — an en primeur vintage may not be released yet.
    const vintages = await Bottle.distinct('vintage', { wineDefinition: wine._id, status: 'active' });
    for (const v of vintages) await ensurePendingVintageProfile(wine._id, v);
  } catch (err) {
    console.warn('Maturity re-seed after pending promotion failed (non-fatal):', err.message);
  }
  // The wine now has a public page worth announcing (it is a 404 while pending).
  // A drink in Other has none (the same rule as services/wineCommit): a draft
  // its creator filed there publishes through here too.
  if (wine.nonWine === true) return;
  try {
    require('./indexNow').submitUrls(`/wines/${wine.slug || wine._id}`);
  } catch { /* non-fatal */ }
}

/**
 * Load a pending wine for editing. A wine that exists but is NOT pending is a
 * 409, not a 404: the id is real and the curator should know their fix landed
 * (or someone else's did) rather than hunt a "missing" row. A non-existent id
 * is a 404.
 */
async function loadPendingWine(wineId) {
  if (!mongoose.isValidObjectId(String(wineId))) {
    return { ok: false, code: 'invalid_input', message: 'Invalid wine id' };
  }
  const wine = await WineDefinition.findById(wineId);
  // A private draft answers the same not_found a missing id gets — its
  // existence is its creator's business until they publish it (full document
  // loaded, so `draft` is present).
  if (!wine || wine.draft === true) return { ok: false, code: 'not_found', message: 'No wine with that id' };
  if (wine.pendingIdentity !== true) {
    return {
      ok: false,
      code: 'conflict',
      message: 'That wine is not in the pending-identity queue — it has already been completed. Use the normal correction path.',
    };
  }
  return { ok: true, wine };
}

/**
 * A wine in the pending queue IS a wine the registry already holds: move
 * everything that points at it (bottles, their photos, wishlist items,
 * reviews and the rest — services/wineMergeOps) onto that published wine and
 * remove the queue row. This is how the second member's row of a wine ends,
 * once a curator has checked the first: checking it too is refused as a
 * duplicate (applyPendingFix answers `duplicate`).
 *
 * The target must be a published wine: not pending, not a draft, not a
 * non-wine record. The bottles' owners keep everything that is theirs; only
 * the wine their bottles point at changes.
 *
 * Called by POST /api/somm/pending-wines/:id/merge and the MCP tool
 * merge_pending_wine. The merge writes its own audit row (admin.wine.merge).
 *
 * @param {object} wine  the queue row, from loadPendingWine
 * @param {string} targetWineId
 * @param {{ req?: object }} [opts] req for audit attribution
 * @returns {{ ok:true, target, bottlesMoved }} | {{ ok:false, code, message }}
 */
async function mergePendingInto(wine, targetWineId, { req = null } = {}) {
  // The id arrives from a request body: only a 24-hex STRING reaches the
  // query, never the value as it was sent (an object would be an operator).
  const targetId = typeof targetWineId === 'string' ? targetWineId : '';
  if (!isValidId(targetId)) {
    return { ok: false, code: 'invalid_input', message: 'Invalid target wine id' };
  }
  if (targetId === String(wine._id)) {
    return { ok: false, code: 'invalid_input', message: 'A wine cannot be merged into itself' };
  }
  // A drink that is not wine is no row of this queue and is never merged
  // onto a wine, whoever has its id.
  if (wine.nonWine === true) {
    return { ok: false, code: 'conflict', message: 'This record is not a wine; it stays outside the wine registry and cannot be merged into a wine.' };
  }
  const target = await WineDefinition.findOne({ _id: { $eq: targetId } }).select('name producer pendingIdentity draft nonWine').lean();
  if (!target || target.draft === true) {
    return { ok: false, code: 'not_found', message: 'No registry wine with that id' };
  }
  if (target.pendingIdentity === true || target.nonWine === true) {
    return {
      ok: false,
      code: 'conflict',
      message: 'The target is not a published wine. Check or complete that wine first, then merge this one into it.',
    };
  }

  // The vintages still in a cellar get a maturity row on the target, as a
  // promotion gives them (runPromotionFollowThrough): read before the merge
  // re-points the bottles.
  const vintages = await Bottle.distinct('vintage', { wineDefinition: wine._id, status: 'active' });
  // The label scan moves to the target with the other photos. Give it the
  // deadline a promotion gives it, or it would sit on a published wine with
  // none: unreadable and never swept (services/labelScanAccess).
  await stampPromotedScanRetention(wine);

  // Lazy: the merge service loads every model that references a wine.
  const { performWineMerge } = require('./wineMergeOps');
  const merged = await performWineMerge(String(wine._id), String(target._id), req);
  if (merged.error) {
    return { ok: false, code: merged.error.status === 404 ? 'not_found' : 'invalid_input', message: merged.error.message };
  }
  try {
    const { ensurePendingVintageProfile } = require('../utils/vintageProfile');
    for (const v of vintages) if (v) await ensurePendingVintageProfile(target._id, v);
  } catch (err) {
    console.warn('[pendingWineOps] maturity seed after merge failed (non-fatal):', err.message);
  }
  return { ok: true, target: merged.target, bottlesMoved: merged.bottlesMoved };
}

const DEFER_REASON_MAX = 300;

/**
 * A curator looked at a wine waiting for a check and could not settle it this
 * time: record when and why, and count it. The wine, its bottles and its
 * owners are untouched; the needs_check queue (queryPendingWines) lists it
 * after the wines nobody has deferred, so the next pass from the top reaches
 * those. It comes round again once they are done.
 *
 * Only a wine waiting for a check, with or without a producer (the needs_check
 * half of the queue): a wine from an unreadable label is worked from its label
 * or its owners, and leaves the work list through identityUnavailable. Atomic,
 * and refused if the wine was checked or merged in the meantime. Writes the
 * audit row (wine.check_deferred).
 *
 * Called by the MCP tool defer_pending_wine.
 *
 * @param {object} wine  the queue row, from loadPendingWine
 * @param {string} reason  why it could not be settled, 1–300 characters
 * @param {{ req?: object, via?: string }} [opts] req for audit attribution
 * @returns {{ ok:true, count, at }} | {{ ok:false, code, message }}
 */
async function deferPendingCheck(wine, reason, { req = null, via = null } = {}) {
  const text = typeof reason === 'string' ? reason.trim().replace(/\s+/g, ' ') : '';
  if (!text) return { ok: false, code: 'invalid_input', message: 'Say why the wine cannot be settled yet — the next curator starts from it' };
  if (text.length > DEFER_REASON_MAX) {
    return { ok: false, code: 'invalid_input', message: `The reason must be at most ${DEFER_REASON_MAX} characters` };
  }
  if (wine.uncheckedIdentity !== true) {
    return {
      ok: false,
      code: 'conflict',
      message: 'Only a wine waiting for a check can be deferred. A wine from an unreadable label stays until its label is read; ask its owners (ask_bottle_owner).',
    };
  }
  const at = new Date();
  const updated = await WineDefinition.findOneAndUpdate(
    // A private draft is never a waiting wine: excluded like at every queue read.
    { _id: wine._id, pendingIdentity: true, uncheckedIdentity: true, ...DRAFT_EXCLUDED },
    { $set: { 'checkDeferral.at': at, 'checkDeferral.reason': text }, $inc: { 'checkDeferral.count': 1 } },
    { returnDocument: 'after', projection: { checkDeferral: 1 } }
  ).lean();
  if (!updated) {
    return { ok: false, code: 'conflict', message: 'That wine is no longer waiting for a check — someone checked or merged it meanwhile.' };
  }
  const count = updated.checkDeferral?.count || 1;
  logAudit(req, 'wine.check_deferred', { type: 'wine', id: wine._id }, { ...(via ? { via } : {}), count, reason: text });
  return { ok: true, count, at };
}

module.exports = {
  queryPendingWines,
  findNotHeldPendingIds,
  countWaitingForCheck,
  deferPendingCheck,
  DEFER_REASON_MAX,
  mergePendingInto,
  validatePendingFix,
  applyPendingFix,
  loadPendingWine,
  runPromotionFollowThrough,
  FIXABLE_FIELDS,
  CREATED_VIA_FILTERS,
  FIELD_MAX,
  MAX_BOTTLE_IMAGES,
};
