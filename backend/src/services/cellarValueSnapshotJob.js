/**
 * Cellar value snapshot job — runs weekly via the scheduler.
 *
 * Stores each cellar's value for the "Collection Value Over Time" chart
 * (REST GET /api/stats/value-history) and the value report's trend (MCP
 * value_report), in every supported currency: what was paid at the rate of
 * each bottle's price day (utils/paidPrice, the rule of Statistics and the
 * cellar overview), the estimated value at the run's rates (market estimates
 * are values of that week; a bottle without one counts at what was paid,
 * converted as the paid figure is). The USD figures are kept for older
 * readers.
 */
const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const CellarValueSnapshot = require('../models/CellarValueSnapshot');
const { NOT_IN_CELLAR_STATUSES } = require('../config/constants');
const { getOrCreateDailySnapshot, getRecentSnapshot, getRatesForDays } = require('../utils/exchangeRates');
const { convertPaidPrice } = require('../utils/paidPrice');
const { priceDayOf } = require('../utils/priceDay');
const { SUPPORTED_CURRENCIES } = require('../config/currencies');
const { resolveReplacementForBottles } = require('./valuation');
const { backfillExchangeRates } = require('./exchangeRateBackfill');
const { logger } = require('./audit');

// How old stored rates may be to stand in for today's.
const FALLBACK_RATES_MAX_AGE_DAYS = 7;

async function runCellarValueSnapshots() {
  const today = new Date().toISOString().slice(0, 10);

  // What was paid converts at the rates of old days, and a point is stored
  // once: a run before the rate history is there (the first run after an
  // update, ahead of the nightly job) would store this week's point by the
  // first stored day's rate and the next one by the right ones. A single read
  // once the history is in; a failed fetch does not stop the run.
  try {
    await backfillExchangeRates();
  } catch (err) {
    logger.warn({ err }, 'Exchange-rate history could not be checked before the value snapshots');
  }

  let rates = null;
  try {
    const snap = await getOrCreateDailySnapshot();
    rates = snap?.rates || null;
  } catch (_) {}

  // Snapshots are stored in USD. When today's rates cannot be fetched, the
  // newest stored rates of the past week stand in: a few days' drift in a rate
  // costs less than every member's weekly point. With none, a non-USD amount
  // has no USD value, and a point that adds SEK as if it were dollars is worse
  // than a missing week on the chart.
  if (!rates) {
    let recent = null;
    try {
      recent = await getRecentSnapshot(FALLBACK_RATES_MAX_AGE_DAYS);
    } catch (_) {}
    if (!recent?.rates) {
      console.warn(`[cellarValueSnapshot] No exchange rates from the last ${FALLBACK_RATES_MAX_AGE_DAYS} days — run skipped`);
      return;
    }
    rates = recent.rates;
    console.warn(`[cellarValueSnapshot] No exchange rates today — using the stored rates of ${recent.date}`);
  }

  // All users who have at least one cellar
  const userIds = await Cellar.distinct('user', { deletedAt: null });

  let snapshotCount = 0;
  let skippedAmounts = 0;

  for (const userId of userIds) {
    try {
      const cellars = await Cellar.find({ user: userId, deletedAt: null }).select('_id').lean();
      const cellarIds = cellars.map(c => c._id);

      // All active bottles in one pass: cost basis (price), replacement value
      // (resolved estimate), and bottle count.
      const bottles = await Bottle.find({
        user: userId,
        cellar: { $in: cellarIds },
        status: { $nin: NOT_IN_CELLAR_STATUSES }
      }).select('cellar price currency wineDefinition vintage purchaseDate priceSetAt').lean();

      // Replacement estimate per bottle (secondary ?? currentRelease ?? paid).
      const replMap = await resolveReplacementForBottles(bottles);

      // The rates of every price day, loaded once. Without them a price
      // converts at the run's rates, as a day without a snapshot does.
      const priceDays = bottles.filter(b => b.price > 0).map(priceDayOf).filter(Boolean);
      let ratesByDay = new Map();
      if (priceDays.length > 0) {
        try {
          ratesByDay = await getRatesForDays(priceDays);
        } catch (err) {
          console.warn(`[cellarValueSnapshot] Price-day rates unavailable for user ${userId}, using the run's rates:`, err.message);
        }
      }

      // Add one amount to a cellar in every supported currency. An amount
      // with no rate into a currency is left out of that currency, never
      // added as if it were already in it; a missing USD figure is counted.
      const addIn = (sums, amount, currency, dayRates) => {
        for (const code of SUPPORTED_CURRENCIES) {
          const value = convertPaidPrice(amount, currency || 'USD', code, dayRates, rates);
          if (value != null) sums[code] += value;
          else if (code === 'USD') skippedAmounts++;
        }
      };
      const zeros = () => Object.fromEntries(SUPPORTED_CURRENCIES.map(code => [code, 0]));
      const emptyEntry = () => ({ paidIn: zeros(), estimatedIn: zeros(), bottleCount: 0 });

      // Group by cellar
      const byCellar = {};
      for (const cid of cellarIds) byCellar[cid.toString()] = emptyEntry();

      for (const b of bottles) {
        const cid = b.cellar.toString();
        if (!byCellar[cid]) byCellar[cid] = emptyEntry();

        byCellar[cid].bottleCount++;

        const priceDay = b.price > 0 ? priceDayOf(b) : null;
        const priceDayRates = priceDay ? ratesByDay.get(priceDay) : null;
        if (b.price > 0) addIn(byCellar[cid].paidIn, b.price, b.currency, priceDayRates);

        // A market estimate is worth what it is on the day of the run. A
        // bottle without one is valued at what was paid for it: that amount
        // converts like the paid figure, so the two stay equal and no gain
        // or loss appears from the exchange rate alone.
        const repl = replMap.get(b._id.toString());
        if (repl) addIn(byCellar[cid].estimatedIn, repl.amount, repl.currency, repl.source === 'paid' ? priceDayRates : null);
      }

      const cents = (n) => Math.round((n || 0) * 100) / 100;
      const centsIn = (sums) => Object.fromEntries(Object.entries(sums).map(([code, n]) => [code, cents(n)]));

      // Upsert snapshots
      const ops = cellarIds.map(cid => {
        const entry = byCellar[cid.toString()];
        return {
          updateOne: {
            filter: { cellar: cid, date: today },
            update: {
              $set: {
                user: userId,
                cellar: cid,
                date: today,
                totalValue: cents(entry.paidIn.USD),
                replacementValue: cents(entry.estimatedIn.USD),
                paidIn: centsIn(entry.paidIn),
                estimatedIn: centsIn(entry.estimatedIn),
                bottleCount: entry.bottleCount
              }
            },
            upsert: true
          }
        };
      });

      if (ops.length > 0) {
        await CellarValueSnapshot.bulkWrite(ops);
        snapshotCount += ops.length;
      }
    } catch (err) {
      console.error(`[cellarValueSnapshot] Error for user ${userId}:`, err.message);
    }
  }

  console.log(`[cellarValueSnapshot] Created ${snapshotCount} snapshot(s) for ${userIds.length} user(s)`
    + (skippedAmounts ? ` — ${skippedAmounts} amount(s) skipped: currency not in the rates` : ''));
}

module.exports = { runCellarValueSnapshots };
