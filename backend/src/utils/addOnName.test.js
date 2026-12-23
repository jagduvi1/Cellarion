/**
 * What may stand in the name of an add-on (utils/addOnName).
 *
 * WHY THIS TEST EXISTS:
 * A member decides by the name whether to connect an add-on. A name that looks
 * like Cellarion, or like another add-on, or that hides characters, would let
 * a dishonest builder borrow somebody else's trust. The rule also has to leave
 * honest names alone, in every alphabet: a key that came out empty for Greek or
 * Japanese would let the first such add-on block all the others.
 */
const { nameKey, nameProblem, hasHiddenCharacters } = require('./addOnName');

describe('nameKey: two names that look the same share a key', () => {
  test.each([
    ['Cellar Planner', 'cellar-planner'],
    ['Cellar Planner', 'CELLAR  PLANNER'],
    ['Cellar Planner', 'Céllar Plännér'],
    ['Cellar Planner', 'Cellar P1anner'],
    ['Cellar Planner', 'CeIIar PIanner'],
    ['Cellar Planner', 'Ce|lar P!anner'],
    ['Vino Pro', 'V1n0 Pr0'],
    ['Lille', '\u013aille'],
    ['Wine Buddy', '\uff37\uff49\uff4e\uff45 \uff22\uff55\uff44\uff44\uff59'],
  ])('%s = %s', (one, other) => {
    expect(nameKey(other)).toBe(nameKey(one));
  });

  test.each([
    ['Cellar Planner', 'Cellar Scanner'],
    ['Вино', 'Погреб'],
    ['ワイン', '葡萄酒'],
    ['Κρασί', 'Κελάρι'],
  ])('%s and %s stay apart', (one, other) => {
    expect(nameKey(one)).not.toBe(nameKey(other));
  });

  test('a name in any alphabet has a key', () => {
    for (const name of ['Вино', 'Κρασί', 'ワイン', '葡萄酒', 'დვინო', 'יין', 'نبيذ', 'Գինի']) {
      expect([name, nameKey(name).length >= 2]).toEqual([name, true]);
    }
  });
});

describe('nameProblem', () => {
  test.each([
    'Cellarion', 'My Cellarion Sync', 'CELLARION', 'cell-ar.ion', 'C e l l a r i o n', 'Cellari0n',
    'CeIIarion', 'Ce11arion', 'Ce|larion', 'Ce!!arion', 'Cellar\u0131on', 'Ce\u0142larion', 'Ce\u01c0\u01c0arion',
    'Cellar\u00edon', 'Ce\u013alarion', 'Céllarïon', '\uff23\uff45\uff4c\uff4c\uff41\uff52\uff49\uff4f\uff4e',
  ])('reads as Cellarion: %s', (name) => {
    expect(nameProblem(name)).toBe('reserved');
  });

  test.each([
    'Cellar Lion', 'Cellar Radio', 'Cellar Planner', '3M', 'Vinothèque', 'Вино', 'ワイン', 'Κρασί', 'Wine & Co. (Oslo)', 'O’Brien',
  ])('is a fine name: %s', (name) => {
    expect(nameProblem(name)).toBeNull();
  });

  test.each([
    ['Latin with Cyrillic', '\u0421ellar Planner'],
    ['Latin with the palochka', 'Ce\u04cflar Planner'],
    ['Latin with Greek', 'Cellar Pl\u03b1nner'],
    ['Latin with Cherokee', '\u13dfellar Planner'],
    ['Latin with Armenian', 'Cellar Pla\u0578ner'],
    ['Latin with Lisu', '\ua4daellar Planner'],
    // Styled letters are Latin as well, once they are read as what they show.
    ['styled Latin with Cyrillic', '\u{1d402}\u0435'],
    ['a zero-width space', 'Cel\u200blar'],
    ['a soft hyphen', 'Cel\u00adlar'],
    ['text turned around', 'Cellar \u202eraneP'],
    ['a filler letter that shows as nothing', 'Cel\u3164lar'],
    ['nothing but fillers', '\u3164\u3164\u3164'],
    ['a line break', 'Cellar\nPlanner'],
    ['a line separator', 'Cellar\u2028Planner'],
    ['half of a pair', 'Cellar \ud83c'],
  ])('refuses %s', (_label, name) => {
    expect(nameProblem(name)).toBe('characters');
  });

  // The look-alikes are folded to a letter, so a key alone would let "!!" pass.
  test.each(['!!', '|||', '...', 'A', '1', '🍷🍷'])('names nobody: %s', (name) => {
    expect(nameProblem(name)).toBe('short');
  });
});

describe('hasHiddenCharacters', () => {
  test('ordinary text in any alphabet has none', () => {
    for (const text of ['Free, or 3 € a month', 'Räknar flaskor', 'ワインを探す', 'Works with Cellarion 🍷', 'a\u00a0b']) {
      expect([text, hasHiddenCharacters(text)]).toEqual([text, false]);
    }
  });

  test.each([['a line feed', '\n'], ['a carriage return', '\r'], ['a tab', '\t'], ['a next line', '\u0085'], ['a line separator', '\u2028'],
    ['a paragraph separator', '\u2029'], ['a direction mark', '\u200f'], ['a direction override', '\u202e'], ['a joiner', '\u2060'],
    ['a byte order mark', '\ufeff'], ['a filler', '\u3164']])('finds %s', (_label, character) => {
    expect(hasHiddenCharacters(`Adds${character}notes`)).toBe(true);
  });
});
