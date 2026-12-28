/**
 * The tasting grid in what each person may see (services/tastingView).
 *
 * The promise under test: until a wine is revealed nobody is sent another
 * taster's grid, how the group placed it, or what its levels are known to be,
 * which would say what is in the glass. So these read the whole answer as
 * text: every taster's own words are marked with their name, and the references
 * are steps that no taster gave.
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/Cellar', () => ({}));
jest.mock('../models/Tasting', () => ({}));
jest.mock('../models/User', () => ({}));

const { buildView } = require('./tastingView');
const { referenceFrom, parseReference } = require('./tastingGrid');
const { MODES, KEY_HOLDERS_BY_MODE } = require('../config/tastings');

const [HOST, ANNA, BEN] = ['aaaaaaaaaaaaaaaaaaaaaaa1', 'aaaaaaaaaaaaaaaaaaaaaaa2', 'aaaaaaaaaaaaaaaaaaaaaaa3'];
const T = { host: 'dddddddddddddddddddddd01', anna: 'dddddddddddddddddddddd02', ben: 'dddddddddddddddddddddd03', carla: 'dddddddddddddddddddddd04', olga: 'dddddddddddddddddddddd05', ivan: 'dddddddddddddddddddddd06' };
const WINES = ['bbbbbbbbbbbbbbbbbbbbbbb1', 'bbbbbbbbbbbbbbbbbbbbbbb2', 'bbbbbbbbbbbbbbbbbbbbbbb3'];
const NAMES = ['Barolo Cannubi', 'Chablis Les Clos', 'Mystery'];
const ASKED = ['nose', 'sweetness', 'acidity', 'body'];

const EMPTY = { appearance: '', nose: '', sweetness: null, acidity: null, tannin: null, alcohol: null, body: null, intensity: null, finish: null };
const seat = (id, user, extra = {}) => ({ _id: id, user, guestName: null, guestKeyHash: null, role: 'taster', state: 'joined', scale: null, ...extra });
const entry = (taster, wine, grid, over = {}) => ({
  taster, wine: WINES[wine], score: null, scale: '100', normalized: null, rank: null, note: '', guess: null, updatedAt: new Date(), grid: grid && { ...EMPTY, ...grid }, ...over,
});
/** Everyone's grid of a wine: { taster: [sweetness, acidity, body] }, with a line that says whose it is. */
const grids = (wine, given) => Object.entries(given).map(([who, [sweetness, acidity, body]]) => entry(T[who], wine, { nose: `nose of ${who}`, sweetness, acidity, body }));

const BAROLO = referenceFrom({ description: 'Tar.', source: 'curator', body: 'full', bodyLevel: 4, acidity: 'high', acidityLevel: 5, tannin: 'high', sweetness: 'dry' });
const CHABLIS = referenceFrom({ description: 'Flint.', source: 'ai', body: 'light', acidity: 'high' });

/** Glass C is the Barolo, A the Chablis, B a wine that was typed in; everyone has filled in glass C, and Anna no more than half of A. */
function tasting(over = {}) {
  return {
    _id: 'eeeeeeeeeeeeeeeeeeeeeeee', host: HOST, name: 'Study night', date: null, place: '', theme: '',
    mode: 'blind', keyHolder: 'host', method: 'score', scale: '100', ownScale: false, revealStep: 'end', status: 'running', version: 7,
    gridFields: ASKED, drill: false,
    wines: WINES.map((_id, i) => ({
      _id, pick: String(i + 1).repeat(32), flight: 1, bag: i + 1, letter: ['C', 'A', 'B'][i], wineDefinition: null, bottle: null, addedBy: HOST,
      label: { name: NAMES[i], producer: '', vintage: '2016', type: null }, answer: { structure: [BAROLO, CHABLIS, null][i] },
      revealedAt: null, drunkAnsweredAt: null, result: null,
    })),
    tasters: [
      seat(T.host, HOST, { role: 'host' }), seat(T.anna, ANNA), seat(T.ben, BEN),
      seat(T.carla, null, { guestName: 'Carla', guestKeyHash: 'hash' }), seat(T.olga, null, { guestName: 'Olga', paper: true }),
    ],
    entries: [
      ...grids(0, { host: [1, 3, 5], anna: [1, 4, 3], ben: [2, 5, 4], carla: [1, 5, 5], olga: [1, 3, 4] }),
      entry(T.anna, 1, { acidity: 5 }),
    ],
    ...over,
  };
}
const revealing = (t, ...letters) => ({ ...t, wines: t.wines.map((w) => (letters.includes(w.letter) ? { ...w, revealedAt: new Date() } : w)) });
const viewFor = (t, id, { member = true } = {}) => {
  const me = t.tasters.find((row) => row._id === id);
  return buildView(t, me, { names: new Map([[HOST, 'Hanna'], [ANNA, 'Anna'], [BEN, 'Ben']]), wines: new Map(), askDrunk: new Set(), member: member && Boolean(me.user) });
};
const glass = (view, letter) => view.glasses.find((g) => g.letter === letter);
const text = (node) => JSON.stringify(node);
const wordsOfOthers = (view, who) => Object.keys(T).filter((name) => name !== who && text(view).includes(`nose of ${name}`));

const EVERY_KIND = MODES.flatMap((mode) => KEY_HOLDERS_BY_MODE[mode].map((keyHolder) => [mode, keyHolder]));
const ofKind = (mode, keyHolder, over) => {
  const t = tasting({ mode, keyHolder, ...over });
  if (mode === 'double_blind') t.tasters[2].role = 'helper';
  return t;
};

describe('a tasting with a grid', () => {
  test.each(EVERY_KIND)('%s, the key with %s: until the reveal a taster\'s answer holds their own grid and nobody else\'s, no counts and no reference', (mode, keyHolder) => {
    const t = ofKind(mode, keyHolder);
    for (const who of ['host', 'anna', 'ben', 'carla']) {
      const view = viewFor(t, T[who]);
      expect(glass(view, 'C').my.grid).toMatchObject({ nose: `nose of ${who}` });
      // The host reads what was typed in for the taster on paper, to check it, and nothing more.
      expect([who, wordsOfOthers(view, who)]).toEqual([who, who === 'host' ? ['olga'] : []]);
      for (const g of view.glasses) for (const key of ['levels', 'reference', 'scores']) expect([who, g.letter, key in g]).toEqual([who, g.letter, false]);
      expect([who, text(view.glasses).includes('"from"'), view.calibration]).toEqual([who, false, null]);
      if (who !== 'host') expect([who, text(view).includes('reference')]).toEqual([who, false]);
    }
  });

  test('what is typed in for a taster on paper the host reads back before the reveal, and nobody else does', () => {
    const t = tasting();
    expect(glass(viewFor(t, T.host), 'C').paper).toEqual([expect.objectContaining({ taster: T.olga, grid: { nose: 'nose of olga', sweetness: 1, acidity: 3, body: 4 } })]);
    for (const who of ['anna', 'ben', 'carla']) expect(viewFor(t, T[who]).glasses.some((g) => 'paper' in g)).toBe(false);
  });

  test('a key holder\'s glass names its wine before the reveal and still carries no reference', () => {
    const host = viewFor(tasting(), T.host);
    expect(glass(host, 'C').wine.name).toBe('Barolo Cannubi');
    expect(text(host.glasses)).not.toMatch(/reference|"from"/);
    const helper = viewFor(ofKind('double_blind', 'helper'), T.ben);
    expect(glass(helper, 'C').wine.name).toBe('Barolo Cannubi');
    expect(text(helper)).not.toMatch(/reference|"from"/);
  });

  test('in an open tasting the reference still waits for the reveal', () => {
    const t = tasting({ mode: 'open' });
    expect(glass(viewFor(t, T.anna), 'C').wine.name).toBe('Barolo Cannubi');
    expect(text(viewFor(t, T.anna))).not.toMatch(/reference|"from"/);
    expect(glass(viewFor(revealing(t, 'C'), T.anna), 'C').reference.levels.body.source).toBe('curator');
  });

  test('the host reads each wine\'s reference on the flight, and no flight row gains a letter', () => {
    const read = (view) => view.flight.map((row) => [row.wine.name, row.letter, row.reference]);
    const barolo = { levels: { sweetness: { from: 1, to: 1, source: 'curator' }, acidity: { from: 5, to: 5, source: 'curator' }, body: { from: 4, to: 4, source: 'curator' } } };
    const chablis = { levels: { sweetness: null, acidity: { from: 4, to: 5, source: 'ai' }, body: { from: 1, to: 2, source: 'ai' } } };
    expect(read(viewFor(tasting(), T.host))).toEqual([['Barolo Cannubi', 'C', barolo], ['Chablis Les Clos', 'A', chablis], ['Mystery', 'B', null]]);
    for (const keyHolder of ['helper', 'split']) {
      expect(read(viewFor(ofKind('double_blind', keyHolder), T.host))).toEqual([['Barolo Cannubi', null, barolo], ['Chablis Les Clos', null, chablis], ['Mystery', null, null]]);
    }
    // Before the start too, when the host sets them.
    const planned = tasting({ status: 'planned', entries: [] });
    planned.wines = planned.wines.map((w) => ({ ...w, letter: null }));
    expect(read(viewFor(planned, T.host))[0]).toEqual(['Barolo Cannubi', null, barolo]);
    // With only words asked for there is nothing to compare.
    expect(text(viewFor(tasting({ gridFields: ['nose'] }), T.host))).not.toContain('reference');
  });

  test('a semi-blind line-up and an open flight before the start carry no reference', () => {
    const semi = tasting({ mode: 'semi_blind' });
    expect(viewFor(semi, T.anna).flight).toHaveLength(3);
    expect(text(viewFor(semi, T.anna).flight)).not.toMatch(/reference|"from"/);
    expect(text(viewFor(semi, T.host).lineup)).not.toMatch(/reference|"from"/);
    const open = viewFor(tasting({ mode: 'open', status: 'planned', entries: [] }), T.anna);
    expect(open.flight.map((row) => row.wine.name)).toEqual(NAMES);
    expect(text(open)).not.toMatch(/reference|"from"/);
  });

  test('of a bottle somebody else brought the host is told no reference before its reveal, and its bringer reads none of it either', () => {
    const bring = tasting({ bring: true, keyHolder: 'bringers' });
    bring.wines = bring.wines.map((w, i) => ({ ...w, broughtBy: [T.anna, T.host, T.carla][i], broughtIn: 'blind' }));
    const host = viewFor(bring, T.host);
    expect(host.flight.map((row) => [row.wine?.name, row.reference?.levels.body.source])).toEqual([['Chablis Les Clos', 'ai'], [undefined, undefined], [undefined, undefined]]);
    const anna = viewFor(bring, T.anna);
    expect([anna.myWines[0].wine.name, glass(anna, 'C').wine.name]).toEqual(['Barolo Cannubi', 'Barolo Cannubi']);
    expect(text(anna)).not.toMatch(/reference|structure|"from"/);
    // In an open one the rows name the wines; the reference of another's waits all the same.
    const open = viewFor({ ...bring, mode: 'open', keyHolder: 'host' }, T.host);
    expect(open.flight.map((row) => [row.wine.name, 'reference' in row])).toEqual([['Barolo Cannubi', false], ['Chablis Les Clos', true], ['Mystery', false]]);
  });

  test('a revealed glass gives members and guests everybody\'s grid, the counts and the reference', () => {
    const t = revealing(tasting(), 'C');
    for (const who of ['host', 'anna', 'carla']) {
      const view = viewFor(t, T[who]);
      const c = glass(view, 'C');
      expect(wordsOfOthers(c, who)).toHaveLength(4);
      expect(c.scores.find((s) => s.taster === T.ben).grid).toEqual({ nose: 'nose of ben', sweetness: 2, acidity: 5, body: 4 });
      expect(c.levels.acidity).toEqual({ counts: [0, 0, 2, 1, 2], answers: 5, average: 4, mine: { host: 3, anna: 4, carla: 5 }[who] });
      expect(c.levels.sweetness.counts).toEqual([4, 1, 0, 0, 0]);
      expect(Object.keys(c.levels)).toEqual(['sweetness', 'acidity', 'body']);
      expect(c.reference.levels.acidity.source).toBe('curator');
      // The other glasses are as closed as before.
      expect(text([glass(view, 'A'), glass(view, 'B')])).not.toMatch(/levels|reference|counts/);
    }
    // A wine nobody knows the levels of has a glass that says so.
    expect(glass(viewFor(revealing(tasting(), 'B'), T.anna), 'B')).toMatchObject({ reference: null, levels: { acidity: { counts: [0, 0, 0, 0, 0], answers: 0, average: null, mine: null } } });
  });

  test('once the host has set a step, everyone at the table still reads whose each of the others is', () => {
    const t = revealing(tasting(), 'C');
    t.wines[0].answer = { structure: parseReference({ acidity: 3 }, CHABLIS).structure };
    for (const who of ['host', 'anna', 'carla']) {
      expect([who, glass(viewFor(t, T[who]), 'C').reference]).toEqual([who, { levels: { sweetness: null, acidity: { from: 3, to: 3, source: 'host' }, body: { from: 1, to: 2, source: 'ai' } } }]);
    }
  });

  test('a guest and a demo session read the word\'s range where a member reads the step', () => {
    const t = revealing(tasting(), 'C');
    const read = (who, how) => glass(viewFor(t, T[who], how), 'C').reference.levels;
    const spans = (levels) => Object.fromEntries(Object.entries(levels).map(([field, [from, to]]) => [field, { from, to, source: 'curator' }]));
    const step = spans({ sweetness: [1, 1], acidity: [5, 5], body: [4, 4] });
    const range = spans({ sweetness: [1, 1], acidity: [4, 5], body: [4, 5] });
    expect(read('anna')).toEqual(step);
    expect(read('carla')).toEqual(range);
    expect(read('anna', { member: false })).toEqual(range);
    expect(viewFor(tasting(), T.host, { member: false }).flight[0].reference.levels).toEqual(range);
  });

  test('how you compare covers revealed wines only, and leaves a faulty bottle out while its counts stay', () => {
    const t = tasting({ entries: [
      ...grids(0, { anna: [1, 4, 3], ben: [1, 5, 4] }), ...grids(1, { anna: [1, 5, 1], ben: [1, 4, 1] }), ...grids(2, { anna: [1, 3, 3], ben: [1, 5, 4] }),
    ] });
    const rowOf = (view) => view.calibration.find((row) => row.field === 'acidity');
    expect(viewFor(t, T.anna).calibration).toBeNull();
    expect(rowOf(viewFor(revealing(t, 'C', 'A'), T.anna))).toEqual({ field: 'acidity', group: { wines: 2, bias: null, off: null }, profile: { wines: 2, bias: null, off: null } });
    const all = revealing(t, 'A', 'B', 'C');
    const view = viewFor(all, T.anna);
    expect(view.calibration.map((row) => row.field)).toEqual(['sweetness', 'acidity', 'body']);
    expect(rowOf(view)).toEqual({ field: 'acidity', group: { wines: 3, bias: -0.67, off: 1.33 }, profile: { wines: 2, bias: null, off: null } });
    expect(rowOf(viewFor(all, T.ben)).group).toEqual({ wines: 3, bias: 0.67, off: 1.33 });
    // Somebody who has not placed any has nothing to compare; an invited member is not told that there is anything.
    expect(rowOf(viewFor(all, T.carla)).group).toEqual({ wines: 0, bias: null, off: null });

    const faulty = { ...all, wines: all.wines.map((w) => (w.letter === 'B' ? { ...w, faulty: true } : w)) };
    expect(rowOf(viewFor(faulty, T.anna)).group.wines).toBe(2);
    expect(glass(viewFor(faulty, T.anna), 'B').levels.acidity.counts).toEqual([0, 0, 1, 0, 1]);
  });

  test('the host sees who is done, never what: whoever has filled in the grid and guessed still has their score to come', () => {
    const t = tasting({ guessFields: [{ field: 'vintage', points: 10 }] });
    t.entries[1].guess = { grapes: [], vintage: '2016' };
    t.entries[2].score = 90;
    const view = viewFor(t, T.host);
    expect(glass(view, 'C').scoredBy).toEqual([T.ben]);
    expect(glass(view, 'A').scoredBy).toEqual([]);
    expect(text(glass(view, 'C'))).not.toMatch(/nose of (anna|ben|carla)/);
    // Where the wines are ranked an order is still to come from them.
    const ranked = tasting({ method: 'rank' });
    ranked.entries[1].rank = 2;
    expect(glass(viewFor(ranked, T.host), 'C').scoredBy).toEqual([T.anna]);
    expect(glass(viewFor(revealing(ranked, 'C'), T.host), 'C').levels.acidity.answers).toBe(5);
  });

  test('an invited member reads which fields there are, as they read the mode, and no more', () => {
    const t = tasting({ drill: true });
    t.tasters.push(seat(T.ivan, 'aaaaaaaaaaaaaaaaaaaaaaa9', { state: 'invited' }));
    const view = viewFor(revealing(t, 'C'), T.ivan);
    expect([view.gridFields, view.drill, view.glasses, view.calibration]).toEqual([ASKED, true, null, null]);
    expect(text(view)).not.toMatch(/nose of|"from"|counts":\[/);
  });

  test('the counts frozen at the closing stay when a taster and their grid are gone', () => {
    const t = revealing(tasting(), 'A', 'B', 'C');
    const levels = { sweetness: [4, 1, 0, 0, 0], acidity: [0, 0, 2, 1, 2], body: [0, 0, 1, 2, 2] };
    const closed = { ...t, status: 'closed', closedAt: new Date(), entries: t.entries.filter((e) => e.taster !== T.carla), wines: t.wines.map((w) => ({ ...w, result: { average: null, count: 0, spread: null, low: null, high: null, rank: null, ...(w.letter === 'C' ? { levels } : {}) } })) };
    const c = glass(viewFor(closed, T.anna), 'C');
    expect(c.levels.acidity).toEqual({ counts: [0, 0, 2, 1, 2], answers: 5, average: 4, mine: 4 });
    expect(text(c)).not.toContain('nose of carla');
  });

  test('a tasting without grid fields has no grid key anywhere in its view', () => {
    for (const gridFields of [[], undefined]) {
      const t = revealing(tasting({ gridFields }), 'C');
      for (const who of ['host', 'anna', 'carla']) {
        const { gridFields: fields, drill, calibration, ...rest } = viewFor(t, T[who]);
        expect([fields, drill, calibration]).toEqual([[], false, null]);
        expect(text(rest)).not.toMatch(/"(grid|levels|reference|structure)"/);
      }
    }
  });
});
