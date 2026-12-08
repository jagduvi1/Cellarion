// The days a purchase-date field offers: from 1900 to the end of next year (a
// bottle ordered for delivery). Twin of parsePurchaseDate in the backend's
// utils/validation.js, which refuses a changed date outside these years.
export const PURCHASE_DATE_MIN = '1900-01-01';

/** The last day a purchase date may have: 31 December of next year (UTC, as the server counts). */
export function purchaseDateMax(now = new Date()) {
  return `${now.getUTCFullYear() + 1}-12-31`;
}

/**
 * min and max for a purchase-date <input type="date">. `stored` is the
 * YYYY-MM-DD the bottle already holds, if any: the range widens to keep it,
 * so an old date outside the years never blocks saving the rest of the form.
 * The server does not re-check an unchanged date either.
 */
export function purchaseDateInputProps(stored = '', now = new Date()) {
  let min = PURCHASE_DATE_MIN;
  let max = purchaseDateMax(now);
  if (typeof stored === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(stored)) {
    if (stored < min) min = stored;
    if (stored > max) max = stored;
  }
  return { min, max };
}
