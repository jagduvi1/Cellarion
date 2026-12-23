/**
 * What the figures of an evening add up to (services/tastingStats), and who
 * is sent it (services/tastingView.buildView): never while a wine is hidden,
 * and what a bottle cost only where the host shows the prices or they are
 * guessed. Through the routers and a real MongoDB it is covered in
 * services/tastingStats.mongo.test.js.
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/Cellar', () => ({}));
jest.mock('../models/Tasting', () => ({}));
jest.mock('../models/User', () => ({}));

const { tastingStats } = require('./tastingStats');
const { buildView } = require('./tastingView');
const { tallyFor } = require('./tastingTally');
const { toNormalized } = require('../utils/ratingUtils');

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
const score = (value, scale) => ({ score: value, scale, normalized: toNormalized(value, scale) });
/**
 * A tasting from a table of who gave what: { anna: [90, 85, null] } is
 * Anna's score of A and B, and none of C. A score written '4.5★' is given on
 * the five-star scale, any other on the tasting's.
 */
function scored(table, over = {}) {
  const scale = over.scale || '100';
  const wines = Object.values(table)[0].map((_, i) => ({ _id: `w${LETTERS[i]}`, letter: LETTERS[i], flight: 1 }));
  const entries = Object.entries(table).flatMap(([taster, scores]) => scores.map((value, i) => ({
    taster, wine: wines[i]._id, ...(typeof value === 'string' ? score(parseFloat(value), '5') : score(value, scale)),
  })));
  return { scale, wines, entries, tasters: Object.keys(table).map((_id) => ({ _id })), ...over };
}
/** The same where the wines are ranked: { anna: 'CAB' } puts C first. */
function ranked(table, over = {}) {
  const letters = [...new Set(Object.values(table).join(''))].sort();
  return {
    method: 'rank', scale: '100',
    wines: letters.map((letter) => ({ _id: `w${letter}`, letter, flight: 1 })),
    entries: Object.entries(table).flatMap(([taster, order]) => [...order].map((letter, i) => ({ taster, wine: `w${letter}`, rank: i + 1, score: null, scale: '100', normalized: null }))),
    tasters: Object.keys(table).map((_id) => ({ _id })),
    ...over,
  };
}
const winnerOf = (tasting) => tastingStats(tasting, 'anna').winner;

describe('a clear winner, or a group that was split', () => {
  // Tasters who all put A before B, but for the ones named.
  const votes = (forA, forB, neither = 0) => scored(Object.fromEntries([
    ...Array.from({ length: forA }, (_, i) => [`a${i}`, [95, 80]]),
    ...Array.from({ length: forB }, (_, i) => [`b${i}`, [84, 85]]),
    ...Array.from({ length: neither }, (_, i) => [`n${i}`, [88, 88]]),
  ]));

  test('counts the tasters who judged both by which of the two they preferred, equal scores for neither', () => {
    expect(winnerOf(votes(5, 1, 2))).toEqual({ first: 'A', second: 'B', forFirst: 5, forSecond: 1, undecided: 2, clear: true });
  });

  test('takes two thirds of those with a preference: exactly two thirds is enough, a vote less is not', () => {
    expect(winnerOf(votes(4, 2))).toMatchObject({ forFirst: 4, forSecond: 2, clear: true });
    expect(winnerOf(votes(2, 1)).clear).toBe(true);
    expect(winnerOf(votes(5, 3))).toMatchObject({ forFirst: 5, forSecond: 3, clear: false });
    expect(winnerOf(votes(3, 3)).clear).toBe(false);
    // Those who gave both the same are no votes against the first.
    expect(winnerOf(votes(4, 2, 6)).clear).toBe(true);
  });

  test('is never clear with fewer than three who judged both, however sure they are; the undecided are judges too', () => {
    expect(winnerOf(votes(2, 0))).toEqual({ first: 'A', second: 'B', forFirst: 2, forSecond: 0, undecided: 0, clear: false });
    expect(winnerOf(votes(3, 0)).clear).toBe(true);
    expect(winnerOf(votes(1, 0, 2)).clear).toBe(true);
  });

  test('a taster who judged only one of the two says nothing about them', () => {
    const tasting = scored({ anna: [95, 80], ben: [95, 80], carl: [95, null], dora: [null, 80] });
    expect(winnerOf(tasting)).toEqual({ first: 'A', second: 'B', forFirst: 2, forSecond: 0, undecided: 0, clear: false });
  });

  test('the first and the second are the group\'s, also where more people preferred the second', () => {
    const tasting = scored({ anna: [80, 85, 70], ben: [80, 85, 70], carl: [100, 60, 70] });
    expect(winnerOf(tasting)).toEqual({ first: 'A', second: 'B', forFirst: 1, forSecond: 2, undecided: 0, clear: false });
  });

  test('wines that share first place have no winner between them, whatever the count says', () => {
    const tasting = scored({ anna: [90, 89], ben: [90, 89], carl: [80, 82] });
    expect(winnerOf(tasting)).toEqual({ first: 'A', second: 'B', forFirst: 2, forSecond: 1, undecided: 0, clear: false });
    // Nobody preferred either: no clear winner is made of nothing.
    expect(winnerOf(scored({ anna: [90, 90], ben: [85, 85], carl: [80, 80] }))).toMatchObject({ forFirst: 0, forSecond: 0, undecided: 3, clear: false });
  });

  test('needs two wines the group has judged', () => {
    expect(winnerOf(scored({ anna: [90, null], ben: [85, null], carl: [80, null] }))).toBeNull();
    expect(winnerOf(scored({ anna: [90] }))).toBeNull();
    expect(tastingStats({ scale: '100', wines: [], entries: [], tasters: [] }, 'anna')).toEqual({ winner: null, value: null, palates: null });
  });

  test('tasters on different scales are each asked in their own: a preference too small for the tasting\'s scale still counts', () => {
    const own = { ...score(17.6, '20'), taster: 'dora', wine: 'wA' };
    const tasting = scored({ anna: [95, 80], ben: ['4.5★', '3.5★'], carl: ['4.0★', '4.0★'] });
    tasting.entries.push(own, { ...score(17.5, '20'), taster: 'dora', wine: 'wB' });
    // On the 100-point scale 17.6 and 17.5 are both 91.
    expect(winnerOf(tasting)).toMatchObject({ forFirst: 3, forSecond: 0, undecided: 1, clear: true });
    // One taster who changed scale between the two glasses is compared on the tasting's: 4 stars and 91 points are the same.
    const mixed = scored({ anna: [95, 80], ben: ['4.0★', 91], carl: ['4.5★', 91] });
    expect(winnerOf(mixed)).toMatchObject({ forFirst: 2, forSecond: 0, undecided: 1, clear: true });
  });

  test('where the wines are ranked the lower rank is preferred, and the lowest average rank is first', () => {
    expect(winnerOf(ranked({ anna: 'CAB', ben: 'CBA', carl: 'ACB' }))).toEqual({ first: 'C', second: 'A', forFirst: 2, forSecond: 1, undecided: 0, clear: true });
    expect(winnerOf(ranked({ anna: 'CAB', ben: 'CAB', carl: 'ACB', dora: 'ACB' }))).toMatchObject({ forFirst: 2, forSecond: 2, clear: false });
  });

  test('ranked flights have a first each, so an evening of several has no winner to name', () => {
    const tasting = ranked({ anna: 'AB', ben: 'AB', carl: 'AB' });
    tasting.wines.push({ _id: 'wC', letter: 'C', flight: 2 });
    // The second flight was poured and nobody ranked it: the first is all there is to compare.
    expect(winnerOf(tasting)).toMatchObject({ first: 'A', second: 'B', clear: true });
    tasting.entries.push({ taster: 'anna', wine: 'wC', rank: 1, score: null });
    expect(winnerOf(tasting)).toBeNull();
    // Scores are given on one scale for the whole evening: flights change nothing there.
    const points = scored({ anna: [90, 85, 95], ben: [90, 85, 95], carl: [90, 85, 95] });
    points.wines[2].flight = 2;
    expect(winnerOf(points)).toMatchObject({ first: 'C', second: 'A', clear: true });
  });

  test('says nothing where the alphabet would choose the two: three share first place, or two share the second', () => {
    expect(winnerOf(scored({ anna: [90, 90, 90], ben: [90, 90, 90], carl: [90, 90, 90] }))).toBeNull();
    expect(winnerOf(scored({ anna: [95, 80, 80], ben: [95, 80, 80], carl: [95, 80, 80] }))).toBeNull();
    // Ranked: A is first with everyone, and B and C come to the same average behind it.
    expect(winnerOf(ranked({ anna: 'ABC', ben: 'ACB', carl: 'ABCD', dora: 'ACBD' }))).toBeNull();
    // Two who share first place are the two there are to compare, and a tie further down is nobody's business here.
    expect(winnerOf(scored({ anna: [90, 90, 70, 70], ben: [90, 90, 70, 70], carl: [90, 90, 70, 70] }))).toMatchObject({ first: 'A', second: 'B', clear: false });
    expect(winnerOf(scored({ anna: [95, 90, 70, 70], ben: [95, 90, 70, 70], carl: [95, 90, 70, 70] }))).toMatchObject({ first: 'A', second: 'B', clear: true });
  });

  /** The tasting as its closing leaves it (services/tastingOps): the figures and the count of the first two are frozen. */
  const closed = (tasting) => {
    const headToHead = winnerOf(tasting);
    const tally = tallyFor(tasting, tasting.wines);
    return { ...tasting, headToHead, wines: tasting.wines.map((wine) => ({ ...wine, result: tally.get(wine._id) })) };
  };
  const without = (tasting, gone) => ({ ...tasting, entries: tasting.entries.filter((e) => !gone.test(e.taster)), tasters: tasting.tasters.filter((t) => !gone.test(t._id)) });
  const people = (name, scores) => Object.fromEntries(scores.map((pair, i) => [`${name}${i}`, pair]));

  test('the verdict of a closed evening does not turn when the guests are deleted: a clear winner stays one', () => {
    const evening = closed(scored({ ...people('member', [[88, 90], [88, 90], [88, 90]]), ...people('guest', Array(7).fill([95, 85])) }));
    const verdict = { first: 'A', second: 'B', forFirst: 7, forSecond: 3, undecided: 0, clear: true };
    expect(winnerOf(evening)).toEqual(verdict);
    expect(winnerOf(without(evening, /guest/))).toEqual(verdict);
  });

  test('and a group that was split is not made a clear winner by those who are left', () => {
    const evening = closed(scored({ ...people('member', [[95, 88], [94, 88], [95, 87]]), ...people('guest', [[88, 89], [88, 89], [87, 89]]) }));
    const verdict = { first: 'A', second: 'B', forFirst: 3, forSecond: 3, undecided: 0, clear: false };
    expect(winnerOf(evening)).toEqual(verdict);
    expect(winnerOf(without(evening, /guest/))).toEqual(verdict);
  });

  test('frozen figures without a count of the first two have no verdict: those who are left cannot give it', () => {
    const tasting = scored({ anna: [80, 90, 70], ben: [80, 90, 70], carl: [80, 90, 70] });
    [[88, 1], [84, 3], [86, 2]].forEach(([average, rank], i) => { tasting.wines[i].result = { average, count: 6, spread: 1, low: 70, high: 95, rank }; });
    expect(winnerOf(tasting)).toBeNull();
  });
});

describe('the best wine for its money', () => {
  const valueOf = (tasting) => tastingStats(tasting, 'anna').value;
  // 100-point averages 91, 82 and 75: 75, 50 and 25 on the 0–100 scale.
  const priced = (prices, over = {}) => {
    const tasting = scored({ anna: [91, 82, 75], ben: [91, 82, 75] }, { showPrices: true, currency: 'USD', ...over });
    prices.forEach((price, i) => { tasting.wines[i].answer = { price, currency: 'USD' }; });
    return tasting;
  };

  test('is the lowest price for each point of the average on the 0–100 scale, to two decimals', () => {
    expect(valueOf(priced([60, 25, 20]))).toEqual([
      { letter: 'B', price: 25, currency: 'USD', perPoint: 0.5 },
      { letter: 'A', price: 60, currency: 'USD', perPoint: 0.8 },
      { letter: 'C', price: 20, currency: 'USD', perPoint: 0.8 },
    ]);
    // The same price for a point: the wine the group liked better first, not the first letter.
    const level = scored({ anna: [82, 91] }, { showPrices: true, currency: 'USD' });
    [40, 60].forEach((price, i) => { level.wines[i].answer = { price, currency: 'USD' }; });
    expect(valueOf(level).map((row) => [row.letter, row.perPoint])).toEqual([['B', 0.8], ['A', 0.8]]);
    expect(valueOf(priced([10, 10, 10])).map((row) => [row.letter, row.perPoint])).toEqual([['A', 0.13], ['B', 0.2], ['C', 0.4]]);
  });

  test('reads the average on the tasting\'s own scale', () => {
    const tasting = scored({ anna: [4, 3] }, { scale: '5', showPrices: true, currency: 'USD' });
    tasting.wines.forEach((wine) => { wine.answer = { price: 30, currency: 'USD' }; });
    expect(valueOf(tasting).map((row) => [row.letter, row.perPoint])).toEqual([['A', 0.4], ['B', 0.6]]);
  });

  test('is told only where the prices are shown: by the host\'s choice, or because they are guessed', () => {
    expect(valueOf(priced([60, 25, 20], { showPrices: false }))).toBeNull();
    expect(valueOf(priced([60, 25, 20], { showPrices: undefined, guessFields: [{ field: 'grape', points: 10 }] }))).toBeNull();
    expect(valueOf(priced([60, 25, 20], { showPrices: false, guessFields: [{ field: 'price', points: 10 }] }))).toHaveLength(3);
  });

  test('a price in another currency than the tasting\'s is not compared, and one price alone is no comparison', () => {
    const tasting = priced([60, 25, 20]);
    tasting.wines[1].answer.currency = 'EUR';
    expect(valueOf(tasting).map((row) => row.letter)).toEqual(['A', 'C']);
    tasting.wines[2].answer.currency = null;
    expect(valueOf(tasting)).toBeNull();
    // However the code was written.
    tasting.wines[2].answer.currency = 'usd';
    expect(valueOf(tasting).map((row) => [row.letter, row.currency])).toEqual([['A', 'USD'], ['C', 'USD']]);
    // No currency on the tasting: nothing says what the prices are in.
    expect(valueOf(priced([60, 25, 20], { currency: null }))).toBeNull();
  });

  test('a wine without a price, without a score or without a point to pay for is not in it', () => {
    expect(valueOf(priced([60, 0, null]))).toBeNull();
    const tasting = priced([60, 25, 20]);
    tasting.entries = tasting.entries.filter((e) => e.wine !== 'wB');
    expect(valueOf(tasting).map((row) => row.letter)).toEqual(['A', 'C']);
    // 60 points is where the 0–100 scale begins.
    tasting.entries.filter((e) => e.wine === 'wC').forEach((e) => Object.assign(e, score(60, '100')));
    expect(valueOf(tasting).map((row) => row.letter)).toEqual(['A']);
    tasting.entries = [];
    expect(valueOf(tasting)).toBeNull();
  });

  test('a rank is no number of points: a ranked tasting has none', () => {
    const tasting = ranked({ anna: 'AB', ben: 'AB' }, { showPrices: true, currency: 'USD' });
    tasting.wines.forEach((wine) => { wine.answer = { price: 30, currency: 'USD' }; });
    expect(valueOf(tasting)).toBeNull();
  });

  /** As the closing leaves it (services/tastingOps): B, at 25 for 91, was the best buy. */
  const closed = (prices = [60, 25, 20], bestValue = 'B') => {
    const tasting = priced(prices, { bestValue });
    tasting.wines.forEach((wine, i) => { wine.result = { average: [82, 91, 75][i], count: 2, spread: 0, low: 75, high: 91, rank: [2, 1, 3][i] }; });
    tasting.entries = [];
    return tasting;
  };

  test('is worked out from the frozen averages once entries are gone', () => {
    expect(valueOf(closed()).map((row) => [row.letter, row.perPoint])).toEqual([['B', 0.33], ['C', 0.8], ['A', 1.2]]);
  });

  test('of a closed evening is the wine it was then: without its price there is none, and without another\'s it stays', () => {
    expect(valueOf(closed([60, null, 20]))).toBeNull();
    expect(valueOf(closed([60, 25, null])).map((row) => row.letter)).toEqual(['B', 'A']);
    expect(valueOf(closed([null, 25, null])).map((row) => row.letter)).toEqual(['B']);
    // Closed without a best one, or by a server that did not freeze it: what is left cannot name it.
    for (const none of [null, undefined]) expect(valueOf({ ...closed(), bestValue: none })).toBeNull();
  });
});

describe('who judged alike', () => {
  const palatesFor = (tasting, who = 'anna') => tastingStats(tasting, who).palates;

  test('the mean difference over the wines two tasters both judged: who is closest to the asker, who furthest, and the closest pair of all', () => {
    const tasting = scored({ anna: [90, 80, 70, 85], ben: [91, 82, 73, 85], carl: [80, 90, 80, 95], dora: [80, 91, 80, 95] });
    expect(palatesFor(tasting)).toEqual({
      mine: { closest: { taster: 'ben', difference: 1.5, wines: 4 }, furthest: { taster: 'dora', difference: 10.25, wines: 4 } },
      closestPair: { a: 'carl', b: 'dora', difference: 0.25, wines: 4 },
    });
    expect(palatesFor(tasting, 'dora').mine.closest).toEqual({ taster: 'carl', difference: 0.25, wines: 4 });
  });

  test('exactly four wines in common are enough, three are not', () => {
    const four = scored({ anna: [90, 80, 70, 85, null, 88], ben: [88, 82, 72, 83, 95, null], carl: [80, 70, 60, null, 95, 78] });
    expect(palatesFor(four)).toEqual({
      mine: { closest: { taster: 'ben', difference: 2, wines: 4 }, furthest: { taster: 'carl', difference: 10, wines: 4 } },
      // Ben and Carl have four in common too.
      closestPair: { a: 'anna', b: 'ben', difference: 2, wines: 4 },
    });
    const three = scored({ anna: [90, 80, 70, 85, null, 88], ben: [88, 82, 72, null, 95, null] });
    expect(palatesFor(three)).toBeNull();
  });

  test('the only two who can be compared are not called the most alike: they are the least alike as well', () => {
    // They disagreed on every wine, and a third at the table judged too little to be compared.
    const tasting = scored({ anna: [95, 60, 95, 60], ben: [60, 95, 60, 95], carl: [90, null, null, null] });
    expect(palatesFor(tasting)).toEqual({
      mine: { closest: { taster: 'ben', difference: 35, wines: 4 }, furthest: { taster: 'ben', difference: 35, wines: 4 } },
      closestPair: null,
    });
    // Two pairs are enough to say which is the closer.
    const pairs = scored({ anna: [95, 60, 95, 60, null], ben: [90, 65, 90, 65, 80], carl: [null, 95, 60, 95, 80] });
    expect(palatesFor(pairs).closestPair).toEqual({ a: 'anna', b: 'ben', difference: 5, wines: 4 });
  });

  test('scores on different scales meet on the tasting\'s', () => {
    const tasting = scored({ anna: [96, 91, 86, 82], ben: ['4.5★', '4.0★', '3.5★', '3.0★'], carl: [90, 90, 90, 90] });
    expect(palatesFor(tasting).closestPair).toEqual({ a: 'anna', b: 'ben', difference: 0, wines: 4 });
    // Decimals add up to what they say.
    const stars = scored({ anna: [4.1, 4.1, 4.1, 4.1], ben: [3.8, 3.8, 3.8, 3.8] }, { scale: '5' });
    expect(palatesFor(stars).mine.closest.difference).toBe(0.3);
  });

  test('where the wines are ranked it is the places that are compared', () => {
    const tasting = ranked({ anna: 'ABCD', ben: 'BACD', carl: 'DCBA' });
    expect(palatesFor(tasting)).toEqual({
      mine: { closest: { taster: 'ben', difference: 0.5, wines: 4 }, furthest: { taster: 'carl', difference: 2, wines: 4 } },
      closestPair: { a: 'anna', b: 'ben', difference: 0.5, wines: 4 },
    });
  });

  test('of two equally close the one with more wines in common counts, then the one who sat down first', () => {
    const more = scored({ anna: [90, 80, 70, 85, 88], ben: [91, 81, 71, 86, null], carl: [91, 81, 71, 86, 89] });
    expect(palatesFor(more).mine.closest).toEqual({ taster: 'carl', difference: 1, wines: 5 });
    const same = scored({ anna: [90, 80, 70, 85], ben: [91, 81, 71, 86], carl: [89, 79, 69, 84] });
    expect(palatesFor(same).mine).toEqual({ closest: { taster: 'ben', difference: 1, wines: 4 }, furthest: { taster: 'ben', difference: 1, wines: 4 } });
  });

  test('someone who judged too little to compare is told of the others, not of themselves', () => {
    const tasting = scored({ anna: [90, null, null, null], ben: [91, 82, 73, 85], carl: [80, 90, 80, 95], dora: [60, 60, 60, 60] });
    expect(palatesFor(tasting)).toEqual({ mine: null, closestPair: { a: 'ben', b: 'carl', difference: 9, wines: 4 } });
    expect(palatesFor(tasting, 'nobody').mine).toBeNull();
  });

  test('a note without a score is no judgement', () => {
    const tasting = scored({ anna: [90, 80, 70, 85], ben: [91, 82, 73, 85] });
    tasting.entries.find((e) => e.taster === 'ben').score = null;
    expect(palatesFor(tasting)).toBeNull();
  });
});

describe('what each person is sent of it', () => {
  const HOST = 'aaaaaaaaaaaaaaaaaaaaaaa1';
  const ANNA = 'aaaaaaaaaaaaaaaaaaaaaaa2';
  const BEN = 'aaaaaaaaaaaaaaaaaaaaaaa3';
  const DORA = 'aaaaaaaaaaaaaaaaaaaaaaa4';
  const [T_HOST, T_ANNA, T_GUEST, T_INVITED, T_HELPER] = [1, 2, 3, 4, 5].map((n) => `dddddddddddddddddddddd0${n}`);
  // Everyone at the table. The helper pours and scores nothing, and in a double-blind tasting holds the key.
  const AT_THE_TABLE = [T_HOST, T_ANNA, T_GUEST, T_HELPER];
  const PRICES = [98761, 98762, 98763, 98764];
  const row = (id, user, over = {}) => ({ _id: id, user, guestName: null, role: 'taster', state: 'joined', scale: null, ...over });
  /** Four wines, everyone's scores, prices on record in SEK; `hidden` of them not revealed yet. */
  const evening = (hidden = 0, over = {}) => ({
    ...scored({ [T_HOST]: [90, 80, 70, 85], [T_ANNA]: [91, 82, 73, 85], [T_GUEST]: [92, 78, 75, 80] }),
    _id: 'eeeeeeeeeeeeeeeeeeeeeeee', host: HOST, name: 'Friday', mode: 'blind', keyHolder: 'host', ownScale: false, currency: 'SEK', version: 3,
    status: hidden ? 'running' : 'revealed',
    wines: PRICES.map((price, i) => ({
      _id: `w${LETTERS[i]}`, flight: 1, bag: i + 1, letter: LETTERS[i], label: { name: `Wine number ${i}`, producer: '', vintage: '' }, addedBy: HOST,
      answer: { price, currency: 'SEK' }, revealedAt: i < PRICES.length - hidden ? new Date() : null, result: null,
    })),
    tasters: [row(T_HOST, HOST, { role: 'host' }), row(T_ANNA, ANNA), row(T_GUEST, null, { guestName: 'Carla' }), row(T_INVITED, BEN, { state: 'invited' }),
      row(T_HELPER, DORA, { role: 'helper' })],
    ...over,
  });
  const viewFor = (t, tasterId) => buildView(t, t.tasters.find((one) => one._id === tasterId), {
    names: new Map([[HOST, 'Hanna'], [ANNA, 'Anna'], [BEN, 'Ben'], [DORA, 'Dora']]), wines: new Map(), askDrunk: new Set(),
  });
  const MODES = [['open', 'host'], ['semi_blind', 'host'], ['blind', 'host'], ['double_blind', 'helper'], ['double_blind', 'split']];

  test('nothing while any wine is hidden, for anyone, in any mode; all of it once the last one is out', () => {
    for (const [mode, keyHolder] of MODES) {
      for (const hidden of [1, 3, 4]) {
        const t = evening(hidden, { mode, keyHolder, showPrices: true });
        for (const id of AT_THE_TABLE) expect([mode, hidden, id, viewFor(t, id).stats]).toEqual([mode, hidden, id, null]);
      }
      const out = evening(0, { mode, keyHolder, showPrices: true });
      for (const status of ['revealed', 'closed']) {
        const { stats } = viewFor({ ...out, status }, T_ANNA);
        expect(stats.winner).toEqual({ first: 'A', second: 'D', forFirst: 3, forSecond: 0, undecided: 0, clear: true });
        expect(stats.value).toHaveLength(4);
        expect(stats.palates.mine.closest).toEqual({ taster: T_HOST, difference: 1.5, wines: 4 });
      }
    }
    // Also where the status says more than the wines do.
    const odd = evening(1, { status: 'revealed', showPrices: true });
    for (const id of AT_THE_TABLE) expect(viewFor(odd, id).stats).toBeNull();
  });

  test('a member who has not answered the invitation is sent none of it', () => {
    expect(viewFor(evening(0, { showPrices: true }), T_INVITED).stats).toBeNull();
  });

  test('what a wine cost reaches nobody but the host until the host shows the prices', () => {
    for (const guessFields of [[], [{ field: 'grape', points: 10 }]]) {
      const t = evening(0, { guessFields });
      for (const id of [T_ANNA, T_GUEST, T_HELPER]) expect(JSON.stringify(viewFor(t, id))).not.toMatch(/9876\d/);
      const host = viewFor(t, T_HOST);
      expect(host.flight.map((one) => one.answer.price)).toEqual(PRICES);
      expect(JSON.stringify([host.glasses, host.stats])).not.toMatch(/9876\d/);
    }
  });

  test('the helper who holds the key knows the hidden wines by name, and is told no price of them, nor any at all where they are not shown', () => {
    for (const [mode, keyHolder] of MODES) {
      const names = viewFor(evening(2, { mode, keyHolder, showPrices: true }), T_HELPER).glasses.map((g) => Boolean(g.wine));
      expect([mode, keyHolder, names]).toEqual([mode, keyHolder, [true, true, mode === 'open' || keyHolder === 'helper', mode === 'open' || keyHolder === 'helper']]);
      for (const id of [T_ANNA, T_GUEST, T_HELPER]) {
        expect([mode, keyHolder, id, JSON.stringify(viewFor(evening(2, { mode, keyHolder }), id)).match(/9876\d/g)]).toEqual([mode, keyHolder, id, null]);
      }
    }
  });

  test('with the prices shown a revealed glass carries its own and its currency, and one that is hidden none', () => {
    for (const [mode, keyHolder] of MODES) {
      const t = evening(2, { mode, keyHolder, showPrices: true });
      for (const id of AT_THE_TABLE) {
        const { glasses } = viewFor(t, id);
        expect(glasses.map((g) => g.answer)).toEqual([{ price: 98761, currency: 'SEK' }, { price: 98762, currency: 'SEK' }, undefined, undefined]);
        // Read as text, whatever field one might hide in.
        if (id !== T_HOST) expect(JSON.stringify(viewFor(t, id))).not.toMatch(/98763|98764/);
      }
    }
  });

  test('beside what is guessed the price is told too, once, and nothing else of the answer', () => {
    const asked = evening(0, { showPrices: true, guessFields: [{ field: 'vintage', points: 10 }] });
    expect(viewFor(asked, T_GUEST).glasses[0].answer).toEqual({ vintage: '', price: 98761, currency: 'SEK' });
    // Where the price is guessed the reveal tells it, whatever the setting says.
    const guessed = evening(0, { guessFields: [{ field: 'price', points: 10 }] });
    expect(viewFor(guessed, T_GUEST)).toMatchObject({ showPrices: false, stats: { value: expect.any(Array) } });
    expect(viewFor(guessed, T_GUEST).glasses[0].answer).toEqual({ price: 98761, currency: 'SEK' });
  });
});
