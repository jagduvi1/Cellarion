/**
 * The tally of a tasting: averages, spread and rank on the tasting's scale.
 */
const { statsFor, rank, tallyWines, scoreOn } = require('./tastingTally');
const { toNormalized } = require('../utils/ratingUtils');

describe('statsFor', () => {
  test('nobody scored: no figures, a count of zero', () => {
    expect(statsFor([])).toEqual({ average: null, count: 0, spread: null, low: null, high: null });
    expect(statsFor([null, undefined, NaN])).toEqual({ average: null, count: 0, spread: null, low: null, high: null });
  });

  test('one score has an average and no spread', () => {
    expect(statsFor([75])).toEqual({ average: 75, count: 1, spread: null, low: 75, high: 75 });
  });

  test('the average and the standard deviation, to two decimals', () => {
    expect(statsFor([50, 75, 100])).toEqual({ average: 75, count: 3, spread: 20.41, low: 50, high: 100 });
  });

  test('scores that agree have a spread of zero', () => {
    expect(statsFor([62.5, 62.5]).spread).toBe(0);
  });
});

describe('rank', () => {
  test('best average first; equal averages share a rank and the next one is skipped', () => {
    const rows = rank([{ id: 'a', average: 80 }, { id: 'b', average: 90 }, { id: 'c', average: 80 }, { id: 'd', average: 70 }]);
    expect(rows.map((r) => [r.id, r.rank])).toEqual([['a', 2], ['b', 1], ['c', 2], ['d', 4]]);
  });

  test('a wine nobody scored has no rank and does not take one', () => {
    const rows = rank([{ id: 'a', average: null }, { id: 'b', average: 60 }]);
    expect(rows.map((r) => r.rank)).toEqual([null, 1]);
  });
});

describe('tallyWines', () => {
  const wines = [{ _id: 'w1' }, { _id: 'w2' }, { _id: 'w3' }];
  const entry = (wine, score, scale = '100') => ({
    wine, taster: 't', score, scale, normalized: score === null ? null : toNormalized(score, scale),
  });

  test('everyone on the tasting\'s scale: the plain average, as a host works it out by hand', () => {
    const tally = tallyWines(wines, [entry('w1', 100), entry('w1', 60), entry('w2', 80), entry('w2', 80)], '100');
    expect(tally.get('w1')).toEqual({ average: 80, count: 2, spread: 20, low: 60, high: 100, rank: 1, mostDivisive: true });
    expect(tally.get('w2')).toEqual({ average: 80, count: 2, spread: 0, low: 80, high: 80, rank: 1, mostDivisive: false });
    expect(tally.get('w3')).toEqual({ average: null, count: 0, spread: null, low: null, high: null, rank: null, mostDivisive: false });
  });

  test('a taster on another scale is converted to the tasting\'s scale first', () => {
    expect(scoreOn(entry('w1', 5, '5'), '100')).toBe(100);
    expect(scoreOn(entry('w1', 4, '5'), '100')).toBe(91);
    const tally = tallyWines(wines, [entry('w1', 5, '5'), entry('w1', 4, '5'), entry('w1', 91)], '100');
    expect(tally.get('w1')).toMatchObject({ average: 94, count: 3, low: 91, high: 100 });
  });

  test('a note without a score is not counted', () => {
    const tally = tallyWines(wines, [entry('w1', null), entry('w1', 80)], '100');
    expect(tally.get('w1')).toMatchObject({ average: 80, count: 1 });
  });

  test('two wines equally far apart: no single most divisive wine is named', () => {
    const tally = tallyWines(wines, [entry('w1', 100), entry('w1', 60), entry('w2', 90), entry('w2', 50)], '100');
    expect([...tally.values()].filter((r) => r.mostDivisive)).toEqual([]);
  });

  test('one wine alone is not the most divisive: there is none to compare it with until two people have judged another', () => {
    const named = (...entries) => [...tallyWines(wines, entries, '100')].filter(([, figures]) => figures.mostDivisive).map(([id]) => id);
    const first = [entry('w1', 87), entry('w1', 90), entry('w1', 90)];
    expect(named(...first)).toEqual([]);
    expect(named(...first, entry('w2', 70))).toEqual([]);
    expect(named(...first, entry('w2', 70), entry('w2', 70))).toEqual(['w1']);
    expect(named(...first, entry('w2', 70), entry('w2', 90))).toEqual(['w2']);
  });

  test('frozen figures win over the entries, so a closed tasting reads the same once entries are gone', () => {
    const frozen = [
      { _id: 'w1', result: { average: 88, count: 6, spread: 4.2, low: 80, high: 95, rank: 1 } },
      { _id: 'w2', result: { average: 71, count: 6, spread: 9.9, low: 50, high: 85, rank: 2 } },
    ];
    const tally = tallyWines(frozen, [entry('w1', 55)], '100');
    expect(tally.get('w1')).toEqual({ average: 88, count: 6, spread: 4.2, low: 80, high: 95, rank: 1, mostDivisive: false });
    expect(tally.get('w2')).toEqual({ average: 71, count: 6, spread: 9.9, low: 50, high: 85, rank: 2, mostDivisive: true });
  });
});
