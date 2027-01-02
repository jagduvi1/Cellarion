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
const { DEJA_BU } = require('../config/builtInAddOn');
const { isOpenFor, isAddOnOpenFor, openFeaturesFor, REMEMBER_MS } = require('./featureAccess');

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
  for (const other of [MEMBER, null, undefined, '']) expect(await isOpenFor('addOns', other)).toBe(false);
  expect(await isOpenFor('noSuchFeature', HIM)).toBe(false);
});

test('while add-ons are the super admin\'s alone only our own app is open, and to them alone; in every other state all add-ons are alike', async () => {
  const whom = [HIM, MEMBER, null];
  const openTo = async (clientId) => Promise.all(whom.map((id) => isAddOnOpenFor(clientId, id)));
  expect(await openTo(DEJA_BU.clientId)).toEqual([true, false, false]);
  for (const other of ['addon_1', undefined]) expect(await openTo(other)).toEqual([false, false, false]);
  for (const [state, open] of [['off', false], ['beta', true], ['everyone', true]]) {
    featureFlags.set({ addOns: { state } });
    for (const clientId of [DEJA_BU.clientId, 'addon_1']) expect([state, clientId, await openTo(clientId)]).toEqual([state, clientId, [open, open, open]]);
  }
});

test.each([['off', false], ['beta', true], ['everyone', true]])('in the state %s it is the same for all, and nobody is looked up', async (state, open) => {
  featureFlags.set({ addOns: { state } });
  expect([await isOpenFor('addOns', MEMBER), await isOpenFor('addOns', HIM)]).toEqual([open, open]);
  expect((await openFeaturesFor(HIM))('addOns')).toBe(open);
  expect(queries()).toBe(0);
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
  later(REMEMBER_MS);
  User.findOne.mockImplementationOnce(() => { throw new Error('no database'); });
  expect((await openFeaturesFor(HIM))('addOns')).toBe(false);
  expect(logger.warn).toHaveBeenCalledTimes(2);
  // Nothing of it is remembered.
  expect(await isOpenFor('addOns', HIM)).toBe(true);
});

test('every feature at once: his, those that are open to anybody, and none that is off', async () => {
  const KEYS = ['addOns', 'tastings', 'noSuchFeature'];
  const open = async (who) => KEYS.map(await openFeaturesFor(who));
  featureFlags.set({ addOns: { state: 'superadmin' }, tastings: { state: 'off' } });
  expect([await open(HIM), await open(MEMBER), await open(undefined)]).toEqual([[true, false, false], [false, false, false], [false, false, false]]);
  featureFlags.set({ addOns: { state: 'superadmin' }, tastings: { state: 'beta' } });
  expect([await open(HIM), await open(MEMBER), await open(undefined)]).toEqual([[true, true, false], [false, true, false], [false, true, false]]);
});
