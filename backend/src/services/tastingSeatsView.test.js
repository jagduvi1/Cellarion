/**
 * What each person reads of the seats and the waiting list
 * (services/tastingView.buildView): the host the whole line, whoever waits
 * their own place in it, everybody seated nothing of it. And that somebody
 * without a seat learns no more of the wines than an invited member does: the
 * whole answer is read as text, not only the fields a screen uses.
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/Cellar', () => ({}));
jest.mock('../models/Tasting', () => ({}));
jest.mock('../models/User', () => ({}));

const { buildView } = require('./tastingView');

const [HOST, ANNA, WANDA, IVO] = [1, 2, 3, 4].map((n) => `aaaaaaaaaaaaaaaaaaaaaaa${n}`);
const [T_HOST, T_ANNA, T_WANDA, T_GUEST, T_IVO, T_PROMOTED] = [1, 2, 3, 4, 5, 6].map((n) => `ddddddddddddddddddddddd${n}`);
const WINE_IDS = ['bbbbbbbbbbbbbbbbbbbbbbb1', 'bbbbbbbbbbbbbbbbbbbbbbb2'];
const PICKS = ['f'.repeat(31) + '1', 'f'.repeat(31) + '2'];
const NAMES = ['Barolo Cannubi', 'Chablis Les Clos'];
const PRODUCERS = ['Brovia', 'Dauvissat'];

const at = (minute) => new Date(Date.UTC(2027, 0, 15, 18, minute));
const taster = (id, user, state, extra = {}) => ({ _id: id, user, guestName: null, guestKeyHash: null, role: 'taster', state, scale: null, ...extra });

/** Three seats, all taken (one of them from the line), an invitation, and a line of two: the guest Gus first, Wanda after him. */
function tasting(over = {}) {
  return {
    _id: 'eeeeeeeeeeeeeeeeeeeeeeee', host: HOST, name: 'Friday flight', date: null, place: '', theme: '', mode: 'blind', keyHolder: 'host',
    scale: '100', ownScale: false, revealStep: 'end', status: 'running', version: 7, seats: 3,
    guessFields: [{ field: 'wine', points: 10 }],
    wines: WINE_IDS.map((id, i) => ({
      _id: id, pick: PICKS[i], flight: 1, bag: i + 1, letter: ['B', 'A'][i], wineDefinition: null, bottle: null, addedBy: HOST,
      label: { name: NAMES[i], producer: PRODUCERS[i], vintage: '2016', type: 'red' }, revealedAt: null, drunkAnsweredAt: null, result: null,
    })),
    tasters: [
      taster(T_HOST, HOST, 'joined', { role: 'host' }),
      taster(T_ANNA, ANNA, 'joined'),
      taster(T_WANDA, WANDA, 'waiting', { waitingSince: at(20) }),
      taster(T_GUEST, null, 'waiting', { guestName: 'Gus', guestKeyHash: 'hash', waitingSince: at(10) }),
      taster(T_IVO, IVO, 'invited'),
      taster(T_PROMOTED, null, 'joined', { guestName: 'Pia', guestKeyHash: 'other', waitingSince: at(1) }),
    ],
    entries: [],
    ...over,
  };
}
const ctx = () => ({ names: new Map([[HOST, 'Hanna Host'], [ANNA, 'Anna'], [WANDA, 'Wanda'], [IVO, 'Ivo']]), wines: new Map(), askDrunk: new Set() });
const viewFor = (t, id) => buildView(t, t.tasters.find((row) => row._id === id), ctx());
const holding = (secrets, view) => secrets.filter((secret) => JSON.stringify(view).includes(secret));

const MODES = [
  ['blind', { mode: 'blind', keyHolder: 'host' }],
  ['double-blind, the key with a helper', { mode: 'double_blind', keyHolder: 'helper' }],
  ['double-blind, the key split', { mode: 'double_blind', keyHolder: 'split' }],
  ['blind, each taster brings a bottle', { mode: 'blind', keyHolder: 'bringers', bring: true }],
  ['semi-blind', { mode: 'semi_blind', keyHolder: 'host' }],
  ['open', { mode: 'open', keyHolder: 'host' }],
];

describe('somebody waiting for a seat', () => {
  test.each(MODES)('%s: gets their place, the host and themselves, and no glass, card or key', (_, settings) => {
    for (const status of ['planned', 'running']) {
      const view = viewFor(tasting({ ...settings, status }), T_WANDA);
      expect(view.me).toMatchObject({ state: 'waiting', place: 2, offer: null, holdsKey: false });
      expect(view.tasters.map((t) => t.name).sort()).toEqual(['Hanna Host', 'Wanda']);
      expect(view).toMatchObject({ glasses: null, card: null, lineup: null, join: null, leaderboard: null, stats: null, myWines: [] });
      expect(view.can).toMatchObject({ score: false, bring: false, respond: false, seat: false, leave: true });
      // Not who else waits, nor how many.
      expect(view.counts).not.toHaveProperty('waiting');
      expect(JSON.stringify(view)).not.toMatch(/Gus|Pia|Ivo|Anna/);
      expect(holding(WINE_IDS, view)).toEqual([]);
      // Neither the glasses nor a letter beside a wine: at most the names an invited member reads.
      const invited = viewFor(tasting({ ...settings, status }), T_IVO);
      expect(view.flight).toEqual(invited.flight);
      expect(JSON.stringify(view)).not.toMatch(/"letter"/);
    }
  });

  test.each(MODES.filter(([, { mode }]) => mode === 'blind' || mode === 'double_blind'))('%s: the whole answer names no wine', (_, settings) => {
    for (const status of ['planned', 'running']) {
      expect(holding([...NAMES, ...PRODUCERS, ...PICKS], viewFor(tasting({ ...settings, status }), T_WANDA))).toEqual([]);
    }
  });

  test('a guest who waits reads their place the same way', () => {
    expect(viewFor(tasting(), T_GUEST).me).toMatchObject({ guest: true, name: 'Gus', state: 'waiting', place: 1 });
  });
});

test('a helper without a seat holds no key and gets no card, whatever the row says', () => {
  for (const state of ['waiting', 'invited']) {
    for (const keyHolder of ['helper', 'split']) {
      const t = tasting({ mode: 'double_blind', keyHolder });
      Object.assign(t.tasters[2], { role: 'helper', state });
      const view = viewFor(t, T_WANDA);
      expect([view.me.holdsKey, view.card, view.glasses]).toEqual([false, null, null]);
      expect(holding([...NAMES, ...PRODUCERS], view)).toEqual([]);
    }
  }
});

describe('an invited member', () => {
  const offered = (over) => viewFor(tasting(over), T_IVO).me.offer;
  test('is told what a yes gets them: a seat, a place in the line, or neither', () => {
    expect(offered()).toBe('waiting');
    expect(offered({ seats: null })).toBe('seat');
    // A seat is free, and it is for the ones who wait.
    expect(offered({ seats: 4 })).toBe('waiting');
    expect(offered({ status: 'revealed' })).toBe('none');
    // And how many seats there are, and are taken.
    const view = viewFor(tasting(), T_IVO);
    expect([view.seats, view.counts.tasters, view.counts.waiting]).toEqual([3, 3, undefined]);
  });
});

describe('somebody with a seat', () => {
  test('is told how many seats there are and who sits in them, and not that anybody waits', () => {
    const view = viewFor(tasting(), T_ANNA);
    expect(view).toMatchObject({ seats: 3, counts: { tasters: 3 }, me: { state: 'joined', place: null, offer: null } });
    expect(view.tasters.map((t) => t.name).sort()).toEqual(['Anna', 'Hanna Host', 'Pia']);
    expect(view.counts).not.toHaveProperty('waiting');
    // Nor that Pia has her seat from the line.
    expect(JSON.stringify(view)).not.toMatch(/Wanda|Gus|Ivo|waited|waitingSince/);
    expect(view.can.seat).toBe(false);
  });

  test('without a limit reads that there is none', () => {
    expect(viewFor(tasting({ seats: undefined }), T_ANNA).seats).toBeNull();
  });
});

describe('the host', () => {
  test('gets the line in order, and who has their seat from it', () => {
    const view = viewFor(tasting(), T_HOST);
    expect(view.counts).toMatchObject({ tasters: 3, waiting: 2 });
    expect(view.tasters.filter((t) => t.place).sort((a, b) => a.place - b.place).map((t) => [t.place, t.name, t.guest])).toEqual([[1, 'Gus', true], [2, 'Wanda', false]]);
    expect(view.tasters.filter((t) => t.waited).map((t) => t.name)).toEqual(['Pia']);
    expect(view.can.seat).toBe(true);
  });

  test('once the results are out gives no seat any more, and reads of nobody that they waited', () => {
    for (const status of ['revealed', 'closed']) {
      const t = tasting({ status });
      t.tasters = t.tasters.filter((row) => row.state !== 'waiting');
      const view = viewFor(t, T_HOST);
      expect(view.can.seat).toBe(false);
      expect(JSON.stringify(view)).not.toContain('waited');
    }
  });
});
