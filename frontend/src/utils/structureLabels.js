/**
 * A tasting profile's structure (body, tannin, acidity, sweetness) as labels
 * in the reader's language.
 *
 * The profile stores codes ("full", "high", "off-dry"). Each body, tannin and
 * acidity level has a key of its own rather than a value dropped into a
 * template, because the adjective agrees with its noun in many languages:
 * Norwegian writes "høyt garvestoff" but "høy syre", so one shared "High"
 * cannot be right in both.
 *
 * A wine assessed on five steps (utils/profileLevels) reads as its step:
 * "medium(+) tannin" where the word alone would say "medium" or "high".
 *
 * A value outside the known scale (a hand-edited record) reads as the English
 * phrase the pages built before, so nothing goes blank.
 */
import { storedLevel, stepName, stepKey } from './profileLevels';

const LEVELS = {
  body: ['light', 'medium', 'full'],
  tannin: ['low', 'medium', 'high'],
  acidity: ['low', 'medium', 'high'],
};

const FALLBACK = {
  body: (v) => `${v}-bodied`,
  tannin: (v) => `${v} tannin`,
  acidity: (v) => `${v} acidity`,
};

const SWEETNESS = ['dry', 'off-dry', 'sweet'];

const code = (v) => String(v).trim().toLowerCase();
const firstUpper = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * @param {object|null|undefined} ap  the wine's aiProfile
 * @param {Function} t  i18next's t
 * @returns {string[]} body, tannin, acidity and sweetness, in that order, the ones set
 */
export function structureLabels(ap, t) {
  if (!ap || typeof ap !== 'object') return [];
  const labels = [];
  for (const field of ['body', 'tannin', 'acidity']) {
    if (!ap[field]) continue;
    const level = storedLevel(ap, field);
    const v = level ? stepName(field, level) : code(ap[field]);
    labels.push(level || LEVELS[field].includes(v)
      ? t(`somm.profile.structure.${field}.${stepKey(v)}`)
      : FALLBACK[field](ap[field]));
  }
  if (ap.sweetness) {
    const level = storedLevel(ap, 'sweetness');
    const v = level ? stepName('sweetness', level) : code(ap.sweetness);
    labels.push(level || SWEETNESS.includes(v)
      ? t(`somm.profile.value.${stepKey(v)}`)
      : String(ap.sweetness));
  }
  return labels;
}

/**
 * The one line a visitor who is not signed in gets in place of the fields
 * ("full-bodied, high tannin, high acidity, dry"; styleSentence in the
 * backend's services/registryTiering), in the reader's language. Still one
 * label. A line with a part that is not known stays the English it is.
 *
 * @param {string} style
 * @param {Function} t  i18next's t
 * @returns {string}
 */
export function styleLabel(style, t) {
  const fields = {};
  for (const part of style.split(', ')) {
    const [, body, level, axis] = part.match(/^(?:(.+)-bodied|(.+) (tannin|acidity))$/) || [];
    const field = body ? 'body' : axis || 'sweetness';
    const value = body || level || part;
    const known = field === 'sweetness' ? SWEETNESS : LEVELS[field];
    if (fields[field] || !known.includes(value)) return firstUpper(style);
    fields[field] = value;
  }
  // Words after the first go on inside the line.
  return structureLabels(fields, t).map((label, i) => (i ? label.charAt(0).toLowerCase() + label.slice(1) : firstUpper(label))).join(', ');
}
