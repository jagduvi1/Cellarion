/**
 * Registry lockdown L4 — the daily readers report: rank by distinct wines,
 * alert admins only past the level for the reader's kind.
 */
jest.mock('../models/RegistryReadDay', () => ({ aggregate: jest.fn() }));
jest.mock('../models/User', () => ({ find: jest.fn() }));
jest.mock('./notifications', () => ({ createNotifications: jest.fn(async () => {}) }));
jest.mock('../config/rateLimits', () => ({ get: jest.fn(() => ({ registryRead: { anonymousDailyDistinct: 300, memberAlertDistinct: 1000, addOnAlertDistinct: 300 } })) }));

const RegistryReadDay = require('../models/RegistryReadDay');
const User = require('../models/User');
const { createNotifications } = require('./notifications');
const { runRegistryReadReport } = require('./registryReadReportJob');

/** The rows of the day; the report asks for all kinds, and for the add-ons apart. */
const dayHas = (...rows) => RegistryReadDay.aggregate.mockImplementation(async ([{ $match: { kind, day } }]) => (
  // The week of the add-ons is services/registryReadReportJob.mongo.test.js.
  typeof day === 'object' ? [] : rows.filter((r) => !kind || r.kind === kind).slice(0, 10)));
const row = (readerKey, kind, distinct, count, blocked = false) => ({ readerKey, kind, distinct, count, blockedAt: blocked ? new Date() : null });

beforeEach(() => {
  jest.clearAllMocks();
  User.find.mockReturnValue({ select: () => ({ lean: async () => [{ _id: 'admin1' }, { _id: 'admin2' }] }) });
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { console.log.mockRestore(); });

test('a quiet day: logged, nobody notified', async () => {
  dayHas(row('ip:1', 'ip', 12, 30), row('user:u1', 'user', 40, 80));
  const out = await runRegistryReadReport('2026-09-05');
  expect(out.alerted).toEqual([]);
  expect(createNotifications).not.toHaveBeenCalled();
  expect(RegistryReadDay.aggregate.mock.calls[0][0][0]).toEqual({ $match: { day: '2026-09-05' } });
});

test('an address past the anonymous cap and a member past the alert level are reported to every admin', async () => {
  dayHas(
    row('ip:scraper', 'ip', 2400, 2600, true),
    row('user:heavy', 'user', 1200, 1300),
    row('user:normal', 'user', 500, 900),   // over the anonymous cap but under the member level — fine
  );
  const out = await runRegistryReadReport('2026-09-05');
  expect(out.alerted.map((r) => r.readerKey)).toEqual(['ip:scraper', 'user:heavy']);
  expect(createNotifications).toHaveBeenCalledTimes(1);
  const items = createNotifications.mock.calls[0][0];
  expect(items.map((i) => i.userId)).toEqual(['admin1', 'admin2']);
  expect(items[0].type).toBe('registry_read_alert');
  expect(items[0].message).toContain('ip:scraper (ip) 2400 distinct wines, 2600 reads, refused');
  expect(items[0].message).toContain('user:heavy (user) 1200 distinct wines');
  expect(items[0].message).not.toContain('user:normal');
});

// Five wines to a label and 200 labels a day for one member are exactly the members' level.
test('an add-on that copies the registry through one member is reported, also behind ten busier readers', async () => {
  const busy = Array.from({ length: 10 }, (_, i) => row(`user:busy${i}`, 'user', 900, 1000));
  const [copier, usual] = [row('addon:copier', 'addon', 1000, 1000), row('addon:usual', 'addon', 150, 200)];
  // Behind them, and among the first ten: once either way.
  for (const readers of [[...busy, copier, usual], [copier, ...busy, usual]]) {
    dayHas(...readers);
    const out = await runRegistryReadReport('2026-09-05');
    expect(out.alerted.map((r) => r.readerKey)).toEqual(['addon:copier']);
  }
});

test('defaults to yesterday (UTC)', async () => {
  RegistryReadDay.aggregate.mockResolvedValue([]);
  const out = await runRegistryReadReport();
  const expected = new Date(Date.now() - 86400e3).toISOString().slice(0, 10);
  expect(out.day).toBe(expected);
});
