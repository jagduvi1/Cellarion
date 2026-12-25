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
const { nameKey, nameProblem, readsAsOurApp, hasHiddenCharacters } = require('./addOnName');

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
    ['Cellar Planner', '\u1d04\u1d07\u029f\u029f\u1d00\u0280 \u1d18\u029f\u1d00\u0274\u0274\u1d07\u0280'],
    ['Cellar Planner', 'Cell\u0251r Planner'],
    ['Smorgas', 'Sm\u00f8rg\u00e5s'],
    ['O\u2019Brien', 'O\u02bcBrien'],
    ['Cellar Planner', 'Ce\u4e28\u4e28ar P\u4e28anner'],
    ['Вино', 'Вин0'],
    ['\u0412\u0456\u043d\u043e', '\u04121\u043d0'],
    ['Τόκο', 'Τ0κ0'],
    // One mark typed twice shows as one, and a general mark is no part of a word.
    ['अंगूर', 'अं\u0902गूर'],
    ['ワイン', 'ワイン\u20dd'],
    ['قطر', 'قـــطر'],
    ['\u041c\u043e\u0438 \u0432\u0438\u043d\u0430', '\u041c\u043e\u0439 \u0432\u0438\u043d\u0430'],
    ['Wine Buddy', '\uff37\uff49\uff4e\uff45 \uff22\uff55\uff44\uff44\uff59'],
    // Wholly in Cyrillic or in Greek, and every letter drawn like a Latin one.
    ['COMET', '\u0421\u041e\u041c\u0415\u0422'],
    ['Cocoa', '\u0421\u043e\u0441\u043e\u0430'],
    ['ZENITH', '\u0396\u0395\u039d\u0399\u03a4\u0397'],
  ])('%s = %s', (one, other) => {
    expect(nameKey(other)).toBe(nameKey(one));
  });

  test.each([
    ['Cellar Planner', 'Cellar Scanner'],
    ['Weiß', 'Weib'],
    ['Вино', 'Погреб'],
    ['Вино', 'Buho'],
    ['ワイン', '葡萄酒'],
    ['Κρασί', 'Κελάρι'],
    // Marks that are part of the word: another sound, or a vowel.
    ['ワイングラス', 'ワインクラス'],
    ['वीना', 'वाना'],
    ['वाना', 'वन'],
    ['ไวน์', 'ไวนา'],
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
    'My Cellarion', 'MyCellarion', 'Cel larion', 'The Cellar Ion',
    'Ce\u3163\u3163arion', 'Cellari\u3147n', 'Cellari\u3007n', 'Cellar\u0268on', '\u023bellarion', 'Ce\u0964\u0964arion', 'Ce\u0965arion', 'Ce\u275a\u275aarion',
    'CELLARI\u00d8N', 'Cell\u0251rion', 'Ce\u2223\u2223arion', 'Ce\u01c1arion', 'Ce\u019a\u026barion', 'Cell\u02bcarion', 'Cella\u0902rion',
    '\u1d04\u1d07\u029f\u029f\u1d00\u0280\u026a\u1d0f\u0274',
    '\u{1f172}\u{1f174}\u{1f17b}\u{1f17b}\u{1f170}\u{1f181}\u{1f178}\u{1f17e}\u{1f17d} AB',
    '\u{1f152}\u{1f154}\u{1f15b}\u{1f15b}\u{1f150}\u{1f161}\u{1f158}\u{1f15e}\u{1f15d}',
    '\u{1f1e8}\u{1f1ea}\u{1f1f1}\u{1f1f1}\u{1f1e6}\u{1f1f7}\u{1f1ee}\u{1f1f4}\u{1f1f3}',
    'Cella\u027eion', 'Ce\u0234\u0234arion', 'C\u2c78llarion', '\u0188ellarion', 'Cellario\u0272',
    // Nothing but Cyrillic, and yet our name.
    '\u0421\u0435\u04cf\u04cf\u0430\u0433\u0456\u043e\u043f',
    // A sign, or a letter of Chinese or Japanese, in the place of one of ours.
    'Cell*rion', 'Cell@rion', 'C*ll@ri*n', 'Cell**rion', 'Cellar\u00a1on', 'C3ll4rion',
    'Cellari\u53e3n', 'Cellari\u30edn', 'Cellar\u5de5on', '\u531aellarion', 'Ce\u4e5a\u4e5aarion',
    'Cellar\u00edon', 'Ce\u013alarion', 'Céllarïon', '\uff23\uff45\uff4c\uff4c\uff41\uff52\uff49\uff4f\uff4e',
  ])('reads as Cellarion: %s', (name) => {
    expect(nameProblem(name)).toBe('reserved');
  });

  test.each([
    'Déjà Bu', 'deja bu', 'DEJA-BU', 'DejaBu', 'Déjà Bu™', 'D\u00e9\u0237\u00e0 Bu', 'Déjà Bu App', 'Déjà Bu for Android', 'Déjà Bu (official)', 'My Déjà Bu', 'D e j a B u',
    'D*jà Bu', 'Déjà 8u', 'Déjà \u0181u', 'Déjà \u0253u', 'Déjà \u0182u', 'Déjà \u0184u', 'Déjà \ua796u', '\u018aéjà Bu', '\u0189éjà Bu', '\u018béjà Bu', 'Déjà \u00dfu', 'Déjà \u1e9eu',
    '\u00d0éjà Bu', 'Déjà \ua7b4u', 'Déjà B\u028b',
  ])('reads as our own app: %s', (name) => {
    expect([nameProblem(name), readsAsOurApp(name)]).toEqual(['reserved', true]);
  });

  test('only our own app reads as it, not Cellarion and not a name that shares some letters', () => {
    for (const name of ['Cellarion', 'Déjà Vu', 'Deja Wine', 'Bu Deja', '']) expect([name, readsAsOurApp(name)]).toEqual([name, false]);
  });

  test.each([
    'Déjà Vu Wines', 'Cellar Lion', 'Cellar Radio', 'Cellar Planner', '3M', 'Vinothèque', 'Вино', 'ワイン', 'Κρασί',
    'Винный погреб', 'Сельдерей', 'Κελλάρι', 'Ðalir', 'Đà Lạt Wines', 'Þjóð', 'Weißbuch', 'नमस्ते', 'Wine & Co. (Oslo)', 'O’Brien',
    // The letters meet in these too, but across a space from inside a word.
    'Marcel Larionov', 'Pascel Larion',
    // One letter short of ours, with nothing drawn in its place.
    'Cellar-Online', 'Cellar + Online', 'Cellar & One', 'Cellar → Online', 'Cellar (On)', 'Cellar/Online',
    'C****on', 'ワインレ', 'レストラン',
    // A flag is letters, and these three signs belong to names.
    '🇸🇪 Wine Notes', 'Wine Notes™', 'Wine® Notes', '© Wine Notes', 'Wine Notes #1', 'Wine → Home',
    'Smørrebrød', 'Weißwein', 'Łódź Wines', 'Rượu vang', 'माँ', 'ไวน์ Wine', 'Wine יין', 'نبيذ Wine', 'वाइन Wine', 'ワインApp', '와인 App', 'Hawaiʻi Wines',
  ])('is a fine name: %s', (name) => {
    expect(nameProblem(name)).toBeNull();
  });

  test.each([
    ['Latin with Cyrillic', '\u0421ellar Planner'],
    ['Latin with the palochka', 'Ce\u04cflar Planner'],
    ['Latin with Greek', 'Cellar Pl\u03b1nner'],
    ['Cyrillic with Greek', '\u0412\u0438\u043d\u043e \u039a\u03c1\u03b1\u03c3\u03af'],
    ['Latin with Cherokee', '\u13dfellar Planner'],
    ['Latin with Armenian', 'Cellar Pla\u0578ner'],
    ['Latin with Lisu', '\ua4daellar Planner'],
    ['nothing but Lisu, which is drawn as Latin capitals', '\ua4da\ua4f0\ua4e1\ua4e1\ua4ee\ua4e3'],
    ['nothing but Cherokee, for the same reason', '\u13df\u13ac\u13de\u13de'],
    ['nothing but Canadian syllabics, for the same reason', '\u1455\u14aa\u14aa'],
    ['a letter of any other alphabet inside a Latin word', 'Cellari\u0b20n'],
    ['an Arabic digit inside a Latin word', 'Cellari\u0665n'],
    ['boxed letters with a Cyrillic one', '\u{1f172}\u{1f174}\u{1f17b}\u{1f17b}\u{1f170}\u{1f181}\u{1f178}\u041e\u{1f17d}'],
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
    // What would stand beside the name as if Cellarion had put it there.
    ['a check mark', 'Wine Notes \u2713'],
    ['a heavy check mark', '\u2714 Wine Notes'],
    ['a check mark in a box', '\u2611 Wine Notes'],
    ['a green check mark', '\u2705 Wine Notes'],
    ['a root sign typed for a check mark', 'Wine Notes \u221a'],
    ['the "or" of logic, typed for one', 'Wine Notes \u2228'],
    ['a Japanese letter that stands alone like one', 'Wine Notes \u30ec'],
    ['the same letter at half its width', '\uff9a Wine Notes'],
    ['a light check mark', '\u{1f5f8} Wine Notes'],
    ['a bold check mark in a box', '\u{1f5f9} Wine Notes'],
    ['a check mark cut out of a block', '\u{1fbb1} Wine Notes'],
    ['an old sign that is drawn as a check mark', 'Wine Notes \u{10102}'],
    ['a sign for a key that is one', 'Wine Notes \u237b'],
    ['more marks on a letter than any language writes', 'W\u0301\u0302\u0303\u0304ine'],
    ['an emoji', 'Wine Notes 🍷'],
    ['nothing but emoji', '🍷🍷'],
    ['an emoji that is a letter', '\u{1f170}pp for wine'],
  ])('refuses %s', (_label, name) => {
    expect(nameProblem(name)).toBe('characters');
  });

  // The look-alikes are folded to a letter, so a key alone would let "!!" pass.
  test.each(['!!', '|||', '...', 'A', '1', '🇸🇪', '🇸🇪🇳🇴'])('names nobody: %s', (name) => {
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
    ['a byte order mark', '\ufeff'], ['a filler', '\u3164'], ['an empty braille cell', '\u2800']])('finds %s', (_label, character) => {
    expect(hasHiddenCharacters(`Adds${character}notes`)).toBe(true);
  });
});
