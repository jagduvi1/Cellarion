// Dates and numbers in the app's language, not the browser's. A member who
// picks Bokmål in an English browser reads 14.3.2024 and 1 234,5, as the
// translated text around them.
//
// The language alone is not enough: plain "en" means US English. The locale is
// the app language with the browser's region, so English in a Swedish browser
// gives en-SE (2024-03-14, "March"). A language that names its own region
// (pt-BR) keeps it. A pair Intl has no data for (nb-US) formats as the
// language: Intl itself falls back. Time zones stay the browser's.
//
// Call these instead of toLocaleDateString() and friends; the guard in
// appLocale.guard.test.js flags calls that leave the locale out.

// The instance src/i18n.js configures; importing that module here would pull
// its react-i18next set-up into every component test that mocks it.
import i18n from 'i18next';

function browserLanguage() {
  return typeof navigator !== 'undefined' ? navigator.language : undefined;
}

/** The locale to format with: the app language plus the browser's region ("en" + "sv-SE" → "en-SE"). */
export function appLocale(language = i18n.language, browser = browserLanguage()) {
  let lang;
  try {
    lang = new Intl.Locale(String(language || 'en').replace('_', '-'));
  } catch {
    return 'en';
  }
  if (lang.region) return lang.toString();
  try {
    const region = browser ? new Intl.Locale(browser).region : undefined;
    return region ? new Intl.Locale(lang, { region }).toString() : lang.toString();
  } catch {
    return lang.toString();
  }
}

// Formatters are costly to build and a list can draw hundreds of rows: one per
// locale and options, made once.
const formatters = new Map();
function formatter(Kind, locale, options) {
  const key = `${Kind.name}|${locale}|${JSON.stringify(options)}`;
  if (!formatters.has(key)) {
    let fmt;
    try { fmt = new Kind(locale, options); } catch { fmt = new Kind('en', options); }
    formatters.set(key, fmt);
  }
  return formatters.get(key);
}

// The fields toLocaleDateString(), toLocaleTimeString() and toLocaleString()
// fill in when the options name none of their own, so a call keeps its output
// shape when it moves here.
const DATE_FIELDS = ['weekday', 'year', 'month', 'day'];
const TIME_FIELDS = ['dayPeriod', 'hour', 'minute', 'second', 'fractionalSecondDigits'];
const DATE_DEFAULTS = { year: 'numeric', month: 'numeric', day: 'numeric' };
const TIME_DEFAULTS = { hour: 'numeric', minute: 'numeric', second: 'numeric' };

function withDefaults(options, required, defaults) {
  if (options.dateStyle || options.timeStyle) return options;
  if (required.some((field) => options[field] !== undefined)) return options;
  return { ...defaults, ...options };
}

function formatDateParts(value, options, locale, required, defaults) {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return formatter(Intl.DateTimeFormat, locale, withDefaults(options, required, defaults)).format(date);
}

/** A date, as toLocaleDateString() would write it in the app's locale. Empty for a missing or invalid date. */
export function formatDate(value, options = {}, locale = appLocale()) {
  return formatDateParts(value, options, locale, DATE_FIELDS, DATE_DEFAULTS);
}

/**
 * A calendar day with no time of day, such as a purchase date. A picked day is
 * stored as its UTC midnight, so it is read in UTC: in the browser's time zone
 * a member west of Greenwich would see the day before.
 */
export function formatDay(value, options = {}, locale = appLocale()) {
  return formatDate(value, { ...options, timeZone: 'UTC' }, locale);
}

/** A time of day, as toLocaleTimeString() would write it in the app's locale. */
export function formatTime(value, options = {}, locale = appLocale()) {
  return formatDateParts(value, options, locale, TIME_FIELDS, TIME_DEFAULTS);
}

/** A date and time, as a Date's toLocaleString() would write it in the app's locale. */
export function formatDateTime(value, options = {}, locale = appLocale()) {
  return formatDateParts(value, options, locale, [...DATE_FIELDS, ...TIME_FIELDS], { ...DATE_DEFAULTS, ...TIME_DEFAULTS });
}

/** When something takes place, without the seconds: "2 Jan 2027, 20:00". */
export const formatDayTime = (value) => formatDateTime(value, { dateStyle: 'medium', timeStyle: 'short' });

/** A number, as toLocaleString() would write it in the app's locale. Empty for null or undefined. */
export function formatNumber(value, options = {}, locale = appLocale()) {
  if (value === null || value === undefined) return '';
  return formatter(Intl.NumberFormat, locale, options).format(value);
}

// Øre when there are any, none on a whole amount: 1 234,50 and 850, not
// 1 234,5 or 850,00. A browser without trailingZeroDisplay writes 850,00.
const PRICE = { minimumFractionDigits: 2, maximumFractionDigits: 2, trailingZeroDisplay: 'stripIfInteger' };

/** An amount of money without its currency, in the app's locale: 1 234,50, 850. */
export function formatPrice(value, options = {}, locale = appLocale()) {
  return formatNumber(value, { ...PRICE, ...options }, locale);
}
