const { getRatesForDays, convertCurrency } = require('./exchangeRates');
const { priceDayOf } = require('./priceDay');

/**
 * A converter for what was paid for bottles: each price into
 * `targetCurrency` at the rate of its price day (utils/priceDay: the
 * purchase date, else the day the price was set), else at `todayRates`.
 * The day rates for all `bottles` are loaded once. A failed lookup falls
 * back to today's rate, as a day without a snapshot does, and so does a day
 * whose rates lack the currency (convertPaidPrice).
 *
 * The one rule behind every "what you paid" total: Statistics
 * (services/statsService computeOverview: REST /api/stats, MCP cellar_stats)
 * the value report's cost basis (services/insightsService
 * computeValueReport: MCP value_report) and the year in wine
 * (services/yearInWine: REST /api/stats/year-in-wine, MCP year_in_review). The cellar overview
 * (services/cellarStatistics) applies the same rule inside its aggregation,
 * and the weekly value snapshots (services/cellarValueSnapshotJob: the value
 * chart and the value report's trend) through convertPaidPrice.
 *
 * Returns (bottle) => amount in targetCurrency, or null (no price, or no rate).
 */
async function paidPriceConverter(bottles, targetCurrency, todayRates) {
  const days = bottles
    .filter((b) => b && b.price && (b.currency || 'USD') !== targetCurrency)
    .map(priceDayOf)
    .filter(Boolean);
  let ratesByDay = new Map();
  if (days.length > 0) {
    try { ratesByDay = await getRatesForDays(days); } catch (_) { /* today's rate, below */ }
  }
  return (bottle) => {
    if (!bottle || !bottle.price) return null;
    const day = priceDayOf(bottle);
    return convertPaidPrice(bottle.price, bottle.currency || 'USD', targetCurrency,
      day ? ratesByDay.get(day) : null, todayRates);
  };
}

/**
 * One amount at its price day's rates, else at today's. A day's snapshot can
 * lack a currency (an ECB day carries about 30, the daily fetch about 160),
 * and a price must not drop out of a total for that. Used by
 * paidPriceConverter, services/cellarStatistics (the cellar overview) and
 * services/cellarValueSnapshotJob (the weekly value snapshots).
 * Returns the amount in `to`, or null when neither rate set converts it.
 */
function convertPaidPrice(amount, from, to, dayRates, todayRates) {
  const atDay = dayRates ? convertCurrency(amount, from, to, dayRates) : null;
  return atDay !== null ? atDay : convertCurrency(amount, from, to, todayRates);
}

module.exports = { paidPriceConverter, convertPaidPrice };
