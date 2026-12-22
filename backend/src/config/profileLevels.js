/**
 * A tasting profile's structure on five steps.
 *
 * Body, tannin, acidity and sweetness each have a word on the profile's
 * three-step vocabulary (services/wineProfileOps PROFILE_ENUMS) and, once a
 * wine has been assessed that closely, a level from 1 to 5 beside it
 * (WineDefinition.aiProfile.bodyLevel, tanninLevel, acidityLevel,
 * sweetnessLevel). The steps are the ones a tasting grid uses: low,
 * medium(-), medium, medium(+), high, with light and full at the ends for
 * body, and for sweetness dry, off-dry, medium-dry, medium-sweet, sweet.
 *
 * The word is the level read coarsely, and each word covers a range of steps.
 * For body, tannin and acidity the ranges meet at steps 2 and 4: a taster who
 * calls a wine full on three steps often places it at medium(+) on five, so
 * medium(+) stands beside "medium" or "full", and medium(-) beside "light" or
 * "medium". Sweetness shares no step: a wine called dry is never off-dry.
 *
 * A level and a word that do not fit are never stored together
 * (services/wineProfileOps applyProfilePatch): a level written keeps a stored
 * word it fits and otherwise sets the word its step reads as, and a word
 * written without a level drops a stored level that does not fit it. A wine
 * with no level reads as the step named like its word: medium is 3, off-dry
 * is 2, full, high and sweet are 5.
 */

const LEVEL_MIN = 1;
const LEVEL_MAX = 5;

// For each axis: its level field, the name of each step from 1 to 5, the word
// each step reads as, and the steps each word covers (first to last).
const AXES = Object.freeze({
  body: {
    field: 'bodyLevel',
    steps: ['light', 'medium-', 'medium', 'medium+', 'full'],
    words: ['light', 'medium', 'medium', 'medium', 'full'],
    ranges: { light: [1, 2], medium: [2, 4], full: [4, 5] },
  },
  tannin: {
    field: 'tanninLevel',
    steps: ['low', 'medium-', 'medium', 'medium+', 'high'],
    words: ['low', 'medium', 'medium', 'medium', 'high'],
    ranges: { low: [1, 2], medium: [2, 4], high: [4, 5] },
  },
  acidity: {
    field: 'acidityLevel',
    steps: ['low', 'medium-', 'medium', 'medium+', 'high'],
    words: ['low', 'medium', 'medium', 'medium', 'high'],
    ranges: { low: [1, 2], medium: [2, 4], high: [4, 5] },
  },
  sweetness: {
    field: 'sweetnessLevel',
    steps: ['dry', 'off-dry', 'medium-dry', 'medium-sweet', 'sweet'],
    words: ['dry', 'off-dry', 'off-dry', 'sweet', 'sweet'],
    ranges: { dry: [1, 1], 'off-dry': [2, 3], sweet: [4, 5] },
  },
});

const LEVEL_AXES = Object.freeze(Object.keys(AXES));
const LEVEL_FIELDS = Object.freeze(LEVEL_AXES.map((axis) => AXES[axis].field));

/** The level field of an axis: 'tannin' → 'tanninLevel'. */
const levelField = (axis) => AXES[axis].field;

/** A whole number from 1 to 5. */
const isLevel = (v) => Number.isInteger(v) && v >= LEVEL_MIN && v <= LEVEL_MAX;

/** The word a level reads as on the three-step vocabulary: ('tannin', 4) → 'medium'. */
const wordOfLevel = (axis, level) => AXES[axis].words[level - 1];

/** Whether a level may stand beside a word: ('body', 4, 'full') → true, ('sweetness', 2, 'dry') → false. */
function levelFitsWord(axis, level, word) {
  const { ranges } = AXES[axis];
  if (typeof word !== 'string' || !Object.hasOwn(ranges, word)) return false;
  return level >= ranges[word][0] && level <= ranges[word][1];
}

/** The words a level may stand beside: ('body', 4) → ['medium', 'full']. */
const wordsOfLevel = (axis, level) => Object.keys(AXES[axis].ranges).filter((word) => levelFitsWord(axis, level, word));

/** The word a level is stored beside: the given word where the level fits it, else the word its step reads as. */
const wordBesideLevel = (axis, level, word) => (levelFitsWord(axis, level, word) ? word : wordOfLevel(axis, level));

/** The name of a step: ('tannin', 4) → 'medium+'. */
const stepName = (axis, level) => AXES[axis].steps[level - 1];

/** The five steps of an axis as one line for a description: "1 low, 2 medium-, …". */
const stepsLine = (axis) => AXES[axis].steps.map((name, i) => `${i + 1} ${name}`).join(', ');

/** The steps each word of an axis covers as one line for a description: "low 1 to 2, medium 2 to 4, high 4 to 5". */
const rangesLine = (axis) => Object.entries(AXES[axis].ranges)
  .map(([word, [first, last]]) => (first === last ? `${word} ${first}` : `${word} ${first} to ${last}`))
  .join(', ');

/** The MCP name of an axis's level: 'tannin' → 'tannin_level'. */
const levelParam = (axis) => `${axis}_level`;

/**
 * The four levels of a stored profile under the names the MCP tools use:
 * { body_level: 4, tannin_level: null, … }, null where none is set.
 */
const levelsForTools = (ap) => Object.fromEntries(
  LEVEL_AXES.map((axis) => [levelParam(axis), isLevel(ap?.[AXES[axis].field]) ? ap[AXES[axis].field] : null]),
);

/**
 * The levels of a profile that came from outside (the registry bridge), kept
 * only where each is a level and fits the word beside it: { bodyLevel: 4 }.
 * A level without its word, or one that does not fit it, is left out.
 */
function consistentLevels(profile) {
  const out = {};
  if (!profile || typeof profile !== 'object') return out;
  for (const axis of LEVEL_AXES) {
    const level = profile[AXES[axis].field];
    if (isLevel(level) && levelFitsWord(axis, level, profile[axis])) out[AXES[axis].field] = level;
  }
  return out;
}

module.exports = {
  LEVEL_MIN,
  LEVEL_MAX,
  AXES,
  LEVEL_AXES,
  LEVEL_FIELDS,
  levelField,
  isLevel,
  wordOfLevel,
  levelFitsWord,
  wordsOfLevel,
  wordBesideLevel,
  stepName,
  stepsLine,
  rangesLine,
  levelParam,
  levelsForTools,
  consistentLevels,
};
