/**
 * The rack view's colours on the screen and on the cellar's lights tell the
 * same story.
 *
 * WHY THIS TEST EXISTS:
 * "Show on lights" colours each bottle on the LEDs by the rack view's own
 * rules, worked out on the server (backend config/lightPalette.js) because a
 * button or the AI connector has no screen to copy. The tone names and the
 * age and rating bands are written twice, here and there; this test reads the
 * backend file as it is and fails the moment a band edge, a year rule or a
 * tone name differs, or a wine type lights in another hue than the rack
 * draws it in. It lives on this side because Vite reads the backend's
 * CommonJS file without help (as locales/errorCodes.test.js does), while
 * Jest on the backend cannot load this ES module and its imports.
 */
import palette from '../../../backend/src/config/lightPalette.js';
import { AGE_BUCKETS, RATING_BUCKETS, MATURITY_STYLES, TYPE_LEGEND, LENSES, getLensStyle } from './rackLens';
import { toNormalized } from './ratingUtils';
import { swatchType } from './wineColour';

const toneOf = (style) => (style && style.key) || 'none';

test('the same four views', () => {
  expect(palette.LENSES).toEqual(LENSES);
});

test('the same age bands, edge for edge', () => {
  expect(palette.AGE_BANDS.map((b) => [b.max, b.tone])).toEqual(AGE_BUCKETS.map((b) => [b.max, b.key]));
});

test('the same rating bands, edge for edge', () => {
  expect(palette.RATING_BANDS.map((b) => [b.min, b.tone])).toEqual(RATING_BUCKETS.map((b) => [b.min, b.key]));
});

test('the same drink-window phases and wine types', () => {
  expect([...palette.MATURITY_TONES, 'none'].sort()).toEqual(Object.keys(MATURITY_STYLES).sort());
  expect([...palette.TYPE_TONES].sort()).toEqual(TYPE_LEGEND.map((e) => e.key).sort());
});

// The hue of a colour in degrees, or null for a grey.
const hueOf = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const spread = max - Math.min(r, g, b);
  if (!spread) return null;
  let h = (g - b) / spread;
  if (max === g) h = (b - r) / spread + 2;
  else if (max === b && max !== r) h = (r - g) / spread + 4;
  return (h * 60 + 360) % 360;
};

test('each wine type lights in the hue the rack draws it in', () => {
  for (const { key, fill } of TYPE_LEGEND) {
    const screen = hueOf(fill);
    // Not wine: grey on the screen, and a dim white on the LEDs.
    if (screen === null) {
      expect({ key, led: palette.TONES[key].color }).toEqual({ key, led: 'FFFFFF' });
      continue;
    }
    const led = hueOf(`#${palette.TONES[key].color}`);
    const apart = Math.min(Math.abs(screen - led), 360 - Math.abs(screen - led));
    expect({ key, withinTwentyDegrees: apart <= 20 }).toEqual({ key, withinTwentyDegrees: true });
  }
});

test('every vintage lands in the same age band, the year rules included', () => {
  const vintages = ['NV', '', 'abc', '2015.5', ...Array.from({ length: 240 }, (_, i) => String(1790 + i))];
  for (const year of [2026, 2031]) {
    for (const vintage of vintages) {
      expect({ year, vintage, tone: palette.ageTone(vintage, year) })
        .toEqual({ year, vintage, tone: toneOf(getLensStyle('age', { vintage }, year)) });
    }
  }
});

test('every rating on every scale lands in the same band', () => {
  const ratings = {
    5: Array.from({ length: 41 }, (_, i) => 1 + i / 10),
    20: Array.from({ length: 191 }, (_, i) => 1 + i / 10),
    100: Array.from({ length: 51 }, (_, i) => 50 + i),
  };
  for (const [scale, values] of Object.entries(ratings)) {
    for (const rating of [...values, null]) {
      const screen = toneOf(getLensStyle('rating', { rating, ratingScale: scale }));
      expect({ scale, rating, tone: palette.ratingTone(toNormalized(rating, scale)) }).toEqual({ scale, rating, tone: screen });
    }
  }
});

test('every wine gets the type the rack draws it in', () => {
  const wines = [null, {}, { nonWine: true, type: 'red' }, { type: 'mead' }];
  for (const type of ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified']) {
    for (const colour of [undefined, null, 'red', 'white', 'rosé']) wines.push({ type, colour });
  }
  for (const wine of wines) {
    // The rack falls back to red for an untyped wine and for a type it has no colour for.
    const drawn = swatchType(wine, 'red');
    expect({ wine, tone: palette.typeTone(wine) }).toEqual({ wine, tone: palette.TYPE_TONES.includes(drawn) ? drawn : 'red' });
  }
});
