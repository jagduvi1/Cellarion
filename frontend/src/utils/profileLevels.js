/**
 * A tasting profile's structure on five steps: the frontend's copy of
 * backend/src/config/profileLevels.js (utils/profileLevels.backend.test.js
 * holds the two tables together).
 *
 * Body, tannin, acidity and sweetness each have a word ("full", "high",
 * "off-dry") and, once a wine is assessed that closely, a level from 1 to 5
 * beside it (aiProfile.bodyLevel, tanninLevel, acidityLevel, sweetnessLevel).
 * The word is the level read coarsely. A wine with no level shows the step
 * named like its word: medium is 3, off-dry is 2, full, high and sweet are 5.
 */

export const LEVEL_MIN = 1;
export const LEVEL_MAX = 5;

// For each axis: its level field, the name of each step from 1 to 5, and the
// word each step reads as.
export const AXES = {
  body: {
    field: 'bodyLevel',
    steps: ['light', 'medium-', 'medium', 'medium+', 'full'],
    words: ['light', 'medium', 'medium', 'medium', 'full'],
  },
  tannin: {
    field: 'tanninLevel',
    steps: ['low', 'medium-', 'medium', 'medium+', 'high'],
    words: ['low', 'medium', 'medium', 'medium', 'high'],
  },
  acidity: {
    field: 'acidityLevel',
    steps: ['low', 'medium-', 'medium', 'medium+', 'high'],
    words: ['low', 'medium', 'medium', 'medium', 'high'],
  },
  sweetness: {
    field: 'sweetnessLevel',
    steps: ['dry', 'off-dry', 'medium-dry', 'medium-sweet', 'sweet'],
    words: ['dry', 'off-dry', 'off-dry', 'sweet', 'sweet'],
  },
};

export const LEVEL_AXES = Object.keys(AXES);

/** A whole number from 1 to 5. */
export const isLevel = (v) => Number.isInteger(v) && v >= LEVEL_MIN && v <= LEVEL_MAX;

/** The name of a step: ('tannin', 4) → 'medium+'. */
export const stepName = (axis, level) => AXES[axis].steps[level - 1];

/** The word a level reads as: ('tannin', 4) → 'medium'. */
export const wordOfLevel = (axis, level) => AXES[axis].words[level - 1];

/**
 * The level stored for an axis, or null when the wine is not assessed that
 * closely (also when a stored value is no level, or reads as another word
 * than the one beside it).
 */
export function storedLevel(ap, axis) {
  if (!ap || typeof ap !== 'object') return null;
  const level = ap[AXES[axis].field];
  if (!isLevel(level)) return null;
  const word = typeof ap[axis] === 'string' ? ap[axis].trim().toLowerCase() : null;
  return word && wordOfLevel(axis, level) !== word ? null : level;
}

/**
 * The step an axis shows: its stored level, else the step named like its
 * word. Null when the axis is not set, or its word is none of the profile's
 * three ("medium+" or "medium-sweet" are steps, not words a profile stores).
 */
export function shownLevel(ap, axis) {
  const stored = storedLevel(ap, axis);
  if (stored) return stored;
  const word = ap && typeof ap[axis] === 'string' ? ap[axis].trim().toLowerCase() : null;
  if (!word || !AXES[axis].words.includes(word)) return null;
  return AXES[axis].steps.indexOf(word) + 1;
}

/** The translation key part of a step: 'medium+' → 'mediumPlus', 'off-dry' → 'offdry'. */
export const stepKey = (name) => name.replace(/\+$/, 'Plus').replace(/-$/, 'Minus').replace(/-/g, '');
