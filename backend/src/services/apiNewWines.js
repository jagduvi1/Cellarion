/**
 * What a program may do with a wine when it adds one through the API: a bottle
 * (POST /api/bottles and POST /api/bottles/bulk-add, services/apiBottleAdd), a
 * wish (POST /api/wishlist with an add-on's key, services/apiWishlistAdd) or a
 * wine Cellarion does not know (POST /api/wines/tell, services/apiWineTell).
 * The fields it may send, the daily allowance of new registry wines per member,
 * whether those wines wait for a curator, and how a wine is told back. The MCP
 * tools never come here: they have their own budgets (mcp/mutationBudget.js)
 * and stamp their wines 'mcp'.
 *
 * A wine the API creates is stamped createdVia 'api' and, while the server
 * reviews contributions, born unchecked (models/WineDefinition
 * uncheckedIdentity): its creator's bottle shows it at once, nobody else sees
 * it, and it stays out of search until a curator checks it. That hold is what
 * protects the shared registry; the allowance is only a brake on a loop.
 */
const WineDefinition = require('../models/WineDefinition');
const rateLimitsConfig = require('../config/rateLimits');
const contributionReview = require('../config/contributionReview');
const { SIZE_NAMES, resolveBottleSize } = require('../config/bottleSizes');
const { thumbPath } = require('../utils/thumbPath');
const { secondsToNextUtcDay } = require('../utils/utcDay');
const { wineUrl } = require('./registryAppView');

// The documented `newWine` fields (openapi/document.js NewWine). The app's own
// add form sends more (a draft flag, scan photos, the Other category); a token
// caller's extras are dropped, so nothing undocumented becomes part of the
// public contract by being accepted.
const NEW_WINE_FIELDS = Object.freeze([
  'name', 'producer', 'country', 'region', 'appellation', 'classification',
  'type', 'colour', 'grapes', 'confirmCreate',
]);

// The documented bottle fields (openapi/document.js AddBottleRequest), for the
// same reason. `cellar`, `wineDefinition` and `newWine` are read by the route.
const BOTTLE_FIELDS = Object.freeze([
  'vintage', 'bottleSize', 'price', 'currency', 'purchaseDate', 'purchaseLocation',
  'purchaseUrl', 'location', 'notes', 'rating', 'ratingScale', 'drinkFrom', 'drinkTo',
  'onOrder', 'expectedArrival',
]);

// The most bottles one POST /api/bottles/bulk-add takes (openapi/bulkAdd.js
// documents it). A call counts once against the per-address write limiter,
// so this is what lets an import move faster than one bottle per write.
const BULK_ADD_MAX = 50;

/** The named keys of an object that it has, and nothing else. */
function pick(source, keys) {
  const out = {};
  for (const key of keys) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

/**
 * The documented part of a token caller's `newWine`. Anything that is not an
 * object is returned as it is, so the shared validation answers its 400.
 */
function apiNewWine(newWine) {
  if (!newWine || typeof newWine !== 'object' || Array.isArray(newWine)) return newWine;
  return pick(newWine, NEW_WINE_FIELDS);
}

/** The documented bottle fields of a token caller's body. */
function apiBottleFields(body) {
  return pick(body || {}, BOTTLE_FIELDS);
}

/**
 * A program's bottleSize as the stored code: a volume ("1.5L", "37.5cl") or
 * a format name ("magnum"), read by config/bottleSizes resolveBottleSize.
 * @returns {{ code: string } | { error: string }}
 */
function apiBottleSize(input) {
  const code = resolveBottleSize(input);
  if (code) return { code };
  return {
    error: `bottleSize "${String(input).slice(0, 50)}" is not a size Cellarion can read. `
      + `Send a volume such as 750ml or 1.5L, or a name: ${Object.keys(SIZE_NAMES).join(', ')}.`,
  };
}

/**
 * The ids among these wines that are registry reads for the copy detector
 * (services/registryReadTracker): a wine only its creator can see is not part
 * of the shared registry yet, so a program reading its own is not counted.
 */
function registryWineIds(wines) {
  return wines.filter((wine) => wine.pendingIdentity !== true).map((wine) => wine._id);
}

/**
 * Today's (UTC) allowance of new registry wines through the API for one
 * member. REST callers: POST /api/bottles, POST /api/bottles/bulk-add,
 * POST /api/wishlist and POST /api/wines/tell with a token; no MCP twin. Counted from the wines
 * themselves (a partial index on createdVia 'api'), so it survives restarts.
 * Count-then-create is not atomic: requests in flight together can pass the
 * limit by a few, which a brake can afford.
 *
 * @returns {Promise<{limit:number, used:number, left:number, resetsInS:number}>}
 */
async function newWineAllowance(userId, now = new Date()) {
  const limit = rateLimitsConfig.get().apiWines?.dailyMax ?? rateLimitsConfig.defaults.apiWines.dailyMax;
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const used = limit > 0
    ? await WineDefinition.countDocuments({ createdBy: userId, createdVia: 'api', createdAt: { $gte: dayStart } })
    : 0;
  return { limit, used, left: Math.max(0, limit - used), resetsInS: secondsToNextUtcDay(now) };
}

/**
 * Whether a wine the API creates waits for a curator's check: whenever this
 * server reviews contributions. A private server that trusts its members has
 * nobody working that queue, so its API wines are published as created, like
 * everything else its members contribute.
 */
function apiWinesWaitForCheck() {
  return contributionReview.isOn();
}

const namedRef = (value) => (value && value.name ? { _id: value._id, name: value.name } : null);

// Only its member and the curators see such a wine, so its picture is at most the photo the member took.
const isUnpublished = (wine) => wine.pendingIdentity === true || wine.draft === true;

/** What a wine is, as a program is told it: never the whole record. `country` and `region` must be populated. */
function apiWineIdentity(wine) {
  return {
    _id: wine._id,
    name: wine.name,
    producer: wine.producer || null,
    otherProducers: (wine.otherProducers || []).map(({ name, kind, lastVintage }) => ({ name, kind, lastVintage: lastVintage ?? null })),
    appellation: wine.appellation || null,
    type: wine.type || null,
    country: namedRef(wine.country),
    region: namedRef(wine.region),
    // As GET /api/inventory tells it: a path on this server, never an address somebody stored.
    image: isUnpublished(wine) ? null : thumbPath(wine.image),
  };
}

/**
 * The "did you mean?" candidates as a program is told them
 * (openapi/document.js WineCandidates): the identity of each wine and its
 * score.
 */
function apiCandidates(candidates) {
  return candidates.map(({ wine, score }) => ({ wine: apiWineIdentity(wine), score }));
}

/** The address of a wine's public page, or null when it has none: it waits for a check, is a private draft, or is no wine. */
function publicWineUrl(wine) {
  return isUnpublished(wine) || wine.nonWine === true ? null : wineUrl(wine);
}

/**
 * The wine of an added bottle or wish as a program is told it (openapi/document.js
 * AddedWine). `waitsForCheck`: only its creator sees it until a curator has
 * checked or completed it. A private draft is pending too, but it waits for
 * its creator to publish it, not for a curator, so it is not counted here.
 */
function apiAddedWine(wine, created) {
  return {
    _id: wine._id,
    name: wine.name,
    producer: wine.producer || null,
    created: !!created,
    waitsForCheck: wine.pendingIdentity === true && wine.draft !== true,
    url: publicWineUrl(wine),
  };
}

/** The 429 body when today's allowance of new wines is used up (or is 0). */
function newWineLimitBody(limit) {
  return {
    error: limit > 0
      ? `Today's allowance of ${limit} new wines through the API is used up. Wines the registry already has can still be added.`
      : 'This server does not create wines through the API. Wines the registry already has can still be added.',
    code: 'new_wine_limit',
    limit,
  };
}

module.exports = {
  apiNewWine, apiBottleFields, apiBottleSize, newWineAllowance, apiWinesWaitForCheck,
  apiWineIdentity, apiCandidates, publicWineUrl, apiAddedWine, newWineLimitBody, registryWineIds,
  NEW_WINE_FIELDS, BOTTLE_FIELDS, BULK_ADD_MAX, pick,
};
