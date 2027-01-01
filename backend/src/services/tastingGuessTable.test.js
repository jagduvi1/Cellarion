/**
 * Who plays the guessing game, and for how much (services/tastingGuessTable).
 */
const { guessTable, guessingIn } = require('./tastingGuessTable');

const ITALY = { id: null, name: 'Italy' };
const revealedAt = new Date('2027-01-15T20:00:00Z');
const row = (id, role = 'taster', over = {}) => ({ _id: id, role, state: 'joined', ...over });
/** Three revealed wines worth ten points each; whoever is at the table says "Italy" to all of them, which is right. */
function evening(over = {}) {
  const wines = ['w1', 'w2', 'w3'].map((id) => ({ _id: id, revealedAt, label: { name: id }, answer: { country: ITALY } }));
  const tasters = over.tasters || [row('host', 'host'), row('anna'), row('ben')];
  return {
    mode: 'blind', keyHolder: 'host', bring: false, status: 'revealed', guessFields: [{ field: 'country', points: 10 }], currency: null, wines, tasters,
    entries: tasters.flatMap((taster) => wines.map((wine) => ({ taster: taster._id, wine: wine._id, score: 90, guess: { country: ITALY } }))),
    ...over,
  };
}
const tableOf = (tasting) => guessTable(tasting).map(({ taster, points, of }) => [taster, points, of]);

describe('whoever holds the key', () => {
  test('is not among the guessers while anybody else tastes: they have read what is in each glass', () => {
    for (const mode of ['blind', 'semi_blind']) expect([mode, tableOf(evening({ mode }))]).toEqual([mode, [['anna', 30, 30], ['ben', 30, 30]]]);
    const tasters = [row('host', 'host'), row('helper', 'helper'), row('anna')];
    expect(tableOf(evening({ mode: 'double_blind', keyHolder: 'helper', tasters }))).toEqual([['host', 30, 30], ['anna', 30, 30]]);
    // In a split one nobody holds it.
    expect(tableOf(evening({ mode: 'double_blind', keyHolder: 'split', tasters })).map(([taster]) => taster)).toEqual(['host', 'helper', 'anna']);
  });

  test('plays when they taste alone, also with people invited who are not at the table', () => {
    expect(tableOf(evening({ tasters: [row('host', 'host')] }))).toEqual([['host', 30, 30]]);
    const asked = evening({ tasters: [row('host', 'host'), row('anna', 'taster', { state: 'invited' }), row('ben', 'taster', { state: 'waiting' })] });
    expect(guessingIn(asked)('host', asked.wines[0])).toBe(true);
  });

  test('plays like everyone where the wines are open, since there is no key', () => {
    expect(tableOf(evening({ mode: 'open' })).map(([taster]) => taster)).toEqual(['host', 'anna', 'ben']);
  });

  test('stays out of it once the tasting is closed and the others have gone from it', () => {
    expect(tableOf(evening({ status: 'closed', tasters: [row('host', 'host')] }))).toEqual([]);
  });
});

describe('a bottle somebody brought', () => {
  const broughtBy = { w1: 'anna', w2: 'host', w3: 'ben' };
  const bringing = (over = {}) => {
    const tasting = evening({ bring: true, keyHolder: 'bringers', ...over });
    return { ...tasting, wines: tasting.wines.map((wine) => ({ ...wine, broughtBy: broughtBy[wine._id] })) };
  };

  test('earns them nothing and is not in what they could earn, whatever they say of it', () => {
    expect(tableOf(bringing())).toEqual([['host', 20, 20], ['anna', 20, 20], ['ben', 20, 20]]);
    // Anna leaves her own empty: nothing is held against her for it.
    const silent = bringing();
    silent.entries = silent.entries.filter((entry) => !(entry.taster === 'anna' && entry.wine === 'w1'));
    expect(tableOf(silent)).toEqual(tableOf(bringing()));
    // With the host's own still hidden the others have one wine less to earn on, and the host has not.
    const later = bringing();
    later.wines[1].revealedAt = null;
    expect(tableOf(later)).toEqual([['host', 20, 20], ['anna', 10, 10], ['ben', 10, 10]]);
  });

  test('makes nobody a guesser: who entered something for their own alone is not in the table', () => {
    const own = bringing();
    own.entries = own.entries.filter((entry) => entry.taster === 'ben' || broughtBy[entry.wine] === entry.taster);
    expect(tableOf(own)).toEqual([['ben', 20, 20]]);
  });
});

test('the best share comes first, not the most points: who brought no bottle had more to earn than who brought two', () => {
  const wines = ['w1', 'w2', 'w3', 'w4'].map((id, i) => ({ _id: id, revealedAt, label: { name: id }, answer: { country: ITALY }, broughtBy: ['host', 'host', 'anna', 'carl'][i] }));
  const tasting = evening({ bring: true, keyHolder: 'bringers', wines, tasters: [row('ben'), row('anna'), row('carl'), row('host', 'host')] });
  // Everybody but the host is wrong about the first wine.
  tasting.entries = ['ben', 'anna', 'carl', 'host'].flatMap((taster) => wines.map((wine) => ({
    taster, wine: wine._id, score: 90, guess: { country: wine._id === 'w1' ? { id: null, name: 'France' } : ITALY },
  })));
  expect(tableOf(tasting)).toEqual([['host', 20, 20], ['ben', 30, 40], ['anna', 20, 30], ['carl', 20, 30]]);
  // The same in a closed one. Of two with the same share the one who had more to earn is first, and whoever had nothing is last.
  const frozen = [['none', 0, 0], ['zero', 0, 10], ['less', 10, 20], ['more', 15, 30], ['all', 10, 10]];
  const tasters = frozen.map(([id, points, of]) => row(id, 'taster', { guessed: { points, of } }));
  expect(tableOf(evening({ status: 'closed', tasters })).map(([taster]) => taster)).toEqual(['all', 'more', 'less', 'zero', 'none']);
});

test('a closed tasting keeps the table that was frozen, also with the key holder and the own bottles in it', () => {
  const tasters = [row('host', 'host', { guessed: { points: 30, of: 30 } }), row('anna', 'taster', { guessed: { points: 25, of: 30 } })];
  const closed = evening({ status: 'closed', tasters });
  expect(tableOf(closed)).toEqual([['host', 30, 30], ['anna', 25, 30]]);
  // And the glasses go on showing what the host's guesses earned.
  expect(guessingIn(closed)('host', closed.wines[0])).toBe(true);
});
