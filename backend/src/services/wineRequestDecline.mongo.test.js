/**
 * A declined wine request and its bottles, on REAL documents in a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A bottle imported without a registry wine has its name only on the request. The
 * decline, the bottle page's read, the assistant's read and "change wine" each touch
 * that link in a file of their own; this walks one bottle through all four.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_wine_decline`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wine-decline-suite-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'wine-decline-key-0123456789abcdef';
process.env.FRONTEND_URL = 'https://cellarion.example';

// The Meilisearch client is ESM-only (Jest cannot load it).
jest.mock('meilisearch', () => ({ Meilisearch: class { index() { return {}; } health() { return Promise.reject(new Error('no search in this test')); } } }));
jest.mock('./restockChecker', () => ({ checkRestockGap: jest.fn(async () => {}), resolveRestockAlerts: jest.fn(async () => {}) }));
jest.mock('./embeddingJob', () => ({ embedSinglePair: jest.fn(async () => {}) }));

const mongoose = require('mongoose');
const { assertContractDb } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_wine_decline'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/wineRequestDecline.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

const REASON = 'The label names no winery, and several houses use that name.';

describeWithMongo('a declined wine request (real MongoDB)', () => {
  const oid = () => new mongoose.Types.ObjectId();
  const [ANNA, CELLAR, REQUEST, BOTTLE, SECOND, WINE, ITALY] = Array.from({ length: 7 }, oid);
  const REQ = { user: { id: String(ANNA), roles: ['user'] }, headers: {}, ip: '127.0.0.1', get: () => undefined };
  let Bottle; let WineRequest; let mcp;

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    require('../app'); // every model, as the server has them
    Bottle = require('../models/Bottle'); WineRequest = require('../models/WineRequest');
    mcp = require('../mcp/tools/bottles');
    const db = mongoose.connection.db;
    await db.collection('users').insertOne({ _id: ANNA, username: 'anna', email: 'anna@example.org' });
    await db.collection('cellars').insertOne({ _id: CELLAR, name: 'Hers', user: ANNA, members: [], deletedAt: null });
    await db.collection('countries').insertOne({ _id: ITALY, name: 'Italy', normalizedName: 'italy' });
    await db.collection('winedefinitions').insertOne({ _id: WINE, name: 'Emozione', producer: 'Cantina Esempio', type: 'red', country: ITALY, normalizedKey: 'emozione', createdBy: ANNA });
    await WineRequest.create({ _id: REQUEST, wineName: 'Emozione', requestType: 'new_wine', user: ANNA });
    await Bottle.collection.insertMany([BOTTLE, SECOND].map((_id) => ({
      _id, user: ANNA, cellar: CELLAR, wineDefinition: null, pendingWineRequest: REQUEST, vintage: '2021', bottleSize: '750ml', status: 'active', price: 24.9, currency: 'EUR', createdAt: new Date(),
    })));
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test('the bottles keep the name, and the page and the assistant read the reason', async () => {
    const { completeRequestReject } = require('./wineRequestOps');
    expect(await completeRequestReject(await WineRequest.findById(REQUEST), { resolvedBy: ANNA, adminNotes: REASON })).toEqual({ bottlesKept: 2 });

    const { WINE_POPULATE, WINE_POPULATE_CARDS } = require('../config/constants');
    const page = await Bottle.findById(BOTTLE).populate(WINE_POPULATE).lean();
    expect(page.pendingWineRequest).toMatchObject({ wineName: 'Emozione', status: 'rejected', adminNotes: REASON });
    // A list says that it was declined, and leaves the reason to the page.
    const card = await Bottle.findById(BOTTLE).populate(WINE_POPULATE_CARDS).lean();
    expect(card.pendingWineRequest).toMatchObject({ wineName: 'Emozione', status: 'rejected' });
    expect(card.pendingWineRequest).not.toHaveProperty('adminNotes');

    const { data } = await mcp.buildBottleDetail(String(ANNA), String(BOTTLE));
    expect(data.wine).toMatchObject({ name: 'Emozione', pending_registry_review: false, registry_request_declined: true, declined_reason: REASON });
    // A curator wrote the reason: the assistant reads it, and does not obey it.
    expect(mcp.othersWordsIn(data).written_by_others).toContain('wine.declined_reason');
  });

  test('"change wine" gives one bottle its wine; the other keeps its name', async () => {
    const { changeBottleWine } = require('./bottleOps');
    const WineDefinition = require('../models/WineDefinition');
    const result = await changeBottleWine(await Bottle.findById(BOTTLE), await WineDefinition.findById(WINE), REQ);
    expect(result.error).toBeUndefined();

    const moved = await Bottle.findById(BOTTLE).lean();
    expect(String(moved.wineDefinition)).toBe(String(WINE));
    expect(moved.pendingWineRequest).toBeUndefined();
    expect(moved).toMatchObject({ vintage: '2021', price: 24.9, currency: 'EUR' });
    expect(String((await Bottle.findById(SECOND).lean()).pendingWineRequest)).toBe(String(REQUEST));
    expect((await WineRequest.findById(REQUEST).lean()).status).toBe('rejected');
  });
});
