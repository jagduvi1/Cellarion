// The rating a member gave the bottles of a wine and vintage they DRANK,
// carried to the bottles of that wine and vintage still in their cellar: the
// cellar's cards, the rack's "My rating" view, the cellar's lights, MCP
// search_bottles / get_bottle and, when asked for (?drunkRatings=1), the
// cellar list's rating filter and rating sort.
//
// NOTHING IS COPIED BETWEEN BOTTLES — the same rule as the bottle page's
// "This wine in your cellar" (GET /api/bottles/:id/lot-history): the average
// is worked out on read from the drunk bottles, so a rating corrected later
// is never stale on a copy, and a bottle's own rating stays the only truth
// about that bottle. VINTAGES ARE NEVER MERGED: a 2015's rating says nothing
// about the 2020.
//
// Only cellars the member OWNS count, on both sides: the drunk bottles come
// from them, and only bottles in them get a drunk rating. From a cellar
// someone shared with you, your own drunk bottles would be the wrong story,
// and the owner's would show you their other cellars.

const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const { bottleRating } = require('../utils/ratingUtils');
const { NOT_IN_CELLAR_STATUSES } = require('../config/constants');
const { logger } = require('./audit');
const { compareMatch } = require('./bottleSearch');

// Drunk, not gifted or sold: only a bottle someone tasted says how the wine is.
const DRUNK = 'drank';

const idOf = (ref) => (ref && ref._id ? ref._id : ref);

// Wine + vintage: the lot a rating carries across. A vintage nobody knows
// ('Unknown') is no lot: two such bottles may well be different years.
function lotKey(bottle) {
  const wine = idOf(bottle.wineDefinition);
  if (!wine || bottle.vintage === 'Unknown') return null;
  return `${wine}|${bottle.vintage || 'NV'}`;
}

/**
 * Per wine + vintage (lotKey), the average rating of the rated drunk bottles
 * (normalised 0–100, one decimal) and how many it averages. Pure: the bottles
 * are read by the caller.
 */
function averageDrunkRatings(drunkBottles) {
  const sums = new Map();
  for (const b of drunkBottles || []) {
    if (b.status !== DRUNK) continue;
    const key = lotKey(b);
    const rating = bottleRating(b);
    if (!key || rating == null) continue;
    const s = sums.get(key) || { sum: 0, count: 0 };
    s.sum += rating;
    s.count += 1;
    sums.set(key, s);
  }
  const out = new Map();
  for (const [key, { sum, count }] of sums) {
    out.set(key, { rating: Math.round((sum / count) * 10) / 10, count });
  }
  return out;
}

/**
 * The drunk rating of each of `bottles` that is still in a cellar `userId`
 * owns: Map bottleId → { rating (normalised 0–100), count }, from the bottles
 * of the same wine and vintage the user drank out of the cellars they own.
 * Bottles in other cellars, bottles no longer or not yet in the cellar (drunk,
 * on order), of an unknown vintage, or of a wine still waiting for its
 * registry entry get none. Two queries. Callers: the rating filter
 * and sort of the cellar and multi-cellar lists (routes/cellars.js,
 * services/crossCellarQuery), MCP search_bottles / get_bottle
 * (mcp/tools/bottles.js), the lights (services/lightSceneOps), and
 * drunkRatingsForDisplay for the cards (routes/cellars.js) and the racks
 * (routes/racks.js).
 */
async function drunkRatingsFor(userId, bottles) {
  const out = new Map();
  if (!userId || !bottles || bottles.length === 0) return out;
  const owned = await Cellar.find({ user: userId, deletedAt: null }).distinct('_id');
  if (owned.length === 0) return out;
  const ownedSet = new Set(owned.map(String));
  const mine = bottles.filter((b) => b && b.cellar && ownedSet.has(String(idOf(b.cellar)))
    && !NOT_IN_CELLAR_STATUSES.includes(b.status) && lotKey(b));
  if (mine.length === 0) return out;
  const wineIds = [...new Set(mine.map((b) => String(idOf(b.wineDefinition))))];
  const drunk = await Bottle.find({ cellar: { $in: owned }, status: DRUNK, wineDefinition: { $in: wineIds } })
    .select('wineDefinition vintage status rating ratingScale consumedRating consumedRatingScale')
    .lean();
  const byLot = averageDrunkRatings(drunk);
  for (const b of mine) {
    const r = byLot.get(lotKey(b));
    if (r) out.set(String(b._id), r);
  }
  return out;
}

/**
 * The drunk rating a bottle would show once added to `cellar`: drunkRatingsFor
 * for a bottle of `wineDefinition` + `vintage` that does not exist yet, so the
 * same rules hold (cellars the user owns, the same vintage, drunk bottles
 * only). { rating (normalised 0–100), count } or null. Caller: the add-bottle
 * form's hint under its rating field (GET /api/cellars/:id/drunk-rating).
 */
async function drunkRatingForNewBottle(userId, { cellar, wineDefinition, vintage }) {
  const probe = { _id: 'new', cellar, wineDefinition, vintage, status: 'active' };
  return (await drunkRatingsFor(userId, [probe])).get('new') || null;
}

/**
 * drunkRatingsFor for a screen that only SHOWS the drunk rating (the cards,
 * the racks): a failed lookup is logged and reads as none, so the rest of the
 * answer never fails over it. A filter or sort that asked for drunk ratings
 * calls drunkRatingsFor and fails loudly instead.
 */
async function drunkRatingsForDisplay(userId, bottles, context) {
  try {
    return await drunkRatingsFor(userId, bottles);
  } catch (err) {
    logger.warn({ err: err.message, context }, 'drunk-rating lookup failed; shown without it');
    return new Map();
  }
}

/**
 * The rating the cellar list filters and sorts by with drunk ratings on: the
 * bottle's own (utils/ratingUtils.bottleRating), else its drunk rating from
 * `ratings` (drunkRatingsFor), else null. Normalised 0–100.
 */
function ratingWithDrunk(bottle, ratings) {
  const own = bottleRating(bottle);
  if (own != null) return own;
  return ratings?.get(String(bottle._id))?.rating ?? null;
}

/**
 * Sort `bottles` in place by the rating with drunk ratings counted (`ratingOf`,
 * from ratingWithDrunk), `dir` 1 or -1; an unrated bottle counts lowest. A
 * text search's order comes first: `ranks` (bottleSearch.searchBottles
 * withRanks) keeps the better matches ahead and the rating orders the equally
 * good ones, as the search itself does with the rating sort. The sort is
 * stable, so equal ratings keep the search's own order. Callers: the cellar
 * and multi-cellar lists (routes/cellars.js, services/crossCellarQuery).
 */
function sortByRating(bottles, ratingOf, dir, ranks = null) {
  const rankOf = (b) => (ranks ? ranks.get(String(b._id)) : null);
  return bottles.sort((a, b) => compareMatch(rankOf(a), rankOf(b))
    || dir * ((ratingOf(a) ?? -1) - (ratingOf(b) ?? -1)));
}

/** Sets `drunkRating` ({ rating, count }) on each bottle that has one, in place. */
function attachDrunkRatings(bottles, ratings) {
  if (!ratings || ratings.size === 0) return bottles;
  for (const b of bottles || []) {
    const r = ratings.get(String(b._id));
    if (r) b.drunkRating = r;
  }
  return bottles;
}

module.exports = {
  lotKey, averageDrunkRatings, drunkRatingsFor, drunkRatingForNewBottle, drunkRatingsForDisplay, ratingWithDrunk, attachDrunkRatings, sortByRating,
};
