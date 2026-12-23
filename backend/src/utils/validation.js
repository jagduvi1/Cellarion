const mongoose = require('mongoose');

/**
 * Check whether a value is a valid MongoDB ObjectId string.
 *
 * Combines a type-check with Mongoose's validation so callers never
 * accidentally pass an object (e.g. `{ $gt: "" }`) into a query filter.
 *
 * @param {*} id - The value to check
 * @returns {boolean}
 */
function isValidId(id) {
  return typeof id === 'string' && mongoose.isValidObjectId(id);
}

/**
 * Coerce a query/body value that is meant to be a string into one.
 *
 * Express query params can arrive as arrays or objects (e.g. `?search[$gt]=`
 * yields `{ $gt: '' }`). Calling `.trim()` / `escapeRegex()` on those throws a
 * 500. This returns the value only when it is genuinely a string, otherwise ''
 * — so a malformed param simply behaves like "no value" instead of crashing.
 *
 * @param {*} value
 * @returns {string}
 */
function coerceStringQuery(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * A body value that is meant to be a short text or a number, as it was sent:
 * the string or the finite number itself, otherwise undefined.
 *
 * A JSON body can carry an object or an array where such a value belongs.
 * String() or Number() of one throws when its toString is not a function
 * (`{"toString":1}`, a 500 where a 400 was meant), and reads an array as its
 * only element (`[2020]` becomes 2020). Ask here first, convert after.
 *
 * @param {*} value
 * @returns {string|number|undefined}
 */
function scalarOf(value) {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) ? value : undefined;
}

// The pattern of <input type="email"> in the HTML standard, with a dot in the
// host required: what the form's own field accepts. ASCII only and without
// spaces, commas or angle brackets, so the address is safe in a mail header.
const EMAIL_RX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const EMAIL_MAX = 254;

/** Whether a value is an email address a mail could be sent to: a string of the right shape, at most EMAIL_MAX characters. */
function isValidEmail(value) {
  return typeof value === 'string' && value.length <= EMAIL_MAX && EMAIL_RX.test(value);
}

// Lower bound: oldest plausible drinkable vintage. Tightening this to ~1900
// keeps obvious typos like "1001" out of the maturity queue without
// excluding fortified/aged wines that occasionally surface from old cellars.
const MIN_VINTAGE_YEAR = 1900;

/**
 * Parse a vintage value coming from the client (bottle create/update or
 * import). Returns one of:
 *   { ok: true,  value: 'NV' }              — non-vintage / blank
 *   { ok: true,  value: 'Unknown' }         — user doesn't know the year
 *   { ok: true,  value: '2018' }            — valid year as canonical string
 *   { ok: false, error: 'Invalid vintage' } — anything else
 *
 * "NV" and "Unknown" are intentionally distinct: NV is the wine-industry
 * label for a non-vintage blend (Champagne Brut Cordon Rouge, etc.),
 * Unknown means the year exists but the user can't tell. Maturity windows
 * apply to neither, but the somm queue treats them differently — NV gets
 * a profile so somms can attach drinking notes, Unknown does not.
 *
 * The upper bound is the CURRENT year. A later vintage cannot exist — the
 * grapes have not grown — and a "+5 for en primeur" allowance would let a
 * vintage that does not exist yet be recorded with a confident AI tasting
 * note. En primeur is a purchase of a
 * past harvest (a 2025 Bordeaux bought in 2026), so it still passes.
 *
 * Accepts numbers, strings, and trims whitespace. Rejects anything that
 * isn't an integer year in [MIN_VINTAGE_YEAR, currentYear], the literal
 * "NV", the literal "Unknown", or blank.
 */
function parseAndValidateVintage(raw, { now = new Date() } = {}) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: 'NV' };
  }

  const str = String(raw).trim();
  if (str === '') return { ok: true, value: 'NV' };
  if (str.toUpperCase() === 'NV') return { ok: true, value: 'NV' };
  if (str.toLowerCase() === 'unknown') return { ok: true, value: 'Unknown' };

  // Strict integer match — rejects "2001.5", "20a1", " 2001 abc", etc.
  if (!/^-?\d+$/.test(str)) {
    return { ok: false, error: `Invalid vintage "${str}" — expected a year, "NV", or "Unknown"` };
  }

  const year = parseInt(str, 10);
  const maxYear = now.getFullYear();
  if (year < MIN_VINTAGE_YEAR || year > maxYear) {
    return {
      ok: false,
      error: `Vintage ${year} is out of range (expected ${MIN_VINTAGE_YEAR}–${maxYear}, "NV", or "Unknown")`
    };
  }

  return { ok: true, value: String(year) };
}

// Bounds for the personal per-bottle drink window (Bottle.drinkFrom/drinkTo).
// Must match the Bottle schema's min/max. The lower bound also re-guards the
// CellarTracker "unknown" sentinel 1001, the upper bound the sentinel 9999,
// in case a client didn't strip them.
const DRINK_YEAR_MIN = 1900;
const DRINK_YEAR_MAX = 2200;

/**
 * Parse an optional drink-window boundary year (drinkFrom / drinkTo).
 *
 * Returns one of:
 *   { ok: true,  value: undefined } — not provided (undefined/null/'')
 *   { ok: true,  value: 2035 }      — valid integer year in bounds
 *   { ok: false, error: '...' }     — provided but not a whole year in
 *                                     [DRINK_YEAR_MIN, DRINK_YEAR_MAX]
 *
 * Callers decide severity: the bottle routes answer 400 on an explicitly
 * provided invalid value; the import pipeline drops it silently (a bad
 * imported year must never fail the row).
 *
 * Accepts numbers and numeric strings (CSV-sourced values).
 */
function parseDrinkYear(raw, label = 'Drink year') {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: undefined };
  // Only scalar inputs — Number([2020]) coerces to 2020, so an array/object
  // body value (e.g. ?x[$gt]= shapes) must not sneak through as a year.
  if (typeof raw !== 'number' && typeof raw !== 'string') {
    return { ok: false, error: `${label} must be a whole year` };
  }
  const n = Number(raw);
  if (!Number.isInteger(n)) return { ok: false, error: `${label} must be a whole year` };
  if (n < DRINK_YEAR_MIN || n > DRINK_YEAR_MAX) {
    return { ok: false, error: `${label} ${n} is out of range (${DRINK_YEAR_MIN}–${DRINK_YEAR_MAX})` };
  }
  return { ok: true, value: n };
}

/**
 * A rack slot position as a whole number, or null when it is not one: an
 * integer, or a string of digits (a route parameter). Never parseInt: that
 * reads "5abc" as 5, and a number too large to print in full ("1e+21") as 1,
 * so a guard and the write behind it could end up looking at different slots.
 * The rack's own range (1–max) is the caller's to check.
 */
function parseSlotPosition(raw) {
  const n = typeof raw === 'number' ? raw : (typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * True when a YYYY-MM-DD string names a day that exists: "2026-02-30" has the
 * right shape and is no date (a Date would roll it over to 2 March). Used by
 * the MCP add and update tools and by parsePurchaseDate below.
 */
function isRealDay(day) {
  const d = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

// A purchase date's years: from the oldest vintage the app takes to the end
// of next year (a bottle ordered for delivery). Twin of frontend
// utils/purchaseDate, which gives the date fields the same min and max.
const PURCHASE_YEAR_MIN = MIN_VINTAGE_YEAR;
const purchaseYearMax = (now = new Date()) => now.getUTCFullYear() + 1;

/**
 * Whether a purchase date can be saved: empty (no date), a Date, or a date in
 * text whose YYYY-MM-DD day exists when it starts with one ("2026-02-31"
 * would be saved as 3 March), in the years PURCHASE_YEAR_MIN to next year. A
 * typed "20244" year is refused here; MongoDB cannot even format it. A bare
 * number is refused too: it would be read as milliseconds since 1970.
 * Callers: services/bottleOps (validateBottleCommitFields, addBottle,
 * updateBottleFields: REST add/update/bulk, the token add, MCP add/update).
 * Returns { ok: true } or { ok: false, error }.
 */
function parsePurchaseDate(raw, { now = new Date() } = {}) {
  if (raw === undefined || raw === null || raw === '') return { ok: true };
  let date = null;
  if (raw instanceof Date) {
    date = raw;
  } else if (typeof raw === 'string') {
    const dayPart = /^\d{4}-\d{2}-\d{2}/.exec(raw);
    if (!dayPart || isRealDay(dayPart[0])) date = new Date(raw);
  }
  if (!date || Number.isNaN(date.getTime())) return { ok: false, error: 'purchaseDate is not a valid date' };
  const year = date.getUTCFullYear();
  const max = purchaseYearMax(now);
  if (year < PURCHASE_YEAR_MIN || year > max) {
    return { ok: false, error: `purchaseDate ${year} is out of range (${PURCHASE_YEAR_MIN}–${max})` };
  }
  return { ok: true };
}

/**
 * The purchase date a row from a file keeps: the value when parsePurchaseDate
 * takes it, otherwise none. A bad date in a file never fails its row, as a bad
 * drink year does not. Callers: routes/import.js POST /confirm and
 * services/cellarImport (a Cellarion export read back in). Returns the value
 * or undefined.
 */
function importablePurchaseDate(raw, { now = new Date() } = {}) {
  return raw && parsePurchaseDate(raw, { now }).ok ? raw : undefined;
}

module.exports = {
  isValidId, coerceStringQuery, scalarOf, isValidEmail, parseAndValidateVintage, parseDrinkYear, parseSlotPosition, isRealDay, parsePurchaseDate,
  importablePurchaseDate, DRINK_YEAR_MIN, DRINK_YEAR_MAX,
};
