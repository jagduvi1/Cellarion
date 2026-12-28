/**
 * services/addOnUsage — what one add-on may do for one member in a day.
 *
 * WHY THIS TEST EXISTS:
 * A brake that lets a call through when its counter fails is no brake, and one
 * that loses the first of two calls arriving together counts wrong for the
 * whole day. A real database shows neither on demand, so the model is a
 * stand-in here; the limits as an add-on meets them are in
 * routes/addOnCalls.mongo.test.js.
 */
jest.mock('../models/AddOnUsageDay', () => ({ RETENTION_DAYS: 90, findOneAndUpdate: jest.fn() }));
jest.mock('./apiNewWines', () => ({ newWineAllowance: jest.fn() }));

const AddOnUsageDay = require('../models/AddOnUsageDay');
const { newWineAllowance } = require('./apiNewWines');
const { ADDON_LIMITS } = require('../config/addOnRights');
const { takeOne, takeChecks, countNewWine, addOnNewWineAllowance } = require('./addOnUsage');

const REQ = { user: { id: 'u1' }, apiToken: { id: 't1', scopes: [], addOn: { clientId: 'addon_1', name: 'Planner' } } };
const answers = (...rows) => rows.forEach((row) => AddOnUsageDay.findOneAndUpdate
  .mockReturnValueOnce({ lean: async () => { if (row instanceof Error) throw row; return row; } }));
const taken = () => Object.assign(new Error('E11000'), { code: 11000 });

beforeEach(() => jest.resetAllMocks());

test('a call is counted for the member and the add-on, on the UTC day, in a row that goes after 90 days', async () => {
  answers({ checks: 1, adds: 0, newWines: 3 });
  jest.useFakeTimers({ now: new Date('2026-12-24T22:00:00Z') });
  try {
    expect(await takeOne(REQ, 'checks')).toEqual({ refusal: null, newWines: 3 });
  } finally {
    jest.useRealTimers();
  }
  expect(AddOnUsageDay.findOneAndUpdate.mock.calls).toEqual([[
    { user: 'u1', clientId: 'addon_1', day: '2026-12-24' },
    { $inc: { checks: 1 }, $setOnInsert: { expiresAt: new Date('2027-03-24T22:00:00Z') } },
    { upsert: true, returnDocument: 'after' },
  ]]);
});

test.each([['checks', ADDON_LIMITS.checksPerDay], ['adds', ADDON_LIMITS.addsPerDay], ['drinks', ADDON_LIMITS.drinksPerDay], ['changes', ADDON_LIMITS.changesPerDay]])('the last one of today\'s %s passes and the next does not, until the next UTC day', async (counter, limit) => {
  answers({ [counter]: limit, newWines: 0 }, { [counter]: limit + 1, newWines: 0 });
  expect((await takeOne(REQ, counter)).refusal).toBeNull();
  jest.useFakeTimers({ now: new Date('2026-12-24T22:00:00Z') });
  try {
    expect((await takeOne(REQ, counter)).refusal).toEqual({
      status: 429, body: { error: expect.stringContaining(String(limit)), code: 'addon_daily_limit', limit }, retryAfterS: 2 * 3600,
    });
  } finally {
    jest.useRealTimers();
  }
});

test('a list takes a check for each of its wines; one that does not fit takes none, and is told how many would', async () => {
  const { checksPerDay } = ADDON_LIMITS;
  const counted = () => AddOnUsageDay.findOneAndUpdate.mock.calls.map(([, { $inc }]) => $inc.checks);
  answers({ checks: checksPerDay });
  expect(await takeChecks(REQ, 40)).toEqual({ refusal: null });
  answers({ checks: checksPerDay + 10 }, { checks: checksPerDay - 30 });
  expect((await takeChecks(REQ, 40)).refusal).toEqual({
    status: 429, body: { error: expect.any(String), code: 'addon_daily_limit', limit: checksPerDay, left: 30 }, retryAfterS: expect.any(Number),
  });
  expect(counted()).toEqual([40, 40, -40]);
  answers({ checks: checksPerDay + 45 }, { checks: checksPerDay + 5 });
  expect((await takeChecks(REQ, 40)).refusal.body.left).toBe(0);
});

test('of two first calls of a day, the one that lost the row counts in the other\'s', async () => {
  answers(taken(), { adds: 2, newWines: 0 });
  expect((await takeOne(REQ, 'adds')).refusal).toBeNull();
  expect(AddOnUsageDay.findOneAndUpdate).toHaveBeenCalledTimes(2);
});

test('a count that cannot be written lets nothing through', async () => {
  answers(new Error('mongo is away'));
  await expect(takeOne(REQ, 'checks')).rejects.toThrow('mongo is away');
  answers(taken(), taken());
  await expect(takeOne(REQ, 'checks')).rejects.toThrow('E11000');
});

test('a new wine has a counter of its own', async () => {
  answers({ newWines: 1 });
  await countNewWine(REQ);
  expect(AddOnUsageDay.findOneAndUpdate.mock.calls[0][1].$inc).toEqual({ newWines: 1 });
});

describe('today\'s allowance of new wines', () => {
  const { newWinesPerDay } = ADDON_LIMITS;
  const own = { limit: 1000, used: 0, left: 1000, resetsInS: 60 };

  test.each([
    ['what is left of the add-on\'s', own, 5, { ...own, limit: newWinesPerDay, left: newWinesPerDay - 5 }],
    ['nothing once the add-on has used its own up', own, newWinesPerDay, { ...own, limit: newWinesPerDay, left: 0 }],
    ['never less than nothing', own, newWinesPerDay + 3, { ...own, limit: newWinesPerDay, left: 0 }],
    ['the member\'s own when that is less', { ...own, used: 998, left: 2 }, 5, { ...own, used: 998, left: 2 }],
    // The answer then says that this server creates no wines, not to come back tomorrow.
    ['none on a server that creates no wines', { ...own, limit: 0, left: 0 }, newWinesPerDay, { ...own, limit: 0, left: 0 }],
  ])('%s', async (_label, members, newWines, expected) => {
    newWineAllowance.mockResolvedValue(members);
    expect(await addOnNewWineAllowance(REQ, newWines)).toEqual(expected);
    expect(newWineAllowance).toHaveBeenCalledWith('u1');
  });
});
