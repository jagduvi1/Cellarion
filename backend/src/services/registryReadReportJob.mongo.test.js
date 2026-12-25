/**
 * services/registryReadReportJob — an add-on that copies the registry slowly, on a REAL
 * MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * An add-on that stays a little under the level of a day would never be reported, and
 * have the registry in a month. What counts is how many DIFFERENT wines it was shown in
 * a week: the same wine on seven days is one. And it is news once, on the day it passes
 * the level, or the admins would stop reading it.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_read_report`, dropped before and after. Skipped without it,
 * except in CI, where a missing address is an error.
 */
const mongoose = require('mongoose');
const rateLimitsConfig = require('../config/rateLimits');
const { assertContractDb, PASSWORD } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_read_report'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the readers report test needs a MongoDB');
  console.warn('services/registryReadReportJob.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
}
jest.setTimeout(60000);

describeWithMongo('the readers report over a week (real MongoDB)', () => {
  let RegistryReadDay; let Notification; let runRegistryReadReport;
  const wines = Array.from({ length: 200 }, () => new mongoose.Types.ObjectId());
  /** One day of a reader: the wines from `from` up to `to`. */
  const read = (readerKey, day, from, to) => RegistryReadDay.create({ readerKey, day, kind: readerKey.split(':')[0], wines: wines.slice(from, to), count: to - from, expiresAt: new Date(Date.now() + 86400000) });

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    RegistryReadDay = require('../models/RegistryReadDay');
    Notification = require('../models/Notification');
    ({ runRegistryReadReport } = require('./registryReadReportJob'));
    await require('../models/User').insertMany([{ username: 'admin', email: 'admin@contract.test', password: PASSWORD, roles: ['user', 'admin'] }]);
    // Ten wines a day are the level, so thirty in a week.
    rateLimitsConfig.set({ ...rateLimitsConfig.defaults, registryRead: { ...rateLimitsConfig.defaults.registryRead, addOnAlertDistinct: 10 } });
    jest.spyOn(console, 'log').mockImplementation(() => {});
  }, 120000);
  beforeEach(() => Promise.all([RegistryReadDay.deleteMany({}), Notification.deleteMany({})]));
  afterAll(async () => {
    rateLimitsConfig.set(rateLimitsConfig.defaults);
    if (mongoose.connection.readyState === 1) {
      assertContractDb();
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  test('a little under the level every day is reported once, on the day it passes three times the level', async () => {
    for (let i = 0; i < 7; i += 1) await read('addon:slow', `2026-12-0${i + 1}`, i * 9, i * 9 + 9);
    const slow = [];
    for (let i = 1; i <= 7; i += 1) slow.push((await runRegistryReadReport(`2026-12-0${i}`)).slow);
    // 9, 18, 27, then 36.
    expect(slow).toEqual([[], [], [], [{ readerKey: 'addon:slow', distinct: 36 }], [], [], []]);
    const news = await Notification.find({}).lean();
    expect(news.map(({ type, message }) => [type, message])).toEqual([['registry_read_alert', 'addon:slow (addon) 36 distinct wines in 7 days']]);
  });

  test('the same wines again, a busy member, and what is longer ago than a week are no copying', async () => {
    for (let i = 1; i <= 7; i += 1) {
      await read('addon:regular', `2026-12-0${i}`, 0, 9);
      await read('user:busy', `2026-12-0${i}`, i * 9, i * 9 + 9);
    }
    await read('addon:returning', '2026-12-01', 0, 29);
    await read('addon:returning', '2026-12-08', 40, 49);
    for (const day of ['2026-12-07', '2026-12-08']) expect((await runRegistryReadReport(day)).slow).toEqual([]);
  });
});
