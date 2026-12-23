/**
 * The figures of a shared evening, and what a change to them writes
 * (services/tastingCost). That the write itself holds against others, and that
 * the rule for who shares it is the same in the database, is
 * services/tastingCost.mongo.test.js; who is sent what, tastingCostView.test.js.
 */
const { inSplit, headsOf, shareOf, planCost } = require('./tastingCost');

const [HOST, ANNA, BEN, CARL, WANDA] = [1, 2, 3, 4, 5].map((n) => `ddddddddddddddddddddddd${n}`);
const OUT = new Date('2027-01-15T22:00:00Z');
const BEFORE = new Date('2027-01-15T19:00:00Z');
const AFTER = new Date('2027-01-16T09:00:00Z');
const row = (_id, over = {}) => ({ _id, user: _id, role: 'taster', state: 'joined', joinedAt: BEFORE, ...over });

/** An evening of three with the results out, and a member who has not answered. */
const tasting = (over = {}) => ({
  _id: 'eeeeeeeeeeeeeeeeeeeeeeee', status: 'revealed', revealedAt: OUT, currency: 'SEK', guessFields: [], showPrices: false,
  cost: { total: 2400, gone: 0 },
  tasters: [row(HOST, { role: 'host' }), row(ANNA), row(BEN), row(CARL, { state: 'invited', joinedAt: null })],
  ...over,
});
const code = (result) => result.error && (result.error.code || result.error.message);

describe('the share of each', () => {
  test.each([
    [2400, 8, 300], [2400, 7, 343], [95, 7, 13.58], [700, 7, 100], [8642, 4, 2161], [0.5, 2, 0.25], [100.5, 1, 100.5], [1, 3, 0.34],
    [100, 0, null], [null, 5, null], [0, 5, null],
  ])('%s between %s is %s', (total, heads, each) => {
    expect(shareOf(total, heads)).toBe(each);
  });

  test('whoever bought the wine is never short, and nobody pays more than one per cent too much', () => {
    for (let total = 1; total <= 5000; total += 13.37) {
      for (let heads = 1; heads <= 60; heads += 7) {
        const each = shareOf(total, heads);
        expect(each * heads).toBeGreaterThanOrEqual(Math.round(total * 100) / 100 - 1e-6);
        // Below one unit a cent is the smallest step there is.
        if (total / heads >= 1) expect(each).toBeLessThanOrEqual((total / heads) * 1.01 + 0.005);
      }
    }
  });
});

describe('who shares it', () => {
  test('everybody with a seat, and nobody who is invited, declined or waits for one', () => {
    const t = tasting({ status: 'running', revealedAt: null });
    expect(inSplit(t, row(ANNA))).toBe(true);
    for (const state of ['invited', 'declined', 'waiting']) expect(inSplit(t, row(ANNA, { state, costParts: 1 }))).toBe(false);
  });

  test('somebody who came after the results is out until the host ticks them, and what the host ticked counts for anyone', () => {
    expect(inSplit(tasting(), row(ANNA, { joinedAt: AFTER }))).toBe(false);
    expect(inSplit(tasting(), row(ANNA, { joinedAt: AFTER, costParts: 1 }))).toBe(true);
    expect(inSplit(tasting(), row(ANNA, { costParts: 0 }))).toBe(false);
    // No results, no "after" them; and a row that does not say since when is one that was there.
    expect(inSplit(tasting({ status: 'running', revealedAt: null }), row(ANNA, { joinedAt: AFTER }))).toBe(true);
    expect(inSplit(tasting(), row(ANNA, { joinedAt: undefined }))).toBe(true);
    // Closed before it started: it closed when nothing was revealed yet.
    expect(inSplit(tasting({ status: 'closed', revealedAt: null, closedAt: OUT }), row(ANNA, { joinedAt: AFTER }))).toBe(false);
  });

  test('the shares left behind count among the people', () => {
    expect(headsOf(tasting())).toBe(3);
    expect(headsOf(tasting({ cost: { total: 2400, gone: 2 } }))).toBe(5);
    expect(headsOf(tasting({ cost: undefined }))).toBe(3);
  });
});

describe('a change', () => {
  test('what was so already changes nothing, however it is said', () => {
    const paid = tasting({ tasters: [row(HOST, { role: 'host' }), row(ANNA, { costPaid: true }), row(BEN, { costParts: 0 })] });
    for (const same of [
      { total: 2400 }, { total: 2400.004 }, { currency: 'sek' }, { people: [{ id: ANNA, inSplit: true, paid: true }, { id: BEN, inSplit: false }] },
      { gone: 0 }, { people: [] },
    ]) expect(planCost(paid, same)).toMatchObject({ changed: [], $set: {}, detail: {} });
  });

  test('each value it changes is asked for as it was read, and no filter for the array is one the update does not use', () => {
    const plan = planCost(tasting(), { total: 2940.5, people: [{ id: ANNA, paid: true }, { id: BEN, inSplit: false }, { id: HOST, inSplit: true }] });
    expect(plan.$set).toEqual({ 'cost.total': 2940.5, 'tasters.$[p0].costPaid': true, 'tasters.$[p1].costParts': 0 });
    expect(plan.arrayFilters).toEqual([{ 'p0._id': ANNA }, { 'p1._id': BEN }]);
    expect(plan.asRead).toEqual([
      { 'cost.total': 2400 }, { currency: 'SEK' },
      ...[ANNA, BEN].map((_id) => ({ tasters: { $elemMatch: { _id, state: 'joined', costParts: null, costPaid: { $ne: true } } } })),
    ]);
    expect(plan.changed).toEqual(['total', 'split', 'paid']);
    // For the log: which kinds, and how many. No amount and nobody's id.
    expect(plan.detail).toEqual({ total: 'set', split: 1, paid: 1 });
  });

  test('taking somebody out, or clearing the total, leaves the tick that says they had paid', () => {
    const t = tasting({ tasters: [row(HOST, { role: 'host' }), row(ANNA, { costPaid: true })] });
    expect(planCost(t, { people: [{ id: ANNA, inSplit: false }] }).$set).toEqual({ 'tasters.$[p0].costParts': 0 });
    for (const total of [null, 0]) expect(planCost(t, { total }).$set).toEqual({ 'cost.total': null });
  });

  test('somebody with no seat cannot be ticked, nor marked as paid who shares nothing or where there is no total: the screen that asks is behind', () => {
    for (const id of [CARL, WANDA]) expect(code(planCost(tasting(), { people: [{ id, inSplit: true }] }))).toBe('tasting_changed');
    const none = tasting({ cost: { total: null, gone: 0 } });
    expect(code(planCost(none, { people: [{ id: ANNA, paid: true }] }))).toBe('tasting_changed');
    expect(code(planCost(tasting(), { total: null, people: [{ id: ANNA, paid: true }] }))).toBe('tasting_changed');
    expect(code(planCost(tasting(), { people: [{ id: ANNA, inSplit: false, paid: true }] }))).toBe('tasting_changed');
    // Both in one call is fine, as they will be after it; and the total it rests on has to be there still.
    const out = tasting({ tasters: [row(HOST, { role: 'host' }), row(ANNA, { costParts: 0 })] });
    const plan = planCost(out, { people: [{ id: ANNA, inSplit: true, paid: true }] });
    expect(plan.changed).toEqual(['split', 'paid']);
    expect(plan.asRead).toContainEqual({ 'cost.total': { $ne: null } });
    expect(planCost(none, { total: 100, people: [{ id: ANNA, paid: true }] }).changed).toEqual(['total', 'paid']);
  });

  test('an amount is in some currency: one is needed, and the first one is that of the prices said before it', () => {
    const bare = tasting({ currency: null, cost: { total: null, gone: 0 } });
    expect(code(planCost(bare, { total: 100 }))).toMatch(/which currency/);
    expect(planCost(bare, { total: null }).changed).toEqual([]);
    const plan = planCost(bare, { total: 100, currency: 'eur' });
    expect(plan.$set).toEqual({ currency: 'EUR', 'wines.$[priced].answer.currency': 'EUR', 'cost.total': 100 });
    expect(plan.arrayFilters).toEqual([{ 'priced.answer.price': { $ne: null }, 'priced.answer.currency': null }]);
    expect(plan.asRead).toContainEqual({ status: 'revealed', currency: null });
    // Another one later is not: a price keeps the one it is on record in.
    expect(planCost(tasting(), { currency: 'EUR' })).toMatchObject({ changed: ['currency'], $set: { currency: 'EUR' }, arrayFilters: [] });
  });

  test('the currency a price was guessed in, or the closed results show, stays', () => {
    const guessed = { guessFields: [{ field: 'price', points: 10 }] };
    for (const status of ['running', 'revealed', 'closed']) expect(code(planCost(tasting({ status, ...guessed }), { currency: 'EUR' }))).toBe('tasting_not_planned');
    expect(planCost(tasting({ status: 'planned', ...guessed }), { currency: 'EUR' }).changed).toEqual(['currency']);
    expect(code(planCost(tasting({ status: 'closed', showPrices: true }), { currency: 'EUR' }))).toBe('tasting_closed');
    expect(planCost(tasting({ status: 'closed' }), { currency: 'EUR' }).changed).toEqual(['currency']);
    // An amount in the one there is goes in at any time.
    expect(planCost(tasting({ status: 'closed', ...guessed }), { total: 100, currency: 'SEK' }).changed).toEqual(['total']);
  });

  test('the shares left behind can only be taken out, all of them, and not more of them than the person was shown', () => {
    const left = (gone) => tasting({ cost: { total: 2400, gone } });
    expect(planCost(left(3), { gone: 0 }, { shown: { gone: 3 } })).toMatchObject({ changed: ['gone'], $set: { 'cost.gone': 0 }, asRead: [{ 'cost.gone': 3 }], detail: { gone: 'cleared' } });
    expect(code(planCost(left(4), { gone: 0 }, { shown: { gone: 3 } }))).toBe('tasting_changed');
    // Taken out on another screen meanwhile.
    expect(planCost(left(0), { gone: 0 }, { shown: { gone: 3 } }).changed).toEqual([]);
    for (const gone of [1, null, '0', false]) expect(code(planCost(left(3), { gone }))).toMatch(/gone can only be 0/);
  });

  test('what is no amount, no tick or no person is refused', () => {
    for (const input of [undefined, null, {}, { note: 'x' }, 'x']) expect(code(planCost(tasting(), input))).toBe('Nothing to change');
    for (const total of ['100', true, -1, NaN, Infinity, 10000000]) expect(code(planCost(tasting(), { total }))).toMatch(/^total must be/);
    for (const currency of [null, 'EU', 'EURO', 12]) expect(code(planCost(tasting(), { currency }))).toMatch(/three-letter/);
    for (const people of [ANNA, [null], [{ id: ANNA }], [{ id: 'anna', paid: true }], [{ id: ANNA, paid: 'yes' }], [{ id: ANNA, inSplit: 1 }], [{ id: { $ne: null }, paid: true }]]) {
      expect(code(planCost(tasting(), { people }))).toMatch(/^people must be/);
    }
    expect(code(planCost(tasting(), { people: [{ id: ANNA, paid: true }, { id: ANNA.toUpperCase(), paid: false }] }))).toMatch(/each person once/);
  });
});
