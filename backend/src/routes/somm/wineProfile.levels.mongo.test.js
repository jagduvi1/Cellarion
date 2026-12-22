/**
 * A tasting profile's 1–5 structure levels through the REAL app against a
 * REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * The suites beside the profile service run on stand-ins for a wine. Here a
 * sommelier writes levels through the REST route and through the MCP tool,
 * and the stored document is read back: the level and its word land together,
 * levels that only refine leave an AI profile an AI profile while one that
 * changes a word makes it a curator's, the schema refuses a level off the
 * scale, and the bottle page and the vintage page send the levels a member's
 * screen draws from.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_profile_levels`, dropped before and after. Skipped
 * without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'profile-levels-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'levels-meili-key-0123456789abcdef01';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'http://127.0.0.1:9';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const http = require('http');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { seedContractData, assertContractDb } = require('../../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_profile_levels'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/somm/wineProfile.levels.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

describeWithMongo('a tasting profile\'s structure levels (real MongoDB)', () => {
  let server; let base; let world; let tokens; let WineDefinition; let redId; let whiteId;

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    world = await seedContractData();
    const { alice, bob } = world.users;
    const sign = (u, roles) => jwt.sign({ id: String(u._id), roles }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    // Bob curates; Alice owns the cellar with the bottles.
    tokens = { somm: sign(bob, ['somm']), member: sign(alice, ['user']) };
    server = http.createServer(require('../../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    WineDefinition = require('../../models/WineDefinition');
    redId = String(world.wines.red._id);
    whiteId = String(world.wines.white._id);
  }, 180000);

  afterAll(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  let ip = 0;
  const call = async (path, { token, method = 'GET', body } = {}) => {
    ip += 1;
    const res = await fetch(base + path, {
      method,
      headers: {
        'X-Forwarded-For': `10.8.${(ip >> 8) & 255}.${ip & 255}`,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json };
  };
  const put = (wineId, body, token = tokens.somm) => call(`/api/somm/wine-profile/${wineId}`, { token, method: 'PUT', body });
  const stored = async (wineId) => (await WineDefinition.collection.findOne({ _id: new mongoose.Types.ObjectId(wineId) })).aiProfile;

  test('the schema route describes the five steps of each axis', async () => {
    const res = await call('/api/somm/wine-profile/schema', { token: tokens.somm });
    expect(res.status).toBe(200);
    expect(res.body.levels).toMatchObject({ min: 1, max: 5 });
    expect(res.body.levels.axes.tannin).toEqual({
      field: 'tanninLevel',
      steps: ['low', 'medium-', 'medium', 'medium+', 'high'],
      words: ['low', 'medium', 'medium', 'medium', 'high'],
      ranges: { low: [1, 2], medium: [2, 4], high: [4, 5] },
    });
    expect(res.body.editableFields).toEqual(expect.arrayContaining(['bodyLevel', 'tanninLevel', 'acidityLevel', 'sweetnessLevel']));
  });

  test('levels that fit the stored words refine the profile, and it stays the AI\'s', async () => {
    const before = await stored(redId);
    expect(before).toMatchObject({ body: 'full', tannin: 'high', acidity: 'medium', sweetness: 'dry' });

    const res = await put(redId, { bodyLevel: 5, acidityLevel: 4, sweetnessLevel: 1 });
    expect(res.status).toBe(200);
    expect(res.body.aiProfile).toMatchObject({ bodyLevel: 5, acidityLevel: 4, sweetnessLevel: 1, tannin: 'high' });

    const after = await stored(redId);
    expect(after).toMatchObject({
      body: 'full', bodyLevel: 5,
      tannin: 'high',
      acidity: 'medium', acidityLevel: 4,
      sweetness: 'dry', sweetnessLevel: 1,
      description: 'Never sent to integrations.',
    });
    expect(after.tanninLevel ?? null).toBeNull();
    expect(after.source).not.toBe('curator');
    expect(after.verifiedAt ?? null).toBeNull();
    const wine = await WineDefinition.findById(redId).lean();
    expect(wine.profileReviewedAt ?? null).toBeNull();
  });

  test('medium(+) on a wine called high keeps the word: the two share that step, and the profile stays the AI\'s', async () => {
    const res = await put(redId, { tanninLevel: 4 });
    expect(res.status).toBe(200);
    const after = await stored(redId);
    expect(after).toMatchObject({ tannin: 'high', tanninLevel: 4, bodyLevel: 5, acidityLevel: 4 });
    expect(after.source).not.toBe('curator');
    expect(after.verifiedAt ?? null).toBeNull();
  });

  test('a level that changes the word is a correction: the word follows and the profile becomes a curator\'s', async () => {
    const res = await put(redId, { tanninLevel: 3 });
    expect(res.status).toBe(200);
    const after = await stored(redId);
    expect(after).toMatchObject({ tannin: 'medium', tanninLevel: 3, source: 'curator', bodyLevel: 5, acidityLevel: 4 }); // "high" does not cover medium
    expect(after.verifiedAt).toBeInstanceOf(Date);
    const wine = await WineDefinition.findById(redId).lean();
    expect(wine.profileReviewedAt).toBeInstanceOf(Date);
  });

  test('a word its level does not fit is refused, and nothing changes', async () => {
    const res = await put(redId, { tannin: 'high', tanninLevel: 3 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('tanninLevel 3 is "medium", which goes with tannin "medium": leave tannin out, or send "medium"');
    expect(await stored(redId)).toMatchObject({ tannin: 'medium', tanninLevel: 3 });
  });

  test('a level off the scale is refused by the route, and by the schema for a write that skips it', async () => {
    for (const tanninLevel of [0, 6, 2.5, '4']) {
      const res = await put(redId, { tanninLevel });
      expect([res.status, res.body.error]).toEqual([400, 'tanninLevel must be a whole number from 1 to 5 (or null to clear)']);
    }
    for (const bad of [6, 0, 2.5]) {
      const wine = await WineDefinition.findById(redId);
      wine.aiProfile.tanninLevel = bad;
      await expect(wine.save()).rejects.toThrow(/tanninLevel/);
    }
    expect((await stored(redId)).tanninLevel).toBe(3);
  });

  test('a level on a wine with no profile sets its word, which is a curation', async () => {
    const structure = await put(whiteId, { acidityLevel: 5 });
    expect(structure.status).toBe(200);
    expect(await stored(whiteId)).toMatchObject({ source: 'curator', acidity: 'high', acidityLevel: 5 });

    const written = await put(whiteId, { description: 'Crisp, citrus and wet stone.', body: 'light', bodyLevel: 1, sweetnessLevel: 1 });
    expect(written.status).toBe(200);
    expect(await stored(whiteId)).toMatchObject({
      source: 'curator', body: 'light', bodyLevel: 1, acidity: 'high', acidityLevel: 5, sweetness: 'dry', sweetnessLevel: 1,
    });
  });

  test('the MCP tool writes the same levels, and its undo puts word and level back', async () => {
    require('../../mcp/tools');
    const { allTools } = require('../../mcp/registry');
    const user = { id: String(world.users.bob._id), roles: ['somm'] };
    const ctx = { user, scopes: ['read', 'write'], req: { user, headers: {} } };
    const run = async (name, args) => JSON.parse((await allTools().find((t) => t.name === name).handler(args, ctx)).content[0].text);

    const set = await run('set_wine_profile', { wine_id: redId, tannin_level: 5 });
    expect(set.error).toBeUndefined();
    expect(set.data.profile).toMatchObject({ tannin: 'high', tannin_level: 5, body_level: 5 });
    expect(await stored(redId)).toMatchObject({ tannin: 'high', tanninLevel: 5 });

    const undone = await run('undo_last', {});
    expect(undone.error).toBeUndefined();
    expect(await stored(redId)).toMatchObject({ tannin: 'medium', tanninLevel: 3 });
  });

  test('a word written alone drops the level that no longer fits it, and keeps the others', async () => {
    const res = await put(redId, { tannin: 'low' });
    expect(res.status).toBe(200);
    expect(await stored(redId)).toMatchObject({ tannin: 'low', tanninLevel: null, body: 'full', bodyLevel: 5, acidityLevel: 4 });
  });

  test('a member\'s bottle page and vintage page carry the levels', async () => {
    const bottle = await call(`/api/bottles/${world.bottles.b1._id}`, { token: tokens.member });
    expect(bottle.status).toBe(200);
    expect(bottle.body.bottle.wineDefinition.aiProfile).toMatchObject({ body: 'full', bodyLevel: 5, acidityLevel: 4, sweetnessLevel: 1, tanninLevel: null });

    const vintage = await call(`/api/cellars/${world.cellars.home._id}/vintages/${redId}/2015`, { token: tokens.member });
    expect(vintage.status).toBe(200);
    expect(vintage.body.wine.aiProfile).toMatchObject({ body: 'full', bodyLevel: 5, acidityLevel: 4, sweetnessLevel: 1 });
  });

  test('someone who is no sommelier cannot write them', async () => {
    const res = await put(redId, { bodyLevel: 3 }, tokens.member);
    expect(res.status).toBe(403);
    expect((await stored(redId)).bodyLevel).toBe(5);
  });
});
