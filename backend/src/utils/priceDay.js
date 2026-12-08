/**
 * The dates a price day can come from: years 0000–9999, the range MongoDB's
 * $dateToString formats (outside it the whole aggregation fails). A stored
 * date outside it (a typed "20244" year) gives no price day, so the price
 * converts at today's rate. services/cellarStatistics bounds its grouping
 * with the same two dates, so both paths give a bottle the same day.
 */
const PRICE_DAY_MIN = new Date('0000-01-01T00:00:00.000Z');
const PRICE_DAY_MAX = new Date('9999-12-31T23:59:59.999Z');

/**
 * The UTC day ('YYYY-MM-DD') whose exchange rate a bottle's price converts
 * at: the purchase date, else the day the price was entered (priceSetAt).
 * null when neither is known, or the date is outside PRICE_DAY_MIN–MAX; the
 * caller then uses today's rate.
 * One rule for every page that adds up prices (Statistics, the cellar
 * overview), so the same bottles give the same total everywhere.
 */
function priceDayOf(bottle) {
  const raw = bottle?.purchaseDate || bottle?.priceSetAt;
  if (!raw) return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime()) || date < PRICE_DAY_MIN || date > PRICE_DAY_MAX) return null;
  return date.toISOString().slice(0, 10);
}

module.exports = { priceDayOf, PRICE_DAY_MIN, PRICE_DAY_MAX };
