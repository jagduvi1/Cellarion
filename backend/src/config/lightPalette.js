/**
 * Cellar lights: the colour of a bottle on the LEDs.
 *
 * A bottle becomes a TONE (its drink-window phase, its wine type, its age
 * band, its rating band, or `locate` for a bottle someone is looking for),
 * and a tone becomes an LED colour and level from the one table below.
 *
 * The tone names and the age and rating bands are the rack view's "Color by"
 * (frontend/src/utils/rackLens.js, which points back here). The COLOURS are
 * not the screen's: those are chosen to read on a wood background and look
 * pale on an LED, so these are saturated, picked for a strip behind bottles.
 * A wine type keeps the HUE the rack draws it in, so a blue slot on the
 * screen is a blue light on the shelf. The frontend test
 * utils/rackLens.lightPalette.test.js reads this file and fails when a band
 * edge, a tone name or a wine type's hue drifts from rackLens.js.
 *
 * Pure data and pure functions, no require: the frontend test imports this
 * file as it is, without the backend's packages.
 */

// The four "Color by" views.
const LENSES = Object.freeze(['type', 'maturity', 'age', 'rating']);

// Years since the vintage, young to old: the first band whose `max` the age
// does not pass. rackLens.js AGE_BUCKETS.
const AGE_BANDS = Object.freeze([
  { max: 2, tone: 'age0to2' },
  { max: 5, tone: 'age3to5' },
  { max: 10, tone: 'age6to10' },
  { max: 20, tone: 'age11to20' },
  { max: Infinity, tone: 'age20plus' },
]);
// A year outside these reads as no vintage (rackLens.js ageStyle).
const OLDEST_VINTAGE = 1800;

// The rating on the shared 0–100 scale (utils/ratingUtils toNormalized), high
// to low: the first band whose `min` it reaches. rackLens.js RATING_BUCKETS.
const RATING_BANDS = Object.freeze([
  { min: 85, tone: 'ratingExcellent' },
  { min: 70, tone: 'ratingGood' },
  { min: 50, tone: 'ratingAverage' },
  { min: 0, tone: 'ratingLow' },
]);

const MATURITY_TONES = Object.freeze(['not-ready', 'early', 'peak', 'late', 'declining']);
const TYPE_TONES = Object.freeze(['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified', 'other']);

// A rack view is dim: it is a glance at a whole rack, often in a dark cellar,
// on a power budget. A bottle someone is looking for is bright and pulses.
const LENS_LEVEL = 35;
const NONE_LEVEL = 12;

// tone → { color: RRGGBB, level: 1–100 }.
const TONES = Object.freeze({
  // Drink window
  'not-ready': { color: '8000FF', level: LENS_LEVEL }, // violet
  early: { color: '0040FF', level: LENS_LEVEL }, // blue
  peak: { color: '00FF20', level: LENS_LEVEL }, // green
  late: { color: 'FF8000', level: LENS_LEVEL }, // amber
  declining: { color: 'FF0000', level: LENS_LEVEL }, // red
  // No data, in every view: dim white.
  none: { color: 'FFFFFF', level: NONE_LEVEL },
  // Wine type
  red: { color: 'FF0018', level: LENS_LEVEL },
  white: { color: 'FFD060', level: LENS_LEVEL },
  'rosé': { color: 'FF2080', level: LENS_LEVEL },
  sparkling: { color: '0080FF', level: LENS_LEVEL },
  dessert: { color: 'FFB000', level: LENS_LEVEL },
  fortified: { color: '8000FF', level: LENS_LEVEL },
  other: { color: 'FFFFFF', level: NONE_LEVEL }, // not wine
  // Bottle age: one step of hue for each band, cyan for the youngest to
  // magenta for the oldest (a ramp of one blue in brightness does not read
  // on an LED).
  age0to2: { color: '00FFFF', level: LENS_LEVEL },
  age3to5: { color: '0080FF', level: LENS_LEVEL },
  age6to10: { color: '0000FF', level: LENS_LEVEL },
  age11to20: { color: '8000FF', level: LENS_LEVEL },
  age20plus: { color: 'FF00FF', level: LENS_LEVEL },
  // My rating
  ratingExcellent: { color: '00FF20', level: LENS_LEVEL },
  ratingGood: { color: 'A0FF00', level: LENS_LEVEL },
  ratingAverage: { color: 'FFB000', level: LENS_LEVEL },
  ratingLow: { color: 'FF0000', level: LENS_LEVEL },
  // A bottle someone is looking for.
  locate: { color: 'FFFFFF', level: 100 },
});

/**
 * The tone of a wine in the type view, as the rack draws its swatch
 * (frontend utils/wineColour.js swatchType with the racks' fallback 'red'):
 * a drink that is not wine is `other`, a sparkling rosé or red takes its
 * colour, an untyped wine (or a bottle still waiting for its wine) is `red`.
 */
function typeTone(wine) {
  if (!wine) return 'red';
  if (wine.nonWine === true) return 'other';
  if (wine.type === 'sparkling' && (wine.colour === 'rosé' || wine.colour === 'red')) return wine.colour;
  return TYPE_TONES.includes(wine.type) ? wine.type : 'red';
}

/** The tone of a drink-window phase (utils/maturityUtils classifyMaturity); `none` without one. */
function maturityTone(phase) {
  return MATURITY_TONES.includes(phase) ? phase : 'none';
}

/** The age band of a vintage in `currentYear`; `none` for NV or a year that is not one. */
function ageTone(vintage, currentYear = new Date().getFullYear()) {
  const year = Number(vintage);
  if (!Number.isInteger(year) || year < OLDEST_VINTAGE || year > currentYear + 1) return 'none';
  const age = Math.max(0, currentYear - year);
  return AGE_BANDS.find((band) => age <= band.max).tone;
}

/** The rating band of a rating on the shared 0–100 scale; `none` without a rating. */
function ratingTone(normalized) {
  if (normalized === null || normalized === undefined || Number.isNaN(Number(normalized))) return 'none';
  const band = RATING_BANDS.find((b) => Number(normalized) >= b.min);
  return band ? band.tone : 'none';
}

/**
 * How a tone lights: { color, level, effect }. A rack view is steady and a
 * located bottle pulses; a place `behind` another (the back bottle of a
 * two-deep shelf) blinks, so the two can be told apart.
 */
function ledStyle(tone, { behind = false } = {}) {
  const { color, level } = TONES[tone] || TONES.none;
  let effect = tone === 'locate' ? 'pulse' : 'steady';
  if (behind) effect = 'blink';
  return { color, level, effect };
}

/**
 * How a rack zone lights: { color, level, effect }. A zone's colour is a
 * member's own pick for the rack page (#rrggbb, e.g. #2E7D32), pale on an
 * LED, so it lights as its hue at full saturation, at a rack view's level. A
 * grey, or a colour that is not one, lights a dim white. A place `behind`
 * another blinks, as in ledStyle.
 */
function zoneStyle(hex, { behind = false } = {}) {
  const effect = behind ? 'blink' : 'steady';
  const found = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  const rgb = found ? [0, 2, 4].map((i) => parseInt(found[1].slice(i, i + 2), 16)) : null;
  const max = rgb ? Math.max(...rgb) : 0;
  const min = rgb ? Math.min(...rgb) : 0;
  if (!rgb || max - min < 24) return { color: TONES.none.color, level: NONE_LEVEL, effect };
  const color = rgb
    .map((c) => Math.round(((c - min) / (max - min)) * 255).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return { color, level: LENS_LEVEL, effect };
}

// The colours of a move's two ends, one hue for each move that has a place to
// leave, so a bottle's place and the place it goes to can be told from the
// others'. Six hues that stay apart on an LED (saturated, one step of hue
// each): at most six such pairs in a scene. A scene may hold twelve places in
// all (a full case put in a rack): those with nothing to leave are all white.
const MOVE_HUES = Object.freeze(['FF0000', '00FF20', '0080FF', 'FFB000', 'FF00FF', '00FFFF']);
// What to call each hue, in the same order, and the colour of a move with no
// place to leave: the MCP tool light_places names a move's colour with these.
const MOVE_HUE_NAMES = Object.freeze(['red', 'green', 'blue', 'amber', 'magenta', 'cyan']);
const UNPAIRED_MOVE_NAME = 'white';
const MAX_PAIRED_MOVES = MOVE_HUES.length;
const MAX_MOVES = 12;

/**
 * How one end of a move lights: { color, level, effect }. The place a bottle
 * leaves is steady and the place it goes to pulses, both in the move's hue
 * (`hue`, from 0). A move with no place to leave (`hue` null: a bottle about
 * to be put in a rack) is the located bottle's white pulse. A place `behind`
 * another blinks, as in ledStyle: the hue still pairs the two ends.
 */
function moveStyle(hue, end, { behind = false } = {}) {
  if (hue === null) return ledStyle('locate', { behind });
  const color = MOVE_HUES[hue % MOVE_HUES.length];
  const effect = behind ? 'blink' : (end === 'to' ? 'pulse' : 'steady');
  return { color, level: 100, effect };
}

module.exports = {
  MOVE_HUES,
  MOVE_HUE_NAMES,
  UNPAIRED_MOVE_NAME,
  MAX_PAIRED_MOVES,
  MAX_MOVES,
  moveStyle,
  LENSES,
  AGE_BANDS,
  OLDEST_VINTAGE,
  RATING_BANDS,
  MATURITY_TONES,
  TYPE_TONES,
  TONES,
  typeTone,
  maturityTone,
  ageTone,
  ratingTone,
  ledStyle,
  zoneStyle,
};
