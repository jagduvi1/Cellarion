/**
 * A wine an AI creates over MCP waits for a curator's check — the MCP write
 * tools against a REAL MongoDB, on a server that reviews contributions.
 *
 * WHY THIS TEST EXISTS:
 * The hold is a flag passed into findOrCreateWine; what it promises lives in
 * the stored rows and the queries that read them. add_bottle stores a wine
 * only its creator and the curators can see, keyed to that creator; the
 * creator reads it with get_wine and adds the same wine again without a twin;
 * bulk_add's preview finds it; another member who adds the same wine gets a
 * row of their own, so nobody learns of the first one. On a server that does
 * not review contributions, the wine is published as it is made. Mocked
 * models can show none of that end to end.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_mcp_hold`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'mcp-new-wines-hold-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'mcp-hold-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.VOYAGE_API_KEY;

// The Meilisearch client is ESM-only (Jest cannot load it); matching falls back to MongoDB.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));
// Registry reads are counted per reader per day; this suite is not about that.
jest.mock('../services/registryReadTracker', () => ({
  ...jest.requireActual('../services/registryReadTracker'),
  gateMcpRead: jest.fn(async () => ({ allowed: true, distinct: 0 })),
}));

const mongoose = require('mongoose');

jest.setTimeout(90000);

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_mcp_hold'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('mcp/newWinesWaitForCheck.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('MCP new wines wait for a curator\'s check (real MongoDB)', () => {
  let WineDefinition; let Bottle; let contributionReview; let tool;
  const oid = () => new mongoose.Types.ObjectId();
  const [ANNA, BEN] = [oid(), oid()];
  const cellars = { [ANNA]: oid(), [BEN]: oid() };
  const NEW_WINE = { name: 'Cuvée Lune', producer: 'Domaine Exemple', country: 'France', type: 'red' };

  const ctxFor = (user) => {
    const u = { id: String(user), roles: ['user'] };
    return { user: u, scopes: ['read', 'write'], req: { user: u, headers: {}, ip: '127.0.0.1', get: () => undefined } };
  };
  const call = async (name, args, ctx) => JSON.parse((await tool(name).handler(args, ctx)).content[0].text);
  const addBottle = (user, extra = {}) => call('add_bottle', { cellar_id: String(cellars[user]), new_wine: NEW_WINE, ...extra }, ctxFor(user));

  beforeAll(async () => {
    expect(new URL(URI).pathname).toBe('/cellarion_contract_mcp_hold');
    await mongoose.connect(URI);
    await mongoose.connection.dropDatabase();
    require('../models/Country'); require('../models/Region'); require('../models/Grape');
    WineDefinition = require('../models/WineDefinition');
    Bottle = require('../models/Bottle');
    await WineDefinition.syncIndexes();
    const db = mongoose.connection;
    await db.collection('users').insertMany([ANNA, BEN].map((_id, i) => ({ _id, username: `u${i}`, email: `u${i}@example.invalid` })));
    await db.collection('cellars').insertMany([ANNA, BEN].map((user) => ({ _id: cellars[user], user, name: 'Cellar', members: [], deletedAt: null })));

    contributionReview = require('../config/contributionReview');
    contributionReview.set({ enabled: true });
    const { allTools } = require('./registry');
    require('./tools');
    tool = (name) => allTools().find((t) => t.name === name);
  });

  afterAll(async () => {
    if (contributionReview) contributionReview.set({});
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  let held;

  test('add_bottle stores the new wine waiting for a check, keyed to its creator, and says so', async () => {
    const body = await addBottle(ANNA, { vintage: '2019' });
    expect(body.data).toMatchObject({ wine_created: true, wine_waiting_for_check: true });
    expect(body.data.wine_pending_identity).toBeUndefined();

    held = await WineDefinition.findById(body.data.wine.wine_id).lean();
    expect(held).toMatchObject({ uncheckedIdentity: true, pendingIdentity: true, createdVia: 'mcp', producer: 'Domaine Exemple' });
    expect(held.normalizedKey.startsWith(`unchecked~${ANNA}:`)).toBe(true);
    expect(await Bottle.countDocuments({ wineDefinition: held._id })).toBe(1);
  });

  test('its creator reads it with get_wine; another member and the anonymous surface get not_found', async () => {
    const mine = await call('get_wine', { wine_id: String(held._id) }, ctxFor(ANNA));
    expect(mine.data).toMatchObject({ waiting_for_check: true, public_url: null, pending_correction: null });

    const theirs = await call('get_wine', { wine_id: String(held._id) }, ctxFor(BEN));
    expect(theirs.error.code).toBe('not_found');
    const anonymous = await call('get_wine', { wine_id: String(held._id) }, { anonymous: true });
    expect(anonymous.error.code).toBe('not_found');
  });

  test('the same wine again lands on the creator\'s waiting row: no twin', async () => {
    const body = await addBottle(ANNA, { vintage: '2020' });
    expect(body.data.wine_created).toBe(false);
    expect(body.data.wine_waiting_for_check).toBe(true);
    expect(await WineDefinition.countDocuments({ name: NEW_WINE.name })).toBe(1);
    expect(await Bottle.countDocuments({ wineDefinition: held._id })).toBe(2);
  });

  test('bulk_add\'s preview finds the creator\'s waiting row instead of planning a new wine', async () => {
    const body = await call('bulk_add', {
      cellar_id: String(cellars[ANNA]), items: [{ new_wine: NEW_WINE, vintage: '2021' }],
    }, ctxFor(ANNA));
    expect(body.data.plan[0]).toMatchObject({ status: 'ready', wine_id: String(held._id), matched_existing: true });
  });

  test('another member adding the same wine gets a waiting row of their own', async () => {
    const body = await addBottle(BEN, { vintage: '2019' });
    expect(body.data).toMatchObject({ wine_created: true, wine_waiting_for_check: true });
    const bens = await WineDefinition.findOne({ createdBy: BEN }).lean();
    expect(String(bens._id)).not.toBe(String(held._id));
    expect(bens.normalizedKey.startsWith(`unchecked~${BEN}:`)).toBe(true);
  });

  test('a server that does not review contributions publishes the new wine as it is made', async () => {
    contributionReview.set({ enabled: false });
    try {
      const body = await call('add_bottle', {
        cellar_id: String(cellars[ANNA]), new_wine: { ...NEW_WINE, name: 'Cuvée Soleil' }, vintage: '2019',
      }, ctxFor(ANNA));
      expect(body.data.wine_created).toBe(true);
      expect(body.data.wine_waiting_for_check).toBeUndefined();
      const wine = await WineDefinition.findOne({ name: 'Cuvée Soleil' }).lean();
      expect(wine.pendingIdentity).not.toBe(true);
      expect(wine.uncheckedIdentity).not.toBe(true);
    } finally {
      contributionReview.set({ enabled: true });
    }
  });
});
