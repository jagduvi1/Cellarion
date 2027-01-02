/**
 * What was paid for bottles, compared across currencies: the price range
 * filter, the stops of its slider and the price order of every bottle list.
 * Two amounts compare as the bottle card shows them, converted at the rate of
 * their price day (utils/paidPrice), never as bare numbers: 200 SEK is less
 * than 50 EUR.
 *
 * Callers: GET /api/cellars/:id (routes/cellars), GET /api/cellars/multi/*
 * (services/crossCellarQuery), GET /api/cellars/multi/price-stops,
 * GET /api/bottles (services/bottleListQuery),
 * services/bottleSearch, services/cellarHistory, and the MCP tools
 * search_bottles and list_history through the last two.
 */
const Bottle = require('../models/Bottle');
const User = require('../models/User');
const { paidPriceConverter } = require('../utils/paidPrice');
const { getOrCreateDailySnapshot, getRecentSnapshot } = require('../utils/exchangeRates');
const { normalizeCurrency, isSupportedCurrency } = require('../config/currencies');
const { coerceStringQuery } = require('../utils/validation');
const { NOT_IN_CELLAR_STATUSES } = require('../config/constants');
const { logger } = require('./audit');

/** What a comparison reads of a bottle, for a caller that selects fields. */
const PAID_FIELDS = 'price currency priceSetAt purchaseDate';
const DEFAULT_CURRENCY = 'USD';
const RECENT_RATE_DAYS = 30;
const MAX_PRICE_STOPS = 40;
// About how many places a handle of the slider has, for it to follow the hand.
const SLIDER_PLACES = 100;
// A large stop is rounded to this many digits: 1 234 567 is 1 230 000.
const STOP_DIGITS = 3;

const currencyOf = (bottle) => normalizeCurrency(bottle.currency) || DEFAULT_CURRENCY;
const hasPrice = (bottle) => typeof bottle.price === 'number' && bottle.price > 0;

// Today's rates, or a recent day's when they cannot be read. null without
// any: a bottle in another currency then has no comparable price.
async function currentRates() {
  try {
    const snapshot = await getOrCreateDailySnapshot() || await getRecentSnapshot(RECENT_RATE_DAYS);
    return snapshot?.rates || null;
  } catch (err) {
    logger.warn({ err }, 'exchange rates for a price comparison not read');
    return null;
  }
}

// (bottle) => what was paid in `currency`, or null. The rates are read only
// when some price is in another currency.
async function amountIn(bottles, currency) {
  const foreign = bottles.some((b) => hasPrice(b) && currencyOf(b) !== currency);
  const convert = await paidPriceConverter(bottles, currency, foreign ? await currentRates() : null);
  return (bottle) => {
    const amount = hasPrice(bottle) ? convert(bottle) : null;
    // To the cent, as the price is shown.
    return amount === null ? null : Math.round(amount * 100) / 100;
  };
}

/** ?priceCurrency, or the currency the user chose in Settings when it names none we know. */
async function readPriceCurrency(query, userId) {
  const asked = normalizeCurrency(coerceStringQuery(query.priceCurrency));
  if (isSupportedCurrency(asked)) return asked;
  const user = await User.findById(userId).select('preferences.currency').lean();
  return normalizeCurrency(user?.preferences?.currency) || DEFAULT_CURRENCY;
}

/**
 * ?minPrice / ?maxPrice, in ?priceCurrency (readPriceCurrency). Either bound
 * may be left out; ?includeUnpriced=1 beside one keeps the bottles without a
 * price. Returns { min, max, currency, includeUnpriced }, or null when neither
 * bound is a usable number.
 */
async function readPriceRange(query, userId) {
  const bound = (value) => {
    const text = coerceStringQuery(value).trim();
    const n = text === '' ? NaN : Number(text);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const min = bound(query.minPrice);
  const max = bound(query.maxPrice);
  if (min === null && max === null) return null;
  return {
    min, max, currency: await readPriceCurrency(query, userId), includeUnpriced: coerceStringQuery(query.includeUnpriced) === '1',
  };
}

/**
 * A test for `range` (readPriceRange) over `bottles`: (bottle) => whether what
 * was paid lies in it, both bounds included. A bottle without a price, or with
 * one that cannot be converted, is in no range: only `range.includeUnpriced`
 * keeps it.
 */
async function priceRangeTest(bottles, range) {
  const amountOf = await amountIn(bottles, range.currency);
  return (bottle) => {
    const amount = amountOf(bottle);
    if (amount === null) return !!range.includeUnpriced;
    return (range.min === null || amount >= range.min) && (range.max === null || amount <= range.max);
  };
}

/** The bottles of `bottles` in `range`; all of them without one. */
async function filterByPrice(bottles, range) {
  return range ? bottles.filter(await priceRangeTest(bottles, range)) : bottles;
}

// `amount` as a stop, in whole units of its currency.
function wholeStop(amount, round) {
  const unit = 10 ** Math.max(0, String(Math.floor(amount)).length - STOP_DIGITS);
  return round(amount / unit) * unit;
}

// The smallest of 1, 2, 5, 10, 20, 50… that is not below `least`.
function roundStep(least) {
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(least)));
  return [1, 2, 5, 10].map((n) => n * unit).find((step) => step >= least);
}

// `stops` with round amounts between them, each gap with as much of the slider
// as the others. None outside `lowest` and `highest`, where no bottle is.
function fillGaps(stops, lowest, highest) {
  const perGap = SLIDER_PLACES / (stops.length - 1);
  return stops.flatMap((from, i) => {
    if (i === stops.length - 1) return [from];
    const to = stops[i + 1];
    const step = roundStep((to - from) / perGap);
    const between = [];
    for (let amount = (Math.floor(from / step) + 1) * step; amount < to; amount += step) {
      if (amount >= lowest && amount <= highest) between.push(amount);
    }
    return [from, ...between];
  });
}

/**
 * The amounts a price slider stops at, for what was paid, lowest first. They
 * follow the prices, not an even scale: one dear bottle would squeeze all the
 * others into its first part. Every price is a stop while they are few; more
 * are taken at even shares of the bottles. Round amounts fill the gaps between
 * them (fillGaps): a cellar with two prices would otherwise have a slider with
 * nothing between its ends. The first stop is not above the lowest price and
 * the last not below the highest, so the two together leave no price out. The
 * other way round they would: no bottle cost as much as a last stop that was
 * rounded up, so priceStops sends the exact prices too.
 * None with fewer than two different prices: there is nothing to choose between.
 */
function stopsFor(amounts) {
  let own = [...new Set(amounts)];
  if (own.length < 2) return [];
  if (own.length > MAX_PRICE_STOPS) {
    const share = (amounts.length - 1) / (MAX_PRICE_STOPS - 1);
    own = Array.from({ length: MAX_PRICE_STOPS }, (_, i) => amounts[Math.round(i * share)]);
  }
  const last = own.length - 1;
  const stops = [...new Set(own.map((amount, i) => wholeStop(amount, i === 0 ? Math.floor : i === last ? Math.ceil : Math.round)))];
  return fillGaps(stops, own[0], own[last]);
}

/**
 * What the price slider of the filter window needs of the bottles now in
 * `cellarIds` (already checked for access), converted as the range filter
 * converts them: { stops (stopsFor), lowest and highest: the exact prices at
 * their two ends, null without any, unpriced: how many of the bottles have no
 * comparable price, currency }. Caller: GET /api/cellars/multi/price-stops.
 */
async function priceStops(cellarIds, currency) {
  const bottles = await Bottle.find({ cellar: { $in: cellarIds }, status: { $nin: NOT_IN_CELLAR_STATUSES } })
    .select(`${PAID_FIELDS} -_id`).lean();
  const amounts = bottles.map(await amountIn(bottles, currency)).filter((amount) => amount !== null).sort((a, b) => a - b);
  return {
    stops: stopsFor(amounts), lowest: amounts[0] ?? null, highest: amounts[amounts.length - 1] ?? null,
    unpriced: bottles.length - amounts.length, currency,
  };
}

/**
 * (bottle) => the value to order `bottles` by price on: the price as it is
 * while they all share one currency, else converted into one. null without a
 * price, which every price order puts below the lowest one.
 */
async function priceOrderValue(bottles) {
  const currencies = new Set(bottles.filter(hasPrice).map(currencyOf));
  const amountOf = currencies.size > 1 ? await amountIn(bottles, DEFAULT_CURRENCY) : (b) => b.price;
  // Given away or won: a price of 0 is a price here, the lowest there is.
  return (bottle) => (bottle.price === 0 ? 0 : amountOf(bottle) ?? null);
}

/** Sorts bottles by what was paid, in place; `dir` 1 or -1. Ties keep their order. */
async function sortByPrice(bottles, dir) {
  const valueOf = await priceOrderValue(bottles);
  const values = new Map(bottles.map((b) => [b, valueOf(b) ?? -1]));
  return bottles.sort((a, b) => dir * (values.get(a) - values.get(b)));
}

/**
 * Whether MongoDB can order the bottles `match` selects by price itself: true
 * while their prices are all in one currency, which is nearly every cellar.
 */
async function priceSortsInDb(match) {
  const stored = await Bottle.distinct('currency', { ...match, price: { $gt: 0 } });
  return new Set(stored.map((c) => normalizeCurrency(c) || DEFAULT_CURRENCY)).size <= 1;
}

module.exports = {
  PAID_FIELDS, readPriceCurrency, readPriceRange, priceRangeTest, filterByPrice, priceStops, stopsFor,
  priceOrderValue, sortByPrice, priceSortsInDb,
};
