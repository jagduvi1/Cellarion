import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { swatchType, wineTypeLabel, recordedColour, isStyleType, colourLabel, WINE_COLOURS, STYLE_TYPES, WINE_TYPE_STRONG, RACK_COLOURS } from './wineColour';
import en from '../locales/en/translation.json';

// The app's t(): the inline fallback, like every component test mocks it.
const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);

describe('recordedColour', () => {
  test('only a sparkling, dessert or fortified wine carries one', () => {
    expect(recordedColour({ type: 'sparkling', colour: 'rosé' })).toBe('rosé');
    expect(recordedColour({ type: 'fortified', colour: 'white' })).toBe('white');
    // The type already is the colour — a stray value is not read.
    expect(recordedColour({ type: 'white', colour: 'rosé' })).toBeNull();
    expect(recordedColour({ type: 'sparkling', colour: null })).toBeNull();
    expect(recordedColour({ type: 'sparkling', colour: 'orange' })).toBeNull();
    expect(recordedColour(null)).toBeNull();
  });
});

describe('swatchType', () => {
  test('a sparkling rosé or red is drawn in its colour (the ticket)', () => {
    expect(swatchType({ type: 'sparkling', colour: 'rosé' })).toBe('rosé');
    expect(swatchType({ type: 'sparkling', colour: 'red' })).toBe('red');
  });

  test('a white or colourless sparkling keeps the sparkling swatch', () => {
    expect(swatchType({ type: 'sparkling', colour: 'white' })).toBe('sparkling');
    expect(swatchType({ type: 'sparkling' })).toBe('sparkling');
  });

  test('dessert and fortified keep their own swatches whatever their colour', () => {
    expect(swatchType({ type: 'dessert', colour: 'white' })).toBe('dessert');
    expect(swatchType({ type: 'fortified', colour: 'red' })).toBe('fortified');
  });

  test('still wines are unchanged, and the caller\'s fallback covers an untyped wine', () => {
    expect(swatchType({ type: 'red' })).toBe('red');
    expect(swatchType({ type: 'rosé', colour: 'red' })).toBe('rosé');
    expect(swatchType({}, 'red')).toBe('red');
    expect(swatchType(null, 'red')).toBe('red');
    expect(swatchType(undefined)).toBeNull();
  });
});

describe('the Other category (a drink that is not wine)', () => {
  test('draws its own neutral swatch, whatever type it was typed with', () => {
    expect(swatchType({ type: 'sparkling', nonWine: true })).toBe('other');
    expect(swatchType({ type: null, nonWine: true }, 'red')).toBe('other');
    expect(swatchType({ type: 'sparkling', nonWine: false })).toBe('sparkling');
  });

  test('reads "Other", never the old wine type', () => {
    expect(wineTypeLabel({ type: 'sparkling', nonWine: true }, t)).toBe('Other');
    expect(wineTypeLabel({ type: null, nonWine: true }, t)).toBe('Other');
    expect(en.statistics.typeLabels.other).toBe('Other');
  });
});

describe('wineTypeLabel', () => {
  test('one phrase per style and colour', () => {
    expect(wineTypeLabel({ type: 'sparkling', colour: 'rosé' }, t)).toBe('Sparkling rosé');
    expect(wineTypeLabel({ type: 'dessert', colour: 'red' }, t)).toBe('Red dessert wine');
    expect(wineTypeLabel({ type: 'fortified', colour: 'white' }, t)).toBe('White fortified wine');
  });

  test('the plain type otherwise; null for an untyped wine', () => {
    expect(wineTypeLabel({ type: 'sparkling' }, t)).toBe('Sparkling');
    expect(wineTypeLabel({ type: 'red', colour: 'rosé' }, t)).toBe('Red');
    expect(wineTypeLabel({}, t)).toBeNull();
  });

  test('every combination has a translation key', () => {
    const seen = [];
    const spy = (key, fallback) => { seen.push(key); return fallback; };
    for (const type of STYLE_TYPES) {
      for (const colour of WINE_COLOURS) wineTypeLabel({ type, colour }, spy);
    }
    expect(seen).toHaveLength(9);
    expect(seen.every((k) => k.startsWith('wineColour.combined.'))).toBe(true);
  });

  test('en ships every combined label the helper asks for', () => {
    for (const type of STYLE_TYPES) {
      for (const colour of WINE_COLOURS) {
        expect(en.wineColour.combined[type][colour]).toEqual(wineTypeLabel({ type, colour }, t));
      }
    }
  });
});

test('isStyleType and colourLabel', () => {
  expect(STYLE_TYPES.every(isStyleType)).toBe(true);
  expect(isStyleType('rosé')).toBe(false);
  expect(colourLabel('rosé', t)).toBe('Rosé');
});

describe('WINE_TYPE_STRONG', () => {
  // The JavaScript views can't read CSS variables, so they keep a copy of the
  // strong colours. It must match the tokens, or the racks and the dots drift.
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.css'), 'utf8');
  const darkAt = css.indexOf('[data-theme="dark"]');
  const tokens = (block) => Object.fromEntries(
    [...block.matchAll(/--wine-([a-z]+)-strong:\s*(#[0-9a-fA-F]{6})/g)].map(([, type, hex]) => [type, hex.toLowerCase()]),
  );
  const fromTable = (set) => Object.fromEntries(
    Object.entries(set).filter(([type]) => type !== 'other').map(([type, hex]) => [type.replace('é', 'e'), hex.toLowerCase()]),
  );

  test.each(['light', 'dark'])('the %s set matches the tokens in index.css', (theme) => {
    const block = theme === 'light' ? css.slice(0, darkAt) : css.slice(darkAt);
    expect(fromTable(WINE_TYPE_STRONG[theme])).toEqual(tokens(block));
  });

  test('every rack colour has a darker outline and a readable label', () => {
    for (const { fill, stroke, text } of Object.values(RACK_COLOURS)) {
      expect(stroke).not.toBe(fill);
      expect(['#ffffff', '#2B2B2B']).toContain(text);
    }
    expect(RACK_COLOURS.red.text).toBe('#ffffff');
    expect(RACK_COLOURS.white.text).toBe('#2B2B2B');
  });
});
