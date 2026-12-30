// A history: the bottles that left a cellar, newest first unless another
// order is asked for, in sections by the reason they left. The orders, the
// sections, the cursors and the paging live here, for the two history routes
// in routes/cellars.js (GET /api/cellars/:id/history and
// GET /api/cellars/multi/history), for the cross-cellar engine there, which
// orders and slices a searched history with the same functions, and for the
// MCP list_history tool. loadBottlesInOrder is also how the cellar list loads
// a ranked page.

const mongoose = require('mongoose');
const Bottle = require('../models/Bottle');
const { parsePagination } = require('../utils/pagination');
const { coerceStringQuery } = require('../utils/validation');
const { WINE_POPULATE_LIST, HISTORY_SORTS } = require('../config/constants');
const { byWineName } = require('./cellarGroupedPage');
const { priceOrderValue } = require('./bottlePrice');
const { producerOrderKey, compareProducerOrder } = require('../utils/producerOrder');
const { bottleRating } = require('../utils/ratingUtils');
const { buildProfileMap, buildMaturitySortKeys, compareMaturitySortKeys } = require('../utils/maturityUtils');

// Populate bottles by id, in the given (ranked) order.
async function loadBottlesInOrder(ids, populate = WINE_POPULATE_LIST) {
  if (ids.length === 0) return [];
  const docs = await Bottle.find({ _id: { $in: ids } }).populate(populate).lean();
  const order = new Map(ids.map((id, i) => [String(id), i]));
  return docs.sort((a, b) => order.get(a._id.toString()) - order.get(b._id.toString()));
}

// The history page's sections: why a bottle left, as the page groups it —
// its consumedReason, else its status; anything unknown counts as other.
const HISTORY_REASONS = ['drank', 'gifted', 'sold', 'other'];
function reasonOf(b) {
  const reason = b.consumedReason || b.status;
  return HISTORY_REASONS.includes(reason) ? reason : 'other';
}
function countReasons(bottles) {
  const counts = { drank: 0, gifted: 0, sold: 0, other: 0 };
  for (const b of bottles) counts[reasonOf(b)] += 1;
  return counts;
}

// The history's order: newest consumedAt first, a bottle without one last,
// the newer _id first on a tie (a bulk "mark as drunk" or an import stamps
// many bottles with one date). The same order as MongoDB's
// .sort({ consumedAt: -1, _id: -1 }), so both can page one list.
function historyOrder(a, b) {
  const at = a.consumedAt ? new Date(a.consumedAt).getTime() : null;
  const bt = b.consumedAt ? new Date(b.consumedAt).getTime() : null;
  if (at !== bt) {
    if (at === null) return 1;
    if (bt === null) return -1;
    return bt - at;
  }
  const ai = String(a._id);
  const bi = String(b._id);
  return ai < bi ? 1 : ai > bi ? -1 : 0;
}

// The orders a history can be asked for are config/constants HISTORY_SORTS:
// the cellar list's, with newest and oldest by the day a bottle left, and by
// rating.
const DEFAULT_HISTORY_SORT = '-consumedAt';
function parseHistorySort(value) {
  const sort = coerceStringQuery(value);
  return HISTORY_SORTS.includes(sort) ? sort : DEFAULT_HISTORY_SORT;
}

// Oldest gone first: historyOrder turned around, except that a bottle
// without a date still comes last.
function oldestFirst(a, b) {
  if (!a.consumedAt !== !b.consumedAt) return a.consumedAt ? -1 : 1;
  return -historyOrder(a, b);
}

// A plain value (a vintage, a price in one currency) as MongoDB orders it
// ascending: a missing value first, then numbers, then text.
function compareField(x, y) {
  const rank = (v) => (v == null ? 0 : typeof v === 'number' ? 1 : 2);
  if (rank(x) !== rank(y)) return rank(x) - rank(y);
  return x < y ? -1 : x > y ? 1 : 0;
}

// Identical bottles, as the cellar list groups them into one card: one wine,
// vintage and size (services/cellarGroupedPage). A bottle without a wine is
// a group of its own.
function groupKeyOf(b) {
  const wine = String(b.wineDefinition?._id || b.wineDefinition || b._id);
  return `${wine}|${b.vintage || 'NV'}|${b.bottleSize || '750ml'}`;
}

/**
 * Puts a history in the order `sort` names (HISTORY_SORTS), in place, with
 * the cellar list's rules for name, producer, vintage, price and maturity.
 * 'quantity' counts identical bottles within the bottle's own section (six of
 * one wine drunk, two given away), as a card in the cellar counts its
 * bottles. 'rating' reads bottleRating (utils/ratingUtils: the rating given
 * when the bottle left, else the one it had in the cellar) across scales, and
 * keeps unrated bottles last both ways. Every order ends in historyOrder, so
 * the same bottles always take the same places and a page boundary holds. The
 * bottles carry the wine's name and producer (HISTORY_ORDER_FIELDS, or the
 * list populate); 'maturity' reads the reviewed drink windows in one query.
 * Returns the array.
 */
async function sortHistory(bottles, sort = DEFAULT_HISTORY_SORT) {
  const dir = sort.startsWith('-') ? -1 : 1;
  const field = dir === -1 ? sort.slice(1) : sort;
  let compare = () => 0;
  if (field === 'consumedAt') {
    compare = dir === -1 ? historyOrder : oldestFirst;
  } else if (field === 'name') {
    compare = (a, b) => dir * byWineName(a, b);
  } else if (field === 'producer') {
    const keys = new Map(bottles.map((b) => [b, producerOrderKey({
      producer: b.wineDefinition?.producer || b.pendingWineRequest?.producer,
      wineName: b.wineDefinition?.name || b.pendingWineRequest?.wineName,
      vintage: b.vintage,
    })]));
    compare = (a, b) => compareProducerOrder(keys.get(a), keys.get(b), dir);
  } else if (field === 'vintage') {
    compare = (a, b) => dir * compareField(a.vintage, b.vintage);
  } else if (field === 'price') {
    const valueOf = await priceOrderValue(bottles);
    const values = new Map(bottles.map((b) => [b, valueOf(b)]));
    compare = (a, b) => dir * compareField(values.get(a), values.get(b));
  } else if (field === 'rating') {
    const ratings = new Map(bottles.map((b) => [b, bottleRating(b)]));
    compare = (a, b) => {
      const x = ratings.get(a);
      const y = ratings.get(b);
      if (x === null || y === null) return (x === null) - (y === null);
      return dir * (x - y);
    };
  } else if (field === 'quantity') {
    const counts = new Map();
    const keyOf = (b) => `${reasonOf(b)}|${groupKeyOf(b)}`;
    for (const b of bottles) counts.set(keyOf(b), (counts.get(keyOf(b)) || 0) + 1);
    // As many of each: A to Z, and one wine's bottles side by side.
    compare = (a, b) => dir * (counts.get(keyOf(a)) - counts.get(keyOf(b)))
      || byWineName(a, b) || compareField(groupKeyOf(a), groupKeyOf(b));
  } else if (field === 'maturity') {
    const keys = buildMaturitySortKeys(bottles, await buildProfileMap(bottles));
    compare = (a, b) => compareMaturitySortKeys(keys.get(String(a._id)), keys.get(String(b._id)));
  }
  return bottles.sort((a, b) => compare(a, b) || historyOrder(a, b));
}

// What sortHistory reads besides the wine's name and producer, for an order
// other than the default (which reads only the four fields pageHistory selects).
const HISTORY_ORDER_FIELDS = '_id consumedAt consumedReason status wineDefinition pendingWineRequest vintage bottleSize price currency priceSetAt rating ratingScale consumedRating consumedRatingScale drinkFrom drinkTo peakFrom peakUntil purchaseDate createdAt';

/**
 * Every bottle `match` selects (up to 10,000, the most recently gone), in the
 * order `sort` names, with only what the order and the sections read. The
 * history routes page it (pageHistory); the MCP list_history tool slices it
 * for an order other than its default.
 */
async function loadHistoryOrder(match, sort = DEFAULT_HISTORY_SORT) {
  if (sort === DEFAULT_HISTORY_SORT) {
    return Bottle.find(match)
      .select('_id consumedAt consumedReason status')
      .sort({ consumedAt: -1, _id: -1 })
      .limit(10000)
      .lean();
  }
  const bottles = await Bottle.find(match)
    .select(HISTORY_ORDER_FIELDS)
    .populate('wineDefinition', 'name producer')
    .populate('pendingWineRequest', 'wineName producer')
    .sort({ consumedAt: -1, _id: -1 })
    .limit(10000)
    .lean();
  return sortHistory(bottles, sort);
}

// ?before=<consumedAt ISO, or empty>|<bottle id>: the last bottle a section
// shows, in the default order. Its next page starts after that bottle's place
// in the order, not after a count, so a bottle consumed or restored between
// two pages — or a page the app's cache kept from an earlier visit — can't
// make the next page repeat or skip bottles.
function parseHistoryCursor(value) {
  if (typeof value !== 'string') return null;
  const [at, id] = value.split('|');
  if (!id || !mongoose.isValidObjectId(id)) return null;
  const consumedAt = at ? new Date(at) : null;
  if (consumedAt && Number.isNaN(consumedAt.getTime())) return null;
  return { consumedAt, _id: id.toLowerCase() };
}

// One page of `list` (in the history's order): only one section's bottles
// when `reason` is set, starting after `cursor` (the default order), or —
// in any other order — after the first of the `after` bottles (the section's
// last ones, last first) still in the list, else after `skip` bottles.
function sliceHistory(list, { reason = null, cursor = null, after = null, skip = 0, limit }) {
  const section = reason ? list.filter(b => reasonOf(b) === reason) : list;
  let start = skip;
  if (cursor) {
    const at = section.findIndex(b => historyOrder(b, cursor) > 0);
    start = at < 0 ? section.length : at;
  } else if (after) {
    const places = new Map(section.map((b, i) => [String(b._id), i]));
    const at = after.map(id => places.get(id)).find(i => i !== undefined);
    if (at !== undefined) start = at + 1;
  }
  const page = section.slice(start, start + limit);
  return { page, remaining: Math.max(0, section.length - start - page.length) };
}

/**
 * One page of a history: every matching bottle's order and reason first (four
 * fields, or what another order reads), then only the page in full. The total
 * and per-reason counts cover everything `match` selects; `remaining` counts
 * what comes after the page.
 */
async function pageHistory(match, paging) {
  const light = await loadHistoryOrder(match, paging.sort);
  const { page, remaining } = sliceHistory(light, paging);
  const bottles = await loadBottlesInOrder(page.map(b => b._id));
  return { bottles, total: light.length, reasonCounts: countReasons(light), remaining };
}

// ?after=<id>,<id>,…: a section's last bottles in another order, last first
// (at most AFTER_IDS are read). A bottle that left the history meanwhile has
// no place in it any more, so its next page starts after the last one still
// there; only when all have left does the count (?skip) decide.
const AFTER_IDS = 10;
function parseAfterIds(value) {
  if (typeof value !== 'string') return null;
  const ids = value.split(',').slice(0, AFTER_IDS)
    .filter(id => mongoose.isValidObjectId(id))
    .map(id => id.toLowerCase());
  return ids.length ? ids : null;
}

// ?limit pages a history, in the order ?sort names (HISTORY_SORTS; the
// default is newest gone first). The first page is the top of every section;
// a section's next page asks for ?reason=<section> and, in the default order,
// ?before=<its last bottle>; in another order ?after=<its last bottles> and
// ?skip=<how many it shows>. Only the first page carries the filter modal's
// facets — the pages after it reuse them.
function historyPaging(query) {
  if (query.limit === undefined) return null;
  const { limit, offset: skip } = parsePagination(query, { limit: 50, maxLimit: 200 });
  const reason = HISTORY_REASONS.includes(query.reason) ? query.reason : null;
  const sort = parseHistorySort(query.sort);
  const byDate = sort === DEFAULT_HISTORY_SORT;
  const cursor = byDate ? parseHistoryCursor(query.before) : null;
  const after = byDate ? null : parseAfterIds(query.after);
  return { limit, skip, reason, cursor, after, sort, continuing: !!(reason || cursor || after || skip > 0) };
}

module.exports = {
  DEFAULT_HISTORY_SORT,
  loadBottlesInOrder,
  countReasons,
  historyOrder,
  sortHistory,
  loadHistoryOrder,
  sliceHistory,
  pageHistory,
  historyPaging,
};
