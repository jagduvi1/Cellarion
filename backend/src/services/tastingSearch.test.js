/**
 * What counts as "the text stands in there" when a member searches their
 * tastings (services/tastingSearch). Which wines a search may know of is
 * pinned end to end in services/tastingSearch.mongo.test.js.
 */
const { textMatcher } = require('./tastingSearch');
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
});

test('a missing name or place holds nothing', () => {
  expect(textMatcher('barolo')(undefined)).toBe(false);
  expect(textMatcher('barolo')('')).toBe(false);
});

test('a long text is read up to its limit', () => {
  const start = 'b'.repeat(LIMITS.search);
  expect(textMatcher(`${start}and more`)(start)).toBe(true);
});
