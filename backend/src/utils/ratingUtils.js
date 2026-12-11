/**
 * Wine rating scale utilities.
 *
 * Three industry-standard scales are supported:
 *  '5'   — Star Rating       (1–5,   step 0.1)  consumer / everyday
 *  '20'  — Davis 20-Point    (1–20,  step 0.1)  UC Davis / Jancis Robinson / UK wine trade
 *  '100' — Parker 100-Point  (50–100, step 1)   Wine Advocate / Wine Spectator / Decanter
 *
 * Conversion uses piecewise-linear interpolation based on wine-expert consensus
 * anchor points (Wine Advocate descriptors, Jancis Robinson, UC Davis).
 * All scales map to a shared 0–100 normalized range for aggregation.
 */

const { CONSUMED_STATUSES } = require('../config/constants');

const SCALE_META = {
  '5':   { min: 1,  max: 5,   step: 0.1, label: 'Star Rating',      suffix: '★' },
  '20':  { min: 1,  max: 20,  step: 0.1, label: 'Davis 20-Point',   suffix: '/20' },
  '100': { min: 50, max: 100, step: 1,   label: 'Parker 100-Point', suffix: 'pts' },
};

const VALID_SCALES = Object.keys(SCALE_META);

/**
 * Expert-consensus anchor points mapping quality tiers across scales.
 * Each row: [5-star, 20-point, Parker 100-point, normalized 0–100].
 * Between anchors we interpolate linearly so the "interesting" ranges of
 * each scale align: e.g. Parker 82-100 maps to Stars 3.0-5.0, not 3.6-5.0.
 */
const ANCHORS = [
  // star, davis, parker, normalized
  [1.0,   8.0,   60,     0],
  [2.0,  12.0,   75,    25],
  [3.0,  14.5,   82,    50],
  [3.5,  16.0,   86,    62.5],
  [4.0,  17.5,   91,    75],
  [4.5,  19.0,   96,    87.5],
  [5.0,  20.0,  100,   100],
];

// Column indices into ANCHORS
const COL = { '5': 0, '20': 1, '100': 2, norm: 3 };

/**
 * Piecewise-linear interpolation: given value in column `fromCol`,
 * return the corresponding value in column `toCol`.
 */
function piecewise(value, fromCol, toCol) {
  // Clamp below first / above last anchor
  if (value <= ANCHORS[0][fromCol]) return ANCHORS[0][toCol];
  if (value >= ANCHORS[ANCHORS.length - 1][fromCol]) return ANCHORS[ANCHORS.length - 1][toCol];
  for (let i = 0; i < ANCHORS.length - 1; i++) {
    const lo = ANCHORS[i][fromCol];
    const hi = ANCHORS[i + 1][fromCol];
    if (value >= lo && value <= hi) {
      const t = (value - lo) / (hi - lo);
      return ANCHORS[i][toCol] + t * (ANCHORS[i + 1][toCol] - ANCHORS[i][toCol]);
    }
  }
  return ANCHORS[0][toCol]; // fallback (shouldn't reach)
}

/**
 * Convert a raw rating value + scale to a 0–100 normalized score.
 * Returns null if value is null/undefined/invalid.
 */
function toNormalized(value, scale) {
  if (value == null || isNaN(value)) return null;
  const v = Number(value);
  const col = COL[scale];
  if (col == null) return piecewise(v, COL['5'], COL.norm); // unknown → 5-star
  return piecewise(v, col, COL.norm);
}

/**
 * Convert a 0–100 normalized score back to a target scale value.
 * Returns null if normalized is null/undefined/invalid.
 */
function fromNormalized(normalized, targetScale) {
  if (normalized == null || isNaN(normalized)) return null;
  const n = Number(normalized);
  const col = COL[targetScale];
  const raw = col != null ? piecewise(n, COL.norm, col) : piecewise(n, COL.norm, COL['5']);
  const meta = SCALE_META[targetScale] || SCALE_META['5'];
  const precision = meta.step < 1 ? 10 : 1;
  return Math.round(raw * precision) / precision;
}

/**
 * Validate that a value is within the allowed range for a given scale.
 * Returns true if valid, false otherwise.
 */
function isValidRating(value, scale) {
  if (value == null || isNaN(value)) return false;
  const meta = SCALE_META[scale];
  if (!meta) return false;
  const v = Number(value);
  return v >= meta.min && v <= meta.max;
}

/**
 * Resolve the rating scale, validate the value, and return { rating, ratingScale }.
 * Returns { error } if the value is out of range for the resolved scale.
 * Use this instead of repeating the scale-resolve + isValidRating + parseFloat
 * pattern across route handlers.
 */
function resolveRating(rawRating, rawScale) {
  const ratingScale = rawScale && VALID_SCALES.includes(rawScale) ? rawScale : '5';
  if (rawRating === undefined || rawRating === null || rawRating === '') {
    return { rating: undefined, ratingScale };
  }
  if (!isValidRating(rawRating, ratingScale)) {
    return { error: `Rating is out of range for the ${ratingScale}-point scale`, ratingScale };
  }
  return { rating: parseFloat(rawRating), ratingScale };
}

// A stored rating as a number 0–100, or null for none: missing, empty, not a
// number, or 0 (a legacy "unrated", never a real score on any scale).
function normalizedOrNull(value, scale) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  const norm = toNormalized(n, scale || '5');
  return Number.isFinite(norm) ? norm : null;
}

/**
 * A bottle's own rating, normalised 0–100, or null when it has none: for a
 * bottle drunk (or gifted, sold) the rating given then, which is the final
 * verdict, else the rating on the bottle — also when the one given then
 * cannot be read. One rule for the statistics, the rating filters and the
 * rating sort (someone who rates only when drinking must still get a rating
 * distribution, and filters that find their bottles).
 */
function bottleRating(b) {
  if (!b) return null;
  if (CONSUMED_STATUSES.includes(b.status)) {
    const given = normalizedOrNull(b.consumedRating, b.consumedRatingScale);
    if (given != null) return given;
  }
  return normalizedOrNull(b.rating, b.ratingScale);
}

// The five rating bands of the statistics, and the band of a normalised
// rating: '0-20' holds up to 20, '21-40' everything above 20 up to 40, and
// so on — so a fractional rating such as 80.8 has exactly one band. The
// statistics count with it and the band filter selects with it, so a band's
// count and its list always agree.
const RATING_BANDS = ['0-20', '21-40', '41-60', '61-80', '81-100'];
const emptyBands = () => Object.fromEntries(RATING_BANDS.map((k) => [k, 0]));
const ratingBand = (n) => (n <= 20 ? '0-20' : n <= 40 ? '21-40' : n <= 60 ? '41-60' : n <= 80 ? '61-80' : '81-100');

/**
 * The bottles whose own rating (bottleRating) is within the request's limits:
 * minRating / maxRating (normalised 0–100, inclusive) and ratingBand (one of
 * RATING_BANDS — exactly the bottles the statistics count in it). A limit
 * that is not a number, or a band that does not exist, is ignored; with no
 * limit the same array comes back. One implementation for every list.
 * `ratingOf` reads a bottle's rating instead of bottleRating: the cellar list
 * passes services/drunkRatings.ratingWithDrunk when the member asks for the
 * ratings of the bottles they drank — the statistics never do.
 */
function filterByRating(bottles, { minRating, maxRating, ratingBand: band } = {}, ratingOf = bottleRating) {
  const num = (v) => (v == null || v === '' ? NaN : parseFloat(v));
  const min = num(minRating);
  const max = num(maxRating);
  const inBand = RATING_BANDS.includes(band) ? band : null;
  if (Number.isNaN(min) && Number.isNaN(max) && !inBand) return bottles;
  return bottles.filter((b) => {
    const r = ratingOf(b);
    if (r == null) return false;
    if (!Number.isNaN(min) && r < min) return false;
    if (!Number.isNaN(max) && r > max) return false;
    if (inBand && ratingBand(r) !== inBand) return false;
    return true;
  });
}

// ANCHORS/COL are exported for the analytics engine, which GENERATES a
// Mongo aggregation expression from the same anchor table so in-pipeline
// normalization can never drift from toNormalized — a parity test pins them.
module.exports = {
  SCALE_META, VALID_SCALES, ANCHORS, COL, toNormalized, fromNormalized, isValidRating, resolveRating,
  bottleRating, RATING_BANDS, emptyBands, ratingBand, filterByRating,
};
