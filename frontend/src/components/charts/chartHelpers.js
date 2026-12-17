import { fromNormalized, formatRating, formatDelta, SCALE_META } from '../../utils/ratingUtils';
import { formatNumber } from '../../utils/appLocale';
import { Hourglass, Minus, Sun, Sunrise, Sunset, TriangleAlert } from 'lucide-react';

// ── Color palette ─────────────────────────────────────────────────────────────
// Wine types: the --wine-<type>-strong tokens, so the charts follow the theme.
// Used in style props only (an SVG fill or stroke attribute can't read a
// CSS variable everywhere).
export const TYPE_COLORS = {
  red:       'var(--wine-red-strong)',
  white:     'var(--wine-white-strong)',
  'ros\u00e9':    'var(--wine-rose-strong)',
  sparkling: 'var(--wine-sparkling-strong)',
  dessert:   'var(--wine-dessert-strong)',
  fortified: 'var(--wine-fortified-strong)',
  other:     '#9A9A9A', // the non-wine category (cider, beer, spirits)
  // Bottles without a wine definition (pending review). Mid-gray on purpose:
  // distinct from the themed track colour in both light and dark mode, so it
  // never reads as a gap in the ring.
  unknown:   '#B8B2A6',
};

export const REASON_COLORS = {
  drank:  '#7A1E2D',
  gifted: '#5B8DB8',
  sold:   '#D4A373',
  other:  '#8A8580',
};

export const COUNTRY_COLORS = [
  '#7A1E2D', '#8C2A3A', '#A03648', '#621826', '#4D1220',
  '#D4A373', '#C49363', '#B48353', '#A47343', '#946333',
  '#5B8DB8', '#4B7DA8', '#3B6D98', '#2B5D88', '#1B4D78',
];

export const GRAPE_COLORS = [
  '#C0504D', '#B0403D', '#A0302D', '#90201D', '#80100D',
  '#E8A0B0', '#D890A0', '#C88090', '#B87080', '#A86070',
  '#8B6A9A', '#7B5A8A', '#6B4A7A', '#5B3A6A', '#4B2A5A',
];

export const GRADE_COLORS = { A: '#2D7A45', B: '#D4C87A', C: '#D4A373', D: '#C0504D', F: '#9A2020' };

// The drink-window phases, most urgent first, with the colour every maturity
// chart on the Statistics page gives them. `key` is the bucket in the stats
// payload; `filter` is the value the bottle list's ?maturity= filter takes
// for it (utils/filterLabels.js MATURITY_FILTER_OPTIONS).
export const MATURITY_PHASES = [
  { key: 'declining', filter: 'declining', color: '#C94040', icon: TriangleAlert },
  { key: 'late',      filter: 'late',      color: '#D4A070', icon: Sunset },
  { key: 'peak',      filter: 'peak',      color: '#7A1E2D', icon: Sun },
  { key: 'early',     filter: 'early',     color: '#7aade0', icon: Sunrise },
  { key: 'notReady',  filter: 'not-ready', color: '#5B8DB8', icon: Hourglass },
  { key: 'noProfile', filter: 'none',      color: '#3a3a3a', icon: Minus },
];

// The Regret Index's bands and their colours, shared by its card and the
// per-cellar table so a percentage reads the same in both.
export const REGRET_LEVEL_COLORS = {
  critical: '#C94040',
  warning:  '#D4A070',
  mild:     '#D4C87A',
  great:    '#7A1E2D',
};

export function regretLevel(regretIndex) {
  return regretIndex >= 30 ? 'critical'
    : regretIndex >= 15 ? 'warning'
    : regretIndex > 0 ? 'mild'
    : 'great';
}

export const RATING_BAND_DEFS = [
  { key: '81-100', labelKey: 'excellent', color: '#7A1E2D' },
  { key: '61-80',  labelKey: 'veryGood', color: '#D4C87A' },
  { key: '41-60',  labelKey: 'good',      color: '#D4A070' },
  { key: '21-40',  labelKey: 'fair',      color: '#C08050' },
  { key: '0-20',   labelKey: 'poor',      color: '#C0504D' },
];

// ── Helpers ───────────────────────────────────────────────────────────────────
export function fmt(n) {
  if (n == null) return '\u2014';
  return formatNumber(n);
}

/**
 * Format a normalized 0-100 rating for display in the user's preferred scale.
 */
export function fmtRating(normalized, targetScale) {
  if (normalized == null) return '\u2014';
  const scale = SCALE_META[targetScale] ? targetScale : '5';
  const converted = fromNormalized(normalized, scale);
  return formatRating(converted, scale);
}

/**
 * Format a normalized delta for display in the user's preferred scale.
 */
export function fmtDelta(normalizedDelta, targetScale) {
  if (normalizedDelta == null) return '\u2014';
  const scale = SCALE_META[targetScale] ? targetScale : '5';
  return formatDelta(normalizedDelta, scale);
}

/**
 * Return a tooltip string for a rating band in the user's preferred scale.
 */
export function bandSub(bandKey, targetScale) {
  const scale = SCALE_META[targetScale] ? targetScale : '5';
  const [lo, hi] = bandKey.split('-').map(Number);
  const meta = SCALE_META[scale];
  const prec = meta.step < 1 ? 1 : 0;
  const loVal = fromNormalized(lo, scale);
  const hiVal = fromNormalized(hi, scale);
  return `${loVal.toFixed(prec)}\u2013${hiVal.toFixed(prec)}${meta.suffix}`;
}

export function fmtCurrency(amount, currency) {
  if (!amount && amount !== 0) return '\u2014';
  if (amount === 0) return '\u2014';
  try {
    return formatNumber(amount, {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    });
  } catch {
    return `${currency} ${fmt(amount)}`;
  }
}

/**
 * The address of the bottle list a chart segment opens. Bottles still in the
 * cellar open in the cellar view of `cellarId` (with scope 'owned' it spans
 * every cellar the member owns), which has the filters, sorting and photos a
 * separate drill-down list would not. A history filter (status, consumedYear)
 * opens /bottles: the cellar view does not show drunk bottles.
 */
export function filteredBottlesUrl(params, { cellarId, scope } = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '') continue;
    qs.set(k, String(v));
  }
  const consumed = 'status' in params || 'consumedYear' in params;
  if (!consumed && cellarId) {
    if (scope) qs.set('scope', scope);
    return `/cellars/${cellarId}?${qs.toString()}`;
  }
  return `/bottles?${qs.toString()}`;
}

export function fmtDays(days, t) {
  if (days === null || days === undefined) return '\u2014';
  if (days < 0) return t('statistics.days.overdue', { count: Math.abs(days) });
  if (days === 0) return t('statistics.days.today');
  return t('statistics.days.left', { count: days });
}
