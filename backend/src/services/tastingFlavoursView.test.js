/**
 * Flavour words in what each person may see (services/tastingView).
 *
 * The promise under test: until a wine is revealed nobody is sent a word
 * somebody else gave it, that there is one, or a word of its registry profile,
 * which would say what is in the glass. So these read the whole answer as text:
 * every taster's own word holds their name, and the profiles' words are ones no
 * taster wrote. The look-up is handed the profile of every wine, hidden or not,
 * as if services/tastingView.contextFor had read too many.
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/Cellar', () => ({}));
jest.mock('../models/Tasting', () => ({}));
jest.mock('../models/User', () => ({}));

const { buildView } = require('./tastingView');
const { profileFlavours } = require('./tastingFlavours');
const { MODES, KEY_HOLDERS_BY_MODE } = require('../config/tastings');

const [HOST, ANNA, BEN, IVAN] = ['aaaaaaaaaaaaaaaaaaaaaaa1', 'aaaaaaaaaaaaaaaaaaaaaaa2', 'aaaaaaaaaaaaaaaaaaaaaaa3', 'aaaaaaaaaaaaaaaaaaaaaaa4'];
const T = { host: 'dddddddddddddddddddddd01', anna: 'dddddddddddddddddddddd02', ben: 'dddddddddddddddddddddd03', carla: 'dddddddddddddddddddddd04', olga: 'dddddddddddddddddddddd05', ivan: 'dddddddddddddddddddddd06' };
const WINES = ['bbbbbbbbbbbbbbbbbbbbbbb1', 'bbbbbbbbbbbbbbbbbbbbbbb2', 'bbbbbbbbbbbbbbbbbbbbbbb3'];
const REGISTRY = ['cccccccccccccccccccccc01', 'cccccccccccccccccccccc02', null];
const NAMES = ['Barolo Cannubi', 'Chablis Les Clos', 'Mystery'];
const PROFILES = [['dark cherry', 'liquorice', 'dried rose'], ['oyster shell', 'green apple'], null];

const seat = (id, user, extra = {}) => ({ _id: id, user, guestName: null, guestKeyHash: null, role: 'taster', state: 'joined', scale: null, ...extra });
const entry = (taster, wine, names, over = {}) => ({
  taster, wine: WINES[wine], score: null, scale: '100', normalized: null, rank: null, note: '', guess: null, grid: null, updatedAt: new Date(0), flavours: names.map((name) => ({ name })), ...over,
});

/** Glass C is the Barolo, A the Chablis, B a wine that was typed in. Everyone gave glass C words, one of them their own name. */
function tasting(over = {}) {
  return {
    _id: 'eeeeeeeeeeeeeeeeeeeeeeee', host: HOST, name: 'Friday flight', date: null, place: '', theme: '',
    mode: 'blind', keyHolder: 'host', method: 'score', scale: '100', ownScale: false, revealStep: 'end', status: 'running', version: 7, flavourMode: 'free',
    wines: WINES.map((_id, i) => ({
      _id, pick: String(i + 1).repeat(32), flight: 1, bag: i + 1, letter: ['C', 'A', 'B'][i], wineDefinition: REGISTRY[i], bottle: null, addedBy: HOST,
      label: { name: NAMES[i], producer: '', vintage: '2016', type: null }, answer: {}, revealedAt: null, drunkAnsweredAt: null, result: null,
    })),
    tasters: [
      seat(T.host, HOST, { role: 'host' }), seat(T.anna, ANNA), seat(T.ben, BEN),
      seat(T.carla, null, { guestName: 'Carla', guestKeyHash: 'hash' }), seat(T.olga, null, { guestName: 'Olga', paper: true }),
      seat(T.ivan, IVAN, { state: 'invited' }),
    ],
    entries: [
      entry(T.host, 0, ['cherry', 'word of host']), entry(T.anna, 0, ['Cherries', 'word of anna']), entry(T.ben, 0, ['cherry', 'word of ben', 'leather']),
      entry(T.carla, 0, ['word of carla', 'leather']), entry(T.olga, 0, ['word of olga']), entry(T.anna, 1, ['word of anna']),
    ],
    ...over,
  };
}
const revealing = (t, ...letters) => ({ ...t, wines: t.wines.map((w) => (letters.includes(w.letter) ? { ...w, revealedAt: new Date(0) } : w)) });
const ctx = (member) => ({
  names: new Map([[HOST, 'Hanna'], [ANNA, 'Anna'], [BEN, 'Ben']]),
  wines: new Map(REGISTRY.slice(0, 2).map((id, i) => [id, { _id: id, name: NAMES[i], producer: '', type: 'red' }])),
  profiles: new Map(REGISTRY.slice(0, 2).map((id, i) => [id, profileFlavours({ aiProfile: { description: 'x', source: 'ai', heldAt: null, flavors: PROFILES[i] } })])),
  askDrunk: new Set(), member,
});
const viewFor = (t, id, { member = true } = {}) => {
  const me = t.tasters.find((row) => row._id === id);
  return buildView(t, me, ctx(member && Boolean(me.user)));
};
const glass = (view, letter) => view.glasses.find((g) => g.letter === letter);
const text = (node) => JSON.stringify(node);
const wordsOfOthers = (view, who) => Object.keys(T).filter((name) => name !== who && text(view).includes(`word of ${name}`));
const ofProfiles = (view) => PROFILES.flat().filter((word) => word && text(view).includes(word));

const EVERY_KIND = MODES.flatMap((mode) => KEY_HOLDERS_BY_MODE[mode].map((keyHolder) => [mode, keyHolder]));
const ofKind = (mode, keyHolder, over) => {
  const t = tasting({ mode, keyHolder, ...over });
  if (mode === 'double_blind') t.tasters[2].role = 'helper';
  return t;
};

describe('before the reveal', () => {
  test.each(EVERY_KIND)('%s, the key with %s: until the reveal nobody reads another taster\'s flavour word or a word of the registry profile', (mode, keyHolder) => {
    const t = ofKind(mode, keyHolder);
    for (const who of ['host', 'anna', 'ben', 'carla']) {
      const view = viewFor(t, T[who]);
      expect(glass(view, 'C').my.flavours.map((word) => word.name)).toContain(`word of ${who}`);
      // The host reads what was typed in for the taster on paper, to check it, and nothing more.
      expect([who, wordsOfOthers(view, who)]).toEqual([who, who === 'host' ? ['olga'] : []]);
      expect([who, ofProfiles(view)]).toEqual([who, []]);
      for (const g of view.glasses) expect([who, g.letter, 'flavours' in g, 'scores' in g]).toEqual([who, g.letter, false, false]);
    }
  });

  test('another taster tagging a hidden glass changes nothing in my answer', () => {
    // Ben gave the one glass words and entered nothing else. The guessing has a table with everybody's points once a wine is revealed.
    const guessing = { guessFields: [{ field: 'vintage', points: 10 }] };
    for (const [mode, keyHolder] of EVERY_KIND) {
      for (const t of [ofKind(mode, keyHolder), ofKind(mode, keyHolder, guessing), revealing(ofKind(mode, keyHolder, guessing), 'A')]) {
        const without = { ...t, entries: t.entries.filter((e) => e.taster !== T.ben) };
        for (const who of ['host', 'anna', 'carla']) expect([mode, who, viewFor(t, T[who])]).toEqual([mode, who, viewFor(without, T[who])]);
      }
    }
  });

  test('the host who holds the key sees who scored, never who tagged', () => {
    const t = tasting();
    t.entries[1].score = 90;
    const c = glass(viewFor(t, T.host), 'C');
    expect([c.wine.name, c.scoredBy]).toEqual(['Barolo Cannubi', [T.anna]]);
    expect(glass(viewFor(t, T.host), 'A').scoredBy).toEqual([]);
  });

  test('what is typed in for a taster on paper the host reads back, and nobody else does', () => {
    expect(glass(viewFor(tasting(), T.host), 'C').paper).toEqual([expect.objectContaining({ taster: T.olga, flavours: [{ name: 'word of olga' }] })]);
    for (const who of ['anna', 'ben', 'carla']) expect(viewFor(tasting(), T[who]).glasses.some((g) => 'paper' in g)).toBe(false);
  });

  test('in an open tasting the profile\'s words come with the reveal, not before, even when ctx holds them', () => {
    const t = tasting({ mode: 'open' });
    expect(glass(viewFor(t, T.anna), 'C').wine.name).toBe('Barolo Cannubi');
    expect(ofProfiles(viewFor(t, T.anna))).toEqual([]);
    expect(ofProfiles(viewFor(revealing(t, 'C'), T.anna))).toEqual(PROFILES[0]);
  });

  test('of a wine poured twice, the glass that is still hidden says nothing of the profile the other one shows', () => {
    const t = revealing(tasting({ mode: 'semi_blind' }), 'C');
    t.wines[1] = { ...t.wines[1], wineDefinition: REGISTRY[0], label: t.wines[0].label };
    const view = viewFor(t, T.anna);
    expect(ofProfiles(glass(view, 'C'))).toEqual(PROFILES[0]);
    expect(ofProfiles([glass(view, 'A'), view.flight])).toEqual([]);
    expect(glass(view, 'A')).not.toHaveProperty('flavours');
  });
});

describe('from the reveal on', () => {
  const t = revealing(tasting(), 'C');

  test('a revealed wine shows the group\'s words with mine marked, and everybody\'s; the other glasses are as closed as before', () => {
    for (const who of ['host', 'anna', 'ben', 'carla']) {
      const view = viewFor(t, T[who]);
      const c = glass(view, 'C');
      expect([who, c.flavours.tasters, c.flavours.group]).toEqual([who, 5, [{ name: 'cherry', count: 3, mine: who !== 'carla' }, { name: 'leather', count: 2, mine: ['ben', 'carla'].includes(who) }]]);
      expect(c.flavours.mine.at(who === 'carla' ? 0 : 1)).toEqual({ name: `word of ${who}`, count: 1 });
      expect(c.scores.find((s) => s.taster === T.olga).flavours).toEqual([{ name: 'word of olga' }]);
      expect(wordsOfOthers(c, who)).toHaveLength(4);
      // One taster's word is with that taster, and not with the group.
      expect(text(c.flavours.group)).not.toContain('word of');
      expect(text([glass(view, 'A'), glass(view, 'B')])).not.toMatch(/"flavours":\{|oyster|"group"/);
    }
  });

  test('a member gets the profile with it; a guest and a demo session do not', () => {
    expect(glass(viewFor(t, T.anna), 'C').flavours.profile).toEqual({
      source: 'ai', lang: 'en', words: [{ name: 'dark cherry', count: 3, mine: true }, { name: 'liquorice', count: 0, mine: false }, { name: 'dried rose', count: 0, mine: false }],
    });
    for (const view of [viewFor(t, T.carla), viewFor(t, T.anna, { member: false })]) {
      expect(glass(view, 'C').flavours).toMatchObject({ tasters: 5, profile: null });
      expect(ofProfiles(view)).toEqual([]);
    }
  });

  test('a wine nobody gave a word says so, with no profile to read in their place', () => {
    const view = viewFor(revealing(tasting(), 'B'), T.anna);
    expect(glass(view, 'B').flavours).toBeNull();
    const chablis = revealing(tasting({ entries: [entry(T.anna, 1, [], { score: 88 })] }), 'A');
    expect(glass(viewFor(chablis, T.anna), 'A').flavours).toBeNull();
    expect(ofProfiles(viewFor(chablis, T.anna))).toEqual([]);
  });

  test('an invited member reads that flavours are named, as they read the mode, and no word', () => {
    const view = viewFor(t, T.ivan);
    expect([view.flavourMode, view.glasses]).toEqual(['free', null]);
    expect([text(view).includes('word of'), ofProfiles(view)]).toEqual([false, []]);
  });
});

test('a closed tasting reads its group words from the frozen result', () => {
  const t = revealing(tasting(), 'A', 'B', 'C');
  const figures = { average: null, count: 0, spread: null, low: null, high: null, rank: null };
  const closed = {
    ...t, status: 'closed', closedAt: new Date(0),
    // The guests are gone, and with them a third cherry and the second leather.
    entries: t.entries.filter((e) => ![T.carla, T.olga, T.host].includes(e.taster)),
    wines: t.wines.map((w) => ({ ...w, result: { ...figures, flavourTasters: w.letter === 'C' ? 5 : 1, flavours: w.letter === 'C' ? [{ name: 'cherry', count: 3 }, { name: 'leather', count: 2 }] : [] } })),
  };
  const c = glass(viewFor(closed, T.anna), 'C');
  expect(c.flavours).toMatchObject({ tasters: 5, group: [{ name: 'cherry', count: 3, mine: true }, { name: 'leather', count: 2, mine: false }], mine: [{ name: 'Cherries', count: 3 }, { name: 'word of anna', count: 1 }] });
  expect(c.flavours.profile.words[0]).toEqual({ name: 'dark cherry', count: 3, mine: true });
  expect(text(c)).not.toMatch(/word of (carla|olga|host)/);
  expect(glass(viewFor(closed, T.ben), 'A').flavours).toMatchObject({ tasters: 1, group: [], mine: [] });
});

test('with flavours off the view carries none, also where a tasting has no such setting', () => {
  for (const flavourMode of ['off', undefined]) {
    const t = revealing(tasting({ flavourMode }), 'C');
    for (const who of ['host', 'anna', 'carla']) {
      const { flavourMode: mode, ...rest } = viewFor(t, T[who]);
      expect(mode).toBe('off');
      expect(text(rest)).not.toMatch(/flavour|word of/);
      expect(ofProfiles(rest)).toEqual([]);
    }
  }
});
