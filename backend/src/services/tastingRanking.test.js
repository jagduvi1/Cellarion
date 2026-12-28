/**
 * A tasting whose wines are ranked instead of scored: the tally of ranks
 * (services/tastingTally tallyRanks) and what each person may see of the
 * ranks (services/tastingView.buildView). Saving a ranking is covered against
 * a real MongoDB in services/tastingRanking.mongo.test.js.
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/Cellar', () => ({}));
jest.mock('../models/Tasting', () => ({}));
jest.mock('../models/User', () => ({}));

const { tallyRanks, tallyFor } = require('./tastingTally');
const { isDone } = require('./tastingGuess');
const { buildView } = require('./tastingView');
const { isRanked } = require('../config/tastings');

/** Entries from "taster: wines best first", one line a taster. */
const ranked = (orders) => Object.entries(orders)
  .flatMap(([taster, order]) => order.map((wine, i) => ({ taster, wine, rank: i + 1, score: null, scale: '100', normalized: null, note: '', guess: null })));
const wine = (id, flight = 1, extra = {}) => ({ _id: id, flight, ...extra });
const placesOf = (tally) => Object.fromEntries([...tally].map(([id, figures]) => [id, figures.rank]));

describe('the tally of ranks', () => {
  const FLIGHT = [wine('w1'), wine('w2'), wine('w3')];

  test('a wine\'s average rank over the tasters, to two decimals, with the best and the worst rank it got', () => {
    const tally = tallyRanks(FLIGHT, ranked({ anna: ['w1', 'w2', 'w3'], ben: ['w1', 'w3', 'w2'], carl: ['w2', 'w1', 'w3'] }));
    expect(tally.get('w1')).toEqual({ average: 1.33, count: 3, spread: 0.47, low: 1, high: 2, rank: 1, mostDivisive: false });
    expect(tally.get('w2')).toEqual({ average: 2, count: 3, spread: 0.82, low: 1, high: 3, rank: 2, mostDivisive: true });
    expect(tally.get('w3')).toEqual({ average: 2.67, count: 3, spread: 0.47, low: 2, high: 3, rank: 3, mostDivisive: false });
  });

  test('lower is better: the wine most tasters put first takes first place', () => {
    expect(placesOf(tallyRanks(FLIGHT, ranked({ anna: ['w3', 'w2', 'w1'], ben: ['w3', 'w2', 'w1'] })))).toEqual({ w3: 1, w2: 2, w1: 3 });
  });

  test('wines with the same average rank share a place, and the next place is skipped', () => {
    const tally = tallyRanks([...FLIGHT, wine('w4')], ranked({ anna: ['w1', 'w2', 'w3', 'w4'], ben: ['w1', 'w3', 'w2', 'w4'] }));
    expect([tally.get('w2').average, tally.get('w3').average]).toEqual([2.5, 2.5]);
    expect(placesOf(tally)).toEqual({ w1: 1, w2: 2, w3: 2, w4: 4 });
  });

  test('a wine nobody ranked has no place and takes none; a note without a rank is not counted', () => {
    const entries = [...ranked({ anna: ['w2', 'w1'] }), { taster: 'ben', wine: 'w1', rank: null, score: null, scale: '100', note: 'closed' }, { taster: 'ben', wine: 'w3', score: null, scale: '100', note: 'thin' }];
    const tally = tallyRanks(FLIGHT, entries);
    expect(tally.get('w1')).toMatchObject({ average: 2, count: 1, rank: 2 });
    expect(tally.get('w3')).toEqual({ average: null, count: 0, spread: null, low: null, high: null, rank: null, mostDivisive: false });
  });

  test('a place is a place in the wine\'s own flight: last of two is not ahead of third of four', () => {
    const wines = [wine('a1'), wine('a2'), wine('a3'), wine('a4'), wine('b1', 2), wine('b2', 2)];
    const order = { anna: ['a1', 'a2', 'a3', 'a4'] };
    const entries = [...ranked(order), ...ranked({ anna: ['b1', 'b2'] })];
    expect(placesOf(tallyRanks(wines, entries))).toEqual({ a1: 1, a2: 2, a3: 3, a4: 4, b1: 1, b2: 2 });
  });

  test('the wine a flight agreed least on is named flight by flight: the spread of a rank grows with the flight', () => {
    // Three wines, and four tasters split evenly between first and last over one of them: as far apart as they can be.
    const three = [wine('a1'), wine('a2'), wine('a3')];
    const split = { anna: ['a1', 'a2', 'a3'], ben: ['a1', 'a2', 'a3'], carl: ['a2', 'a3', 'a1'], dora: ['a2', 'a3', 'a1'] };
    // Eight wines, and one taster of four who puts the first one fourth.
    const eight = Array.from({ length: 8 }, (_, i) => wine(`b${i + 1}`, 2));
    const same = eight.map((w) => w._id);
    const nearly = { anna: same, ben: same, carl: same, dora: ['b2', 'b3', 'b4', 'b1', 'b5', 'b6', 'b7', 'b8'] };
    const divisive = (tally) => [...tally].filter(([, figures]) => figures.mostDivisive).map(([id]) => id);

    const live = tallyRanks([...eight, ...three], [...ranked(split), ...ranked(nearly)]);
    expect([live.get('a1').spread, live.get('b1').spread]).toEqual([1, 1.3]);
    expect(divisive(live).sort()).toEqual(['a1', 'b1']);
    // And the same of a closed tasting, from the figures on record.
    const frozen = [...eight, ...three].map((w) => ({ ...w, result: live.get(w._id) }));
    expect(divisive(tallyRanks(frozen, [])).sort()).toEqual(['a1', 'b1']);
  });

  test('ranks given before a bottle joined count as they were given, and the count says how many ranked each wine', () => {
    const entries = ranked({ anna: ['w2', 'w1', 'w3'], ben: ['late', 'w1', 'w2', 'w3'], carl: ['late', 'w1', 'w2', 'w3'] });
    const tally = tallyRanks([...FLIGHT, wine('late')], entries);
    expect([...tally].map(([id, { average, count, rank }]) => [id, average, count, rank])).toEqual([
      ['w1', 2, 3, 2], ['w2', 2.33, 3, 3], ['w3', 3.67, 3, 4], ['late', 1, 2, 1],
    ]);
  });

  test('frozen figures win over the entries, places included, so a closed tasting reads the same once entries are gone', () => {
    const frozen = [
      wine('w1', 1, { result: { average: 1.8, count: 5, spread: 0.75, low: 1, high: 3, rank: 1 } }),
      wine('w2', 1, { result: { average: 2.1, count: 5, spread: 0.4, low: 1, high: 3, rank: 2 } }),
    ];
    const tally = tallyRanks(frozen, ranked({ anna: ['w2', 'w1'] }));
    expect(tally.get('w1')).toEqual({ average: 1.8, count: 5, spread: 0.75, low: 1, high: 3, rank: 1, mostDivisive: true });
    expect(tally.get('w2')).toEqual({ average: 2.1, count: 5, spread: 0.4, low: 1, high: 3, rank: 2, mostDivisive: false });
  });

  test('a tasting is tallied the way it is judged, and one that does not say is scored', () => {
    const entries = [
      { taster: 'anna', wine: 'w1', rank: 1, score: 80, scale: '100', normalized: 40 },
      { taster: 'anna', wine: 'w2', rank: 2, score: 95, scale: '100', normalized: 85 },
    ];
    const wines = [wine('w1'), wine('w2')];
    expect(placesOf(tallyFor({ method: 'rank', scale: '100', wines, entries }, wines))).toEqual({ w1: 1, w2: 2 });
    for (const method of ['score', undefined]) {
      expect(placesOf(tallyFor({ method, scale: '100', wines, entries }, wines))).toEqual({ w1: 2, w2: 1 });
      expect(isRanked({ method })).toBe(false);
    }
  });
});

test('a taster who ranked a glass is done with it, whatever else they left out', () => {
  expect(isDone({ score: null, rank: 2, guess: null })).toBe(true);
  expect(isDone({ score: null, rank: null, note: 'tar', guess: null })).toBe(false);
  // An entry written before there were ranks.
  expect(isDone({ score: null, note: 'tar' })).toBe(false);
});

test('where the wines are ranked a guess does not make a taster done: their order is still to come', () => {
  const guessed = { score: null, rank: null, guess: { vintage: '2016' } };
  expect(isDone(guessed, { ranked: true })).toBe(false);
  expect(isDone({ ...guessed, rank: 1 }, { ranked: true })).toBe(true);
  // Where they are scored it is: a taster may play the guessing alone.
  expect(isDone(guessed)).toBe(true);
});

describe('what each person may see of the ranks', () => {
  const HOST = 'aaaaaaaaaaaaaaaaaaaaaaa1';
  const ANNA = 'aaaaaaaaaaaaaaaaaaaaaaa2';
  const T_HOST = 'dddddddddddddddddddddd01';
  const T_ANNA = 'dddddddddddddddddddddd02';
  const T_GUEST = 'dddddddddddddddddddddd03';
  const NAMES = ['Barolo Cannubi', 'Chablis Les Clos', 'Rioja Gran Reserva'];
  const WINE_IDS = ['bbbbbbbbbbbbbbbbbbbbbbb1', 'bbbbbbbbbbbbbbbbbbbbbbb2', 'bbbbbbbbbbbbbbbbbbbbbbb3'];
  const row = (id, user, role = 'taster', guestName = null) => ({ _id: id, user, guestName, role, state: 'joined', scale: null });
  const [W1, W2, W3] = WINE_IDS;
  const tasting = (over = {}) => ({
    _id: 'eeeeeeeeeeeeeeeeeeeeeeee', host: HOST, name: 'Ranked flight', mode: 'blind', keyHolder: 'host', method: 'rank', scale: '100', ownScale: false,
    status: 'running', version: 3,
    wines: WINE_IDS.map((id, i) => ({
      _id: id, flight: 1, bag: i + 1, letter: ['C', 'A', 'B'][i], label: { name: NAMES[i], producer: 'Producer', vintage: '2016' }, addedBy: HOST, revealedAt: null, result: null,
    })),
    tasters: [row(T_HOST, HOST, 'host'), row(T_ANNA, ANNA), row(T_GUEST, null, 'taster', 'Carla')],
    entries: ranked({ [T_HOST]: [W3, W1, W2], [T_ANNA]: [W1, W3, W2] }),
    ...over,
  });
  const viewFor = (t, tasterId) => buildView(t, t.tasters.find((one) => one._id === tasterId), {
    names: new Map([[HOST, 'Hanna'], [ANNA, 'Anna']]), wines: new Map(), askDrunk: new Set(),
  });
  const mine = (view) => view.glasses.map((g) => [g.letter, g.my && g.my.rank]);

  test('until the reveal a taster is sent their own ranks by letter, nobody else\'s and no wine', () => {
    for (const mode of ['blind', 'semi_blind', 'double_blind']) {
      const t = tasting({ mode, keyHolder: mode === 'double_blind' ? 'helper' : 'host' });
      const anna = viewFor(t, T_ANNA);
      expect(anna.method).toBe('rank');
      expect(mine(anna)).toEqual([['A', 3], ['B', 2], ['C', 1]]);
      const guest = viewFor(t, T_GUEST);
      expect(mine(guest)).toEqual([['A', null], ['B', null], ['C', null]]);
      for (const view of [anna, guest]) {
        for (const glass of view.glasses) {
          expect(glass.wine).toBeNull();
          for (const told of ['scores', 'result', 'scoredBy', 'id']) expect(glass).not.toHaveProperty(told);
        }
        const text = JSON.stringify(view.glasses);
        expect([...NAMES, ...WINE_IDS].filter((secret) => text.includes(secret))).toEqual([]);
      }
    }
  });

  test('the host is told who has ranked a hidden glass, never where they put it', () => {
    const view = viewFor(tasting(), T_HOST);
    for (const glass of view.glasses) {
      expect(glass.scoredBy).toEqual([T_HOST, T_ANNA]);
      expect(glass).not.toHaveProperty('scores');
    }
    expect(JSON.stringify(view).match(/"rank":/g)).toHaveLength(3); // the host's own
  });

  test('somebody who only guessed is not among those the host is told are done', () => {
    const entries = [...tasting().entries, ...WINE_IDS.map((wine) => ({ taster: T_GUEST, wine, score: null, rank: null, note: '', guess: { vintage: '2016' } }))];
    const guessFields = [{ field: 'vintage', points: 10 }];
    const doneWith = (over) => viewFor(tasting({ entries, guessFields, ...over }), T_HOST).glasses.map((g) => g.scoredBy);
    expect(doneWith({})).toEqual([[T_HOST, T_ANNA], [T_HOST, T_ANNA], [T_HOST, T_ANNA]]);
    expect(doneWith({ method: 'score' }).every((who) => who.includes(T_GUEST))).toBe(true);
  });

  test('a revealed wine has its average rank, its place, everybody\'s rank, and how far the asker\'s is from the group\'s', () => {
    const t = tasting({ status: 'revealed' });
    for (const one of t.wines) one.revealedAt = new Date();
    const view = viewFor(t, T_ANNA);
    const glassB = view.glasses.find((g) => g.letter === 'B');
    expect(glassB.result).toEqual({ average: 1.5, count: 2, spread: 0.5, low: 1, high: 2, rank: 1, mostDivisive: false, myDelta: 0.5 });
    expect(glassB.scores.map((s) => [s.taster, s.rank, s.score])).toEqual([[T_HOST, 1, null], [T_ANNA, 2, null]]);
    // Carla ranked nothing: there is nothing of hers to compare.
    expect(viewFor(t, T_GUEST).glasses.find((g) => g.letter === 'B').result.myDelta).toBeNull();
  });

  test('a tasting that is scored carries no ranks, and says that it is scored', () => {
    const view = viewFor(tasting({ method: undefined }), T_ANNA);
    expect(view.method).toBe('score');
    expect(JSON.stringify(view)).not.toContain('"rank"');
  });
});
