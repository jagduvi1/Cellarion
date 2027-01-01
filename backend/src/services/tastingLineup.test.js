/**
 * The same wine poured twice in a semi-blind tasting: which wines are one row
 * of the line-up (services/tastingLineup), and what each person then reads
 * (services/tastingView.buildView).
 *
 * The promise under test: with one of the two revealed everyone knows that
 * there is another, and nothing says which glass it is. So the whole answer is
 * read as text, and compared with the answer of the same evening in which that
 * other glass is a different one: whoever is not told must get the same.
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/Cellar', () => ({}));
jest.mock('../models/Tasting', () => ({}));
jest.mock('../models/User', () => ({}));

const { rowsByWine } = require('./tastingLineup');
const { buildView } = require('./tastingView');
const { tastingExportRow } = require('./tastingErasure');
const { toNormalized } = require('../utils/ratingUtils');

const idOf = (n) => `bbbbbbbbbbbbbbbbbbbbbb${String(n).padStart(2, '0')}`;
const pickOf = (n) => 'f'.repeat(30) + String(n).padStart(2, '0');
const label = (producer, name, vintage = '', type = null) => ({ producer, name, vintage, type });

describe('which wines are one row', () => {
  const rowsOf = (labels) => {
    const wines = labels.map((one, i) => ({ _id: idOf(i), pick: pickOf(i), label: one }));
    return [...new Set(rowsByWine(wines).values())].map((row) => row.map((wine) => wines.indexOf(wine)));
  };

  test('the same wine of the same vintage is, however it was written', () => {
    const same = [
      label('Brovia', 'Barolo Cannubi', '2016'),
      // The name carries the producer: it is read once, as the list writes it.
      label('Brovia', 'Brovia Barolo Cannubi', '2016'),
      label('', 'Brovia - Barolo Cannubi', '2016'),
      label('BROVIA', 'barolo  cannubi', '2016'),
      label('', 'Brovia Barolo Cannubi 2016'),
    ];
    expect(rowsOf(same)).toEqual([[0, 1, 2, 3, 4]]);
    expect(rowsOf([label('Vieux Télégraphe', 'Châteauneuf-du-Pape', '2019'), label('vieux telegraphe', 'chateauneuf du pape', '2019')])).toEqual([[0, 1]]);
    expect(rowsOf([label('Keller', 'Großes Gewächs', '2020'), label('Keller', 'Grosses Gewachs', '2020')])).toEqual([[0, 1]]);
    expect(rowsOf([label('Château Margaux', 'Chateau Margaux', '2000'), label('', 'Château Margaux', '2000')])).toEqual([[0, 1]]);
  });

  test('another vintage, another grade and another wine are rows of their own', () => {
    expect(rowsOf([label('Brovia', 'Barolo', '2016'), label('Brovia', 'Barolo', '2015'), label('Brovia', 'Barolo')])).toEqual([[0], [1], [2]]);
    expect(rowsOf([label('Markus Molitor', 'Auslese**', '2018'), label('Markus Molitor', 'Auslese***', '2018')])).toEqual([[0], [1]]);
    expect(rowsOf([label('Brovia', 'Barolo', '2016'), label('Vietti', 'Barolo', '2016')])).toEqual([[0], [1]]);
  });

  test('a wine with no year to go by is one wine, whichever way that was said, and never the one of a year', () => {
    const none = [label('Krug', 'Grande Cuvée', 'NV'), label('Krug', 'Grande Cuvée'), label('Krug', 'Grande Cuvée', 'Unknown'), label('', 'krug grande cuvee NV'), label('', 'Krug Grande Cuvée N.V.', 'NV')];
    expect(rowsOf(none)).toEqual([[0, 1, 2, 3, 4]]);
    for (const [i, one] of none.entries()) expect([i, rowsOf([one, label('Krug', 'Grande Cuvée', '2008')])]).toEqual([i, [[0], [1]]]);
    // Only the word for no year goes, and only at the end: what a wine is called stays.
    expect(rowsOf([label('', 'NV Cuvée'), label('', 'Cuvée')])).toEqual([[0], [1]]);
    expect(rowsOf([label('', 'The Unknown'), label('', 'The')])).toEqual([[0], [1]]);
    expect(rowsOf([label('', 'NV'), label('', '?', 'NV')])).toEqual([[0], [1]]);
  });

  test('two names in letters the normaliser drops are not one because nothing is left of either', () => {
    expect(rowsOf([label('', 'Ασύρτικο', '2020'), label('', 'Ξινόμαυρο', '2020'), label('', 'ασύρτικο,', '2020')])).toEqual([[0, 2], [1]]);
  });

  test('a wine nobody named is like no other one', () => {
    expect(rowsOf([label('', '', '2016'), label('', '', '2016'), label('', '?'), label('', '?')])).toEqual([[0], [1], [2], [3]]);
    expect([...rowsByWine([{ _id: idOf(1) }, { _id: idOf(2) }]).values()].map((row) => row.length)).toEqual([1, 1]);
  });

  test('the registry has no say: merged into one there they stay two, and one of each there is one wine', () => {
    const wines = [label('Brovia', 'Barolo Cannubi', '2016'), label('Brovia', 'Barolo Villero', '2016'), label('Brovia', 'Barolo Villero', '2016')]
      .map((one, i) => ({ _id: idOf(i), wineDefinition: ['aa', 'aa', 'bb'][i], label: one }));
    expect([...new Set(rowsByWine(wines).values())].map((row) => row.map((wine) => wine._id))).toEqual([[idOf(0)], [idOf(1), idOf(2)]]);
  });

  test('the wine that was put in first stands first, wherever the host has moved it', () => {
    const wines = [3, 1, 2].map((n) => ({ _id: idOf(n), label: label('Brovia', 'Barolo', '2016') }));
    expect(rowsByWine(wines).get(idOf(3)).map((wine) => wine._id)).toEqual([idOf(1), idOf(2), idOf(3)]);
  });
});

const member = (n) => `aaaaaaaaaaaaaaaaaaaaaa${String(n).padStart(2, '0')}`;
const [HOST, ANNA, BEN, DORA, IVAN] = [1, 2, 3, 4, 5].map(member);
const [T_HOST, T_ANNA, T_BEN, T_DORA, T_IVAN, T_GUEST] = [1, 2, 3, 4, 5, 6].map((n) => `dddddddddddddddddddddd${String(n).padStart(2, '0')}`);
const REGISTRY = 'cccccccccccccccccccccc01';
const seat = (id, user, extra = {}) => ({ _id: id, user, guestName: null, role: 'taster', state: 'joined', scale: null, ...extra });
const BAROLO = label('Brovia', 'Barolo Cannubi', '2016', 'red');

// The wines in the order they were put in. Anna's Barolo comes from the
// registry, and the guest Carla typed hers in as she writes it.
const [HOSTS, ANNAS, CARLAS, DORAS] = [0, 1, 2, 3];
const WINES = [
  { label: label('Tondonia', 'Rioja Reserva', '2011'), broughtBy: T_HOST, addedBy: HOST },
  { label: BAROLO, wineDefinition: REGISTRY, broughtBy: T_ANNA, addedBy: ANNA },
  { label: label('', 'brovia barolo cannubi', '2016'), broughtBy: T_GUEST, addedBy: null, byGuest: true },
  { label: label('Dauvissat', 'Chablis Les Clos', '2020', 'white'), broughtBy: T_DORA, addedBy: DORA },
];

/**
 * A running semi-blind tasting. `letters` says which wine stands in which
 * glass, in the order of WINES. What the tasters entered goes by the glass, so
 * two evenings whose letters differ are the same to them.
 */
function evening({ letters = ['A', 'B', 'C', 'D'], bring = true, revealed = [ANNAS], guessing = 'wine', ...over } = {}) {
  const wineIn = (letter) => idOf(letters.indexOf(letter));
  const entry = (taster, letter, wine, score = null) => ({
    taster, wine: wineIn(letter), score, scale: '100', normalized: score === null ? null : toNormalized(score, '100'), note: '', updatedAt: new Date(0),
    guess: wine === null ? null : { wine: idOf(wine), grapes: [], country: null, region: null, appellation: '', vintage: '', producer: '', price: null },
  });
  return {
    _id: 'eeeeeeeeeeeeeeeeeeeeeeee', host: HOST, name: 'Friday flight', date: null, place: '', theme: '', mode: 'semi_blind',
    keyHolder: bring ? 'bringers' : 'host', bring, scale: '100', ownScale: false, revealStep: 'end', status: 'running', version: 7, startedAt: new Date(0),
    guessFields: [{ field: guessing, points: 10 }], joinCode: null, joinOpen: false, lettersDealt: 4,
    wines: WINES.map((wine, i) => ({
      ...wine, ...(bring ? {} : { broughtBy: null, addedBy: HOST }), _id: idOf(i), pick: pickOf(i), flight: 1, bag: i + 1, letter: letters[i], bottle: null,
      answer: {}, revealedAt: revealed.includes(i) ? new Date(0) : null, drunkAnsweredAt: null, result: null,
    })),
    tasters: [seat(T_HOST, HOST, { role: 'host' }), seat(T_ANNA, ANNA), seat(T_BEN, BEN), seat(T_DORA, DORA), seat(T_IVAN, IVAN, { state: 'invited' }), seat(T_GUEST, null, { guestName: 'Carla', guestKeyHash: 'hash' })],
    // Ben named the row for the glass that is revealed and, on second thoughts, for one that is not.
    entries: [entry(T_BEN, 'B', ANNAS, 90), entry(T_BEN, 'C', CARLAS, 88), entry(T_HOST, 'B', CARLAS), entry(T_DORA, 'B', DORAS), entry(T_GUEST, 'A', null, 70)],
    ...over,
  };
}
const viewFor = (t, tasterId) => buildView(t, t.tasters.find((row) => row._id === tasterId), {
  names: new Map([[HOST, 'Hanna'], [ANNA, 'Anna'], [BEN, 'Ben'], [DORA, 'Dora'], [IVAN, 'Ivan']]),
  wines: new Map([[REGISTRY, { _id: REGISTRY, name: BAROLO.name, producer: BAROLO.producer, type: 'red' }]]), askDrunk: new Set(),
});
const EVERYONE = [T_HOST, T_ANNA, T_BEN, T_DORA, T_IVAN, T_GUEST];
const listOf = (view) => view.lineup || view.flight;

describe('one row in the line-up', () => {
  test('for everybody, whoever brought the two: one key, how many there are, and the letters of the ones revealed', () => {
    for (const who of EVERYONE) {
      const rows = listOf(viewFor(evening(), who));
      expect([who, rows.map((row) => [row.id, row.wine.name, row.count, row.letters])]).toEqual([who, [
        [pickOf(ANNAS), 'Barolo Cannubi', 2, who === T_IVAN ? undefined : ['B']], [pickOf(DORAS), 'Chablis Les Clos', undefined, undefined], [pickOf(HOSTS), 'Rioja Reserva', undefined, undefined],
      ]]);
      // The key of the one that was put in second is told to nobody: it would say that it is another.
      expect(JSON.stringify(viewFor(evening(), who))).not.toContain(pickOf(CARLAS));
    }
    // Both of them out: in the order of the letters, not the order they were put in.
    expect(listOf(viewFor(evening({ letters: ['A', 'D', 'C', 'B'], revealed: [ANNAS, CARLAS] }), T_BEN))[0].letters).toEqual(['C', 'D']);
  });

  test('whoever brought one of the two finds their own in the row', () => {
    const minesOf = (who) => listOf(viewFor(evening(), who)).filter((row) => row.wine.mine).map((row) => row.wine.name);
    expect(minesOf(T_ANNA)).toEqual(['Barolo Cannubi']);
    const second = evening();
    second.wines[CARLAS] = { ...second.wines[CARLAS], broughtBy: T_BEN, addedBy: BEN };
    expect(listOf(viewFor(second, T_BEN)).filter((row) => row.wine.mine)).toHaveLength(1);
    expect(minesOf(T_BEN)).toEqual([]);
  });

  test('the host who holds the key has a row for each bottle in the flight, both under the key of the one row beside it', () => {
    const host = viewFor(evening({ bring: false, revealed: [] }), T_HOST);
    expect(host.flight.map((row) => [row.id, row.letter, row.pick])).toEqual([
      [idOf(HOSTS), 'A', pickOf(HOSTS)], [idOf(ANNAS), 'B', pickOf(ANNAS)], [idOf(CARLAS), 'C', pickOf(ANNAS)], [idOf(DORAS), 'D', pickOf(DORAS)],
    ]);
    expect(host.lineup.map((row) => [row.id, row.count])).toEqual([[pickOf(ANNAS), 2], [pickOf(DORAS), undefined], [pickOf(HOSTS), undefined]]);
    // The list is there to be read, too, where the glasses are not matched to it, and then it has no keys.
    const read = viewFor(evening({ bring: false, guessing: 'grape' }), T_HOST).lineup;
    expect(read.map((row) => [row.id, row.wine.name, row.count])).toEqual([[undefined, 'Barolo Cannubi', 2], [undefined, 'Chablis Les Clos', undefined], [undefined, 'Rioja Reserva', undefined]]);
  });

  test('before the start the host of a bring tasting is not told that somebody brings their wine too, nor when that bottle is taken back', () => {
    const planned = (wines) => {
      const t = evening({ revealed: [], entries: [], status: 'planned' });
      // Anna put hers in before the host did theirs, so the row they share goes by hers.
      t.wines = t.wines.map((wine, i) => ({ ...wine, letter: null, bag: null, ...(i === CARLAS ? { broughtBy: T_HOST, addedBy: HOST, byGuest: false } : {}) })).filter((_, i) => wines.includes(i));
      return viewFor(t, T_HOST);
    };
    const host = planned([ANNAS, CARLAS]);
    expect(host.lineup).toBeNull();
    const own = (view) => view.flight.find((row) => row.id === idOf(CARLAS));
    expect({ ...own(host), bag: null }).toEqual({ ...own(planned([CARLAS])), bag: null });
    expect(JSON.stringify(host)).not.toMatch(new RegExp(`count"|${[0, 1, 2, 3].map(pickOf).join('|')}`));
  });
});

describe('one of the two is revealed and the other is not', () => {
  // Every pair of glasses still hidden, for everyone to whom neither is their own: exchange the wines in them, and see whether anything they read says so.
  const HIDDEN = { A: HOSTS, C: CARLAS, D: DORAS };
  const OWN = { [T_HOST]: HOSTS, [T_DORA]: DORAS, [T_GUEST]: CARLAS };
  const exchanged = (a, b) => {
    const letters = ['A', 'B', 'C', 'D'];
    [letters[HIDDEN[a]], letters[HIDDEN[b]]] = [b, a];
    return letters;
  };
  const withoutTimes = (value) => JSON.parse(JSON.stringify(value));

  test.each([['A', 'C'], ['C', 'D'], ['A', 'D']])('which glass the other one is nobody can read out of anything: with %s and %s exchanged the whole answer is the same', (a, b) => {
    let compared = 0;
    for (const who of EVERYONE) {
      if ([HIDDEN[a], HIDDEN[b]].includes(OWN[who])) continue;
      compared++;
      const [as, other] = [evening(), evening({ letters: exchanged(a, b) })].map((t) => withoutTimes(viewFor(t, who)));
      expect([who, other]).toEqual([who, as]);
      // And their data export says no more than their screen.
      const user = { [T_HOST]: HOST, [T_ANNA]: ANNA, [T_BEN]: BEN, [T_DORA]: DORA, [T_IVAN]: IVAN }[who];
      if (user) {
        const [mine, theirs] = [evening(), evening({ letters: exchanged(a, b) })].map((t) => withoutTimes(tastingExportRow(t, user)));
        expect([who, theirs]).toEqual([who, mine]);
      }
    }
    expect(compared).toBeGreaterThanOrEqual(3);
  });

  test('nor where the host holds the key, for anyone but the host', () => {
    for (const who of EVERYONE.filter((id) => id !== T_HOST)) {
      const [as, other] = [evening({ bring: false }), evening({ bring: false, letters: exchanged('C', 'D') })].map((t) => withoutTimes(viewFor(t, who)));
      expect([who, other]).toEqual([who, as]);
    }
  });

  test('a glass that is still hidden names no wine, and no answer holds a wine\'s own id but for the bringer\'s', () => {
    for (const who of EVERYONE) {
      const view = viewFor(evening(), who);
      const own = OWN[who];
      if (view.glasses) expect([who, view.glasses.filter((g) => g.wine).map((g) => g.letter)]).toEqual([who, ['A', 'B', 'C', 'D'].filter((letter) => letter === 'B' || (own !== undefined && HIDDEN[letter] === own))]);
      const ids = [0, 1, 2, 3].filter((i) => JSON.stringify(view).includes(idOf(i)));
      // The host's flight has the row of the wine that is revealed as well, and Anna reads hers in myWines.
      expect([who, ids]).toEqual([who, { [T_HOST]: [HOSTS, ANNAS], [T_ANNA]: [ANNAS], [T_DORA]: [DORAS], [T_GUEST]: [CARLAS] }[who] || []]);
    }
  });

  test('a guess that named the row comes back as the row, whichever of the two it was kept as', () => {
    const guesses = viewFor(evening(), T_BEN).glasses.filter((g) => g.my).map((g) => [g.letter, g.my.guess.wine]);
    expect(guesses).toEqual([['B', pickOf(ANNAS)], ['C', pickOf(ANNAS)]]);
    // At the reveal everybody's are read the same way, and the ones that named it are right.
    const { scores } = viewFor(evening(), T_ANNA).glasses.find((g) => g.letter === 'B');
    expect(scores.map((s) => [s.taster, s.guess.wine, s.points.points])).toEqual([[T_BEN, pickOf(ANNAS), 10], [T_HOST, pickOf(ANNAS), 10], [T_DORA, pickOf(DORAS), 0]]);
  });
});

describe('the points of a guess that names the row', () => {
  const pointsOf = (view) => {
    const total = {};
    for (const glass of view.glasses) for (const s of glass.scores || []) if (s.points) total[s.taster] = (total[s.taster] || 0) + s.points.points;
    return total;
  };

  test('are full for either glass, and the leaderboard says what the glasses do', () => {
    const view = viewFor(evening({ revealed: [0, 1, 2, 3], status: 'revealed' }), T_ANNA);
    expect(pointsOf(view)).toEqual({ [T_BEN]: 20, [T_HOST]: 10, [T_DORA]: 0, [T_GUEST]: 0 });
    // Ben brought none of the four wines, and the others one each.
    expect(view.leaderboard).toEqual([{ taster: T_BEN, points: 20, of: 40 }, { taster: T_HOST, points: 10, of: 30 }, { taster: T_DORA, points: 0, of: 30 }, { taster: T_GUEST, points: 0, of: 30 }]);
  });

  test('are the same when the registry has made one wine of two of the evening, and when it has lost one', () => {
    const boards = [REGISTRY, null].map((merged) => {
      const t = evening({ revealed: [0, 1, 2, 3], status: 'closed' });
      t.wines = t.wines.map((wine) => ({ ...wine, wineDefinition: merged }));
      return viewFor(t, T_ANNA).leaderboard;
    });
    const before = viewFor(evening({ revealed: [0, 1, 2, 3], status: 'closed' }), T_ANNA).leaderboard;
    expect(boards).toEqual([before, before]);
  });

  test('are none for another vintage of the same wine', () => {
    const t = evening({ revealed: [ANNAS, CARLAS] });
    t.wines[CARLAS].label = { ...t.wines[CARLAS].label, vintage: '2015' };
    const view = viewFor(t, T_ANNA);
    expect(view.flight.map((row) => [row.wine.name, row.wine.vintage, row.count])).toEqual([
      ['brovia barolo cannubi', '2015', undefined], ['Barolo Cannubi', '2016', undefined], ['Chablis Les Clos', '2020', undefined], ['Rioja Reserva', '2011', undefined],
    ]);
    // Ben said the 2016 of the one glass and the 2015 of the other; the host the 2015 of the 2016.
    expect(pointsOf(view)).toEqual({ [T_BEN]: 20, [T_HOST]: 0, [T_DORA]: 0 });
  });
});
