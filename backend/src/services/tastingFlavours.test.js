/**
 * The flavours of a glass, worked out over plain objects: the words a taster may
 * send, which of them are the group's, and how they lie to the wine's profile.
 */
const { parseFlavours, withUnseen, sameFlavours, tallyFlavours, groupWords, flavourRecord, profileFlavours, flavoursOut, fitWords } = require('./tastingFlavours');
const aiConfig = require('../config/aiConfig');
const { LIMITS, FLAVOUR_GROUP } = require('../config/tastings');

const gave = (...names) => ({ flavours: names.map((name) => ({ name })) });
const ABC = 'abcdefghijklmnopqrstuvwxyz';
/** `n` words that are all different: "flavour a", "flavour b" … */
const many = (n) => Array.from({ length: n }, (_, i) => `flavour ${ABC[Math.floor(i / 26)]}${ABC[i % 26]}`);

describe('what a taster sends', () => {
  test('a ninth word is refused and a word sent twice is kept once', () => {
    expect(parseFlavours(many(LIMITS.flavours)).flavours).toHaveLength(8);
    expect(parseFlavours(many(LIMITS.flavours + 1)).error).toMatch(/at most 8/);
    expect(parseFlavours(['Cherries', 'tar', 'cherry', ' tar '])).toEqual({ flavours: [{ name: 'Cherries' }, { name: 'tar' }] });
  });

  test('a list is text or { name }, null and an empty one clear it, and one bad word refuses it whole', () => {
    expect(parseFlavours([{ name: 'våt ull' }, 'tar'])).toEqual({ flavours: [{ name: 'våt ull' }, { name: 'tar' }] });
    for (const raw of [null, []]) expect(parseFlavours(raw)).toEqual({ flavours: [] });
    for (const raw of ['cherry', {}, 4, ['cherry', '<b>'], ['cherry', null], ['cherry', ['tar']], [{ word: 'tar' }]]) expect([raw, parseFlavours(raw).error]).toEqual([raw, expect.stringMatching(/^flavours/)]);
  });

  test('a key sent by a client is not stored', () => {
    expect(parseFlavours([{ name: 'cherry', key: 'tar', count: 40 }])).toEqual({ flavours: [{ name: 'cherry' }] });
  });

  test('the same words in the same order are no change', () => {
    const words = gave('cherry', 'tar').flavours;
    expect([sameFlavours(words, gave('cherry', 'tar').flavours), sameFlavours(undefined, []), sameFlavours(words, gave('tar', 'cherry').flavours), sameFlavours(words, gave('cherry').flavours), sameFlavours(words, gave('Cherry', 'tar').flavours)])
      .toEqual([true, true, false, false, false]);
  });
});

describe('a list from a screen that is behind', () => {
  const [stored, sent] = [gave('cherry', 'tar').flavours, gave('leather').flavours];
  const names = (list) => list.map(({ name }) => name);

  test('takes away only words that screen has had: the others stay, in front', () => {
    expect(names(withUnseen(stored, sent, []))).toEqual(['cherry', 'tar', 'leather']);
    expect(names(withUnseen(stored, sent, ['cherry', 'leather']))).toEqual(['tar', 'leather']);
    expect(names(withUnseen(stored, [], ['Cherries']))).toEqual(['tar']);
    // It has had them all: what it sent is what there is, in its order and its spelling.
    expect(withUnseen(stored, sent, ['cherry', 'tar'])).toEqual(sent);
    expect(names(withUnseen(stored, gave('Tar', 'cherry').flavours, []))).toEqual(['Tar', 'cherry']);
    expect([withUnseen(undefined, sent, []), withUnseen([], [], [])]).toEqual([sent, []]);
  });

  test('a ninth word takes nobody\'s place, and what is no list of words says that the screen has had none', () => {
    const six = gave(...many(6)).flavours;
    expect(names(withUnseen(six, gave('tar', 'rose', 'oak').flavours, ['tar', 'rose', 'oak']))).toEqual([...many(6), 'tar', 'rose']);
    for (const shown of [null, 'cherry', 7, { 0: 'cherry' }, [7, null, ['cherry'], { name: 'cherry' }, '<b>']]) expect([shown, names(withUnseen(stored, sent, shown))]).toEqual([shown, ['cherry', 'tar', 'leather']]);
  });
});

describe('the group\'s words', () => {
  test('a taster counts once per word, and the commonest spelling is shown', () => {
    const tally = tallyFlavours([gave('Cherry', 'tar'), gave('cherries', 'cherry'), gave('Cherries'), gave('cherries'), gave(), {}]);
    expect(tally).toEqual({ tasters: 4, words: [{ name: 'Cherries', count: 4 }, { name: 'tar', count: 1 }] });
    // As many of each: the smaller one, whoever wrote first.
    expect(tallyFlavours([gave('tar'), gave('Tar')]).words).toEqual([{ name: 'Tar', count: 2 }]);
    expect(tallyFlavours([gave('Tar'), gave('tar')]).words).toEqual([{ name: 'Tar', count: 2 }]);
    // The most first, and as many by name.
    expect(tallyFlavours([gave('tar', 'rose', 'cherry'), gave('tar')]).words.map((word) => word.name)).toEqual(['tar', 'cherry', 'rose']);
  });

  test('one taster\'s word is not a group word', () => {
    const tally = tallyFlavours([gave('tar', 'my secret'), gave('tar')]);
    expect(groupWords(tally)).toEqual([{ name: 'tar', count: 2 }]);
  });

  test('the frozen list holds only words two tasters chose, 40 at most, and how many gave any', () => {
    const names = many(48);
    const parts = Array.from({ length: 6 }, (_, i) => names.slice(i * 8, (i + 1) * 8));
    const record = flavourRecord([...parts, ...parts].map((part) => gave(...part)).concat(gave('alone')));
    expect(record.flavourTasters).toBe(13);
    expect(record.flavours).toHaveLength(FLAVOUR_GROUP.kept);
    expect(record.flavours.every(({ count }) => count === 2)).toBe(true);
    expect(JSON.stringify(record)).not.toContain('alone');
    expect(flavourRecord([gave(), {}])).toEqual({ flavours: [], flavourTasters: 0 });
  });
});

describe('the wine\'s profile', () => {
  const at = new Date('2026-01-01');
  const profile = { description: 'Tar and roses.', flavors: ['dark cherry', 'tar'], source: 'ai', heldAt: null, generatedAt: at };

  test('it is there only while it is published, and says whose it is', () => {
    expect(profileFlavours({ aiProfile: profile })).toEqual({ source: 'ai', lang: 'en', words: [{ name: 'dark cherry', en: 'dark cherry' }, { name: 'tar', en: 'tar' }] });
    expect(profileFlavours({ aiProfile: { ...profile, source: 'curator' } }).source).toBe('curator');
    for (const over of [{ heldAt: at }, { description: null }, { description: '  ' }, { flavors: [] }, { flavors: undefined }]) expect([over, profileFlavours({ aiProfile: { ...profile, ...over } })]).toEqual([over, null]);
    for (const wine of [null, undefined, {}, { aiProfile: null }]) expect(profileFlavours(wine)).toBeNull();
  });

  test('it is in the language the server shows profiles in while that copy is fresh, and in English otherwise', () => {
    const language = jest.spyOn(aiConfig, 'get').mockReturnValue({ aiTextLanguage: 'sv' });
    const localized = { lang: 'sv', description: 'Tjära och rosor.', flavors: ['mörka körsbär', 'tjära'], generatedAt: at };
    const read = (over = {}) => profileFlavours({ aiProfile: { ...profile, localized: { ...localized, ...over } } });
    expect(read()).toEqual({ source: 'ai', lang: 'sv', words: [{ name: 'mörka körsbär', en: 'dark cherry' }, { name: 'tjära', en: 'tar' }] });
    for (const stale of [{ generatedAt: new Date('2025-01-01') }, { lang: 'de' }, { flavors: ['tjära'] }]) expect([stale, read(stale).lang, read(stale).words[0].name]).toEqual([stale, 'en', 'dark cherry']);
    language.mockRestore();
  });

  test('cherry matches dark cherry in the profile comparison only', () => {
    const wine = { result: null };
    const entries = [gave('cherry', 'rose'), gave('cherry'), gave('dark cherry'), gave('dark cherry'), gave('dark cherry', 'leather')];
    const out = flavoursOut(wine, entries, entries[0], { source: 'ai', lang: 'sv', words: [{ name: 'körsbär', en: 'cherry' }, { name: 'tar', en: 'tar' }, { name: 'läder', en: 'leather' }] });
    // Two words for the group, each with its own count.
    expect(out.group).toEqual([{ name: 'dark cherry', count: 3, mine: false }, { name: 'cherry', count: 2, mine: true }]);
    // The profile's has the higher of the two, never the sum; leather was one taster's, so it has none.
    expect(out.profile).toEqual({ source: 'ai', lang: 'sv', words: [{ name: 'körsbär', en: 'cherry', count: 3, mine: true }, { name: 'tar', count: 0, mine: false }, { name: 'läder', en: 'leather', count: 0, mine: false }] });
    expect(out.mine).toEqual([{ name: 'cherry', count: 2 }, { name: 'rose', count: 1 }]);
  });

  test('a word written in the language the profile is shown in is near it too', () => {
    const out = flavoursOut({ result: null }, [gave('körsbär'), gave('Körsbär')], null, { source: 'ai', lang: 'sv', words: [{ name: 'mörka körsbär', en: 'dark cherry' }] });
    expect(out.profile.words).toEqual([{ name: 'mörka körsbär', en: 'dark cherry', count: 2, mine: false }]);
    expect(out.mine).toEqual([]);
  });
});

test('the words of a table are worked out once, not once for each taster, wine and screen that reads them', () => {
  const folds = jest.spyOn(String.prototype, 'normalize');
  const names = ['Damson jam', 'warm brioche', 'fern', 'chalk dust', 'burnt orange', 'nettles', 'kelp', 'iris'];
  const entries = Array.from({ length: 12 }, () => gave(...names));
  const profile = { source: 'ai', lang: 'en', words: [{ name: 'sea kelp', en: 'sea kelp' }, { name: 'orange', en: 'orange' }] };
  for (let screen = 0; screen < 12; screen++) expect(flavoursOut({ result: null }, entries, entries[screen], profile).profile.words[0]).toEqual({ name: 'sea kelp', count: 12, mine: true });
  // Eight words of the tasters' and two of the profile's.
  expect(folds.mock.calls.length).toBe(10);
  folds.mockRestore();
});

test('no block without a word, and after a closing the group\'s words are the frozen ones while my own stay mine', () => {
  expect(flavoursOut({ result: null }, [gave(), {}], null, null)).toBeNull();
  const result = { flavours: [{ name: 'cherry', count: 5 }], flavourTasters: 6 };
  const mine = gave('Cherries', 'tar');
  expect(flavoursOut({ result }, [mine], mine, null)).toEqual({
    tasters: 6, group: [{ name: 'cherry', count: 5, mine: true }], mine: [{ name: 'Cherries', count: 5 }, { name: 'tar', count: 1 }], profile: null,
  });
  // Everyone who named one has gone: the count is there still.
  expect(flavoursOut({ result }, [], null, null)).toEqual({ tasters: 6, group: [{ name: 'cherry', count: 5, mine: false }], mine: [], profile: null });
  expect(flavoursOut({ result: { flavours: [], flavourTasters: 0 } }, [], null, null)).toBeNull();
});

test('words fit a journal line whole or not at all', () => {
  const words = ['cherry', 'våt ull', 'tar'];
  expect([fitWords(words, 500), fitWords(words, 20), fitWords(words, 19), fitWords(words, 15), fitWords(words, 5), fitWords(words, 2), fitWords(words, -3), fitWords([], 500)])
    .toEqual(['cherry, våt ull, tar', 'cherry, våt ull, tar', 'cherry, våt ull', 'cherry, våt ull', 'tar', '', '', '']);
});
