/**
 * The UTC day ('YYYY-MM-DD') whose exchange rate a bottle's price converts
 * at: the purchase date, else the day the price was entered (priceSetAt).
 * null when neither is known; the caller then uses today's rate.
 * One rule for every page that adds up prices (Statistics, the cellar
 * overview), so the same bottles give the same total everywhere.
 */
function priceDayOf(bottle) {
  const raw = bottle?.purchaseDate || bottle?.priceSetAt;
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

module.exports = { priceDayOf };
