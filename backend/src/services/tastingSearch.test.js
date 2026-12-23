/**
 * What counts as "the text stands in there" when a member searches their
 * tastings (services/tastingSearch). Which wines a search may know of is
 * pinned end to end in services/tastingSearch.mongo.test.js.
 */
jest.mock('../utils/normalize', () => {
  const actual = jest.requireActual('../utils/normalize');
  return { ...actual, normalizeString: jest.fn(actual.normalizeString) };
});

const { textMatcher } = require('./tastingSearch');
const { normalizeString } = require('../utils/normalize');
const { LIMITS } = require('../config/tastings');

test('case, accents, punctuation and dashes do not matter', () => {
  expect(textMatcher('chateau')('Château Margaux')).toBe(true);
  expect(textMatcher('SAINT EMILION')('Clos Fourtet Saint-Émilion')).toBe(true);
  expect(textMatcher('saint-émilion')('Saint Emilion Grand Cru')).toBe(true);
  expect(textMatcher("l'ermita")('L’Ermita')).toBe(true);
  expect(textMatcher('  barolo ')('Barolo night')).toBe(true);
  expect(textMatcher('barolo night')('Barolo')).toBe(false);
});

test('nothing typed is no search; what is no text is nothing typed', () => {
  for (const nothing of ['', '   ', undefined, null, ['barolo'], { $gt: '' }, 7]) expect(textMatcher(nothing)).toBeNull();
});

test('a text of another script, or of signs alone, is found where it stands and not everywhere', () => {
  expect(textMatcher('токай')('Вечер: Токай')).toBe(true);
  expect(textMatcher('токай')('Barolo night')).toBe(false);
  expect(textMatcher('!?')('Barolo night')).toBe(false);
  expect(textMatcher('!?')('Which one!?')).toBe(true);
  expect(textMatcher('–')('Barolo night')).toBe(false);
  expect(textMatcher('–')('Barolo – Barbaresco')).toBe(true);
});

test('a text that mixes another script with a year or a Latin letter is looked for whole, not by what is left of it', () => {
  expect(textMatcher('токай 2016')('Barolo 2016')).toBe(false);
  expect(textMatcher('Вино a')('Barolo night')).toBe(false);
  expect(textMatcher('токай 2016')('Royal — Токай 2016')).toBe(true);
  // Letters of the Latin script that are no plain letter with an accent on it.
  expect(textMatcher('Ærø')('Barolo Riserva')).toBe(false);
  expect(textMatcher('château ærø')('Chateau-Ærø 2020')).toBe(true);
});

test('a wine that stands in flight after flight is read once a search', () => {
  const matches = textMatcher('cannubi');
  normalizeString.mockClear();
  for (let i = 0; i < 50; i += 1) expect(matches('Brovia — Barolo Cannubi 2016')).toBe(true);
  expect(matches('Dauvissat — Chablis Les Clos 2020')).toBe(false);
  expect(normalizeString).toHaveBeenCalledTimes(2);
});

test('a missing name or place holds nothing', () => {
  expect(textMatcher('barolo')(undefined)).toBe(false);
  expect(textMatcher('barolo')('')).toBe(false);
});

test('a long text is read up to its limit', () => {
  const start = 'b'.repeat(LIMITS.search);
  expect(textMatcher(`${start}and more`)(start)).toBe(true);
});
