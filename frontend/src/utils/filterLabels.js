import { formatRating, fromNormalized } from './ratingUtils';
import { formatPrice } from './appLocale';
import { RATING_BAND_DEFS } from '../components/charts/chartHelpers';

// The six maturity buckets the bottle-list filter offers, in display order.
// 'none' = no maturity data. Mirrors backend MATURITY_FILTER_VALUES.
export const MATURITY_FILTER_OPTIONS = ['peak', 'early', 'late', 'declining', 'not-ready', 'none'];

// "Needs attention" — the combination almost every owner asks for: what
// should I drink before it fades.
export const NEEDS_ATTENTION = ['late', 'declining'];

// i18n key under maturity.* for each bucket.
export const MATURITY_I18N_KEY = {
  peak: 'maturity.peak', early: 'maturity.early', late: 'maturity.late',
  declining: 'maturity.declining', 'not-ready': 'maturity.notReady', none: 'maturity.noData',
};

// The maturity-counts bucket (GET /api/cellars/:id/maturity-counts) for each filter value.
export const MATURITY_STATS_KEY = {
  peak: 'peak', early: 'early', late: 'late', declining: 'declining',
  'not-ready': 'notReady', none: 'noProfile',
};

/**
 * The maturity filter is an array of buckets (multi-select, OR). Older saved
 * selections (sessionStorage / bookmarked URLs) carry one bucket as a string,
 * and a URL carries several comma-separated — normalise every shape.
 */
export function toMaturityArray(value) {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (typeof value === 'string' && value) return value.split(',').map(s => s.trim()).filter(Boolean);
  return [];
}

/**
 * Chip text for a rating range held as NORMALISED bounds (0–100 strings, the
 * wire format) rendered in the user's own scale: "3.5★ and up", "Up to 4.2★",
 * "3.5★ to 4.2★". Returns null when neither bound is set.
 */
/** A statistics rating band's name ("Excellent") for a key such as '81-100'; the key itself when unknown. */
export function ratingBandName(key, t) {
  const def = RATING_BAND_DEFS.find((d) => d.key === key);
  return def ? t(`statistics.ratingBands.${def.labelKey}`) : key;
}

export function ratingRangeLabel(t, minNorm, maxNorm, scale) {
  return rangeLabel(t, minNorm, maxNorm, (n) => formatRating(fromNormalized(n, scale), scale));
}

/** An amount of the price filter with its currency: "50 EUR", "12.5 EUR". */
export const priceText = (amount, currency) => `${formatPrice(amount, { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ${currency}`;

/**
 * The price filter of a bottle list when it is off. Its parts go together: the
 * currency and the bottles without a price mean something beside a bound only.
 */
export const NO_PRICE_RANGE = { minPrice: '', maxPrice: '', priceCurrency: '', includeUnpriced: '' };

/**
 * Chip text for a range of what was paid: "50 EUR and up", "20 EUR to 50 EUR",
 * and with `includeUnpriced` "20 EUR to 50 EUR, or no price". null when neither
 * bound is set.
 */
export function priceRangeLabel(t, min, max, currency, includeUnpriced) {
  const range = rangeLabel(t, min, max, (n) => priceText(n, currency));
  return range && includeUnpriced ? t('cellarDetail.priceChipOrNone', '{{range}}, or no price', { range }) : range;
}

function rangeLabel(t, min, max, fmt) {
  const isSet = (v) => v !== '' && v != null && !isNaN(Number(v));
  const text = (v) => fmt(Number(v));
  if (isSet(min) && isSet(max)) return t('cellarDetail.ratingChipRange', '{{min}} to {{max}}', { min: text(min), max: text(max) });
  if (isSet(min)) return t('cellarDetail.ratingChipMin', '{{value}} and up', { value: text(min) });
  if (isSet(max)) return t('cellarDetail.ratingChipMax', 'Up to {{value}}', { value: text(max) });
  return null;
}
