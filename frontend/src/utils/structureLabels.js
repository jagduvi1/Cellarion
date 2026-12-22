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
