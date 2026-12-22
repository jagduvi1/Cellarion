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
  typeTone, maturityTone, ageTone, ratingTone, ledStyle, zoneStyle,
  MOVE_HUES, MOVE_HUE_NAMES, UNPAIRED_MOVE_NAME, MAX_PAIRED_MOVES, moveStyle,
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

test('each hue of a move has the name it is told by, and a move with no place to leave is a found bottle\'s white', () => {
  expect(MOVE_HUES.map((hex, i) => [hex, MOVE_HUE_NAMES[i]])).toEqual([
    ['FF0000', 'red'], ['00FF20', 'green'], ['0080FF', 'blue'], ['FFB000', 'amber'], ['FF00FF', 'magenta'], ['00FFFF', 'cyan'],
  ]);
  expect(MOVE_HUE_NAMES).toHaveLength(MAX_PAIRED_MOVES);
  expect(moveStyle(0, 'from')).toEqual({ color: 'FF0000', level: 100, effect: 'steady' });
  expect(moveStyle(0, 'to')).toEqual({ color: 'FF0000', level: 100, effect: 'pulse' });
  expect(moveStyle(null, 'to')).toEqual(ledStyle('locate'));
  expect(ledStyle('locate').color).toBe('FFFFFF');
  expect(UNPAIRED_MOVE_NAME).toBe('white');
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

describe('a rack zone on the LEDs', () => {
  test('the zone colours the rack page offers light as their hue at full saturation, dim and steady', () => {
    const lit = {
      '#2E7D32': '00FF0D', // green
      '#1565C0': '0077FF', // blue
      '#C62828': 'FF0000', // red
      '#6A1B9A': '9F00FF', // purple
      '#E65100': 'FF5A00', // orange
      '#00838F': '00EAFF', // teal
      '#9E9D24': 'FFFD00', // olive
      '#AD1457': 'FF0070', // pink
    };
    for (const [hex, color] of Object.entries(lit)) {
      expect({ hex, ...zoneStyle(hex) }).toEqual({ hex, color, level: TONES.red.level, effect: 'steady' });
    }
  });

  test('a grey, or a colour that is not one, lights a dim white; a place behind another blinks', () => {
    for (const hex of ['#808080', '#7f7f88', '', null, 'red', '#12345', '#GGGGGG', { $ne: 1 }]) {
      expect(zoneStyle(hex)).toEqual({ color: 'FFFFFF', level: TONES.none.level, effect: 'steady' });
    }
    expect(zoneStyle('2e7d32', { behind: true })).toEqual({ color: '00FF0D', level: TONES.red.level, effect: 'blink' });
  });

  test('every zone colour is one a frame accepts', () => {
    for (const hex of ['#2E7D32', '#000001', '#FFFFFE', '#123456']) {
      expect(validateFrame({ layers: [{ ...zoneStyle(hex), leds: [[0, 0, 1]] }] })).toEqual([]);
    }
  });
});
