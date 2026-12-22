/**
 * The wines waiting for a check list the ones with a bottle still in a cellar
 * first, against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A member's history import brings hundreds of wines whose bottles were all
 * drunk. They wait for the same check as the wines in somebody's cellar, but
 * nobody waits for their profile or drink window. The order comes from a
 * $lookup on the bottles inside the sort, which a mocked model cannot show:
 * within each half (nobody has deferred it / deferred) the wines with an
 * active bottle come first, then the order the queue had (oldest first, least
 * recently deferred first). Each row also counts its bottles in a cellar.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_cellarorder`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'cellarorder-wines-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'cellarorder-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const mongoose = require('mongoose');

jest.setTimeout(60000);

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_cellarorder'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/pendingWineCellarOrder.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('wines waiting for a check: bottles in a cellar first (real MongoDB)', () => {
  let WineDefinition; let findOrCreateWine; let ops;
  const oid = () => new mongoose.Types.ObjectId();
  const OWNER = oid(); const CELLAR = oid();
  const IMPORT = { unchecked: true, allowPending: true, createdVia: 'import' };
  const ids = (rows) => rows.map((r) => String(r._id));
  const waiting = async (extra = {}) => (await ops.queryPendingWines({ kind: 'needs_check', limit: 50, ...extra })).rows;

  let drunkOldest; let inCellar; let noBottles; let deferredDrunk; let deferredInCellar;

  const mintAt = async (name, createdAt) => {
    const res = await findOrCreateWine({ name, producer: 'Esempio Cantina', country: 'Italy', type: 'red' }, String(OWNER), IMPORT);
    await mongoose.connection.collection('winedefinitions').updateOne({ _id: res.wine._id }, { $set: { createdAt } });
    return String(res.wine._id);
  };
  const bottles = (wineId, ...statuses) => mongoose.connection.collection('bottles').insertMany(statuses.map((status) => ({
    user: OWNER, cellar: CELLAR, wineDefinition: new mongoose.Types.ObjectId(wineId), vintage: '2019', status, createdAt: new Date(),
  })));

  beforeAll(async () => {
    expect(new URL(URI).pathname).toBe('/cellarion_contract_cellarorder');
    await mongoose.connect(URI);
    await mongoose.connection.dropDatabase();
    require('../models/Country'); require('../models/Region'); require('../models/Grape');
    WineDefinition = require('../models/WineDefinition');
    await WineDefinition.syncIndexes();
    ({ findOrCreateWine } = require('./findOrCreateWine'));
    ops = require('./pendingWineOps');

    drunkOldest = await mintAt('Rosso Bevuto', new Date('2026-01-01T10:00:00Z'));
    inCellar = await mintAt('Rosso in Cantina', new Date('2026-01-02T10:00:00Z'));
    noBottles = await mintAt('Rosso Senza Bottiglie', new Date('2026-01-03T10:00:00Z'));
    deferredDrunk = await mintAt('Rosso Rimandato Bevuto', new Date('2025-12-01T10:00:00Z'));
    deferredInCellar = await mintAt('Rosso Rimandato in Cantina', new Date('2025-12-02T10:00:00Z'));

    await bottles(drunkOldest, 'drank', 'drank');
    await bottles(inCellar, 'active', 'active', 'drank');
    await bottles(deferredDrunk, 'drank', 'ordered');
    await bottles(deferredInCellar, 'active');
    // Deferred in this order, so least recently deferred alone would put the drunk one first.
    await ops.deferPendingCheck(await WineDefinition.findById(deferredDrunk), 'No source names this cuvée');
    await ops.deferPendingCheck(await WineDefinition.findById(deferredInCellar), 'No source names this cuvée');
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  test('in each half the wines with a bottle in a cellar come first, then the queue\'s own order', async () => {
    expect(ids(await waiting())).toEqual([inCellar, drunkOldest, noBottles, deferredInCellar, deferredDrunk]);
  });

  test('the deferred list and the untried list each keep that order', async () => {
    expect(ids(await waiting({ deferred: true }))).toEqual([deferredInCellar, deferredDrunk]);
    expect(ids(await waiting({ deferred: false }))).toEqual([inCellar, drunkOldest, noBottles]);
  });

  test('paging walks the same order', async () => {
    const first = await waiting({ limit: 2 });
    const second = await waiting({ limit: 2, offset: 2 });
    expect([...ids(first), ...ids(second)]).toEqual([inCellar, drunkOldest, noBottles, deferredInCellar]);
  });

  test('each row counts its bottles in a cellar apart from all its bottles; a bottle on order is not in a cellar', async () => {
    const byId = new Map((await waiting()).map((r) => [String(r._id), r]));
    expect(byId.get(inCellar)).toMatchObject({ bottleCount: 3, bottlesInCellar: 2, countryName: 'Italy' });
    expect(byId.get(drunkOldest)).toMatchObject({ bottleCount: 2, bottlesInCellar: 0 });
    expect(byId.get(deferredDrunk)).toMatchObject({ bottleCount: 2, bottlesInCellar: 0 });
    expect(byId.get(noBottles)).toMatchObject({ bottleCount: 0, bottlesInCellar: 0 });
    expect(byId.get(deferredInCellar).checkDeferral).toMatchObject({ count: 1 });
  });
});
