/**
 * What each person may see of a tasting (services/tastingView.buildView).
 *
 * The promise under test: before a wine is revealed, nothing the server
 * sends to someone who should not know it says which wine is in which glass.
 * So these tests read the whole answer as text, not just the fields a screen
 * happens to use.
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/Cellar', () => ({}));
jest.mock('../models/Tasting', () => ({}));
jest.mock('../models/User', () => ({}));

const { buildView, closedRecordOf } = require('./tastingView');
const { holdsKey } = require('../config/tastings');
const { toNormalized } = require('../utils/ratingUtils');

const HOST = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const ANNA = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const BEN = 'aaaaaaaaaaaaaaaaaaaaaaa3';
const WINE_IDS = ['bbbbbbbbbbbbbbbbbbbbbbb1', 'bbbbbbbbbbbbbbbbbbbbbbb2', 'bbbbbbbbbbbbbbbbbbbbbbb3'];
const REGISTRY_IDS = ['cccccccccccccccccccccc01', 'cccccccccccccccccccccc02', 'cccccccccccccccccccccc03'];
const NAMES = ['Barolo Cannubi', 'Chablis Les Clos', 'Rioja Gran Reserva'];
const PRODUCERS = ['Brovia', 'Dauvissat', 'Tondonia'];
// The key each wine goes by in a semi-blind line-up.
const PICKS = ['f'.repeat(31) + '1', 'f'.repeat(31) + '2', 'f'.repeat(31) + '3'];
const BOTTLE = 'cccccccccccccccccccccc09';

const taster = (id, user, role = 'taster', extra = {}) => ({ _id: id, user, guestName: null, guestKeyHash: null, role, state: 'joined', scale: null, ...extra });
const T_HOST = 'dddddddddddddddddddddd01';
const T_ANNA = 'dddddddddddddddddddddd02';
const T_BEN = 'dddddddddddddddddddddd03';
const T_GUEST = 'dddddddddddddddddddddd04';

function tasting(overrides = {}) {
  return {
    _id: 'eeeeeeeeeeeeeeeeeeeeeeee',
    host: HOST,
    name: 'Friday flight',
    date: null,
    place: '',
    theme: '',
    mode: 'blind',
    keyHolder: 'host',
    scale: '100',
    ownScale: false,
    revealStep: 'end',
    status: 'running',
    version: 7,
    joinCode: 'JOINCODEJOINCODEJOINCO',
    joinOpen: true,
    // Dealt so that flight order and letter order differ: bag 1 is glass C.
    wines: WINE_IDS.map((id, i) => ({
      _id: id, pick: PICKS[i], flight: 1, bag: i + 1, letter: ['C', 'A', 'B'][i], wineDefinition: REGISTRY_IDS[i], bottle: null, addedBy: HOST,
      label: { name: NAMES[i], producer: PRODUCERS[i], vintage: '2016', type: 'red' }, revealedAt: null, drunkAnsweredAt: null, result: null,
    })),
    tasters: [
      taster(T_HOST, HOST, 'host'),
      taster(T_ANNA, ANNA),
      taster(T_BEN, BEN),
      taster(T_GUEST, null, 'taster', { guestName: 'Carla', guestKeyHash: 'hash' }),
    ],
    entries: [],
    ...overrides,
  };
}

const ctx = () => ({
  names: new Map([[HOST, 'Hanna Host'], [ANNA, 'Anna'], [BEN, 'Ben']]),
  wines: new Map(REGISTRY_IDS.map((id, i) => [id, { _id: id, name: NAMES[i], producer: PRODUCERS[i], type: 'red' }])),
  askDrunk: new Set(),
});

const viewFor = (t, tasterId) => buildView(t, t.tasters.find((row) => row._id === tasterId), ctx());

// Everything that would tell a blind taster what a wine is.
const SECRETS = [...NAMES, ...PRODUCERS, ...WINE_IDS, ...REGISTRY_IDS, ...PICKS];
const leaks = (view) => SECRETS.filter((secret) => JSON.stringify(view).includes(secret));

describe('a blind tasting', () => {
  test('a taster gets letters and nothing that names a wine', () => {
    const view = viewFor(tasting(), T_ANNA);
    expect(view.glasses.map((g) => g.letter)).toEqual(['A', 'B', 'C']);
    expect(view.glasses.every((g) => g.wine === null)).toBe(true);
    expect(view.flight).toBeNull();
    expect(leaks(view)).toEqual([]);
  });

  test('a guest gets the same, and no join link', () => {
    const view = viewFor(tasting(), T_GUEST);
    expect(leaks(view)).toEqual([]);
    expect(view.join).toBeNull();
    expect(JSON.stringify(view)).not.toContain('JOINCODE');
    expect(view.me).toMatchObject({ guest: true, name: 'Carla', role: 'taster' });
  });

  test('the host, who holds the key, sees each wine with its letter', () => {
    const view = viewFor(tasting(), T_HOST);
    expect(view.flight.map((row) => [row.bag, row.letter, row.wine.name])).toEqual([
      [1, 'C', 'Barolo Cannubi'], [2, 'A', 'Chablis Les Clos'], [3, 'B', 'Rioja Gran Reserva'],
    ]);
    expect(view.glasses.find((g) => g.letter === 'C').wine.name).toBe('Barolo Cannubi');
    expect(view.me.holdsKey).toBe(true);
  });

  test('a revealed wine is named for everyone, the others stay hidden', () => {
    const t = tasting();
    t.wines[1].revealedAt = new Date();
    const view = viewFor(t, T_ANNA);
    const glassA = view.glasses.find((g) => g.letter === 'A');
    expect(glassA.wine).toMatchObject({ name: 'Chablis Les Clos', producer: 'Dauvissat', wineId: REGISTRY_IDS[1] });
    expect(leaks(view).sort()).toEqual(['Chablis Les Clos', 'Dauvissat', REGISTRY_IDS[1]].sort());
  });

  test('before the start a taster learns how many wines, not which', () => {
    const view = viewFor(tasting({ status: 'planned', wines: tasting().wines.map((w) => ({ ...w, letter: null })) }), T_ANNA);
    expect(view.counts.wines).toBe(3);
    expect(view.glasses).toBeNull();
    expect(leaks(view)).toEqual([]);
  });
});

describe('a double-blind tasting', () => {
  test('with a helper: the helper holds the key, the host does not', () => {
    const t = tasting({ mode: 'double_blind', keyHolder: 'helper' });
    t.tasters[1].role = 'helper';
    const host = viewFor(t, T_HOST);
    // The host put the wines in the flight and knows which they are, but not
    // which letter each got, and the glasses name nothing.
    expect(host.flight.every((row) => row.letter === null)).toBe(true);
    expect(host.glasses.every((g) => g.wine === null)).toBe(true);
    expect(host.me.holdsKey).toBe(false);

    const helper = viewFor(t, T_ANNA);
    expect(helper.glasses.map((g) => [g.letter, g.wine.name])).toEqual([
      ['A', 'Chablis Les Clos'], ['B', 'Rioja Gran Reserva'], ['C', 'Barolo Cannubi'],
    ]);
    expect(leaks(viewFor(t, T_BEN))).toEqual([]);
  });

  test('split: the host knows the bags, the helper the card, nobody both', () => {
    const t = tasting({ mode: 'double_blind', keyHolder: 'split' });
    t.tasters[1].role = 'helper';

    const host = viewFor(t, T_HOST);
    expect(host.flight.map((row) => [row.bag, row.wine.name, row.letter])).toEqual([
      [1, 'Barolo Cannubi', null], [2, 'Chablis Les Clos', null], [3, 'Rioja Gran Reserva', null],
    ]);
    expect(host.card).toBeNull();
    expect(host.glasses.every((g) => g.wine === null)).toBe(true);
    // No glass of the host's carries the id its flight row has.
    expect(JSON.stringify(host.glasses)).not.toMatch(new RegExp(WINE_IDS.join('|')));

    const helper = viewFor(t, T_ANNA);
    expect(helper.card).toEqual([{ bag: 1, letter: 'C' }, { bag: 2, letter: 'A' }, { bag: 3, letter: 'B' }]);
    expect(leaks(helper)).toEqual([]);
  });

  test('the key belongs to nobody in a split tasting', () => {
    const t = tasting({ mode: 'double_blind', keyHolder: 'split' });
    expect(t.tasters.some((row) => holdsKey(t, row))).toBe(false);
  });

  test('a bag keeps the number it was dealt, whatever comes and goes in the flight', () => {
    const t = tasting({ mode: 'double_blind', keyHolder: 'split' });
    t.tasters[1].role = 'helper';
    // The wine of bag 2 is gone and a late bottle got bag 4.
    t.wines = [t.wines[0], t.wines[2], { ...t.wines[1], _id: 'bbbbbbbbbbbbbbbbbbbbbbb4', letter: 'D', bag: 4 }];
    expect(viewFor(t, T_HOST).flight.map((row) => row.bag)).toEqual([1, 3, 4]);
    expect(viewFor(t, T_ANNA).card).toEqual([{ bag: 1, letter: 'C' }, { bag: 3, letter: 'B' }, { bag: 4, letter: 'D' }]);
  });

  test('before the start no bag is dealt: the host\'s flight is numbered in its order', () => {
    const planned = tasting({ mode: 'double_blind', keyHolder: 'split', status: 'planned' });
    planned.wines = [planned.wines[2], planned.wines[0], planned.wines[1]].map((w) => ({ ...w, letter: null, bag: null }));
    expect(viewFor(planned, T_HOST).flight.map((row) => [row.bag, row.wine.name])).toEqual([
      [1, 'Rioja Gran Reserva'], [2, 'Barolo Cannubi'], [3, 'Chablis Les Clos'],
    ]);
  });
});

describe('a semi-blind tasting', () => {
  test('a taster gets the line-up in name order, and glasses that name nothing', () => {
    const view = viewFor(tasting({ mode: 'semi_blind' }), T_ANNA);
    expect(view.flight.map((row) => row.wine.name)).toEqual(['Barolo Cannubi', 'Chablis Les Clos', 'Rioja Gran Reserva']);
    expect(view.flight.every((row) => !('letter' in row) && !('bag' in row) && !('id' in row))).toBe(true);
    expect(view.glasses.every((g) => g.wine === null)).toBe(true);
    expect(JSON.stringify(view)).not.toMatch(new RegExp(WINE_IDS.join('|')));
  });

  const WHICH_WINE = [{ field: 'wine', points: 10 }];
  const guessOf = (tasterId, wineIndex, guessedIndex) => ({
    taster: tasterId, wine: WINE_IDS[wineIndex], score: null, scale: '100', normalized: null, note: '', updatedAt: new Date(),
    guess: { wine: WINE_IDS[guessedIndex], grapes: [], country: null, region: null, appellation: '', vintage: '', producer: '', price: null },
  });

  test('with "which wine" among the guesses a line-up row goes by its pick key, and nobody\'s glass carries a wine\'s id', () => {
    const t = tasting({ mode: 'semi_blind', guessFields: WHICH_WINE, entries: [guessOf(T_ANNA, 0, 2), guessOf(T_HOST, 0, 0)] });
    const view = viewFor(t, T_ANNA);
    expect(view.flight.map((row) => [row.id, row.wine.name])).toEqual(NAMES.map((name, i) => [PICKS[i], name]));
    expect(JSON.stringify(view)).not.toMatch(new RegExp(WINE_IDS.join('|')));
    // Her own guess comes back as the key she picked: glass C, guessed to be the Rioja.
    expect(view.glasses.find((g) => g.letter === 'C').my.guess.wine).toBe(PICKS[2]);
    // Apart from that guess no glass holds a key, so none says which row it is.
    expect(JSON.stringify(view.glasses.map(({ my, ...glass }) => glass))).not.toMatch(new RegExp(PICKS.join('|')));

    // The host's rows keep their own id for arranging the flight and carry the key beside it.
    const host = viewFor(t, T_HOST);
    expect(host.flight.map((row) => [row.id, row.pick])).toEqual(WINE_IDS.map((id, i) => [id, PICKS[i]]));
    expect(host.glasses.find((g) => g.letter === 'C').my.guess.wine).toBe(PICKS[0]);
    expect(JSON.stringify(host.glasses)).not.toMatch(new RegExp(WINE_IDS.join('|')));
  });

  test('without "which wine" nobody is sent a pick key', () => {
    for (const id of [T_HOST, T_ANNA, T_GUEST]) {
      expect(JSON.stringify(viewFor(tasting({ mode: 'semi_blind' }), id))).not.toMatch(new RegExp(PICKS.join('|')));
    }
  });

  test('the line-up stays when everything is revealed and when the tasting is closed, so every "which wine" guess can be named', () => {
    for (const status of ['revealed', 'closed']) {
      const t = tasting({ mode: 'semi_blind', status, guessFields: WHICH_WINE, entries: [guessOf(T_ANNA, 0, 2), guessOf(T_BEN, 0, 0)] });
      t.wines.forEach((w) => { w.revealedAt = new Date(); });
      const view = viewFor(t, T_GUEST);
      const named = (guess) => view.flight.find((row) => row.id === guess.wine).wine.name;
      const guesses = view.glasses.find((g) => g.letter === 'C').scores.map((s) => [String(s.taster), named(s.guess)]);
      expect(guesses.sort()).toEqual([[T_ANNA, 'Rioja Gran Reserva'], [T_BEN, 'Barolo Cannubi']]);
      expect(JSON.stringify(view)).not.toMatch(new RegExp(WINE_IDS.join('|')));
    }
  });

  test('a row of the line-up says the letter of its glass once that wine is revealed, never before', () => {
    const t = tasting({ mode: 'semi_blind', guessFields: WHICH_WINE });
    t.wines[1].revealedAt = new Date();
    expect(viewFor(t, T_ANNA).flight.map((row) => [row.wine.name, row.letters])).toEqual([
      ['Barolo Cannubi', undefined], ['Chablis Les Clos', ['A']], ['Rioja Gran Reserva', undefined],
    ]);
  });
});

describe('the answer of a revealed wine', () => {
  const PRICE = 98765;
  const ANSWER = {
    country: { id: null, name: 'Italy' }, region: { id: null, name: 'Piedmont', country: null }, appellation: 'Barolo',
    grapes: [{ id: null, name: 'Nebbiolo' }], producer: 'Brovia', vintage: '2016', price: PRICE, currency: 'ISK',
  };
  const guessed = (fields, extra = {}) => {
    const t = tasting({ guessFields: fields.map((field) => ({ field, points: 10 })), currency: 'ISK', ...extra });
    t.wines.forEach((w) => { w.revealedAt = new Date(); w.answer = ANSWER; });
    return t;
  };

  test('tells a taster and a guest only what was asked: what a bottle cost stays with the host unless the price is guessed', () => {
    const t = guessed(['grape'], { currency: 'SEK' });
    for (const id of [T_ANNA, T_GUEST]) {
      const view = viewFor(t, id);
      expect(view.glasses.map((g) => g.answer)).toEqual([0, 1, 2].map(() => ({ grapes: [{ id: null, name: 'Nebbiolo' }] })));
      // Read as text, whatever field it might hide in.
      const text = JSON.stringify(view);
      expect(text).not.toContain(String(PRICE));
      expect(text).not.toContain('ISK');
      expect(text).not.toContain('Piedmont');
    }
    // The answer is the host's to check and correct: their flight has all of it, their glasses what anyone's have.
    const host = viewFor(t, T_HOST);
    expect(host.flight[0].answer).toEqual({ ...ANSWER, region: { id: null, name: 'Piedmont' } });
    expect(JSON.stringify(host.glasses)).not.toContain(String(PRICE));
  });

  test('each field asked brings its part of the answer, the price with its currency', () => {
    const view = viewFor(guessed(['country', 'region', 'appellation', 'vintage', 'producer', 'price']), T_GUEST);
    expect(view.glasses[0].answer).toEqual({
      country: { id: null, name: 'Italy' }, region: { id: null, name: 'Piedmont' }, appellation: 'Barolo',
      vintage: '2016', producer: 'Brovia', price: PRICE, currency: 'ISK',
    });
  });

  test('a price answer in another currency than the tasting\'s earns nobody anything, and the host is shown both', () => {
    const t = guessed(['vintage', 'price'], { currency: 'SEK' });
    t.entries = [{
      taster: T_ANNA, wine: WINE_IDS[0], score: null, scale: '100', normalized: null, note: '', updatedAt: new Date(),
      guess: { wine: null, grapes: [], country: null, region: null, appellation: '', vintage: '2016', producer: '', price: PRICE },
    }];
    const view = viewFor(t, T_ANNA);
    expect(view.glasses.find((g) => g.letter === 'C').scores[0].points).toEqual({
      points: 10, of: 10, fields: { vintage: { points: 10, of: 10, known: true }, price: { points: 0, of: 0, known: false } },
    });
    expect(view.leaderboard).toEqual([{ taster: T_ANNA, points: 10, of: 30 }]);
    const host = viewFor(t, T_HOST);
    expect([host.currency, host.flight[0].answer.currency]).toEqual(['SEK', 'ISK']);

    // In the tasting's own currency the same guess is right.
    const same = guessed(['vintage', 'price']);
    same.entries = t.entries;
    expect(viewFor(same, T_ANNA).leaderboard).toEqual([{ taster: T_ANNA, points: 20, of: 60 }]);
  });

  test('nobody comes onto the leaderboard for what they entered for a glass that is still hidden', () => {
    const t = guessed(['vintage']);
    t.wines[2].revealedAt = null;
    const entered = (taster, i, over) => ({ taster, wine: WINE_IDS[i], score: null, scale: '100', normalized: null, note: '', guess: null, updatedAt: new Date(), ...over });
    const anna = entered(T_ANNA, 0, { score: 90 });
    const board = [{ taster: T_ANNA, points: 0, of: 20 }];
    for (const over of [{ note: 'corked?' }, { score: 80 }, { guess: { vintage: '2016' } }, { flavours: [{ name: 'tar' }] }]) {
      t.entries = [anna, entered(T_BEN, 2, over)];
      for (const id of [T_HOST, T_ANNA, T_GUEST]) expect([over, id, viewFor(t, id).leaderboard]).toEqual([over, id, board]);
    }
    // With its reveal they are.
    t.wines[2].revealedAt = new Date();
    expect(viewFor(t, T_ANNA).leaderboard.map((row) => row.taster).sort()).toEqual([T_ANNA, T_BEN]);
  });

  test('whoever holds the key is asked for no guess while others taste, and one that was sent all the same earns nothing', () => {
    const t = guessed(['vintage']);
    const said = (taster, vintage) => ({ taster, wine: WINE_IDS[0], score: 90, scale: '100', normalized: null, note: '', guess: { vintage }, updatedAt: new Date() });
    t.entries = [said(T_HOST, '2016'), said(T_ANNA, '2015')];
    const host = viewFor(t, T_HOST);
    expect(host.glasses.map((g) => g.noGuess)).toEqual([true, true, true]);
    expect(viewFor(t, T_ANNA).glasses.some((g) => 'noGuess' in g)).toBe(false);
    for (const view of [host, viewFor(t, T_ANNA)]) {
      expect(view.leaderboard).toEqual([{ taster: T_ANNA, points: 5, of: 30 }]);
      const [hosts, annas] = view.glasses.find((g) => g.letter === 'C').scores;
      // The score counts as it did.
      expect([hosts.score, 'points' in hosts, 'guess' in hosts, annas.points.points]).toEqual([90, false, false, 5]);
    }
    // Alone at the table they practise, and everything is asked and counted.
    const alone = { ...t, tasters: t.tasters.filter((row) => row._id === T_HOST), entries: [said(T_HOST, '2016')] };
    const mine = viewFor(alone, T_HOST);
    expect([mine.me.holdsKey, mine.glasses.some((g) => g.noGuess), mine.leaderboard]).toEqual([true, false, [{ taster: T_HOST, points: 10, of: 30 }]]);
    // Where nothing is guessed there is nothing to say.
    expect(viewFor(tasting(), T_HOST).glasses.some((g) => 'noGuess' in g)).toBe(false);
  });
});

describe('each taster brings a bottle', () => {
  const PRICE = 98765;
  const answerOf = (i) => ({
    country: { id: null, name: `Country ${i}` }, region: null, appellation: `Appellation ${i}`, grapes: [{ id: null, name: `Grape ${i}` }],
    producer: PRODUCERS[i], vintage: '2016', price: PRICE + i, currency: 'ISK',
  });
  // The host brought the Barolo (glass C), Anna the Chablis (A), the guest Carla the Rioja (B).
  const [HOSTS, ANNAS, CARLAS] = [0, 1, 2];
  const bringing = (overrides = {}) => {
    const t = tasting({ keyHolder: 'bringers', bring: true, ...overrides });
    t.wines = t.wines.map((w, i) => ({ ...w, broughtBy: [T_HOST, T_ANNA, T_GUEST][i], addedBy: [HOST, ANNA, null][i], bottle: i === ANNAS ? BOTTLE : null, answer: answerOf(i) }));
    return t;
  };
  // Everything that would tell somebody what wine `i` is, or tie a glass to it.
  const secretsOf = (i) => [NAMES[i], PRODUCERS[i], REGISTRY_IDS[i], PICKS[i], `Country ${i}`, `Appellation ${i}`, `Grape ${i}`, String(PRICE + i)];
  const told = (view, i) => secretsOf(i).filter((secret) => JSON.stringify(view).includes(secret));
  const MODES_WITH_LETTERS = ['blind', 'double_blind'];
  const GUESSING = [{ field: 'country', points: 10 }, { field: 'price', points: 10 }];

  test.each(MODES_WITH_LETTERS)('%s: nobody is sent a word about a wine they did not bring, the host as little as a taster or a guest', (mode) => {
    for (const status of ['planned', 'running']) {
      const t = bringing({ mode, status, guessFields: GUESSING });
      if (status === 'planned') t.wines = t.wines.map((w) => ({ ...w, letter: null, bag: null }));
      for (const [who, own] of [[T_HOST, HOSTS], [T_ANNA, ANNAS], [T_GUEST, CARLAS], [T_BEN, null]]) {
        const view = viewFor(t, who);
        for (const i of [HOSTS, ANNAS, CARLAS]) {
          if (i !== own) expect([status, who, told(view, i)]).toEqual([status, who, []]);
        }
        expect(view.me.holdsKey).toBe(false);
      }
    }
  });

  const WHICH_WINE = [{ field: 'wine', points: 10 }];
  const beforeTheStart = (t) => ({ ...t, status: 'planned', wines: t.wines.map((w) => ({ ...w, letter: null, bag: null })) });

  test('semi-blind: everyone, the host too, gets the same line-up once the letters are dealt, and nobody a word about who brought which', () => {
    const t = bringing({ mode: 'semi_blind', guessFields: WHICH_WINE });
    const listOf = (view) => (view.lineup || view.flight).map((row) => [row.id, row.wine.name]);
    for (const who of [T_HOST, T_ANNA, T_BEN, T_GUEST]) {
      const view = viewFor(t, who);
      expect([who, listOf(view)]).toEqual([who, NAMES.map((name, i) => [PICKS[i], name])]);
      // Nothing beside a letter but the taster's own.
      expect(view.glasses.filter((g) => g.wine).map((g) => g.letter)).toEqual({ [T_HOST]: ['C'], [T_ANNA]: ['A'], [T_BEN]: [], [T_GUEST]: ['B'] }[who]);
      if (who !== T_HOST) expect(JSON.stringify(view)).not.toMatch(/broughtBy/);
    }
    // The host's flight still says whose the others' bottles are and no more, and the list nothing of whose: no row holds both.
    const { flight, lineup } = viewFor(t, T_HOST);
    expect(flight.slice(1)).toEqual([{ revealed: false, letter: null, wine: null, broughtBy: 'Anna' }, { revealed: false, letter: null, wine: null, broughtBy: 'Carla' }]);
    for (const row of lineup) expect(Object.keys(row).sort()).toEqual(['id', 'wine']);
    expect(lineup.filter((row) => row.wine.mine).map((row) => row.wine.name)).toEqual([NAMES[HOSTS]]);
    // Nor does a wine's own id stand in it, which tells when the wine was put in.
    expect(JSON.stringify(lineup)).not.toMatch(new RegExp(WINE_IDS.join('|')));
  });

  test('semi-blind, before the start: the host reads whose bottles are there and no list, since a name would appear as somebody\'s bottle does', () => {
    const host = viewFor(beforeTheStart(bringing({ mode: 'semi_blind', guessFields: WHICH_WINE })), T_HOST);
    expect(host.lineup).toBeNull();
    for (const i of [ANNAS, CARLAS]) expect(told(host, i)).toEqual([]);
    expect(host.flight.map((row) => row.broughtBy)).toEqual([undefined, 'Anna', 'Carla']);
  });

  test('the line-up stands in one order, whatever order the wines were added in, also where two rows read the same', () => {
    const t = bringing({ mode: 'semi_blind', guessFields: WHICH_WINE });
    // The registry has merged two wines since, so both read by the one that is left. The labels they came with still tell them apart.
    t.wines[CARLAS] = { ...t.wines[CARLAS], wineDefinition: t.wines[ANNAS].wineDefinition };
    const orders = [[0, 1, 2], [2, 1, 0], [1, 2, 0], [2, 0, 1]].map((order) => {
      const view = viewFor({ ...t, wines: order.map((i) => t.wines[i]) }, T_HOST);
      return view.lineup.map((row) => row.id);
    });
    expect(orders).toEqual(Array(4).fill([PICKS[HOSTS], PICKS[ANNAS], PICKS[CARLAS]]));
  });

  test('the host of a semi-blind tasting has the line-up beside their flight; nobody else needs a second list, and in the other modes there is none', () => {
    for (const mode of ['open', ...MODES_WITH_LETTERS]) {
      expect([mode, viewFor(bringing({ mode, keyHolder: mode === 'open' ? 'host' : 'bringers' }), T_HOST).lineup]).toEqual([mode, null]);
    }
    for (const status of ['planned', 'running']) {
      const t = tasting({ mode: 'semi_blind', status });
      expect([status, viewFor(t, T_HOST).lineup.map((row) => row.wine.name)]).toEqual([status, viewFor(t, T_ANNA).flight.map((row) => row.wine.name)]);
    }
    for (const who of [T_ANNA, T_GUEST]) expect(viewFor(bringing({ mode: 'semi_blind' }), who).lineup).toBeNull();
  });

  test('the host\'s flight says whose bottle a row is, and of a bottle that is not theirs nothing else', () => {
    const { flight } = viewFor(bringing(), T_HOST);
    // No bag number, no flight and no id: a late bottle's number is that of its letter, a flight may hold
    // one bottle, and an id tells when a wine was put in.
    expect(flight[ANNAS]).toEqual({ revealed: false, letter: null, wine: null, broughtBy: 'Anna' });
    expect(flight[CARLAS]).toEqual({ revealed: false, letter: null, wine: null, broughtBy: 'Carla' });
    // Their own they see and manage as ever.
    expect(flight[HOSTS]).toMatchObject({ id: WINE_IDS[HOSTS], bag: 1, flight: 1, letter: 'C', wine: { name: 'Barolo Cannubi' }, answer: { appellation: 'Appellation 0', price: PRICE } });

    // Before the start no letter is dealt: the row can be put in order and taken out.
    const planned = bringing({ status: 'planned' });
    planned.wines = planned.wines.map((w) => ({ ...w, letter: null, bag: null }));
    expect(viewFor(planned, T_HOST).flight[ANNAS]).toEqual({ id: WINE_IDS[ANNAS], bag: 2, flight: 1, revealed: false, letter: null, wine: null, broughtBy: 'Anna' });
  });

  test('with more than one flight, and bottles that came late, the host\'s rows of the others\' stand by name after their own, a late one without a name, and hold nothing that ties one to a glass', () => {
    const t = bringing();
    // Carla's alone in the second flight; then a late one of Ben's, one of the host's, one of Anna's.
    t.wines[CARLAS].flight = 2;
    const late = (i, letter, bag, broughtBy) => ({ ...t.wines[i], _id: `bbbbbbbbbbbbbbbbbbbbbbb${bag}`, flight: 2, letter, bag, broughtBy, late: true });
    t.wines.push(late(ANNAS, 'D', 4, T_BEN), late(HOSTS, 'E', 5, T_HOST), late(ANNAS, 'F', 6, T_ANNA));
    const { flight, glasses } = viewFor(t, T_HOST);
    expect(flight.map((row) => [row.broughtBy, row.letter])).toEqual([[undefined, 'C'], [undefined, 'E'], [null, null], [null, null], ['Anna', null], ['Carla', null]]);
    expect(flight.slice(2).map((row) => Object.keys(row).sort())).toEqual(Array(4).fill(['broughtBy', 'letter', 'revealed', 'wine']));
    // The flights are on the glasses, where everyone reads them.
    expect(glasses.map((g) => [g.letter, g.flight])).toEqual([['A', 1], ['B', 2], ['C', 1], ['D', 2], ['E', 2], ['F', 2]]);
  });

  test('"which wine" is asked of everyone and counts in one total, the host\'s too', () => {
    const guess = (taster, i, wine) => ({
      taster, wine: WINE_IDS[i], score: 80, scale: '100', normalized: null, note: '', updatedAt: new Date(),
      guess: { wine: wine === null ? null : WINE_IDS[wine], grapes: [], country: { id: null, name: `Country ${i}` }, region: null, appellation: '', vintage: '', producer: '', price: null },
    });
    const semi = (fields) => {
      const t = bringing({ mode: 'semi_blind', guessFields: fields.map((field) => ({ field, points: 10 })), entries: [guess(T_HOST, ANNAS, null), guess(T_BEN, ANNAS, ANNAS)] });
      t.wines[ANNAS].revealedAt = new Date();
      return t;
    };
    // The host left "which wine" open: a guess not made, out of the same total.
    const both = viewFor(semi(['wine', 'country']), T_ANNA);
    expect(both.leaderboard).toEqual([{ taster: T_BEN, points: 20, of: 20 }, { taster: T_HOST, points: 10, of: 20 }]);
    const pointsOf = (view, taster) => view.glasses[0].scores.find((s) => s.taster === taster).points;
    expect(pointsOf(both, T_HOST)).toMatchObject({ points: 10, of: 20 });
    const only = semi(['wine']);
    expect(viewFor(only, T_ANNA).leaderboard).toEqual([{ taster: T_BEN, points: 10, of: 10 }, { taster: T_HOST, points: 0, of: 10 }]);
    // They pick from the line-up, by its key, and are right like anyone.
    only.entries[0].guess.wine = WINE_IDS[ANNAS];
    const host = viewFor(only, T_HOST);
    expect(host.glasses[0].my.guess.wine).toBe(host.lineup.find((row) => row.wine.name === NAMES[ANNAS]).id);
    expect(host.leaderboard.map((row) => row.points)).toEqual([10, 10]);
  });

  test('nobody guesses at the bottle they brought: the glass says so to them alone, and nobody is shown points for it', () => {
    const t = bringing({ guessFields: [{ field: 'country', points: 10 }] });
    t.entries = [HOSTS, ANNAS].map((i) => ({
      taster: T_ANNA, wine: WINE_IDS[i], score: 80, scale: '100', normalized: null, note: '', updatedAt: new Date(),
      guess: { wine: null, grapes: [], country: { id: null, name: `Country ${i}` }, region: null, appellation: '', vintage: '', producer: '', price: null },
    }));
    const asked = (id) => viewFor(t, id).glasses.filter((g) => !g.noGuess).map((g) => g.letter);
    expect([T_HOST, T_ANNA, T_GUEST, T_BEN].map(asked)).toEqual([['A', 'B'], ['B', 'C'], ['A', 'C'], ['A', 'B', 'C']]);
    t.wines.forEach((wine) => { wine.revealedAt = new Date(); });
    for (const id of [T_ANNA, T_BEN]) {
      const view = viewFor(t, id);
      expect(view.leaderboard).toEqual([{ taster: T_ANNA, points: 10, of: 20 }]);
      expect(view.glasses.filter((g) => g.scores.length).map((g) => [g.letter, g.scores[0].points?.points ?? null])).toEqual([['A', null], ['C', 10]]);
    }
  });

  test('the one who brought a wine is told what it is and which letter to write on it, and nobody else\'s', () => {
    const t = bringing();
    expect(viewFor(t, T_ANNA).myWines).toEqual([
      { id: WINE_IDS[ANNAS], letter: 'A', wine: expect.objectContaining({ name: 'Chablis Les Clos', mine: true }), answer: expect.objectContaining({ price: PRICE + 1, currency: 'ISK' }) },
    ]);
    expect(viewFor(t, T_GUEST).myWines.map((w) => [w.letter, w.wine.name])).toEqual([['B', 'Rioja Gran Reserva']]);
    expect(viewFor(t, T_HOST).myWines.map((w) => [w.letter, w.wine.name])).toEqual([['C', 'Barolo Cannubi']]);
    expect(viewFor(t, T_BEN).myWines).toEqual([]);
    // Their own glass is no riddle to them; the others are.
    expect(viewFor(t, T_ANNA).glasses.map((g) => [g.letter, g.wine && g.wine.name])).toEqual([['A', 'Chablis Les Clos'], ['B', null], ['C', null]]);

    const planned = bringing({ status: 'planned' });
    planned.wines = planned.wines.map((w) => ({ ...w, letter: null }));
    expect(viewFor(planned, T_ANNA).myWines.map((w) => [w.letter, w.wine.name])).toEqual([[null, 'Chablis Les Clos']]);
  });

  test('no glass carries a wine\'s id, and the id of a wine goes to its bringer and to the host who orders the flight', () => {
    const t = bringing();
    for (const who of [T_HOST, T_ANNA, T_BEN, T_GUEST]) {
      expect(JSON.stringify(viewFor(t, who).glasses)).not.toMatch(new RegExp(WINE_IDS.join('|')));
    }
    expect(WINE_IDS.filter((id) => JSON.stringify(viewFor(t, T_ANNA)).includes(id))).toEqual([WINE_IDS[ANNAS]]);
    expect(WINE_IDS.filter((id) => JSON.stringify(viewFor(t, T_BEN)).includes(id))).toEqual([]);
  });

  test('a revealed wine says who brought it, to everyone; the ones still hidden say nothing', () => {
    const t = bringing({ guessFields: [{ field: 'country', points: 10 }] });
    t.wines[ANNAS].revealedAt = new Date();
    for (const who of [T_HOST, T_ANNA, T_BEN, T_GUEST]) {
      const view = viewFor(t, who);
      expect(view.glasses.map((g) => [g.letter, g.broughtBy])).toEqual([['A', 'Anna'], ['B', undefined], ['C', undefined]]);
      expect(view.glasses[0].wine.name).toBe('Chablis Les Clos');
      if (who !== T_GUEST) expect(told(view, CARLAS)).toEqual([]);
    }
    // What Anna paid for it stays hers where the price is not guessed: the host reads the answer the tasters read.
    const host = viewFor(t, T_HOST);
    expect(host.flight[ANNAS]).toMatchObject({ letter: 'A', broughtBy: 'Anna', answer: { country: { id: null, name: 'Country 1' } } });
    expect(JSON.stringify(host)).not.toContain(String(PRICE + ANNAS));
  });

  test('a wine whose bringer is no longer in the tasting is nobody\'s: the host is not shown it, and no name stands by it', () => {
    const t = bringing();
    t.wines[ANNAS].broughtBy = null;
    const host = viewFor(t, T_HOST);
    expect(told(host, ANNAS)).toEqual([]);
    expect(host.flight[ANNAS]).toMatchObject({ broughtBy: null, wine: null, letter: null });
    t.wines[ANNAS].revealedAt = new Date();
    expect(viewFor(t, T_BEN).glasses[0]).toMatchObject({ letter: 'A', broughtBy: null, wine: { name: 'Chablis Les Clos' } });
  });

  test('a helper chosen before the switch was turned holds no key and gets no card', () => {
    const t = bringing({ mode: 'double_blind' });
    t.tasters[2].role = 'helper';
    const helper = viewFor(t, T_BEN);
    expect(helper.card).toBeNull();
    expect(helper.me.holdsKey).toBe(false);
    expect(leaks(helper)).toEqual([]);
  });

  test('an invited member who has not answered is told nothing of the bottles, and brings none yet', () => {
    const t = bringing({ status: 'planned' });
    t.tasters[2].state = 'invited';
    const view = viewFor(t, T_BEN);
    expect(leaks(view)).toEqual([]);
    expect(view.myWines).toEqual([]);
    expect(view.can.bring).toBe(false);
    expect(viewFor(t, T_ANNA).can.bring).toBe(true);
    expect(viewFor(tasting({ status: 'planned' }), T_ANNA).can.bring).toBe(false);
  });

  test('open: everyone sees every wine, and what a taster paid for theirs still goes to no one else', () => {
    const t = bringing({ mode: 'open', keyHolder: 'host', guessFields: [{ field: 'country', points: 10 }] });
    const host = viewFor(t, T_HOST);
    expect(host.flight.map((row) => [row.wine.name, row.broughtBy])).toEqual([['Barolo Cannubi', undefined], ['Chablis Les Clos', 'Anna'], ['Rioja Gran Reserva', 'Carla']]);
    expect(host.flight[ANNAS]).not.toHaveProperty('answer');
    expect(JSON.stringify(host)).not.toContain(String(PRICE + ANNAS));
    expect(JSON.stringify(viewFor(t, T_BEN))).not.toMatch(/9876\d/);
  });

  test('where the switch is off no wine is anybody\'s but the host\'s, whoever a row still names', () => {
    const t = bringing({ bring: false, keyHolder: 'helper', mode: 'double_blind' });
    expect(viewFor(t, T_ANNA).myWines).toEqual([]);
    expect(leaks(viewFor(t, T_ANNA))).toEqual([]);
    // The host of a double-blind tasting gets no letter of a wine they put in.
    expect(viewFor(t, T_HOST).flight.every((row) => row.letter === null && !('broughtBy' in row))).toBe(true);
  });

  test('two who brought the same bottle are each asked about their own glass only', () => {
    const t = bringing({ status: 'revealed', startedAt: new Date() });
    t.wines[HOSTS] = { ...t.wines[HOSTS], bottle: BOTTLE };
    t.wines.forEach((w) => { w.revealedAt = new Date(); });
    const asks = (who) => buildView(t, t.tasters.find((row) => row._id === who), { ...ctx(), askDrunk: new Set([BOTTLE]) }).glasses.filter((g) => g.askDrunk).map((g) => g.letter);
    expect(asks(T_ANNA)).toEqual(['A']);
    expect(asks(T_HOST)).toEqual(['C']);
    expect(asks(T_GUEST)).toEqual([]);
  });
});

describe('an open tasting', () => {
  test('every glass is named for every taster', () => {
    const view = viewFor(tasting({ mode: 'open' }), T_GUEST);
    expect(view.glasses.map((g) => g.wine.name)).toEqual(['Chablis Les Clos', 'Rioja Gran Reserva', 'Barolo Cannubi']);
  });

  test('before the start the tasters see the flight in pouring order', () => {
    const view = viewFor(tasting({ mode: 'open', status: 'planned', wines: tasting().wines.map((w) => ({ ...w, letter: null })) }), T_ANNA);
    expect(view.flight.map((row) => row.wine.name)).toEqual(NAMES);
  });
});

describe('scores', () => {
  const scored = () => {
    const t = tasting();
    const entry = (tasterId, wineIndex, score, note = '') => ({
      taster: tasterId, wine: WINE_IDS[wineIndex], score, scale: '100', normalized: toNormalized(score, '100'), note, updatedAt: new Date(),
    });
    t.entries = [
      entry(T_ANNA, 1, 90, 'Anna liked it'), entry(T_BEN, 1, 80, 'Ben was unsure'), entry(T_HOST, 1, 85),
      entry(T_ANNA, 0, 70, 'tight'),
    ];
    return t;
  };

  test('until the reveal a taster sees only their own entry', () => {
    const view = viewFor(scored(), T_ANNA);
    const glassA = view.glasses.find((g) => g.letter === 'A');
    expect(glassA.my).toMatchObject({ score: 90, note: 'Anna liked it' });
    expect(glassA.scores).toBeUndefined();
    expect(glassA.result).toBeUndefined();
    expect(JSON.stringify(view)).not.toContain('Ben was unsure');
  });

  test('the host sees who has scored a hidden wine, never what', () => {
    const view = viewFor(scored(), T_HOST);
    const glassA = view.glasses.find((g) => g.letter === 'A');
    expect(glassA.scoredBy.map(String).sort()).toEqual([T_ANNA, T_BEN, T_HOST].sort());
    expect(JSON.stringify(view)).not.toContain('Ben was unsure');
    expect(viewFor(scored(), T_ANNA).glasses.find((g) => g.letter === 'A').scoredBy).toBeUndefined();
  });

  test('a revealed wine shows the group figures, everybody\'s scores, and the asker against the group', () => {
    const t = scored();
    t.wines[1].revealedAt = new Date();
    const glassA = viewFor(t, T_BEN).glasses.find((g) => g.letter === 'A');
    expect(glassA.result).toMatchObject({ average: 85, low: 80, high: 90, count: 3, rank: 1, spread: 4.08, myDelta: -5 });
    expect(glassA.scores.map((s) => [String(s.taster), s.score, s.note]).sort()).toEqual([
      [T_ANNA, 90, 'Anna liked it'], [T_BEN, 80, 'Ben was unsure'], [T_HOST, 85, ''],
    ].sort());
  });
});

describe('who sees whom', () => {
  test('an invited member sees the host and themselves, no glasses, and can answer', () => {
    const t = tasting();
    t.tasters[2].state = 'invited';
    const view = viewFor(t, T_BEN);
    expect(view.tasters.map((row) => row.name).sort()).toEqual(['Ben', 'Hanna Host']);
    expect(view.glasses).toBeNull();
    expect(view.can).toMatchObject({ respond: true, score: false });
    expect(leaks(view)).toEqual([]);
  });

  test('an invitation can be answered, and one sent, while the tasting is planned or running: after that nobody would be let in', () => {
    const at = (status) => {
      const t = tasting({ status });
      t.tasters[2].state = 'invited';
      return [viewFor(t, T_BEN).can.respond, viewFor(t, T_HOST).can.invite];
    };
    expect(['planned', 'running', 'revealed', 'closed'].map(at)).toEqual([[true, true], [true, true], [false, false], [false, false]]);
  });

  test('a taster sees the others who joined, not the ones only invited', () => {
    const t = tasting();
    t.tasters[2].state = 'invited';
    expect(viewFor(t, T_ANNA).tasters.map((row) => row.name).sort()).toEqual(['Anna', 'Carla', 'Hanna Host']);
    expect(viewFor(t, T_HOST).tasters).toHaveLength(4);
  });
});

describe('after the evening', () => {
  const done = (extra = {}) => {
    const t = tasting({ status: 'closed', closedAt: new Date('2027-01-10T20:00:00Z'), ...extra });
    t.wines.forEach((w) => { w.revealedAt = new Date(); });
    t.entries = [{ taster: T_ANNA, wine: WINE_IDS[0], score: 88, scale: '100', normalized: 76, note: '', updatedAt: new Date() }];
    return t;
  };

  test('a member who scored is asked once to save their notes; a guest never', () => {
    expect(viewFor(done(), T_ANNA).prompts.notes).toBe(true);
    expect(viewFor(done(), T_BEN).prompts.notes).toBe(false); // scored nothing
    expect(viewFor(done(), T_GUEST).prompts.notes).toBe(false);
    const answered = done();
    answered.tasters[1].notesAnsweredAt = new Date();
    expect(viewFor(answered, T_ANNA).prompts.notes).toBe(false);
  });

  test('nobody is asked to save notes where a yes would save nothing: a guess alone, or a faulty bottle nothing was written of', () => {
    const asked = (entry, wine = {}) => {
      const t = done();
      Object.assign(t.wines[0], wine);
      t.entries = [{ taster: T_ANNA, wine: WINE_IDS[0], score: null, scale: '100', normalized: null, note: '', guess: null, grid: null, flavours: [], updatedAt: new Date(), ...entry }];
      return viewFor(t, T_ANNA).prompts.notes;
    };
    const guess = { country: 'Italy', grapes: [] };
    expect(asked({ guess })).toBe(false);
    for (const [what, entry] of Object.entries({ score: { score: 88 }, rank: { rank: 1 }, note: { note: 'tar' }, grid: { grid: { acidity: 4 } }, flavours: { flavours: [{ name: 'plum' }] } })) {
      expect([what, asked({ guess, ...entry })]).toEqual([what, true]);
      // Of a faulty bottle the note alone goes home (services/tastingFaulty).
      expect([what, asked({ guess, ...entry }, { faulty: true })]).toEqual([what, what === 'note']);
    }
  });

  test('a closed tasting with guests says when they are deleted: 30 days after it closed', () => {
    expect(viewFor(done(), T_HOST).guestsDeletedAt.toISOString()).toBe('2027-02-09T20:00:00.000Z');
    const membersOnly = done();
    membersOnly.tasters = membersOnly.tasters.filter((row) => row.user);
    expect(viewFor(membersOnly, T_HOST).guestsDeletedAt).toBeNull();
  });

  test('a closed tasting names every wine and takes no more scores', () => {
    const view = viewFor(done(), T_GUEST);
    expect(view.glasses.every((g) => g.wine && g.wine.name)).toBe(true);
    expect(view.can.score).toBe(false);
  });

  test('"mark it as drunk?" is asked about a bottle that was poured, never in a tasting that did not start', () => {
    const asks = (extra) => {
      const t = done(extra);
      t.wines[0].bottle = BOTTLE;
      const view = buildView(t, t.tasters[0], { ...ctx(), askDrunk: new Set([BOTTLE]) });
      return view.glasses.map((g) => [g.letter, g.askDrunk]);
    };
    expect(asks({ startedAt: new Date('2027-01-10T18:00:00Z') })).toEqual([['A', false], ['B', false], ['C', true]]);
    expect(asks({ startedAt: null })).toEqual([['A', false], ['B', false], ['C', false]]);
  });
});

describe('the join link on the host\'s screen', () => {
  test('it reads open while it lets people in: planned or running, never once the wines are revealed or the tasting is closed', () => {
    const joinAt = (status, extra = {}) => viewFor(tasting({ status, ...extra }), T_HOST).join;
    expect(joinAt('planned')).toEqual({ open: true, code: 'JOINCODEJOINCODEJOINCO' });
    expect(joinAt('running')).toEqual({ open: true, code: 'JOINCODEJOINCODEJOINCO' });
    expect(joinAt('revealed')).toEqual({ open: false, code: 'JOINCODEJOINCODEJOINCO' });
    expect(joinAt('closed')).toEqual({ open: false, code: 'JOINCODEJOINCODEJOINCO' });
    // Shut by the host, or never opened.
    expect(joinAt('running', { joinOpen: false })).toEqual({ open: false, code: 'JOINCODEJOINCODEJOINCO' });
    expect(joinAt('planned', { joinCode: undefined })).toEqual({ open: false, code: null });
  });
});

describe('a tasting of a group', () => {
  const GROUP_ID = '999999999999999999999901';
  const inGroup = (state) => ({ _id: GROUP_ID, name: 'Tuesday Club', members: [{ user: HOST, state: 'joined' }, { user: ANNA, state }] });
  const groupFor = (tasterId, group) => {
    const t = tasting();
    return buildView(t, t.tasters.find((row) => row._id === tasterId), { ...ctx(), group });
  };

  test('everyone in it reads what the group is called; the id that opens its page only who has a row in the group', () => {
    for (const state of ['joined', 'invited', 'declined']) expect(groupFor(T_ANNA, inGroup(state)).group).toEqual({ id: GROUP_ID, name: 'Tuesday Club' });
    for (const outsider of [T_BEN, T_GUEST]) {
      expect(groupFor(outsider, inGroup('joined')).group).toEqual({ name: 'Tuesday Club' });
      expect(JSON.stringify(groupFor(outsider, inGroup('joined')))).not.toContain(GROUP_ID);
    }
    expect(leaks(groupFor(T_ANNA, inGroup('joined')))).toEqual([]);
  });

  test('the host is offered to make a group of its people while it has none, and nobody else ever is', () => {
    expect(groupFor(T_HOST, null)).toMatchObject({ group: null, can: { makeGroup: true, setGroup: true } });
    expect(groupFor(T_HOST, inGroup('joined')).can).toMatchObject({ makeGroup: false, setGroup: true });
    expect(groupFor(T_ANNA, null).can).toMatchObject({ makeGroup: false, setGroup: false });
  });

  test('a tasting that is not closed gives the page of its group nothing, whatever is revealed of it', () => {
    const revealed = tasting().wines.map((wine) => ({ ...wine, revealedAt: new Date() }));
    for (const status of ['planned', 'running', 'revealed']) expect(closedRecordOf(tasting({ status, wines: revealed }))).toBeNull();
    expect(closedRecordOf(null)).toBeNull();
    expect(closedRecordOf(tasting({ status: 'closed', wines: revealed }))).toMatchObject({ winners: [], scored: [], guessers: [] });
  });
});
