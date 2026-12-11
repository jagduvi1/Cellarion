/**
 * services/tripwires: which accounts are bait, for the security watch.
 *
 * WHY THIS TEST EXISTS:
 * A tripwire only works while an intruder cannot tell which account it is. So
 * what is stored must not name the account: someone holding a copy of the
 * database, and this source code, must not be able to pick it out. Bait must
 * also never have power, and a tripwire whose account is gone must be seen as
 * lost, not counted as watching.
 */
process.env.JWT_SECRET = 'test-secret';

const mockDb = { users: [], config: new Map(), scans: 0 };

jest.mock('../models/User', () => ({
  find: jest.fn((filter) => {
    const wanted = filter._id?.$in?.map(String);
    const rows = wanted ? mockDb.users.filter((u) => wanted.includes(u._id)) : mockDb.users;
    const chain = {
      select: () => chain,
      lean: () => chain,
      // Awaited: the rows. Iterated: one pass over every account id.
      then: (resolve, reject) => Promise.resolve(rows.map((u) => ({ ...u }))).then(resolve, reject),
      cursor: () => { mockDb.scans += 1; return (async function* all() { for (const u of rows) yield { _id: u._id }; }()); },
    };
    return chain;
  }),
  findOne: jest.fn(({ username }) => ({
    select: () => ({ lean: async () => mockDb.users.find((u) => u.username === username) || null }),
  })),
}));
jest.mock('../models/SiteConfig', () => ({
  findOne: jest.fn(({ key }) => ({ lean: async () => (mockDb.config.has(key) ? { key, value: mockDb.config.get(key) } : null) })),
}));
jest.mock('../utils/siteConfig', () => ({ updateSiteConfig: jest.fn(async (key, value) => { mockDb.config.set(key, JSON.parse(JSON.stringify(value))); }) }));

const { updateSiteConfig } = require('../utils/siteConfig');
const tripwires = require('./tripwires');

const { CONFIG_KEY, MAX_TRIPWIRES } = tripwires;
const ADMIN = { _id: 'a00000000000000000000001', username: 'anna', roles: ['user', 'admin'] };
const BAIT = { _id: 'a00000000000000000000002', username: 'ops-backup-7f3', roles: ['user'] };
const OTHER = { _id: 'a00000000000000000000003', username: 'mia', roles: ['user'] };
const NOW = new Date('2026-03-01T10:00:00Z');

beforeEach(() => {
  jest.clearAllMocks();
  process.env.JWT_SECRET = 'test-secret';
  mockDb.users = [ADMIN, BAIT, OTHER];
  mockDb.config = new Map();
  mockDb.scans = 0;
  tripwires._internal.forget();
});

test('an added account is listed by name, and what is stored names no account', async () => {
  const result = await tripwires.addTripwire('  Ops-Backup-7F3 ', ADMIN._id, NOW);

  expect(result).toEqual({ ok: true, accounts: [{ id: BAIT._id, username: BAIT.username, setAt: NOW }], lost: 0 });
  expect(updateSiteConfig).toHaveBeenCalledWith(CONFIG_KEY, expect.anything(), ADMIN._id);
  const stored = JSON.stringify(mockDb.config.get(CONFIG_KEY));
  expect(stored).not.toContain(BAIT._id);
  expect(stored).not.toContain(BAIT.username);
  expect(mockDb.config.get(CONFIG_KEY).accounts).toEqual([{ mark: expect.stringMatching(/^[0-9a-f]{64}$/), setAt: NOW.toISOString() }]);
});

test('the fingerprint depends on the server secret, so it cannot be worked out from the database', async () => {
  const first = tripwires._internal.markOf(BAIT._id);
  process.env.JWT_SECRET = 'another-secret';
  expect(tripwires._internal.markOf(BAIT._id)).not.toBe(first);
  expect(tripwires._internal.markOf(OTHER._id)).not.toBe(tripwires._internal.markOf(BAIT._id));
});

test.each([
  ['an account that holds a role', 'anna', 'b00000000000000000000009', 'invalid', /holds a role/],
  ["the admin's own account", 'mia', OTHER._id, 'invalid', /own account/],
  ['a username no account has', 'nobody-here', ADMIN._id, 'not_found', /No account/],
  ['an empty username', '   ', ADMIN._id, 'invalid', /required/],
  ['something that is not text', { $ne: null }, ADMIN._id, 'invalid', /required/],
])('%s is refused and nothing is stored', async (_, username, adminId, code, message) => {
  const result = await tripwires.addTripwire(username, adminId, NOW);

  expect(result).toEqual({ ok: false, code, message: expect.stringMatching(message) });
  expect(updateSiteConfig).not.toHaveBeenCalled();
});

test('the demo account and an account about to be deleted are refused', async () => {
  mockDb.users.push(
    { _id: 'a00000000000000000000004', username: 'demo', roles: ['user'], isDemo: true },
    { _id: 'a00000000000000000000005', username: 'leaving', roles: ['user'], deletionScheduledFor: new Date() },
  );

  expect((await tripwires.addTripwire('demo', ADMIN._id, NOW)).code).toBe('invalid');
  expect((await tripwires.addTripwire('leaving', ADMIN._id, NOW)).code).toBe('invalid');
  expect(updateSiteConfig).not.toHaveBeenCalled();
});

test('the same account twice, and more accounts than the limit, are refused', async () => {
  await tripwires.addTripwire(BAIT.username, ADMIN._id, NOW);
  expect(await tripwires.addTripwire(BAIT.username, ADMIN._id, NOW)).toMatchObject({ ok: false, code: 'conflict' });

  for (let i = 1; i < MAX_TRIPWIRES; i += 1) {
    mockDb.users.push({ _id: `c0000000000000000000000${i}`, username: `bait-${i}`, roles: ['user'] });
    expect((await tripwires.addTripwire(`bait-${i}`, ADMIN._id, NOW)).ok).toBe(true);
  }
  expect(await tripwires.addTripwire(OTHER.username, ADMIN._id, NOW)).toMatchObject({ ok: false, code: 'conflict', message: `At most ${MAX_TRIPWIRES} tripwire accounts` });
  expect((await tripwires.loadTripwires()).accounts).toHaveLength(MAX_TRIPWIRES);
});

test('a removed account is no longer a tripwire, and one that never was is not found', async () => {
  await tripwires.addTripwire(BAIT.username, ADMIN._id, NOW);

  expect(await tripwires.removeTripwire(OTHER._id, ADMIN._id)).toMatchObject({ ok: false, code: 'not_found' });
  expect(await tripwires.removeTripwire(BAIT._id, ADMIN._id)).toEqual({ ok: true, accounts: [], lost: 0 });
  expect(await tripwires.isTripwireAccount(BAIT._id)).toBe(false);
  expect(await tripwires.hasTripwires()).toBe(false);
});

test('whether an account is a tripwire is answered without naming the others', async () => {
  expect(await tripwires.isTripwireAccount(BAIT._id)).toBe(false);
  await tripwires.addTripwire(BAIT.username, ADMIN._id, NOW);

  expect(await tripwires.isTripwireAccount(BAIT._id)).toBe(true);
  expect(await tripwires.isTripwireAccount(OTHER._id)).toBe(false);
  expect(await tripwires.isTripwireAccount(null)).toBe(false);
  expect(await tripwires.hasTripwires()).toBe(true);
});

test('the accounts are found in one pass and kept until the marks change', async () => {
  await tripwires.addTripwire(BAIT.username, ADMIN._id, NOW);
  const scansAfterAdd = mockDb.scans;

  await tripwires.loadTripwires();
  await tripwires.loadTripwires();
  expect(mockDb.scans).toBe(scansAfterAdd);

  await tripwires.addTripwire(OTHER.username, ADMIN._id, NOW);
  expect(mockDb.scans).toBe(scansAfterAdd + 1);
  expect((await tripwires.loadTripwires()).accounts.map((a) => a.username).sort()).toEqual(['mia', 'ops-backup-7f3']);
});

test('a renamed tripwire account is listed by its new name', async () => {
  await tripwires.addTripwire(BAIT.username, ADMIN._id, NOW);
  mockDb.users = [ADMIN, { ...BAIT, username: 'renamed' }, OTHER];

  expect((await tripwires.loadTripwires()).accounts).toEqual([{ id: BAIT._id, username: 'renamed', setAt: NOW }]);
});

test('a tripwire whose account is gone counts as lost, and is forgotten when asked', async () => {
  await tripwires.addTripwire(BAIT.username, ADMIN._id, NOW);
  await tripwires.addTripwire(OTHER.username, ADMIN._id, NOW);
  mockDb.users = [ADMIN, OTHER];

  expect(await tripwires.loadTripwires()).toEqual({ accounts: [{ id: OTHER._id, username: 'mia', setAt: NOW }], lost: 1 });

  await tripwires.dropLostTripwires();
  expect(mockDb.config.get(CONFIG_KEY).accounts).toHaveLength(1);
  expect(await tripwires.loadTripwires()).toEqual({ accounts: [{ id: OTHER._id, username: 'mia', setAt: NOW }], lost: 0 });
  expect(updateSiteConfig).toHaveBeenLastCalledWith(CONFIG_KEY, expect.anything(), null);
});

test('nothing is written when no tripwire is lost', async () => {
  await tripwires.addTripwire(BAIT.username, ADMIN._id, NOW);
  updateSiteConfig.mockClear();

  await tripwires.dropLostTripwires();
  expect(updateSiteConfig).not.toHaveBeenCalled();
});

test('after the server secret changed every tripwire is lost, not silently watching nothing', async () => {
  await tripwires.addTripwire(BAIT.username, ADMIN._id, NOW);
  process.env.JWT_SECRET = 'rotated-secret';
  tripwires._internal.forget();

  expect(await tripwires.loadTripwires()).toEqual({ accounts: [], lost: 1 });
  expect(await tripwires.isTripwireAccount(BAIT._id)).toBe(false);
});

test('a stored value that is not a list of marks is read as no tripwires', async () => {
  mockDb.config.set(CONFIG_KEY, { accounts: 'oops' });
  expect(await tripwires.loadTripwires()).toEqual({ accounts: [], lost: 0 });

  mockDb.config.set(CONFIG_KEY, { accounts: [null, { setAt: NOW }, 7] });
  expect(await tripwires.hasTripwires()).toBe(false);
});
