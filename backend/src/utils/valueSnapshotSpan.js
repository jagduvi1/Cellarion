/**
 * Whether a weekly value snapshot (services/cellarValueSnapshotJob) holds its
 * figures in `currency` as stored: what was paid at each bottle's price-day
 * rate. One without them holds only the USD sums of its run, and a reader
 * converts those. Callers: the two readers named on sameKindSpan.
 */
const storedIn = (snapshot, currency) => !!snapshot.paidIn && snapshot.paidIn[currency] != null;

/**
 * The two positions to compare in a date-ordered series of value snapshots.
 * `inCurrencyByDate` says for each date whether all of its snapshots are
 * stored in the member's currency (storedIn). A date stored in the currency
 * and one converted from USD differ with no bottle changing, so a change is
 * measured between dates of the newest date's kind: from the oldest date
 * stored in the currency when the newest is, else from the first date.
 * Callers: the value chart's change (routes/stats, GET
 * /api/stats/value-history) and the value report's trend
 * (services/insightsService computeValueReport, MCP value_report).
 * Returns { from, to } as indexes; equal when there is nothing to compare.
 */
function sameKindSpan(inCurrencyByDate) {
  const to = Math.max(inCurrencyByDate.length - 1, 0);
  const from = inCurrencyByDate[to] ? inCurrencyByDate.indexOf(true) : 0;
  return { from, to };
}

module.exports = { storedIn, sameKindSpan };
