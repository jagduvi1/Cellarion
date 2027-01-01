/**
 * A wine whose bottle was faulty (services/tastingFaulty) is left out of
 * everything that ranks or compares: the places, and where the wines are ranked
 * every place a taster gave another wine (tastingTally), the evening in
 * numbers (tastingStats), the guessing game (tastingGuess and the leaderboard
 * of tastingView). And the mark tells nobody which wine is in the glass that
 * carries it. Setting the mark is covered in services/tastingFaulty.mongo.test.js.
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/Cellar', () => ({}));
jest.mock('../models/Tasting', () => ({}));
jest.mock('../models/User', () => ({}));

const { tallyFor, soundPlaces } = require('./tastingTally');
const { tastingStats, headToHead, bestValue } = require('./tastingStats');
const { scoreGuess } = require('./tastingGuess');
const { buildView } = require('./tastingView');
const { toNormalized } = require('../utils/ratingUtils');

const LETTERS = ['A', 'B', 'C', 'D', 'E'];
const wine = (letter, over = {}) => ({ _id: `w${letter}`, letter, flight: 1, ...over });
/** { anna: [90, 85, null] }: Anna's score of A and B, and none of C. */
const scored = (table, over = {}) => ({
  method: 'score', scale: '100',
  wines: Object.values(table)[0].map((_, i) => wine(LETTERS[i])),
  entries: Object.entries(table).flatMap(([taster, scores]) => scores.map((score, i) => ({
    taster, wine: `w${LETTERS[i]}`, score, scale: '100', normalized: score === null ? null : toNormalized(score, '100'),
  }))),
  tasters: Object.keys(table).map((_id) => ({ _id })),
  ...over,
});
/** { anna: 'CAB' }: Anna put C first. */
const ranked = (table, over = {}) => ({
  method: 'rank', scale: '100',
  wines: [...new Set(Object.values(table).join(''))].sort().map((letter) => wine(letter)),
  entries: Object.entries(table).flatMap(([taster, order]) => [...order].map((letter, i) => ({ taster, wine: `w${letter}`, rank: i + 1, score: null, scale: '100', normalized: null }))),
  tasters: Object.keys(table).map((_id) => ({ _id })),
  ...over,
});
const marked = (tasting, ...letters) => ({ ...tasting, wines: tasting.wines.map((w) => (letters.includes(w.letter) ? { ...w, faulty: true } : w)) });
/** The same evening where that bottle was never opened. */
const without = (tasting, letter) => ({
  ...tasting, wines: tasting.wines.filter((w) => w.letter !== letter), entries: tasting.entries.filter((e) => e.wine !== `w${letter}`),
});
const placesOf = (tasting) => Object.fromEntries([...tallyFor(tasting, tasting.wines)].map(([id, { rank }]) => [id[1], rank]));

describe('the places', () => {
  const evening = scored({ anna: [95, 90, 80, 60], ben: [97, 88, 80, 95] });

  test('a faulty wine has its figures and no place, and the others are placed as if it were not there', () => {
    expect(placesOf(evening)).toEqual({ A: 1, B: 2, C: 3, D: 4 });
    // The best by its average, one in the middle, and the worst.
    expect(placesOf(marked(evening, 'A'))).toEqual({ A: null, B: 1, C: 2, D: 3 });
    expect(placesOf(marked(evening, 'B'))).toEqual({ A: 1, B: null, C: 2, D: 3 });
    expect(placesOf(marked(evening, 'D'))).toEqual({ A: 1, B: 2, C: 3, D: null });
    for (const letter of LETTERS.slice(0, 4)) {
      const { [letter]: none, ...others } = placesOf(marked(evening, letter));
      expect([letter, none, others]).toEqual([letter, null, placesOf(without(evening, letter))]);
    }
    expect(tallyFor(marked(evening, 'D'), marked(evening, 'D').wines).get('wD')).toEqual({ average: 77.5, count: 2, spread: 17.5, low: 60, high: 95, rank: null, mostDivisive: false });
  });

  test('a place the faulty wine would have shared is shared no more', () => {
    const level = scored({ anna: [90, 90, 80] });
    expect(placesOf(level)).toEqual({ A: 1, B: 1, C: 3 });
    expect(placesOf(marked(level, 'A'))).toEqual({ A: null, B: 1, C: 2 });
  });

  test('it is not the wine the group agreed least on: that is one of the others', () => {
    const divisive = (tasting) => [...tallyFor(tasting, tasting.wines)].filter(([, f]) => f.mostDivisive).map(([id]) => id);
    expect(divisive(evening)).toEqual(['wD']);
    expect(divisive(marked(evening, 'D'))).toEqual([]);
    const oneMore = scored({ anna: [95, 90, 80, 60], ben: [97, 83, 80, 95] });
    expect(divisive(marked(oneMore, 'D'))).toEqual(['wB']);
  });

  /** The orders with this letter struck out: what each taster would have said of the others. */
  const struck = (table, letters) => Object.fromEntries(Object.entries(table).map(([taster, order]) => [taster, [...order].filter((letter) => !letters.includes(letter)).join('')]));
  const figuresOf = (tasting) => Object.fromEntries([...tallyFor(tasting, tasting.wines)].map(([id, figures]) => [id[1], figures]));

  test('where the wines are ranked, every figure of the others is the one they would have without it, and it has none itself', () => {
    const orders = { anna: 'BACD', ben: 'BCAD', carl: 'ABCD', dora: 'DCBA' };
    expect(placesOf(ranked(orders))).toEqual({ A: 2, B: 1, C: 2, D: 4 });
    for (const faulty of ['A', 'B', 'C', 'D', 'BC', 'ABC']) {
      const figures = figuresOf(marked(ranked(orders), ...faulty));
      for (const letter of faulty) {
        expect([faulty, letter, figures[letter]]).toEqual([faulty, letter, { average: null, count: 0, spread: null, low: null, high: null, rank: null, mostDivisive: false }]);
        delete figures[letter];
      }
      expect([faulty, figures]).toEqual([faulty, figuresOf(ranked(struck(orders, faulty)))]);
    }
  });

  test('where the tasters put a faulty wine does not decide which of the others is first', () => {
    // A before C for three of the five; the other two put the faulty B between them.
    const flight = ranked({ anna: 'ACB', ben: 'ACB', carl: 'ACB', dora: 'CBA', eva: 'CBA' });
    const averages = (tasting) => Object.fromEntries(Object.entries(figuresOf(tasting)).map(([letter, { average }]) => [letter, average]));
    expect([averages(marked(flight, 'B')), placesOf(marked(flight, 'B'))]).toEqual([{ A: 1.4, B: null, C: 1.6 }, { A: 1, B: null, C: 2 }]);
    // Counted, it would have been the other one: so it stands while nobody has marked the glass, and again once the mark is taken away.
    expect([averages(flight), placesOf(flight)]).toEqual([{ A: 1.8, B: 2.6, C: 1.6 }, { A: 2, B: 3, C: 1 }]);
  });

  test('a taster\'s own place of a wine is the one they gave it, less the faulty ones they put before it', () => {
    const flight = marked(ranked({ anna: 'BACD', ben: 'CDAB' }), 'B', 'C');
    const placeOf = soundPlaces(flight);
    const placed = (taster) => Object.fromEntries(flight.entries.filter((e) => e.taster === taster).map((e) => [e.wine[1], placeOf(e)]));
    expect([placed('anna'), placed('ben')]).toEqual([{ A: 1, B: null, C: null, D: 2 }, { A: 2, B: null, C: null, D: 1 }]);
    expect([placeOf(null), placeOf({ taster: 'anna', wine: 'wA', rank: null }), placeOf({ taster: 'anna', wine: 'elsewhere', rank: 1 })]).toEqual([null, null, null]);
    // What they gave is as they gave it.
    expect(flight.entries.map((e) => e.rank)).toEqual([1, 2, 3, 4, 1, 2, 3, 4]);
  });

  test('a faulty wine of one ranked flight changes nothing in another', () => {
    const two = ranked({ anna: 'ABCD', ben: 'BADC' });
    const flights = { ...two, wines: two.wines.map((w) => ({ ...w, flight: 'AB'.includes(w.letter) ? 1 : 2 })) };
    flights.entries.forEach((e) => { if ('wC wD'.includes(e.wine)) e.rank -= 2; });
    const before = tallyFor(flights, flights.wines);
    const after = tallyFor(marked(flights, 'A'), marked(flights, 'A').wines);
    expect([after.get('wA').rank, after.get('wB').rank]).toEqual([null, 1]);
    for (const id of ['wC', 'wD']) expect([id, after.get(id)]).toEqual([id, before.get(id)]);
  });
});

describe('the evening in numbers', () => {
  const numbers = (tasting) => tastingStats(tasting, 'anna');
  const priced = (tasting) => ({
    ...tasting, showPrices: true, currency: 'USD', wines: tasting.wines.map((w, i) => ({ ...w, answer: { price: [10, 40, 60, 90, 50][i], currency: 'USD' } })),
  });
  const evening = priced(scored({ anna: [95, 90, 80, 85, 88], ben: [96, 91, 82, 84, 60], carl: [94, 85, 90, 70, 75], dora: [97, 90, 75, 85, 91] }));

  test('the winner, the best buy and who judged alike are those of the evening without the faulty bottle', () => {
    expect(numbers(evening)).toMatchObject({ winner: { first: 'A', second: 'B' }, value: [{ letter: 'A' }, expect.anything(), expect.anything(), expect.anything(), expect.anything()] });
    for (const letter of LETTERS) expect([letter, numbers(marked(evening, letter))]).toEqual([letter, numbers(without(evening, letter))]);
    expect(numbers(marked(evening, 'A'))).toMatchObject({ winner: { first: 'B' }, value: expect.not.arrayContaining([expect.objectContaining({ letter: 'A' })]) });
  });

  test('it is no wine two tasters have in common: four they both judged, one of them faulty, are too few to compare', () => {
    const four = scored({ anna: [90, 80, 70, 85], ben: [91, 82, 73, 85] });
    expect(numbers(four).palates).not.toBeNull();
    expect(numbers(marked(four, 'C')).palates).toBeNull();
  });

  test('where the wines are ranked, the same', () => {
    const flight = ranked({ anna: 'BACD', ben: 'BCAD', carl: 'BACD' });
    expect(numbers(flight).winner).toMatchObject({ first: 'B', second: 'A' });
    expect(numbers(marked(flight, 'B')).winner).toEqual({ first: 'A', second: 'C', forFirst: 2, forSecond: 1, undecided: 0, clear: true });
  });

  test('where the wines are ranked, who judged alike is told by their places among the sound wines', () => {
    // The same order of the five sound wines, and as far apart as can be on the faulty X.
    const alike = marked(ranked({ anna: 'XABCDE', ben: 'ABCDEX' }), 'X');
    expect(numbers(alike).palates.mine.closest).toEqual({ taster: 'ben', difference: 0, wines: 5 });
    expect(numbers(ranked({ anna: 'XABCDE', ben: 'ABCDEX' })).palates.mine.closest.difference).toBeGreaterThan(1);
  });

  test('what a closing freezes names no faulty bottle, and an evening of nothing else has nothing to say', () => {
    expect([headToHead(marked(evening, 'A')), bestValue(marked(evening, 'A'))]).toEqual([expect.objectContaining({ first: 'B' }), 'B']);
    const all = marked(evening, ...LETTERS);
    expect([headToHead(all), bestValue(all), numbers(all)]).toEqual([null, null, { winner: null, value: null, palates: null }]);
  });

  test('a closed evening reads as it was frozen, whoever has left it since', () => {
    const one = marked(evening, 'A');
    const tally = tallyFor(one, one.wines);
    const closed = {
      ...one, headToHead: headToHead(one), bestValue: bestValue(one), wines: one.wines.map((w) => ({ ...w, result: tally.get(w._id) })), entries: [], tasters: [],
    };
    expect(numbers(closed)).toEqual({ winner: numbers(one).winner, value: numbers(one).value, palates: null });
    expect(placesOf(closed)).toEqual(placesOf(one));
  });
});

describe('the guessing game', () => {
  const FIELDS = [{ field: 'country', points: 10 }, { field: 'vintage', points: 5 }, { field: 'wine', points: 20 }];
  const barolo = { _id: 'wA', answer: { country: { id: null, name: 'Italy' }, vintage: '2016' } };
  const right = { wine: 'wA', country: { id: null, name: 'Italy' }, vintage: '2016' };

  test('a faulty wine earns no points for the best guess at it, and there are none to earn', () => {
    expect(scoreGuess(FIELDS, barolo, right, null)).toMatchObject({ points: 35, of: 35 });
    const none = { points: 0, of: 0, known: false };
    expect(scoreGuess(FIELDS, { ...barolo, faulty: true }, right, null)).toEqual({ points: 0, of: 0, fields: { country: none, vintage: none, wine: none } });
    expect(scoreGuess(FIELDS, { ...barolo, faulty: true }, null, null).of).toBe(0);
  });
});

describe('what each person is sent', () => {
  const [HOST, ANNA, BEN] = ['aaaaaaaaaaaaaaaaaaaaaaa1', 'aaaaaaaaaaaaaaaaaaaaaaa2', 'aaaaaaaaaaaaaaaaaaaaaaa3'];
  const [T_HOST, T_HELPER, T_TASTER, T_GUEST, T_INVITED] = [1, 2, 3, 4, 5].map((n) => `dddddddddddddddddddddd0${n}`);
  const NAMES = ['Barolo Cannubi', 'Chablis Les Clos', 'Rioja Reserva'];
  const row = (id, user, over = {}) => ({ _id: id, user, guestName: null, role: 'taster', state: 'joined', scale: null, ...over });
  /** Glass B is bag 1, the Barolo; all three hidden unless `revealed` says otherwise. */
  const tasting = (over = {}, { revealed = [], bring = null } = {}) => ({
    _id: 'eeeeeeeeeeeeeeeeeeeeeeee', host: HOST, name: 'Friday', mode: 'blind', keyHolder: 'host', scale: '100', status: 'running', version: 7,
    startedAt: new Date(), lettersDealt: 3, guessFields: [{ field: 'country', points: 10 }],
    wines: NAMES.map((name, i) => ({
      _id: `bbbbbbbbbbbbbbbbbbbbbbb${i + 1}`, pick: 'f'.repeat(31) + (i + 1), flight: 1, bag: i + 1, letter: ['B', 'C', 'A'][i], label: { name, producer: '', vintage: '' },
      addedBy: HOST, broughtBy: bring ? bring[i] : null, answer: { country: { id: null, name: 'Italy' } }, result: null, revealedAt: revealed.includes(['B', 'C', 'A'][i]) ? new Date() : null,
    })),
    tasters: [row(T_HOST, HOST, { role: 'host' }), row(T_HELPER, ANNA, { role: 'helper' }), row(T_TASTER, BEN), row(T_GUEST, null, { guestName: 'Carla' }),
      row(T_INVITED, 'aaaaaaaaaaaaaaaaaaaaaaa4', { state: 'invited' })],
    entries: [],
    ...over,
  });
  const mark = (t, letter) => ({ ...t, wines: t.wines.map((w) => (w.letter === letter ? { ...w, faulty: true } : w)) });
  const viewFor = (t, tasterId) => buildView(t, t.tasters.find((one) => one._id === tasterId), {
    names: new Map([[HOST, 'Hanna'], [ANNA, 'Anna'], [BEN, 'Ben']]), wines: new Map(), askDrunk: new Set(),
  });
  const MODES = [
    { mode: 'open', keyHolder: 'host' }, { mode: 'semi_blind', keyHolder: 'host' }, { mode: 'blind', keyHolder: 'host' },
    { mode: 'double_blind', keyHolder: 'helper' }, { mode: 'double_blind', keyHolder: 'split' },
    { mode: 'semi_blind', keyHolder: 'bringers', bring: true }, { mode: 'blind', keyHolder: 'bringers', bring: true },
  ];
  // Where each brings a bottle: B is the guest's, C the host's, A the taster's.
  const BROUGHT = [T_GUEST, T_HOST, T_TASTER];
  const AT_THE_TABLE = [T_HOST, T_HELPER, T_TASTER, T_GUEST];

  test('everyone at the table sees the mark on the glass, in every mode, before the reveal and after it', () => {
    for (const mode of MODES) {
      for (const revealed of [[], ['B']]) {
        const t = mark(tasting(mode, { revealed, bring: mode.bring && BROUGHT }), 'B');
        for (const id of AT_THE_TABLE) {
          expect([mode, revealed, id, viewFor(t, id).glasses.filter((g) => g.faulty).map((g) => [g.letter, g.faulty])]).toEqual([mode, revealed, id, [['B', true]]]);
        }
        // Somebody who has not accepted sees no glass, and no mark.
        expect(JSON.stringify(viewFor(t, T_INVITED))).not.toContain('faulty":true');
      }
    }
  });

  test('beside the mark on its glass it says nothing new to anyone; on a row that names the wine it stands only beside the letter', () => {
    const cut = (view) => JSON.parse(JSON.stringify(view), (key, value) => (key === 'faulty' ? undefined : value));
    for (const mode of MODES) {
      for (const letter of LETTERS.slice(0, 3)) {
        const t = tasting(mode, { bring: mode.bring && BROUGHT });
        for (const id of AT_THE_TABLE) {
          const view = viewFor(mark(t, letter), id);
          expect([mode, letter, id, cut(view)]).toEqual([mode, letter, id, cut(viewFor(t, id))]);
          const rows = [...(view.flight || []), ...(view.lineup || []), ...view.myWines];
          for (const one of rows) if (one.faulty) expect([mode, id, one.letter]).toEqual([mode, id, letter]);
        }
      }
    }
  });

  test('a host who holds the key reads it on the wine\'s row as well; one who does not, only once that wine is revealed', () => {
    const marks = (view) => view.flight.map((one) => [one.letter, Boolean(one.faulty)]);
    expect(marks(viewFor(mark(tasting(), 'B'), T_HOST))).toEqual([['B', true], ['C', false], ['A', false]]);
    for (const keyHolder of ['helper', 'split']) {
      const over = { mode: 'double_blind', keyHolder };
      expect(marks(viewFor(mark(tasting(over), 'B'), T_HOST))).toEqual([[null, false], [null, false], [null, false]]);
      expect(marks(viewFor(mark(tasting(over, { revealed: ['B'] }), 'B'), T_HOST))).toEqual([['B', true], [null, false], [null, false]]);
    }
  });

  test('where the wines are ranked a taster reads their order as they gave it while the flight is hidden, and from its reveal on every place is one among the sound wines', () => {
    // Bag 1 is glass B, 2 is C, 3 is A. Ben put B first, then A, then C; Carla A, then B, then C.
    const placed = (taster, ranks) => ranks.map((rank, i) => ({ taster, wine: `bbbbbbbbbbbbbbbbbbbbbbb${i + 1}`, rank, score: null, scale: '100', normalized: null, note: '', guess: null }));
    const t = mark(tasting({ method: 'rank', guessFields: [], entries: [...placed(T_TASTER, [1, 3, 2]), ...placed(T_GUEST, [2, 3, 1])] }), 'B');
    const mine = (view) => view.glasses.map((g) => [g.letter, g.my.rank]);
    expect(mine(viewFor(t, T_TASTER))).toEqual([['A', 2], ['B', 1], ['C', 3]]);
    // Nothing of an order stands on another taster's screen before that, the host's neither.
    expect(viewFor(t, T_HOST).glasses.every((g) => g.scores === undefined && g.result === undefined)).toBe(true);

    const out = { ...t, status: 'revealed', wines: t.wines.map((w) => ({ ...w, revealedAt: new Date() })) };
    const view = viewFor(out, T_TASTER);
    expect(mine(view)).toEqual([['A', 1], ['B', null], ['C', 2]]);
    expect(view.glasses.map((g) => [g.letter, g.result.average, g.result.count, g.result.rank, g.result.myDelta, g.scores.map((s) => s.rank)])).toEqual([
      ['A', 1, 2, 1, 0, [1, 1]], ['B', null, 0, null, null, [null, null]], ['C', 2, 2, 2, 0, [2, 2]],
    ]);
    // The mark taken away gives every place back as it was given.
    const back = viewFor({ ...out, wines: out.wines.map((w) => ({ ...w, faulty: false })) }, T_TASTER);
    expect([mine(back), back.glasses.map((g) => g.result.average)]).toEqual([[['A', 2], ['B', 1], ['C', 3]], [1.5, 1.5, 3]]);
  });

  test('the leaderboard measures everyone against the same total, without the faulty wine', () => {
    const italy = { wine: null, country: { id: null, name: 'Italy' } };
    const entries = ['B', 'C', 'A'].map((_, i) => ({ taster: T_GUEST, wine: `bbbbbbbbbbbbbbbbbbbbbbb${i + 1}`, score: 90, scale: '100', normalized: 80, note: '', guess: italy }));
    entries.push({ ...entries[0], taster: T_TASTER, guess: null });
    const t = tasting({ entries, status: 'revealed' }, { revealed: ['A', 'B', 'C'] });
    expect(viewFor(t, T_TASTER).leaderboard).toEqual([{ taster: T_GUEST, points: 30, of: 30 }, { taster: T_TASTER, points: 0, of: 30 }]);
    const view = viewFor(mark(t, 'B'), T_TASTER);
    expect(view.leaderboard).toEqual([{ taster: T_GUEST, points: 20, of: 20 }, { taster: T_TASTER, points: 0, of: 20 }]);
    const { scores, result } = view.glasses.find((g) => g.letter === 'B');
    // What was entered for it is there to read, with nothing earned.
    expect(scores.map((s) => [s.score, s.points.points, s.points.of, s.guess?.country.name ?? null])).toEqual([[90, 0, 0, 'Italy'], [90, 0, 0, null]]);
    expect(result).toMatchObject({ average: 90, count: 2, rank: null });
  });

  test('the host may mark a glass while the tasting runs or is revealed, and nobody else ever', () => {
    const may = (status, id) => viewFor(tasting({ status }), id).can.markFaulty;
    expect(['planned', 'running', 'revealed', 'closed'].map((status) => may(status, T_HOST))).toEqual([false, true, true, false]);
    for (const id of [T_HELPER, T_TASTER, T_GUEST, T_INVITED]) expect([id, may('running', id)]).toEqual([id, false]);
  });
});
