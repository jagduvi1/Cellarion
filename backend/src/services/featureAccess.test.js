/**
 * For whom a flagged feature is open (services/featureAccess).
 *
 * WHY THIS TEST EXISTS:
 * In the state `superadmin` one account has a feature on the live site and
 * nobody else may. The question is asked on ordinary requests too (every one an
 * assistant sends), so it must cost members nothing, and whatever cannot be
 * settled has to come out as a no. The way through the real app is
 * routes/featureWall.mongo.test.js; here are the costs and the failures.
 */
jest.mock('../models/User', () => ({ findOne: jest.fn(), exists: jest.fn() }));
jest.mock('./audit', () => ({ logger: { warn: jest.fn() } }));

const User = require('../models/User');
const { logger } = require('./audit');
const featureFlags = require('../config/featureFlags');
const { isOpenFor, openFeaturesFor, REMEMBER_MS } = require('./featureAccess');

const [HIM, MEMBER, HEIR] = ['a', 'b', 'c'].map((c) => c.repeat(24));
const ADDRESS = 'root@cellarion.test';
const savedAddress = process.env.SUPER_ADMIN_EMAIL;
let accounts; // address → id, as the database has them
let now = Date.now();
const later = (ms) => { now += ms; };
const queries = () => User.findOne.mock.calls.length + User.exists.mock.calls.length;

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  later(REMEMBER_MS); // nothing is remembered from the test before
  accounts = { [ADDRESS]: HIM };
  User.findOne.mockImplementation(({ email }) => ({ select: () => ({ lean: async () => (accounts[email] ? { _id: accounts[email] } : null) }) }));
  User.exists.mockImplementation(async ({ _id, email }) => (accounts[email] === _id ? { _id } : null));
  process.env.SUPER_ADMIN_EMAIL = ADDRESS;
  featureFlags.set({ addOns: { state: 'superadmin' }, tastings: { state: 'off' } });
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  featureFlags.set({});
  if (savedAddress === undefined) delete process.env.SUPER_ADMIN_EMAIL;
  else process.env.SUPER_ADMIN_EMAIL = savedAddress;
});

test('open to the one account and to nobody else, a caller who is not known among them', async () => {
  expect(await isOpenFor('addOns', HIM)).toBe(true);
  expect(await isOpenFor('addOns', async () => HIM)).toBe(true);
  for (const whose of [MEMBER, null, undefined, '', () => null, async () => MEMBER]) expect(await isOpenFor('addOns', whose)).toBe(false);
  expect(await isOpenFor('noSuchFeature', HIM)).toBe(false);
});

test.each([['off', false], ['beta', true], ['everyone', true]])('in the state %s it is the same for all, and nobody is looked up', async (state, open) => {
  featureFlags.set({ addOns: { state } });
  const whose = jest.fn();
  expect([await isOpenFor('addOns', whose), await isOpenFor('addOns', HIM)]).toEqual([open, open]);
  expect((await openFeaturesFor(whose))('addOns')).toBe(open);
  expect([whose.mock.calls.length, queries()]).toEqual([0, 0]);
});

test('members cost one query a minute, all of them together', async () => {
  for (let n = 0; n < 50; n += 1) expect(await isOpenFor('addOns', `${n}`.padStart(24, '0'))).toBe(false);
  expect(queries()).toBe(1);
  later(REMEMBER_MS - 1);
  await isOpenFor('addOns', MEMBER);
  expect(queries()).toBe(1);
  later(1);
  await isOpenFor('addOns', MEMBER);
  expect(queries()).toBe(2);
});

test('an account that lost the address is out at once; the one that got it is in within a minute', async () => {
  expect(await isOpenFor('addOns', HIM)).toBe(true);
  accounts = { 'moved@cellarion.test': HIM, [ADDRESS]: HEIR };
  expect([await isOpenFor('addOns', HIM), await isOpenFor('addOns', HEIR)]).toEqual([false, false]);
  later(REMEMBER_MS);
  expect([await isOpenFor('addOns', HIM), await isOpenFor('addOns', HEIR)]).toEqual([false, true]);
});

test('without an address nobody has it, and nobody is looked up; another address counts at once', async () => {
  for (const none of [undefined, '', '   ']) {
    if (none === undefined) delete process.env.SUPER_ADMIN_EMAIL;
    else process.env.SUPER_ADMIN_EMAIL = none;
    expect(await isOpenFor('addOns', HIM)).toBe(false);
  }
  expect(queries()).toBe(0);
  process.env.SUPER_ADMIN_EMAIL = ADDRESS;
  expect(await isOpenFor('addOns', HIM)).toBe(true);
  accounts['heir@cellarion.test'] = HEIR;
  process.env.SUPER_ADMIN_EMAIL = ' Heir@Cellarion.test ';
  expect([await isOpenFor('addOns', HIM), await isOpenFor('addOns', HEIR)]).toEqual([false, true]);
});

test('whatever fails closes it, and is logged', async () => {
  User.exists.mockRejectedValueOnce(new Error('no database'));
  expect(await isOpenFor('addOns', HIM)).toBe(false);
  expect(await isOpenFor('addOns', async () => { throw new Error('no key'); })).toBe(false);
  later(REMEMBER_MS);
  User.findOne.mockImplementationOnce(() => { throw new Error('no database'); });
  expect((await openFeaturesFor(HIM))('addOns')).toBe(false);
  expect(logger.warn).toHaveBeenCalledTimes(3);
  // Nothing of it is remembered.
  expect(await isOpenFor('addOns', HIM)).toBe(true);
});

test('every feature at once: his, those that are open to anybody, and none that is off', async () => {
  featureFlags.set({ addOns: { state: 'superadmin' }, tastings: { state: 'off' }, tableEdit: { state: 'beta' } });
  const KEYS = ['addOns', 'tastings', 'tableEdit', 'noSuchFeature'];
  expect(KEYS.map(await openFeaturesFor(HIM))).toEqual([true, false, true, false]);
  expect(KEYS.map(await openFeaturesFor(MEMBER))).toEqual([false, false, true, false]);
  expect(KEYS.map(await openFeaturesFor(undefined))).toEqual([false, false, true, false]);
});
