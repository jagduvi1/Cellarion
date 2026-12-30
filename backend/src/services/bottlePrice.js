/**
 * What was paid for bottles, compared across currencies: the price range
 * filter and the price order of every bottle list. Two amounts compare as the
 * bottle card shows them, converted at the rate of their price day
 * (utils/paidPrice), never as bare numbers: 200 SEK is less than 50 EUR.
 *
 * Callers: GET /api/cellars/:id (routes/cellars), GET /api/cellars/multi/*
 * (services/crossCellarQuery), GET /api/bottles (services/bottleListQuery),
 * services/bottleSearch, services/cellarHistory, and the MCP tools
 * search_bottles and list_history through the last two.
 */
const Bottle = require('../models/Bottle');
const User = require('../models/User');
const { paidPriceConverter } = require('../utils/paidPrice');
const { getOrCreateDailySnapshot, getRecentSnapshot } = require('../utils/exchangeRates');
const { normalizeCurrency, isSupportedCurrency } = require('../config/currencies');
const { coerceStringQuery } = require('../utils/validation');
const { logger } = require('./audit');

/** What a comparison reads of a bottle, for a caller that selects fields. */
const PAID_FIELDS = 'price currency priceSetAt purchaseDate';
const DEFAULT_CURRENCY = 'USD';
const RECENT_RATE_DAYS = 30;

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

/**
 * ?minPrice / ?maxPrice, in ?priceCurrency (without one, the currency the user
 * chose in Settings). Either bound may be left out. Returns
 * { min, max, currency }, or null when neither is a usable number.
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
  const asked = normalizeCurrency(coerceStringQuery(query.priceCurrency));
  if (isSupportedCurrency(asked)) return { min, max, currency: asked };
  const user = await User.findById(userId).select('preferences.currency').lean();
  return { min, max, currency: normalizeCurrency(user?.preferences?.currency) || DEFAULT_CURRENCY };
}

/**
 * A test for `range` (readPriceRange) over `bottles`: (bottle) => whether what
 * was paid lies in it, both bounds included. A bottle without a price, or with
 * one that cannot be converted, is not in any range.
 */
async function priceRangeTest(bottles, range) {
  const amountOf = await amountIn(bottles, range.currency);
  return (bottle) => {
    const amount = amountOf(bottle);
    return amount !== null
      && (range.min === null || amount >= range.min)
      && (range.max === null || amount <= range.max);
  };
}

/** The bottles of `bottles` in `range`; all of them without one. */
async function filterByPrice(bottles, range) {
  return range ? bottles.filter(await priceRangeTest(bottles, range)) : bottles;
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
  PAID_FIELDS, readPriceRange, priceRangeTest, filterByPrice, priceOrderValue, sortByPrice, priceSortsInDb,
};
