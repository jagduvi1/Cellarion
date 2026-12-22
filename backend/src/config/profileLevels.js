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
 * The word is the level read coarsely, so the two never disagree: a level
 * written sets its word, and a word written without a level drops a level
 * that reads as another word (services/wineProfileOps applyProfilePatch). A
 * wine with no level reads as the step named like its word: medium is 3,
 * off-dry is 2, full, high and sweet are 5.
 */

const LEVEL_MIN = 1;
const LEVEL_MAX = 5;

// For each axis: its level field, the name of each step from 1 to 5, and the
// word each step reads as.
const AXES = Object.freeze({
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
});

const LEVEL_AXES = Object.freeze(Object.keys(AXES));
const LEVEL_FIELDS = Object.freeze(LEVEL_AXES.map((axis) => AXES[axis].field));

/** The level field of an axis: 'tannin' → 'tanninLevel'. */
const levelField = (axis) => AXES[axis].field;

/** A whole number from 1 to 5. */
const isLevel = (v) => Number.isInteger(v) && v >= LEVEL_MIN && v <= LEVEL_MAX;

/** The word a level reads as on the three-step vocabulary: ('tannin', 4) → 'medium'. */
const wordOfLevel = (axis, level) => AXES[axis].words[level - 1];

/** The name of a step: ('tannin', 4) → 'medium+'. */
const stepName = (axis, level) => AXES[axis].steps[level - 1];

/** The five steps of an axis as one line for a description: "1 low, 2 medium-, …". */
const stepsLine = (axis) => AXES[axis].steps.map((name, i) => `${i + 1} ${name}`).join(', ');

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
 * only where each is a level and reads as the word beside it: { bodyLevel: 4 }.
 * A level without its word, or one that reads as another word, is left out.
 */
function consistentLevels(profile) {
  const out = {};
  if (!profile || typeof profile !== 'object') return out;
  for (const axis of LEVEL_AXES) {
    const level = profile[AXES[axis].field];
    if (isLevel(level) && wordOfLevel(axis, level) === profile[axis]) out[AXES[axis].field] = level;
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
  stepName,
  stepsLine,
  levelParam,
  levelsForTools,
  consistentLevels,
};
