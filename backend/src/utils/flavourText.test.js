/**
 * What may be a flavour word, and when two are the same one. The screens run a
 * copy of this file; frontend/src/utils/flavourText.test.js holds the two to it.
 */
const { FLAVOUR_TEXT, cleanFlavour, foldFlavour, flavourParts, flavourId, overlaps } = require('./flavourText');
const { LIMITS } = require('../config/tastings');

const id = (name) => flavourId({ name });

test('a word or a few of letters is kept as it was typed', () => {
  for (const name of ['cherry', 'våt ull', 'Crème brûlée', 'five spice', 'after-eight', 'hallon’s', "fleur d'oranger", 'вишня', 'さくら', 'ros']) {
    expect(cleanFlavour(name)).toEqual({ name });
  }
  expect(cleanFlavour('  dark \n  cherry ')).toEqual({ name: 'dark cherry' });
  // The same letter, written as two characters by some phones.
  expect(cleanFlavour('ro\u0308tt ba\u0308r')).toEqual({ name: 'rött bär' });
});

test('an address, a number, a link or a sentence is not a flavour word', () => {
  const refused = [
    'anna@example.org', '0701234567', '070 123 45 67', '5 spice', 'www.example.org', 'https://example.org', 'example.org/x', 'a:b', '<b>cherry</b>', 'cherry!', 'cherry, tar',
    'the best wine I had', 'x', '', '   ', '-cherry', 'cherry-', "'", '\u0301\u0301', 'x'.repeat(41), 7, null, undefined, ['cherry'], { name: 'cherry' },
  ];
  for (const raw of refused) expect([raw, cleanFlavour(raw)]).toEqual([raw, { error: expect.any(String) }]);
  // Letters and marks that draw nothing: a word of them would be an empty chip, and one with them in it a twin of the word it looks like.
  for (const raw of ['\u3164\u3164', '\u115f\u1160', '\uffa0\uffa0', 'cherry\u3164', 'cher\u034fry', 'tar\ufe0f']) expect([encodeURIComponent(raw), cleanFlavour(raw)]).toEqual([encodeURIComponent(raw), { error: expect.any(String) }]);
  expect(cleanFlavour('x'.repeat(40)).name).toHaveLength(LIMITS.flavourText);
  expect(FLAVOUR_TEXT.max).toBe(LIMITS.flavourText);
});

test('accents, case, a hyphen and a plural do not make a second word', () => {
  for (const [a, b] of [['Cherry', 'cherries'], ['red fruit', 'Red Fruits'], ['épice', 'epices'], ['black-currant', 'black currant'], ['berry', 'berries'], ['Smörkola', 'smorkola'], ['orange peel', 'Orange  peels'], ['soy', 'soys']]) {
    expect([a, b, id(a) === id(b)]).toEqual([a, b, true]);
  }
  for (const [a, b] of [['cherry', 'dark cherry'], ['cherry', 'körsbär'], ['tar', 'tart'], ['grass', 'gras']]) {
    expect([a, b, id(a) === id(b)]).toEqual([a, b, false]);
  }
});

test('ø, æ, ß and Cyrillic survive the fold, and two Cyrillic words stay two', () => {
  expect([foldFlavour('Bjørnebær'), foldFlavour('Süßholz'), foldFlavour('Вишня')]).toEqual(['bjørnebær', 'sußholz', 'вишня']);
  expect(id('вишня')).not.toBe(id('слива'));
  expect(id('พริก')).not.toBe(id('พลัม'));
});

test('a word of three letters is never stemmed', () => {
  expect(['ros', 'gas', 'oak', 'rye', 'dry'].map(flavourParts)).toEqual([['ros'], ['gas'], ['oak'], ['rye'], ['dry']]);
  expect(flavourParts('red roses')).toEqual(['red', 'rose']);
});

test('a word is worked out once, however often it is asked for, and what is remembered of the words has an end', () => {
  const folds = jest.spyOn(String.prototype, 'normalize');
  const foldsFor = (run) => { folds.mockClear(); run(); return folds.mock.calls.length; };
  const read = () => { id('Quince  pastes'); flavourParts('Quince  pastes'); overlaps('Quince  pastes', 'quince'); };
  expect([foldsFor(read), foldsFor(read)]).toEqual([2, 0]);
  expect([id('Quince  pastes'), flavourParts('Quince  pastes')]).toEqual([id('quince paste'), ['quince', 'paste']]);
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  for (let i = 0; i < 26 ** 3; i++) id(`${letters[i % 26]}${letters[Math.floor(i / 26) % 26]}${letters[Math.floor(i / 676)]}`);
  expect(foldsFor(read)).toBe(2);
  folds.mockRestore();
});

test('a key wins over a name', () => {
  expect(flavourId({ key: 'cherry', name: 'körsbär' })).toBe(flavourId({ key: 'cherry', name: 'cherry' }));
  expect(flavourId({ key: 'cherry', name: 'cherry' })).not.toBe(id('cherry'));
});

test('"cherry" and "dark cherry" speak of the same thing; two words that only share a letter do not', () => {
  for (const [a, b, near] of [['cherry', 'dark cherry', true], ['Dark cherries', 'cherry', true], ['cherry', 'cherry', true], ['red cherry', 'dark cherry', false], ['tar', 'tarragon', false], ['100%', 'cherry', false], ['', '', false]]) {
    expect([a, b, overlaps(a, b)]).toEqual([a, b, near]);
  }
});
