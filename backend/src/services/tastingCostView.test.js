/**
 * Who is sent what the evening cost (services/tastingView.buildView, through
 * services/tastingCost.costFor). A total is the sum of the wines' prices and
 * some more: with one wine still hidden it gives that one's price away. So the
 * whole answer is read as text, for every role and every mode, and not only the
 * field a screen happens to use.
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/Cellar', () => ({}));
jest.mock('../models/Tasting', () => ({}));
jest.mock('../models/User', () => ({}));

const { buildView } = require('./tastingView');

const [HOST, ANNA, HUGO, IVO, WANDA] = [1, 2, 3, 4, 5].map((n) => `aaaaaaaaaaaaaaaaaaaaaaa${n}`);
const [T_HOST, T_ANNA, T_HELPER, T_GUEST, T_OUT, T_LATE, T_IVO, T_WANDA] = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `ddddddddddddddddddddddd${n}`);
const REVEALED = new Date('2027-01-15T22:00:00Z');
const BEFORE = new Date('2027-01-15T19:00:00Z');
const AFTER = new Date('2027-01-16T09:00:00Z');
// A total nothing else in the view reads like, and what each of the four who share it pays.
const TOTAL = 8642;
const SHARE = 2161;

const taster = (_id, user, over = {}) => ({ _id, user, guestName: null, guestKeyHash: null, role: 'taster', state: 'joined', scale: null, joinedAt: BEFORE, costParts: null, costPaid: false, ...over });

/** Three wines at their prices; four people who share the cost, one the host took out, one who came late, one invited and one waiting. */
function tasting({ hidden = 0, ...over } = {}) {
  return {
    _id: 'eeeeeeeeeeeeeeeeeeeeeeee', host: HOST, name: 'Friday flight', date: null, place: '', theme: '', mode: 'blind', keyHolder: 'host',
    scale: '100', ownScale: false, revealStep: 'wine', status: hidden ? 'running' : 'revealed', version: 7, currency: 'SEK', guessFields: [], showPrices: false,
    cost: { total: TOTAL, gone: 0 },
    revealedAt: hidden ? null : REVEALED,
    wines: ['A', 'B', 'C'].map((letter, i) => ({
      _id: `bbbbbbbbbbbbbbbbbbbbbbb${i}`, flight: 1, bag: i + 1, letter, wineDefinition: null, bottle: null, addedBy: HOST,
      label: { name: `Wine ${letter}`, producer: 'Producer', vintage: '2016', type: 'red' }, answer: { price: 700 + i, currency: 'SEK' },
      revealedAt: i < 3 - hidden ? REVEALED : null, drunkAnsweredAt: null, result: null,
    })),
    tasters: [
      taster(T_HOST, HOST, { role: 'host' }),
      taster(T_ANNA, ANNA, { costPaid: true }),
      taster(T_HELPER, HUGO, { role: 'helper' }),
      taster(T_GUEST, null, { guestName: 'Gus', guestKeyHash: 'hash' }),
      taster(T_OUT, null, { guestName: 'Olle', costParts: 0, costPaid: true }),
      taster(T_LATE, null, { guestName: 'Lena', joinedAt: hidden ? BEFORE : AFTER, ...(hidden ? { costParts: 0 } : {}) }),
      taster(T_IVO, IVO, { state: 'invited', joinedAt: null }),
      ...(hidden ? [taster(T_WANDA, WANDA, { state: 'waiting', joinedAt: null, waitingSince: BEFORE })] : []),
    ],
    entries: [],
    ...over,
  };
}
const ctx = () => ({ names: new Map([[HOST, 'Hanna Host'], [ANNA, 'Anna'], [HUGO, 'Hugo'], [IVO, 'Ivo'], [WANDA, 'Wanda']]), wines: new Map(), askDrunk: new Set() });
const viewFor = (t, id) => buildView(t, t.tasters.find((row) => row._id === id), ctx());

const MODES = [
  ['blind', { mode: 'blind', keyHolder: 'host' }],
  ['semi-blind', { mode: 'semi_blind', keyHolder: 'host' }],
  ['double-blind, the key with a helper', { mode: 'double_blind', keyHolder: 'helper' }],
  ['double-blind, the key split', { mode: 'double_blind', keyHolder: 'split' }],
  ['blind, each taster brings a bottle', { mode: 'blind', keyHolder: 'bringers', bring: true }],
  ['open', { mode: 'open', keyHolder: 'host' }],
];
const NOT_THE_HOST = [['a taster', T_ANNA], ['the helper', T_HELPER], ['a guest', T_GUEST], ['somebody invited', T_IVO], ['somebody waiting', T_WANDA]];
const figures = (view) => [String(TOTAL), String(SHARE), 'costPaid', 'costParts'].filter((secret) => JSON.stringify(view).includes(secret));

describe('while a wine is hidden nobody but the host is sent a figure, or that there is one', () => {
  test.each(MODES)('%s', (_, settings) => {
    for (const showPrices of [false, true]) {
      for (const hidden of [3, 1]) {
        const t = tasting({ ...settings, showPrices, hidden });
        for (const [who, id] of NOT_THE_HOST) expect([who, viewFor(t, id).cost, figures(viewFor(t, id))]).toEqual([who, null, []]);
        // The host reads it at every stage.
        expect(viewFor(t, T_HOST).cost).toMatchObject({ total: TOTAL, share: SHARE });
      }
    }
  });

  test('not even where a tasting called revealed has a wine that is not', () => {
    const t = tasting();
    t.wines[2].revealedAt = null;
    for (const id of [T_ANNA, T_HELPER, T_GUEST]) expect([viewFor(t, id).cost, figures(viewFor(t, id))]).toEqual([null, []]);
  });

  test('nor before the start', () => {
    const planned = tasting({ hidden: 3, status: 'planned' });
    for (const [, id] of NOT_THE_HOST) expect([viewFor(planned, id).cost, figures(viewFor(planned, id))]).toEqual([null, []]);
  });
});

describe('the currency a tasting got with its cost', () => {
  /**
   * The same evening before anybody had said a currency, and once the host has noted the cost in one, as services/tastingCost.planCost
   * writes it: on the prices of the host's own wines too, and not on what somebody else said of theirs.
   */
  const beforeAndAfter = (settings) => {
    const bare = () => {
      const t = tasting({ ...settings, currency: null, cost: { total: null, gone: 0 } });
      // Anna's own bottle, where each taster brings one: she said a price without there being a currency for it.
      if (settings.bring) Object.assign(t.wines[2], { broughtBy: T_ANNA, addedBy: ANNA });
      for (const wine of t.wines) wine.answer = { ...wine.answer, currency: null };
      return t;
    };
    const noted = { ...bare(), currency: 'SEK', cost: { total: TOTAL, gone: 0 } };
    for (const wine of noted.wines) if (!wine.broughtBy) wine.answer.currency = 'SEK';
    return [bare(), noted];
  };

  test.each(MODES)('says nothing to anybody else while a wine is hidden: %s', (_, settings) => {
    for (const hidden of [3, 1]) {
      for (const status of hidden === 3 ? ['planned', 'running'] : ['running']) {
        const [bare, noted] = beforeAndAfter({ ...settings, hidden, status });
        for (const [who, id] of NOT_THE_HOST) expect([who, viewFor(noted, id)]).toEqual([who, viewFor(bare, id)]);
        expect(viewFor(noted, T_HOST).currency).toBe('SEK');
      }
    }
  });

  test('nor afterwards to somebody who does not share it, while who does reads their share in it', () => {
    const [bare, noted] = beforeAndAfter({ mode: 'blind', keyHolder: 'host' });
    for (const id of [T_OUT, T_LATE, T_IVO]) expect([id, viewFor(noted, id)]).toEqual([id, viewFor(bare, id)]);
    for (const id of [T_ANNA, T_HELPER, T_GUEST]) expect(viewFor(noted, id)).toMatchObject({ currency: 'SEK', cost: { share: SHARE } });
  });

  test('is told to everybody where a price is guessed or shown in it', () => {
    for (const settings of [{ showPrices: true }, { guessFields: [{ field: 'price', points: 10 }] }]) {
      for (const [, id] of NOT_THE_HOST) expect(viewFor(tasting({ hidden: 3, ...settings }), id).currency).toBe('SEK');
    }
  });
});

describe('once every wine is revealed', () => {
  test('each person who shares it reads their own share, and nobody but the host who else does or has paid', () => {
    const mine = (paid) => ({ total: TOTAL, heads: 4, share: SHARE, mine: { inSplit: true, paid } });
    for (const status of ['revealed', 'closed']) {
      const t = tasting({ status, closedAt: status === 'closed' ? AFTER : null });
      expect(viewFor(t, T_ANNA).cost).toEqual(mine(true));
      expect(viewFor(t, T_HELPER).cost).toEqual(mine(false));
      expect(viewFor(t, T_GUEST).cost).toEqual(mine(false));
    }
  });

  test('somebody taken out, somebody invited and somebody who came after the results get none, and are not told that there is one', () => {
    for (const id of [T_OUT, T_LATE, T_IVO]) expect([viewFor(tasting(), id).cost, figures(viewFor(tasting(), id))]).toEqual([null, []]);
    const ticked = tasting();
    ticked.tasters.find((row) => row._id === T_LATE).costParts = 1;
    expect(viewFor(ticked, T_LATE).cost).toMatchObject({ heads: 5, mine: { inSplit: true, paid: false } });
  });

  test('without a total there is nothing for a taster to read', () => {
    const none = tasting({ cost: { total: null, gone: 2 } });
    expect(viewFor(none, T_ANNA).cost).toBeNull();
    expect(viewFor(none, T_HOST).cost).toMatchObject({ total: null, share: null, gone: 2, heads: 6 });
    // A tasting from before there was such a thing as its cost.
    expect(viewFor(tasting({ cost: undefined }), T_HOST).cost).toMatchObject({ total: null, share: null, gone: 0 });
  });
});

test('the host gets who shares it and who has paid, of everybody with a seat and nobody else', () => {
  for (const hidden of [1, 0]) {
    const { cost, can } = viewFor(tasting({ hidden, cost: { total: TOTAL, gone: 1 } }), T_HOST);
    expect(can.cost).toBe(true);
    expect(cost).toMatchObject({ gone: 1, heads: 5 });
    expect(cost.people).toEqual([
      { id: T_HOST, inSplit: true, paid: false }, { id: T_ANNA, inSplit: true, paid: true }, { id: T_HELPER, inSplit: true, paid: false },
      { id: T_GUEST, inSplit: true, paid: false }, { id: T_OUT, inSplit: false, paid: false }, { id: T_LATE, inSplit: false, paid: false },
    ]);
  }
  for (const id of [T_ANNA, T_HELPER, T_GUEST]) expect(viewFor(tasting(), id).can.cost).toBe(false);
});

test('nothing else in the view rides on it but, for a taster who reads their share, the currency that is in: without its cost the host\'s answer holds no word of one', () => {
  for (const id of [T_HOST, T_ANNA]) {
    const { cost, ...rest } = viewFor(tasting(), id);
    expect(cost).not.toBeNull();
    expect(figures(rest)).toEqual([]);
    const { cost: none, ...same } = viewFor(tasting({ cost: { total: null, gone: 0 } }), id);
    expect([none?.total ?? null, same.currency]).toEqual([null, id === T_HOST ? 'SEK' : null]);
    expect(rest).toEqual({ ...same, currency: 'SEK' });
  }
});
