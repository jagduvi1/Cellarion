/**
 * config/lightPalette — what colour a bottle is on the LEDs.
 *
 * WHY THIS TEST EXISTS:
 * A rack view on the lights must say what the screen says: the same bottle
 * reads "peak", "6 to 10 years" or "good" on both, so the tone rules are the
 * rack view's (frontend utils/rackLens.js; the frontend test
 * utils/rackLens.lightPalette.test.js holds the two files together). Every
 * tone has a colour a strip can show, a rack view is dim and a found bottle
 * bright, and a place behind another blinks.
 */
const {
  LENSES, AGE_BANDS, RATING_BANDS, MATURITY_TONES, TYPE_TONES, TONES,
  typeTone, maturityTone, ageTone, ratingTone, ledStyle,
} = require('./lightPalette');
const { validateFrame } = require('../utils/lightFrames');

test('the four views of the rack page', () => {
  expect(LENSES).toEqual(['type', 'maturity', 'age', 'rating']);
});

test('every tone a rule can give has an LED colour a frame accepts', () => {
  const tones = [...MATURITY_TONES, ...TYPE_TONES, ...AGE_BANDS.map((b) => b.tone), ...RATING_BANDS.map((b) => b.tone), 'none', 'locate'];
  for (const tone of tones) {
    expect(TONES[tone]).toBeDefined();
    const layer = { ...ledStyle(tone), leds: [[0, 0, 1]] };
    expect({ tone, problems: validateFrame({ layers: [layer] }) }).toEqual({ tone, problems: [] });
  }
});

test('a rack view is dim and steady, a found bottle bright and pulsing, a place behind another blinks', () => {
  expect(ledStyle('peak')).toEqual({ color: '00FF20', level: 35, effect: 'steady' });
  expect(ledStyle('none').level).toBeLessThan(ledStyle('peak').level);
  expect(ledStyle('locate')).toEqual({ color: 'FFFFFF', level: 100, effect: 'pulse' });
  expect(ledStyle('peak', { behind: true }).effect).toBe('blink');
  expect(ledStyle('locate', { behind: true }).effect).toBe('blink');
  expect(ledStyle('no-such-tone')).toEqual(ledStyle('none'));
});

test('the start colours of the drink window: violet, blue, green, amber, red, and dim white for no data', () => {
  expect(MATURITY_TONES.map((t) => TONES[t].color)).toEqual(['8000FF', '0040FF', '00FF20', 'FF8000', 'FF0000']);
  expect(TONES.none).toEqual({ color: 'FFFFFF', level: 12 });
});

describe('typeTone, as the rack draws a swatch', () => {
  test.each([
    ['a red', { type: 'red' }, 'red'],
    ['a white', { type: 'white' }, 'white'],
    ['a sparkling white', { type: 'sparkling' }, 'sparkling'],
    ['a sparkling rosé', { type: 'sparkling', colour: 'rosé' }, 'rosé'],
    ['a sparkling red', { type: 'sparkling', colour: 'red' }, 'red'],
    ['a red dessert wine keeps its style', { type: 'dessert', colour: 'red' }, 'dessert'],
    ['a fortified wine', { type: 'fortified' }, 'fortified'],
    ['a drink that is not wine', { type: 'red', nonWine: true }, 'other'],
    ['an untyped wine', {}, 'red'],
    ['a bottle still waiting for its wine', null, 'red'],
  ])('%s → %s', (_, wine, tone) => expect(typeTone(wine)).toBe(tone));
});

test('maturityTone: a phase, or none', () => {
  expect(maturityTone('not-ready')).toBe('not-ready');
  expect(maturityTone('declining')).toBe('declining');
  expect(maturityTone(null)).toBe('none');
  expect(maturityTone('ending')).toBe('none');
});

describe('ageTone in 2026', () => {
  test.each([
    ['2026', 'age0to2'], ['2027', 'age0to2'], ['2024', 'age0to2'], ['2023', 'age3to5'], ['2021', 'age3to5'],
    ['2020', 'age6to10'], ['2016', 'age6to10'], ['2015', 'age11to20'], ['2006', 'age11to20'], ['2005', 'age20plus'],
    ['1800', 'age20plus'], ['1799', 'none'], ['2028', 'none'], ['NV', 'none'], ['', 'none'], [undefined, 'none'], ['2015.5', 'none'],
  ])('%s → %s', (vintage, tone) => expect(ageTone(vintage, 2026)).toBe(tone));
});

describe('ratingTone on the shared 0–100 scale', () => {
  test.each([
    [100, 'ratingExcellent'], [85, 'ratingExcellent'], [84.9, 'ratingGood'], [70, 'ratingGood'],
    [69.9, 'ratingAverage'], [50, 'ratingAverage'], [49.9, 'ratingLow'], [0, 'ratingLow'],
    [null, 'none'], [undefined, 'none'], [Number.NaN, 'none'],
  ])('%s → %s', (normalized, tone) => expect(ratingTone(normalized)).toBe(tone));
});
