/**
 * The public API keeps its promises: every operation in openapi/document.js,
 * called on the REAL app (app.js: every mount, limiter and middleware) against
 * a REAL MongoDB seeded through the models (contract.fixtures.js), answers
 * with a documented status and a body and headers that match the document.
 *
 * Coverage is by construction: the suite fails when a documented status has
 * no case below (or a case names one that is not documented), unless
 * NOT_EXERCISED gives the reason it cannot be triggered here.
 *
 * And nothing documented spends AI money: the functions that call an AI
 * provider or pay for an embedding are wrapped to record every call, with
 * the providers reported as configured so a code path that WOULD spend gets
 * as far as the call; the suite fails if any was made. One exception has a
 * name (mockOneEmbedding): a wine check may embed the label of a wine that has
 * no vector. One case below makes that call, once, and the suite fails when it
 * is made there twice, or anywhere else.
 *
 * What an add-on's key is answered is held to more than the open schemas: every
 * field has to be documented, since one that slips out tells another program
 * something its member never allowed.
 *
 * Needs a MongoDB: CONTRACT_MONGO_URI, whose database name must start with
 * "cellarion_contract" (it is dropped before and after). CI provides one; a
 * local run without it skips the suite with a notice. Locally, against the
 * dev stack's Mongo:
 *   docker run --rm --network cellarion-main_default \
 *     -e CONTRACT_MONGO_URI=mongodb://mongo:27017/cellarion_contract_local \
 *     -v "<repo>/backend:/app" -w /app node:24-alpine \
 *     node node_modules/jest/bin/jest.js src/openapi/contract.test.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'contract-'.repeat(8);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'contract-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';

// Every call that would spend AI money, recorded.
const mockAiCalls = [];
function mockTrap(name, actual, spending, overrides = {}) {
  const out = { ...actual, ...overrides };
  for (const fn of spending) {
    out[fn] = (...args) => {
      mockAiCalls.push(`${name}.${fn}`);
      throw new Error(`contract test: ${name}.${fn} would spend AI money`);
    };
  }
  return out;
}
jest.mock('../services/aiProvider', () => mockTrap('aiProvider', jest.requireActual('../services/aiProvider'),
  ['getChatClient'], { isConfigured: () => true, assertConfigured: () => {} }));
// What the embedding of a label comes to, while the case that may make it runs; null everywhere else.
let mockLabelVector = null;
const mockOneEmbedding = 'embedding.embedSingle, for the fit of a wine known from its label';
jest.mock('../services/embedding', () => {
  const trapped = mockTrap('embedding', jest.requireActual('../services/embedding'), ['embed', 'embedSingle'], { isEmbeddingConfigured: () => true });
  const embedSingle = async (...args) => {
    if (!mockLabelVector) return trapped.embedSingle(...args);
    mockAiCalls.push(mockOneEmbedding);
    return mockLabelVector;
  };
  return { ...trapped, embedSingle };
});
jest.mock('../services/labelScan', () => mockTrap('labelScan', jest.requireActual('../services/labelScan'),
  ['scanLabelFull', 'scanLabelBack', 'identifyWineFromText', 'identifyWineFromQuery', 'suggestDrinkWindow', 'suggestPrice', 'suggestProfile']));
jest.mock('../services/receiptScan', () => mockTrap('receiptScan', jest.requireActual('../services/receiptScan'), ['readReceipt']));
jest.mock('../services/enrichmentJob', () => mockTrap('enrichmentJob', jest.requireActual('../services/enrichmentJob'), ['enrichWineById']));
jest.mock('../services/embeddingJob', () => mockTrap('embeddingJob', jest.requireActual('../services/embeddingJob'),
  ['embedSinglePair', 'reembedActiveVintages']));
// The Meilisearch client is ESM-only (Jest cannot load it) and no documented
// operation searches through it; a client that is never reachable.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in the contract test')); }
  },
}));

const http = require('http');
const mongoose = require('mongoose');
const { buildOpenApiDocument } = require('./document');
const { createValidator } = require('./validator');
const { seedContractData, seedAddOn, seedWineVectors, seedLabelSample, vectorAt, assertContractDb } = require('./contract.fixtures');
const featureFlags = require('../config/featureFlags');
const { ADDON_LIMITS, REGISTRABLE_SCOPES } = require('../config/addOnRights');

const URI = process.env.CONTRACT_MONGO_URI;
const { version } = require('../../package.json');
// With add-ons open, so that their operations are called too.
const doc = buildOpenApiDocument({ version, addOns: 'beta' });
const v = createValidator(doc);

/** The document with every object closed: a key it does not name is then an error. */
const closed = (value) => {
  if (Array.isArray(value)) return value.map(closed);
  if (!value || typeof value !== 'object') return value;
  const out = Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, closed(inner)]));
  return out.type === 'object' && out.properties && out.additionalProperties === undefined ? { ...out, additionalProperties: false } : out;
};
const strict = createValidator(closed(doc));

/** Every key of an answer, written out as a path: `owned.vintages[].bottles`. */
const keysIn = (value, path = '') => {
  if (Array.isArray(value) && value.length) return [...new Set(value.flatMap((item) => keysIn(item, `${path}[]`)))].sort();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [path];
  return Object.entries(value).flatMap(([key, inner]) => keysIn(inner, path ? `${path}.${key}` : key)).sort();
};

// Statuses a documented operation can answer that this suite cannot trigger.
const NOT_EXERCISED = {
  'getHealth 503': 'only while the process drains or has lost its database',
  'getThumbnail 200': 'needs a photo file in the uploads volume',
  'getThumbnail 503': 'only while the thumbnail renderer is saturated',
  'moveBottle 409': 'only when another request changes the bottle at the same moment',
};

// Every operation documents 429 (the global per-address limiter); the
// inventory's own limiter exercises the 429 shape below.
const NOT_EXERCISED_ANY_429 = (key) => key.endsWith(' 429');

const ID_ZERO = '0123456789abcdef01234567';
// The red fixture wine's sweetness style, as every documented read sends it.
const STYLE = { name: 'dry', band: 'dry', scale: 'still', regulated: true, source: 'producer', sourceUrl: 'https://www.example.com/chateau-exemple/wines' };

let world;
let server;
let base;
const seen = new Set();

const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the API contract test needs a MongoDB');
  // eslint-disable-next-line no-console
  console.warn('openapi/contract.test.js skipped: set CONTRACT_MONGO_URI to a cellarion_contract* database to run it');
}

describeWithMongo('public API contract', () => {
  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    world = await seedContractData();
    await seedAddOn(world);
    featureFlags.set({ addOns: { state: 'beta' } });
    const app = require('../app');
    server = http.createServer(app).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    mockAiCalls.length = 0; // count only what the requests below cause
  }, 180000);

  afterAll(async () => {
    featureFlags.set({});
    if (server) server.close();
    if (mongoose.connection.readyState === 1) {
      assertContractDb();
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  async function call(operationId, { token, params = {}, query = '', headers = {}, body, stream = false } = {}) {
    const entry = v.operations().find((o) => o.operationId === operationId);
    if (!entry) throw new Error(`unknown operation ${operationId}`);
    const path = entry.path.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(params[k]));
    const h = { ...headers };
    if (token) h.Authorization = `Bearer ${world.tokens[token].raw}`;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const ctrl = new AbortController();
    const res = await fetch(`${base}${path}${query}`, {
      method: entry.method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, signal: ctrl.signal,
    });
    const out = { status: res.status, contentType: res.headers.get('content-type'), headers: Object.fromEntries(res.headers) };
    if (stream) {
      const { value } = await res.body.getReader().read();
      out.body = new TextDecoder().decode(value);
      ctrl.abort();
    } else {
      const text = await res.text();
      out.text = text;
      try { out.body = text ? JSON.parse(text) : null; } catch { out.body = text; }
    }
    return out;
  }

  /** Call, expect the status, validate against the document, record coverage. */
  async function expectContract(operationId, status, opts) {
    const res = await call(operationId, opts);
    if (res.status !== status) {
      throw new Error(`${operationId}: expected ${status}, got ${res.status}: ${String(res.text || res.body).slice(0, 300)}`);
    }
    const errors = (opts?.token?.startsWith('addOn') ? strict : v).validateResponse(operationId, res);
    if (errors.length) throw new Error(`${operationId} ${status} does not match the document:\n  ${errors.join('\n  ')}`);
    // A documented operation is never on its way out.
    if (res.headers.deprecation) throw new Error(`${operationId} ${status} answered with a Deprecation header`);
    seen.add(`${operationId} ${status}`);
    return res;
  }

  const b = (name) => String(world.bottles[name]._id);

  test('server: health and this document', async () => {
    await expectContract('getHealth', 200);
    const res = await expectContract('getOpenApiDocument', 200);
    expect(res.body.info.version).toBe(doc.info.version);
    expect(res.body.paths).toEqual(doc.paths);
    expect(res.headers['access-control-allow-origin']).toBe('*');
  });

  test('the document and its page for crawlers follow the add-ons flag, also from a text that is kept', async () => {
    try {
      for (const state of ['off', 'everyone', 'beta', 'off']) {
        featureFlags.set({ addOns: { state } });
        const res = await expectContract('getOpenApiDocument', 200);
        expect([state, res.body]).toEqual([state, JSON.parse(JSON.stringify(buildOpenApiDocument({ version, addOns: state })))]);
        const page = await (await fetch(`${base}/api/og/developers`)).text();
        expect([state, page.includes('id="getInventory"'), page.includes('id="checkWine"')]).toEqual([state, true, state !== 'off']);
      }
    } finally {
      featureFlags.set({ addOns: { state: 'beta' } });
    }
  });

  test('inventory: 200, then 304 for its ETag, refusals', async () => {
    const first = await expectContract('getInventory', 200, { token: 'read' });
    expect(first.headers.etag).toMatch(/^W\/".+"$/);
    expect(first.headers['cache-control']).toBe('no-store');
    // The fixtures' shape: own + shared cellar, bottles still in them only.
    expect(first.body.cellars.map((c) => c.role).sort()).toEqual(['editor', 'owner']);
    const ids = first.body.bottles.map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining([b('b1'), b('b4'), b('bobs')]));
    expect(ids).not.toContain(b('drunk'));
    expect(ids).not.toContain(b('ordered'));
    const placed = first.body.bottles.find((x) => x.id === b('b1'));
    expect(placed.location).toMatchObject({ position: 5, shelf: 2, row: 1, col: 2, wall: null });
    // A bottle in a wall rack: its box and the spot in it.
    expect(first.body.bottles.find((x) => x.id === b('cleared')).location).toMatchObject({
      position: 5, shelf: null, row: null, col: null,
      wall: { box: 'A1', kind: 'x', section: 'left', slot: 2, row: null, col: null },
    });
    expect(placed.personal).toEqual([expect.objectContaining({ key: 'Closure', value: 'cork', level: 'bottle', by: 'alice' })]);
    const wine = first.body.wines[String(world.wines.red._id)];
    expect(wine.profile).not.toHaveProperty('description');
    // The sweetness style in its documented shape, never the stored one.
    expect(wine.sweetnessStyle).toEqual(STYLE);
    expect(first.body.wines[String(world.wines.white._id)].sweetnessStyle).toBeNull();
    // The category each record reads as, and what it rests on.
    expect(wine).toMatchObject({ sweetnessCategory: 'dry', sweetnessCategoryBasis: 'style' });
    expect(first.body.wines[String(world.wines.white._id)]).toMatchObject({ sweetnessCategory: 'dry', sweetnessCategoryBasis: 'label' });

    await expectContract('getInventory', 304, { token: 'read', headers: { 'If-None-Match': first.headers.etag } });
    await expectContract('getInventory', 401, { token: 'revoked' });
    await expectContract('getInventory', 403, { token: 'consume' });

    // include=consumed: the drunk bottle joins in the same shape; on order stays out; its own tag.
    const all = await expectContract('getInventory', 200, { token: 'read', query: '?include=consumed' });
    expect(all.headers.etag).not.toBe(first.headers.etag);
    const allIds = all.body.bottles.map((x) => x.id);
    expect(allIds).toEqual(expect.arrayContaining([...ids, b('drunk')]));
    expect(allIds).not.toContain(b('ordered'));
    expect(all.body.bottles.find((x) => x.id === b('drunk'))).toMatchObject({
      status: 'drank', maturity: null, location: null, consumed: { at: expect.any(String) },
    });
    expect(first.body.bottles.every((x) => x.status === 'active' && x.consumed === null)).toBe(true);
    expect(first.body).not.toHaveProperty('consumedTotal');
    const leftCount = all.body.bottles.filter((x) => x.status !== 'active').length;
    expect(all.body).toMatchObject({ consumedTotal: leftCount, consumedTruncated: false });
    await expectContract('getInventory', 400, { token: 'read', query: '?include=everything' });
  });

  test('inventory: the per-user limiter answers a documented 429', async () => {
    let res;
    for (let i = 0; i < 61; i += 1) {
      res = await call('getInventory', { token: 'carolRead' });
      if (res.status === 429) break;
    }
    expect(res.status).toBe(429);
    expect(v.validateResponse('getInventory', res)).toEqual([]);
    seen.add('getInventory 429');
  });

  test('event stream: opens with retry and ready', async () => {
    const res = await expectContract('streamEvents', 200, { token: 'read', headers: { Accept: 'text/event-stream' }, stream: true });
    expect(res.body.startsWith('retry: 5000\n\nevent: ready\n')).toBe(true);
    await expectContract('streamEvents', 401, { token: 'revoked', stream: false });
    await expectContract('streamEvents', 403, { token: 'consume' });
  });

  test('whoami', async () => {
    const res = await expectContract('whoAmI', 200, { token: 'read' });
    expect(res.body).toEqual({ id: String(world.users.alice._id) });
    await expectContract('whoAmI', 401, { token: 'revoked' });
    await expectContract('whoAmI', 403, { token: 'consume' });
  });

  test('cellars', async () => {
    const res = await expectContract('listCellars', 200, { token: 'read' });
    expect(res.body.cellars.map((c) => c.userRole).sort()).toEqual(['editor', 'owner']);
    await expectContract('listCellars', 401, { token: 'revoked' });
    await expectContract('listCellars', 403, { token: 'write' });
  });

  test('bottles: list, filters, one bottle', async () => {
    const page = await expectContract('listBottles', 200, { token: 'read', query: '?limit=2&offset=1' });
    expect(page.body.bottles).toMatchObject({ limit: 2, skip: 1, count: 2 });
    await expectContract('listBottles', 200, { token: 'read', query: '?maturity=late,declining' });
    await expectContract('listBottles', 200, { token: 'read', query: '?status=consumed&sort=-vintage' });
    const dry = await expectContract('listBottles', 200, { token: 'read', query: '?sweetnessCategory=dry' });
    expect(dry.body.bottles.items.length).toBeGreaterThan(0);
    expect(dry.body.bottles.items.every((x) => x.wineDefinition.sweetnessCategory === 'dry')).toBe(true);
    const sweet = await expectContract('listBottles', 200, { token: 'read', query: '?sweetnessCategory=sweet,not-stated' });
    expect(sweet.body.bottles.total).toBe(0);
    await expectContract('listBottles', 401, { token: 'revoked' });
    await expectContract('listBottles', 403, { token: 'consume' });

    const one = await expectContract('getBottle', 200, { token: 'read', params: { bottleId: b('b1') } });
    expect(one.body.rackInfo).toMatchObject({ position: 5 });
    // The sweetness style in its documented shape on the list (a lean read) and
    // the detail (a toObject() copy) alike.
    expect(one.body.bottle.wineDefinition.sweetnessStyle).toEqual(STYLE);
    expect(one.body.bottle.wineDefinition).toMatchObject({ sweetnessCategory: 'dry', sweetnessCategoryBasis: 'style' });
    const all = await expectContract('listBottles', 200, { token: 'read' });
    const listed = all.body.bottles.items.find((x) => x._id === b('b1'));
    expect(listed.wineDefinition.sweetnessStyle).toEqual(STYLE);
    expect(all.body.bottles.items.find((x) => x._id === b('b3')).wineDefinition.sweetnessStyle).toBeNull();
    await expectContract('getBottle', 200, { token: 'read', params: { bottleId: b('b4') } });
    const cleared = await expectContract('getBottle', 200, { token: 'read', params: { bottleId: b('cleared') } });
    expect(cleared.body.bottle).toMatchObject({ location: null, notes: null, purchaseLocation: null });
    expect(cleared.body.rackInfo).toMatchObject({
      rackName: 'Cellar wall', position: 5, wall: { box: 'A1', kind: 'x', section: 'left', slot: 2, row: null, col: null },
    });
    await expectContract('getBottle', 401, { token: 'revoked', params: { bottleId: b('b1') } });
    await expectContract('getBottle', 403, { token: 'consume', params: { bottleId: b('b1') } });
    await expectContract('getBottle', 404, { token: 'read', params: { bottleId: ID_ZERO } });
  });

  test('racks', async () => {
    const home = String(world.cellars.home._id);
    const res = await expectContract('listRacks', 200, { token: 'read', query: `?cellar=${home}&summary=1` });
    expect(res.body.racks.map((r) => r.type).sort()).toEqual(['cabinet', 'grid', 'wall']);
    await expectContract('listRacks', 400, { token: 'read', query: `?cellar=${home}` });
    await expectContract('listRacks', 401, { token: 'revoked', query: `?cellar=${home}&summary=1` });
    await expectContract('listRacks', 403, { token: 'consume', query: `?cellar=${home}&summary=1` });
    await expectContract('listRacks', 404, { token: 'carolRead', query: `?cellar=${home}&summary=1` });
  });

  test('statistics, also for an account with no cellars', async () => {
    const res = await expectContract('getStatsOverview', 200, { token: 'read' });
    expect(res.body.stats.urgencyLadder.map((u) => u.id)).toContain(b('late'));
    await expectContract('getStatsOverview', 200, { token: 'carolRead' });
    await expectContract('getStatsOverview', 401, { token: 'revoked' });
    await expectContract('getStatsOverview', 403, { token: 'consume' });
  });

  test('notifications', async () => {
    const list = await expectContract('listNotifications', 200, { token: 'read' });
    expect(list.body.unreadCount).toBe(1);
    await expectContract('listNotifications', 401, { token: 'revoked' });
    await expectContract('listNotifications', 403, { token: 'consume' });
    const probe = await expectContract('getUnreadCount', 200, { token: 'read' });
    expect(probe.body.newestId).toBe(String(list.body.notifications[0]._id));
    await expectContract('getUnreadCount', 401, { token: 'revoked' });
    await expectContract('getUnreadCount', 403, { token: 'consume' });
  });

  test('consume: once, never twice with ifActive, refusals', async () => {
    const id = b('consumable');
    const res = await expectContract('consumeBottle', 200, {
      token: 'consume', params: { bottleId: id }, body: { reason: 'drank', rating: 4, consumedRatingScale: '5', note: 'Lovely', ifActive: true },
    });
    expect(res.body.bottle.status).toBe('drank');
    const again = await expectContract('consumeBottle', 409, { token: 'consume', params: { bottleId: id }, body: { ifActive: true } });
    expect(again.body.code).toBe('state_changed');
    await expectContract('consumeBottle', 400, { token: 'consume', params: { bottleId: b('b3') }, body: { reason: 'lost' } });
    await expectContract('consumeBottle', 401, { token: 'revoked', params: { bottleId: b('b3') }, body: {} });
    await expectContract('consumeBottle', 403, { token: 'read', params: { bottleId: b('b3') }, body: {} });
    await expectContract('consumeBottle', 404, { token: 'consume', params: { bottleId: ID_ZERO }, body: {} });
  });

  // The three moves run in this order on one world: the grid starts with b2 in
  // slot 4 and the fridge with b1 in slot 5; b3 and `late` are in no rack.
  test('place: a free slot, a move from another rack, an occupied slot, refusals', async () => {
    const home = String(world.cellars.home._id);
    const grid = String(world.racks.grid._id);
    const fridge = String(world.racks.fridge._id);
    const slot = (position) => ({ rackId: grid, position });

    const placed = await expectContract('placeBottle', 200, { token: 'write', params: slot(1), body: { bottleId: b('b3'), expectOccupant: null } });
    expect(placed.body.displaced).toBeNull();
    // The summary form: a slot carries the bottle's id, never the bottle.
    expect(placed.body.rack.slots.map((s) => [s.position, s.bottle]).sort()).toEqual([[1, b('b3')], [4, b('b2')]]);

    // A bottle sits in one slot: placed in the grid, b1 has left the fridge.
    await expectContract('placeBottle', 200, { token: 'write', params: slot(2), body: { bottleId: b('b1') } });
    const racks = await call('listRacks', { token: 'read', query: `?cellar=${home}&summary=1` });
    expect(racks.body.racks.find((r) => r._id === fridge).slots).toEqual([]);

    // An occupied slot: refused when the caller expected it free, else the
    // bottle there leaves the rack and is named.
    const refused = await expectContract('placeBottle', 409, { token: 'write', params: slot(4), body: { bottleId: b('late'), expectOccupant: null } });
    expect(refused.body.code).toBe('slot_changed');
    const swapped = await expectContract('placeBottle', 200, { token: 'write', params: slot(4), body: { bottleId: b('late') } });
    expect(swapped.body.displaced).toBe(b('b2'));

    await expectContract('placeBottle', 400, { token: 'write', params: slot(99), body: { bottleId: b('b2') } });
    await expectContract('placeBottle', 400, { token: 'write', params: slot(3), body: { bottleId: b('ordered') } });
    await expectContract('placeBottle', 400, { token: 'write', params: slot(3), body: { bottleId: b('drunk') } });
    await expectContract('placeBottle', 401, { token: 'revoked', params: slot(3), body: { bottleId: b('b2') } });
    await expectContract('placeBottle', 403, { token: 'read', params: slot(3), body: { bottleId: b('b2') } });
    await expectContract('placeBottle', 404, { token: 'write', params: { rackId: ID_ZERO, position: 3 }, body: { bottleId: b('b2') } });
    // A bottle of another cellar reads like one that does not exist.
    await expectContract('placeBottle', 404, { token: 'write', params: slot(3), body: { bottleId: b('bobs') } });

    // A slot number too long to be one is outside the documented path: 403,
    // and slot 1 keeps its bottle.
    await expectContract('placeBottle', 403, { token: 'write', params: slot('1000000000000000000000'), body: { bottleId: b('b2'), expectOccupant: null } });
    const after = await call('listRacks', { token: 'read', query: `?cellar=${home}&summary=1` });
    expect(after.body.racks.find((r) => r._id === grid).slots.find((s) => s.position === 1).bottle).toBe(b('b3'));

    // Bob's racks: one in a cellar alice only views (403), one she cannot see (404, like a rack that does not exist).
    const Cellar = require('../models/Cellar');
    const Rack = require('../models/Rack');
    const bob = world.users.bob._id;
    const viewed = await Cellar.create({ name: 'Viewed', user: bob, members: [{ user: world.users.alice._id, role: 'viewer' }] });
    const hidden = await Cellar.create({ name: 'Hidden', user: bob });
    const rackIn = async (cellar) => String((await Rack.create({ cellar: cellar._id, user: bob, name: 'Shelf', type: 'grid', rows: 1, cols: 2 }))._id);
    await expectContract('placeBottle', 403, { token: 'write', params: { rackId: await rackIn(viewed), position: 1 }, body: { bottleId: b('b2') } });
    await expectContract('placeBottle', 404, { token: 'write', params: { rackId: await rackIn(hidden), position: 1 }, body: { bottleId: b('b2') } });
  });

  test('unplace: the bottle leaves the slot, an empty slot is fine, refusals', async () => {
    const grid = String(world.racks.grid._id);
    const slot = (position) => ({ rackId: grid, position });

    const out = await expectContract('unplaceBottle', 200, { token: 'write', params: slot(1), query: `?expect=${b('b3')}` });
    expect(out.body.removed).toBe(b('b3'));
    expect(out.body.rack.slots.map((s) => s.position).sort()).toEqual([2, 4]);
    const empty = await expectContract('unplaceBottle', 200, { token: 'write', params: slot(1) });
    expect(empty.body.removed).toBeNull();

    // Slot 2 holds b1, not the bottle the caller expected.
    const refused = await expectContract('unplaceBottle', 409, { token: 'write', params: slot(2), query: `?expect=${b('b3')}` });
    expect(refused.body.code).toBe('slot_changed');
    // The grid has six slots.
    await expectContract('unplaceBottle', 400, { token: 'write', params: slot(99) });
    await expectContract('unplaceBottle', 401, { token: 'revoked', params: slot(2) });
    await expectContract('unplaceBottle', 403, { token: 'consume', params: slot(2) });
    await expectContract('unplaceBottle', 404, { token: 'write', params: { rackId: ID_ZERO, position: 2 } });
  });

  test('move: to another cellar of your own or one you edit, out of its rack; refusals', async () => {
    const Cellar = require('../models/Cellar');
    const attic = String((await Cellar.create({ name: 'Attic', user: world.users.alice._id }))._id);
    const id = b('b1'); // in the grid, slot 2

    const res = await expectContract('moveBottle', 200, { token: 'write', params: { bottleId: id }, body: { toCellarId: attic } });
    // The wine as its id, like the consume answer.
    expect(res.body.bottle).toMatchObject({ _id: id, cellar: attic, status: 'active', wineDefinition: String(world.wines.red._id) });
    const after = await call('getBottle', { token: 'read', params: { bottleId: id } });
    expect(after.body.rackInfo).toBeNull();

    await expectContract('moveBottle', 400, { token: 'write', params: { bottleId: id }, body: { toCellarId: 'attic' } });
    await expectContract('moveBottle', 400, { token: 'write', params: { bottleId: id }, body: { toCellarId: attic } }); // already there
    await expectContract('moveBottle', 400, { token: 'write', params: { bottleId: id }, body: { toCellarId: 12345 } });
    await expectContract('moveBottle', 400, { token: 'write', params: { bottleId: b('drunk') }, body: { toCellarId: attic } });
    await expectContract('moveBottle', 401, { token: 'revoked', params: { bottleId: id }, body: { toCellarId: attic } });
    await expectContract('moveBottle', 403, { token: 'read', params: { bottleId: id }, body: { toCellarId: attic } });
    await expectContract('moveBottle', 404, { token: 'write', params: { bottleId: ID_ZERO }, body: { toCellarId: attic } });

    // An editor of a shared cellar moves its bottles out, and back in. A
    // bottle belongs to the owner of the cellar it is in (read from the
    // database: the owner is not part of the documented answer).
    const Bottle = require('../models/Bottle');
    const ownerOf = async (id) => String((await Bottle.findById(id).select('user').lean()).user);
    const shared = String(world.cellars.shared._id);
    const out = await expectContract('moveBottle', 200, { token: 'write', params: { bottleId: b('bobs') }, body: { toCellarId: attic } });
    expect(out.body.bottle).toMatchObject({ _id: b('bobs'), cellar: attic });
    expect(await ownerOf(b('bobs'))).toBe(String(world.users.alice._id));
    const back = await expectContract('moveBottle', 200, { token: 'write', params: { bottleId: b('bobs') }, body: { toCellarId: shared } });
    expect(back.body.bottle).toMatchObject({ _id: b('bobs'), cellar: shared });
    expect(await ownerOf(b('bobs'))).toBe(String(world.users.bob._id));

    // A viewer moves nothing: a bottle out of the cellar is refused, and the
    // cellar as a destination reads like one that does not exist.
    const bob = world.users.bob._id;
    const viewed = await Cellar.create({ name: 'Viewed for moves', user: bob, members: [{ user: world.users.alice._id, role: 'viewer' }] });
    const viewedBottle = String((await Bottle.create({ user: bob, cellar: viewed._id, wineDefinition: world.wines.white._id, vintage: '2021' }))._id);
    await expectContract('moveBottle', 403, { token: 'write', params: { bottleId: viewedBottle }, body: { toCellarId: attic } });
    await expectContract('moveBottle', 404, { token: 'write', params: { bottleId: id }, body: { toCellarId: String(viewed._id) } });
  });

  /** How many adds to a cellar the audit log says came through the API. A row is written after the answer, so ask until `wanted` are there. */
  const auditedAdds = async (cellar, wanted) => {
    const count = () => require('../models/AuditLog').countDocuments({ action: 'bottle.add', 'resource.cellarId': cellar, 'detail.via': 'api' });
    for (let i = 0; i < 100 && (await count()) < wanted; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    return count();
  };

  // Adds go to a cellar of their own, so no other case's counts move.
  test('add: by id, by description, a new wine that waits, candidates, the daily allowance, a replay; refusals', async () => {
    const contributionReview = require('../config/contributionReview');
    const Cellar = require('../models/Cellar');
    const Bottle = require('../models/Bottle');
    const WineDefinition = require('../models/WineDefinition');
    const IdempotencyRecord = require('../models/IdempotencyRecord');
    const rateLimitsConfig = require('../config/rateLimits');
    const alice = world.users.alice._id;
    const box = String((await Cellar.create({ name: 'Import box', user: alice }))._id);
    const red = String(world.wines.red._id);
    const key = (n) => ({ 'Idempotency-Key': `contract-add-${String(n).padStart(8, '0')}` });
    // The ledger's unique (user, key) index is what makes a repeat a replay.
    // The models start building their indexes on connect and the suite drops
    // the database just after, so build this one as production has it.
    await IdempotencyRecord.createIndexes();
    // The adds come from an address of their own, like a program on another
    // machine: the per-address write limiter counts them apart from the cases
    // around them.
    const PROGRAM = { 'X-Forwarded-For': '203.0.113.7' };
    const add = (status, { headers = {}, ...opts }) => expectContract('addBottle', status, { ...opts, headers: { ...PROGRAM, ...headers } });
    const tryAdd = ({ headers = {}, ...opts }) => call('addBottle', { ...opts, headers: { ...PROGRAM, ...headers } });

    // By id: the wine as the registry has it.
    const byId = await add(201, {
      token: 'write', headers: key(1), body: { cellar: box, wineDefinition: red, vintage: '2016', price: 395, currency: 'SEK' },
    });
    expect(byId.body.bottle).toMatchObject({ cellar: box, wineDefinition: red, vintage: '2016', status: 'active' });
    expect(byId.body.wine).toEqual({
      _id: red, name: 'Château Exemple', producer: 'Château Exemple', created: false, waitsForCheck: false, url: expect.stringMatching(/^https?:\/\/[^/]+\/wines\/.+/),
    });

    // The same key again: the first answer, and still one bottle.
    const replay = await tryAdd({
      token: 'write', headers: key(1), body: { cellar: box, wineDefinition: red, vintage: '2016', price: 395, currency: 'SEK' },
    });
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.bottle._id).toBe(byId.body.bottle._id);
    expect(await Bottle.countDocuments({ cellar: box })).toBe(1);
    // The same key for another bottle: refused, never answered with the first.
    await add(422, {
      token: 'write', headers: key(1), body: { cellar: box, wineDefinition: red, vintage: '2017', price: 395, currency: 'SEK' },
    });
    expect(await Bottle.countDocuments({ cellar: box })).toBe(1);

    // A size by its name; the fields a token may not send are dropped (the
    // bottle is not added to history, gets no barcode and no occasion).
    const sized = await add(201, {
      token: 'write',
      body: { cellar: box, wineDefinition: red, bottleSize: 'Magnum', addToHistory: true, consumedReason: 'drank', barcode: '7310000000001', occasion: 'Party' },
    });
    expect(sized.body.bottle).toMatchObject({ bottleSize: '1500ml', status: 'active' });
    const sizedRow = await Bottle.findById(sized.body.bottle._id).lean();
    expect(sizedRow.barcode ?? null).toBeNull();
    expect(sizedRow.occasion ?? null).toBeNull();
    await add(400, { token: 'write', body: { cellar: box, wineDefinition: red, bottleSize: 'a big one' } });

    // By description of a wine the registry has: that wine, nothing created.
    const described = await add(201, {
      token: 'write',
      body: { cellar: box, newWine: { name: 'Château Exemple', producer: 'Château Exemple', country: 'France', appellation: 'Pauillac', type: 'red' }, vintage: '2018' },
    });
    expect(described.body.wine).toMatchObject({ _id: red, created: false });

    // A wine the registry does not have: created, stamped 'api', waiting for
    // a curator's check, and nothing the token did not document is kept.
    const fresh = await add(201, {
      token: 'write',
      body: {
        cellar: box, vintage: '2021', personalData: [{ key: 'Closure', value: 'screwcap' }],
        newWine: { name: 'Clos Nouveau', producer: 'Domaine Nouveau', country: 'France', type: 'white', draft: true, category: 'other' },
      },
    });
    expect(fresh.body.wine).toMatchObject({ name: 'Clos Nouveau', producer: 'Domaine Nouveau', created: true, waitsForCheck: true, url: null });
    const minted = await WineDefinition.findById(fresh.body.wine._id).lean();
    expect(minted).toMatchObject({ createdVia: 'api', uncheckedIdentity: true, pendingIdentity: true });
    expect(minted.draft).not.toBe(true);
    expect(minted.nonWine).not.toBe(true);
    // The creator sees it; another member does not.
    expect((await call('getBottle', { token: 'read', params: { bottleId: fresh.body.bottle._id } })).status).toBe(200);
    const bobs = await tryAdd({
      token: 'bobWrite', body: { cellar: String(world.cellars.shared._id), wineDefinition: fresh.body.wine._id },
    });
    expect(bobs.status).toBe(404);

    // The same identity with a sweetness stated on one side only: the
    // registry's wine is offered, and nothing is added. "None of them" then
    // creates the wine, under the same key: a candidates answer holds none.
    const before = await Bottle.countDocuments({ cellar: box });
    const offered = await add(200, {
      token: 'write', headers: key(3), body: { cellar: box, newWine: { name: 'Exemple Blanc', producer: 'Domaine Exemple', country: 'France' } },
    });
    expect(offered.body.candidates.map((c) => c.wine._id)).toEqual([String(world.wines.white._id)]);
    expect(await Bottle.countDocuments({ cellar: box })).toBe(before);
    const confirmed = await add(201, {
      token: 'write', headers: key(3), body: { cellar: box, newWine: { name: 'Exemple Blanc', producer: 'Domaine Exemple', country: 'France', confirmCreate: true } },
    });
    expect(confirmed.body.wine).toMatchObject({ created: true, waitsForCheck: true });
    expect(confirmed.body.wine._id).not.toBe(String(world.wines.white._id));

    // A price or a purchase day the bottle cannot store is refused before a
    // wine is created for it.
    await add(400, { token: 'write', body: { cellar: box, newWine: { name: 'Prix Faux', producer: 'Domaine Nouveau', country: 'France' }, price: '395,00' } });
    await add(400, { token: 'write', body: { cellar: box, newWine: { name: 'Prix Faux', producer: 'Domaine Nouveau', country: 'France' }, purchaseDate: '2026-02-31' } });
    expect(await WineDefinition.countDocuments({ name: 'Prix Faux' })).toBe(0);

    // On a server that does not review contributions, the wine is published
    // as created, and a wine sent without a type has none.
    const review = contributionReview.get();
    try {
      contributionReview.set({ enabled: false });
      const open = await add(201, {
        token: 'write', body: { cellar: box, newWine: { name: 'Clos Ouvert', producer: 'Domaine Nouveau', country: 'France' } },
      });
      expect(open.body.wine).toMatchObject({ created: true, waitsForCheck: false });
      const openRow = await WineDefinition.findById(open.body.wine._id).lean();
      expect(openRow.createdVia).toBe('api');
      expect(openRow.uncheckedIdentity).not.toBe(true);
      expect(openRow.type ?? null).toBeNull();
    } finally {
      contributionReview.set(review);
    }

    // The allowance: with one new wine a day, today's is used up. A
    // description that would create one is refused until the next UTC day; a
    // wine the registry has is still added.
    const saved = JSON.parse(JSON.stringify(rateLimitsConfig.get()));
    try {
      rateLimitsConfig.set({ ...saved, apiWines: { dailyMax: 1 } });
      const limited = await add(429, {
        token: 'write', headers: key(2), body: { cellar: box, newWine: { name: 'Cuvée Interdite', producer: 'Domaine Nouveau', country: 'France' } },
      });
      expect(limited.body).toMatchObject({ code: 'new_wine_limit', limit: 1 });
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      expect(await WineDefinition.countDocuments({ name: 'Cuvée Interdite' })).toBe(0);
      // A 429 does not hold the key: the same request later runs for real.
      expect(await IdempotencyRecord.countDocuments({ key: key(2)['Idempotency-Key'] })).toBe(0);
      // A confirmed create is no way past the allowance.
      await add(429, {
        token: 'write', body: { cellar: box, newWine: { name: 'Cuvée Interdite', producer: 'Domaine Nouveau', country: 'France', confirmCreate: true } },
      });
      await add(201, {
        token: 'write', body: { cellar: box, newWine: { name: 'Château Exemple', producer: 'Château Exemple', country: 'France', appellation: 'Pauillac' } },
      });
      rateLimitsConfig.set({ ...saved, apiWines: { dailyMax: 0 } });
      const none = await add(429, {
        token: 'write', body: { cellar: box, newWine: { name: 'Cuvée Interdite', producer: 'Domaine Nouveau', country: 'France' } },
      });
      expect(none.body).toMatchObject({ code: 'new_wine_limit', limit: 0 });
      // Waiting will not help: no Retry-After.
      expect(none.headers['retry-after']).toBeUndefined();
    } finally {
      rateLimitsConfig.set(saved);
    }

    // A key still being answered, and a key used for another request.
    await IdempotencyRecord.create({ user: alice, key: 'contract-add-inflight', method: 'POST', path: '/api/bottles', status: null });
    await add(409, {
      token: 'write', headers: { 'Idempotency-Key': 'contract-add-inflight' }, body: { cellar: box, wineDefinition: red },
    });
    await IdempotencyRecord.create({ user: alice, key: 'contract-add-elsewhere', method: 'POST', path: `/api/bottles/${b('b3')}/consume`, status: 200, body: {} });
    await add(422, {
      token: 'write', headers: { 'Idempotency-Key': 'contract-add-elsewhere' }, body: { cellar: box, wineDefinition: red },
    });

    await add(400, { token: 'write', body: { cellar: box } });
    await add(400, { token: 'write', body: { cellar: 'box', wineDefinition: red } });
    await add(400, { token: 'write', body: { cellar: box, wineDefinition: red, newWine: { name: 'X', country: 'France' } } });
    await add(400, { token: 'write', body: { cellar: box, wineDefinition: red, vintage: 'soon' } });
    await add(401, { token: 'revoked', body: { cellar: box, wineDefinition: red } });
    await add(403, { token: 'read', body: { cellar: box, wineDefinition: red } });
    await add(403, { token: 'consume', body: { cellar: box, wineDefinition: red } });
    // A cellar alice only views: refused before any registry work.
    const viewed = await Cellar.create({ name: 'Viewed for adds', user: world.users.bob._id, members: [{ user: alice, role: 'viewer' }] });
    await add(403, {
      token: 'write', body: { cellar: String(viewed._id), newWine: { name: 'Never Minted', producer: 'Nobody', country: 'France' } },
    });
    expect(await WineDefinition.countDocuments({ name: 'Never Minted' })).toBe(0);
    const noCellar = await add(404, { token: 'write', body: { cellar: ID_ZERO, wineDefinition: red } });
    const noWine = await add(404, { token: 'write', body: { cellar: box, wineDefinition: ID_ZERO } });
    expect([noCellar.body.code, noWine.body.code]).toEqual(['cellar_not_found', 'wine_not_found']);

    // Every add above was stamped 'api' in the audit log.
    const added = await Bottle.countDocuments({ cellar: box });
    expect(await auditedAdds(box, added)).toBe(added);
  });

  // Bob's adds, into a cellar of his own and from an address of their own:
  // his allowance of new wines is untouched by alice's adds above.
  test('bulk add: each bottle answered as alone, one allowance, a replay, a freed key; refusals', async () => {
    const Cellar = require('../models/Cellar');
    const Bottle = require('../models/Bottle');
    const WineDefinition = require('../models/WineDefinition');
    const IdempotencyRecord = require('../models/IdempotencyRecord');
    const rateLimitsConfig = require('../config/rateLimits');
    const { newWineAllowance, BULK_ADD_MAX } = require('../services/apiNewWines');
    const bob = world.users.bob._id;
    const crate = String((await Cellar.create({ name: 'Delivery crate', user: bob }))._id);
    const red = String(world.wines.red._id);
    const white = String(world.wines.white._id);
    const key = (n) => ({ 'Idempotency-Key': `contract-bulk-${String(n).padStart(8, '0')}` });
    await IdempotencyRecord.createIndexes();
    const PROGRAM = { 'X-Forwarded-For': '203.0.113.8' };
    const bulk = (status, { headers = {}, ...opts }) => expectContract('addBottles', status, { ...opts, headers: { ...PROGRAM, ...headers } });
    const tryBulk = ({ headers = {}, ...opts }) => call('addBottles', { ...opts, headers: { ...PROGRAM, ...headers } });
    const inCrate = () => Bottle.countDocuments({ cellar: crate });

    const body = {
      cellar: crate,
      bottles: [
        { wineDefinition: red, vintage: '2016', price: 395, currency: 'SEK' },
        { newWine: { name: 'Clos du Lot', producer: 'Domaine du Lot', country: 'France', type: 'red' }, vintage: '2020' },
        { newWine: { name: 'Clos du Lot Blanc', producer: 'Domaine du Lot', country: 'France' } },
        { newWine: { name: 'Château Exemple', producer: 'Château Exemple', country: 'France', appellation: 'Pauillac' }, vintage: '2019' },
        { newWine: { name: 'Exemple Blanc', producer: 'Domaine Exemple', country: 'France' } },
        { wineDefinition: red, bottleSize: 'a big one' },
        { wineDefinition: ID_ZERO },
        { wineDefinition: red, newWine: { name: 'X', country: 'France' } },
      ],
    };
    const saved = JSON.parse(JSON.stringify(rateLimitsConfig.get()));
    let first;
    try {
      // One new wine left today: the first bottle that creates one takes it.
      rateLimitsConfig.set({ ...saved, apiWines: { dailyMax: (await newWineAllowance(bob)).used + 1 } });
      first = await bulk(200, { token: 'bobWrite', headers: key(1), body });
    } finally {
      rateLimitsConfig.set(saved);
    }
    const r = first.body.results;
    expect(first.body.added).toBe(3);
    expect(r.map((x) => [x.index, x.status])).toEqual([[0, 201], [1, 201], [2, 429], [3, 201], [4, 200], [5, 400], [6, 404], [7, 400]]);
    // By id, as the single add answers it.
    expect(r[0].bottle).toMatchObject({ cellar: crate, wineDefinition: red, vintage: '2016', status: 'active' });
    expect(r[0].wine).toEqual({ _id: red, name: 'Château Exemple', producer: 'Château Exemple', created: false, waitsForCheck: false, url: expect.any(String) });
    // A wine the registry does not have: created, stamped 'api', waiting for a check.
    expect(r[1].wine).toMatchObject({ name: 'Clos du Lot', created: true, waitsForCheck: true });
    expect(await WineDefinition.findById(r[1].wine._id).lean()).toMatchObject({ createdVia: 'api', uncheckedIdentity: true, createdBy: bob });
    // The allowance it used up is the batch's: the next new wine is refused,
    // a wine the registry has is still added.
    expect(r[2]).toMatchObject({ code: 'new_wine_limit', retryAfter: expect.any(Number) });
    expect(r[2].retryAfter).toBeGreaterThan(0);
    expect(await WineDefinition.countDocuments({ name: 'Clos du Lot Blanc' })).toBe(0);
    expect(r[3].wine).toMatchObject({ _id: red, created: false });
    // Close to a wine the registry has: offered, nothing added.
    expect(r[4].candidates.map((c) => c.wine._id)).toEqual([white]);
    expect(r[5].error).toMatch(/bottleSize/);
    expect(r[6]).toEqual({ index: 6, status: 404, error: 'Wine definition not found', code: 'wine_not_found' });
    expect(r[7].error).toBe('Provide wineDefinition or newWine, not both');
    expect(await inCrate()).toBe(3);

    // The same call with the same key: the first answer, nothing added twice.
    const replay = await tryBulk({ token: 'bobWrite', headers: key(1), body });
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(first.body);
    expect(await inCrate()).toBe(3);
    // The same key for the bottles sent again: refused, so it needs a new one.
    await bulk(422, { token: 'bobWrite', headers: key(1), body: { cellar: crate, bottles: [{ wineDefinition: white }] } });

    // The bottle that was offered candidates, sent again with the right wine.
    const chosen = await bulk(200, { token: 'bobWrite', headers: key(2), body: { cellar: crate, bottles: [{ wineDefinition: white }] } });
    expect(chosen.body).toMatchObject({ added: 1, results: [{ index: 0, status: 201, wine: { _id: white, created: false } }] });
    expect(await inCrate()).toBe(4);

    // A call that added nothing frees its key: the corrected call may carry it.
    const nothing = await bulk(200, { token: 'bobWrite', headers: key(3), body: { cellar: crate, bottles: [{ wineDefinition: red, vintage: 'soon' }] } });
    expect(nothing.body).toMatchObject({ added: 0, results: [{ index: 0, status: 400 }] });
    expect(await IdempotencyRecord.countDocuments({ key: key(3)['Idempotency-Key'] })).toBe(0);
    const corrected = await bulk(200, { token: 'bobWrite', headers: key(3), body: { cellar: crate, bottles: [{ wineDefinition: red, vintage: '2017' }] } });
    expect(corrected.body.added).toBe(1);
    expect(await inCrate()).toBe(5);

    // A key still being answered, and a key used for another request.
    await IdempotencyRecord.create({ user: bob, key: 'contract-bulk-inflight', method: 'POST', path: '/api/bottles/bulk-add', status: null });
    await bulk(409, { token: 'bobWrite', headers: { 'Idempotency-Key': 'contract-bulk-inflight' }, body: { cellar: crate, bottles: [{ wineDefinition: red }] } });
    await IdempotencyRecord.create({ user: bob, key: 'contract-bulk-elsewhere', method: 'POST', path: '/api/bottles', status: 201, body: {} });
    await bulk(422, { token: 'bobWrite', headers: { 'Idempotency-Key': 'contract-bulk-elsewhere' }, body: { cellar: crate, bottles: [{ wineDefinition: red }] } });

    // Refusals of the whole call, before any bottle.
    const one = [{ wineDefinition: red }];
    await bulk(400, { token: 'bobWrite', body: { bottles: one } });
    await bulk(400, { token: 'bobWrite', body: { cellar: 'crate', bottles: one } });
    await bulk(400, { token: 'bobWrite', body: { cellar: crate, bottles: [] } });
    await bulk(400, { token: 'bobWrite', body: { cellar: crate, bottles: Array.from({ length: BULK_ADD_MAX + 1 }, () => ({ wineDefinition: red })) } });
    await bulk(400, { token: 'bobWrite', body: { cellar: crate, bottles: [{ wineDefinition: red }, 'magnum'] } });
    await bulk(401, { token: 'revoked', body: { cellar: crate, bottles: one } });
    await bulk(403, { token: 'bobRead', body: { cellar: crate, bottles: one } });
    // A cellar bob only views: refused before any registry work.
    const viewed = await Cellar.create({ name: 'Viewed for bulk adds', user: world.users.alice._id, members: [{ user: bob, role: 'viewer' }] });
    await bulk(403, { token: 'bobWrite', body: { cellar: String(viewed._id), bottles: [{ newWine: { name: 'Never Minted Either', producer: 'Nobody', country: 'France' } }] } });
    expect(await WineDefinition.countDocuments({ name: 'Never Minted Either' })).toBe(0);
    expect((await bulk(404, { token: 'bobWrite', body: { cellar: ID_ZERO, bottles: one } })).body.code).toBe('cellar_not_found');
    expect(await inCrate()).toBe(5);

    // Each bottle added has its own audit row, stamped 'api'.
    expect(await auditedAdds(crate, 5)).toBe(5);
  });

  // ── With an add-on's key ──────────────────────────────────────────────────

  describe('an add-on', () => {
    // Its server is one address for all its members; the write limiter counts it apart from the cases above.
    const ADDON_SERVER = { 'X-Forwarded-For': '203.0.113.9' };
    const ask = (operationId, status, { headers = {}, ...opts } = {}) => (
      expectContract(operationId, status, { token: 'addOn', ...opts, headers: { ...ADDON_SERVER, ...headers } }));
    const notAllowed = (right) => ({ error: `The member has not allowed this: ${right}`, code: 'addon_right_missing', right });
    const NEW = (name, over = {}) => ({ name, producer: 'Domaine Nouveau', country: 'France', type: 'red', ...over });
    // Close to a wine the registry has, and not sure to be it.
    const UNSURE = { name: 'Exemple Blanc', producer: 'Domaine Exemple', country: 'France' };
    const CANDIDATE_KEYS = ['score', 'wine._id', 'wine.appellation', 'wine.country._id', 'wine.country.name', 'wine.image', 'wine.name', 'wine.otherProducers', 'wine.producer', 'wine.region', 'wine.type'];
    const WINE_KEYS = ['wine._id', 'wine.created', 'wine.name', 'wine.producer', 'wine.url', 'wine.waitsForCheck'];
    let daves; let bobs; let red; let ardoise;

    beforeAll(async () => {
      daves = String(world.cellars.daves._id);
      bobs = String(world.cellars.bobAndDaves._id);
      red = String(world.wines.red._id);
      ardoise = String(world.addOn.wines.ardoise._id);
      await require('../models/IdempotencyRecord').createIndexes();
      await require('../models/AddOnUsageDay').createIndexes();
      // The text index, which finds the wines of a label while there is no Meilisearch.
      await require('../models/WineDefinition').createIndexes();
    });

    /** Run with a day's calls used up. */
    const usedUp = async (counters, run) => {
      const AddOnUsageDay = require('../models/AddOnUsageDay');
      const { utcDayKey } = require('../utils/utcDay');
      const today = { user: world.users.dave._id, clientId: world.addOn.clientId, day: utcDayKey(new Date()) };
      await AddOnUsageDay.updateOne(today, { $set: { ...counters, expiresAt: new Date(Date.now() + 86400000) } }, { upsert: true });
      try {
        await run();
      } finally {
        await AddOnUsageDay.deleteMany({});
      }
    };
    const pastLimit = (res, limit) => {
      expect(res.body).toEqual({ error: expect.any(String), code: 'addon_daily_limit', limit });
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    };
    /** A request of this add-on that is still being answered. */
    const inFlight = (key, path) => require('../models/IdempotencyRecord')
      .create({ user: world.users.dave._id, key: `${world.addOn.clientId}:${key}`, method: 'POST', path, status: null });

    test('who the member is, and what they allowed', async () => {
      const me = await ask('whoAmIAddOn', 200);
      expect(me.body).toStrictEqual({
        id: expect.any(String), sub: expect.any(String), clientId: expect.stringMatching(/^addon_/), username: 'dave', language: 'en', currency: 'USD', ratingScale: '5', rights: ['identity', ...REGISTRABLE_SCOPES],
      });
      expect(me.body.id).not.toBe(String(world.users.dave._id));
      expect(me.headers['cache-control']).toBe('no-store');
      expect((await ask('whoAmIAddOn', 200, { token: 'addOnIdentityOnly' })).body.rights).toEqual(['identity']);
      await ask('whoAmIAddOn', 401, { token: 'addOnExpired' });
      // A member's own token has whoAmI.
      await ask('whoAmIAddOn', 403, { token: 'read' });
    });

    test('the cellars the member owns or may edit, by name and role', async () => {
      const cellars = await ask('listAddOnCellars', 200);
      expect(cellars.body).toStrictEqual({ cellars: [{ _id: bobs, name: 'Bob and Dave', userRole: 'editor' }, { _id: daves, name: 'Dave\'s', userRole: 'owner' }] });
      expect(cellars.headers['cache-control']).toBe('no-store');
      expect((await ask('listAddOnCellars', 200, { token: 'addOnNewcomer' })).body).toStrictEqual({ cellars: [] });
      await ask('listAddOnCellars', 401, { token: 'addOnExpired' });
      expect((await ask('listAddOnCellars', 403, { token: 'addOnIdentityOnly' })).body).toEqual(notAllowed('bottles_add'));
    });

    test('add a bottle: only to a cellar the member owns or may edit, without what is theirs to decide, and told what the document lists', async () => {
      const key = { 'Idempotency-Key': 'contract-addon-000001' };
      const added = await ask('addBottle', 201, { headers: key, body: { cellar: daves, wineDefinition: red, vintage: '2016', price: 395, currency: 'SEK', notes: 'A gift' } });
      expect(keysIn(added.body)).toEqual([
        'bottle._id', 'bottle.bottleSize', 'bottle.cellar', 'bottle.createdAt', 'bottle.status', 'bottle.vintage', 'bottle.wineDefinition', ...WINE_KEYS,
      ]);
      const { description } = v.operations().find((o) => o.operationId === 'addBottle').op;
      for (const name of Object.keys(added.body.bottle)) expect(description.split('With an add-on\'s key')[1]).toContain(`\`${name}\``);
      // One he edits for bob is answered with the same fields: whose it is, is not among them.
      const shared = await ask('addBottle', 201, { body: { cellar: bobs, wineDefinition: red } });
      expect([keysIn(shared.body), shared.body.bottle.cellar]).toEqual([keysIn(added.body), bobs]);
      const again = await ask('addBottle', 422, { headers: key, body: { cellar: daves, wineDefinition: red } });
      expect(keysIn(again.body)).toEqual(['error']);
      await inFlight('contract-addon-000002', '/api/bottles');
      await ask('addBottle', 409, { headers: { 'Idempotency-Key': 'contract-addon-000002' }, body: { cellar: daves, wineDefinition: red } });

      const fresh = await ask('addBottle', 201, { body: { cellar: daves, newWine: NEW('Clos du Greffon') } });
      expect(fresh.body.wine).toMatchObject({ created: true, waitsForCheck: true, url: null });
      const offered = await ask('addBottle', 200, { body: { cellar: daves, newWine: UNSURE } });
      expect(keysIn(offered.body)).toEqual(CANDIDATE_KEYS.map((k) => `candidates[].${k}`));

      const refused = await ask('addBottle', 400, { body: { cellar: daves, wineDefinition: red, rating: 5 } });
      expect(refused.body).toEqual({ error: 'An add-on cannot send this field: rating', code: 'addon_field_refused', field: 'rating' });
      await ask('addBottle', 401, { token: 'addOnExpired', body: { cellar: daves, wineDefinition: red } });
      expect((await ask('addBottle', 403, { token: 'addOnIdentityOnly', body: { cellar: daves, wineDefinition: red } })).body).toEqual(notAllowed('bottles_add'));
      // A stranger's, and one that does not exist.
      for (const cellar of [String(world.cellars.home._id), ID_ZERO]) {
        expect((await ask('addBottle', 404, { body: { cellar, wineDefinition: red } })).body).toEqual({ error: 'Cellar not found', code: 'cellar_not_found' });
      }
      expect((await ask('addBottle', 404, { body: { cellar: daves, wineDefinition: ID_ZERO } })).body.code).toBe('wine_not_found');
      await usedUp({ adds: ADDON_LIMITS.addsPerDay }, async () => {
        pastLimit(await ask('addBottle', 429, { body: { cellar: daves, wineDefinition: red } }), ADDON_LIMITS.addsPerDay);
      });
      await usedUp({ newWines: ADDON_LIMITS.newWinesPerDay }, async () => {
        const none = await ask('addBottle', 429, { body: { cellar: daves, newWine: NEW('Clos de Trop') } });
        expect(none.body).toMatchObject({ code: 'new_wine_limit', limit: ADDON_LIMITS.newWinesPerDay });
      });
      // Adding many at once is for a personal token.
      expect((await call('addBottles', { token: 'addOn', headers: ADDON_SERVER, body: { cellar: daves, bottles: [{ wineDefinition: red }] } })).status).toBe(403);
    });

    test('add a wish: by id or by description, the same answer when it is there already; refusals', async () => {
      const key = { 'Idempotency-Key': 'contract-wish-0000001' };
      const wish = { wineDefinition: red, vintage: '2016', notes: 'Tasted in the shop', priority: 'high', shopUrl: 'https://shop.example/red' };
      const added = await ask('addToWishlist', 201, { headers: key, body: wish });
      expect(keysIn(added.body)).toEqual(['onWishlist', 'vintage', ...WINE_KEYS]);
      expect([added.body.vintage, added.body.wine._id]).toEqual(['2016', red]);
      expect((await ask('addToWishlist', 201, { body: { ...wish, priority: 'low' } })).body).toEqual(added.body);
      expect((await ask('addToWishlist', 201, { body: { wineDefinition: red } })).body.vintage).toBeNull();
      expect((await ask('addToWishlist', 201, { body: { newWine: NEW('Cuvée du Désir') } })).body.wine).toMatchObject({ created: true, waitsForCheck: true, url: null });
      // Every documented field is kept.
      const row = await require('../models/WishlistItem').findOne({ user: world.users.dave._id, vintage: '2016' }).lean();
      expect(row).toMatchObject({ notes: wish.notes, priority: 'high', shopUrl: wish.shopUrl });
      expect(Object.keys(doc.components.schemas.AddWishRequest.properties).sort()).toEqual([...Object.keys(wish), 'newWine'].sort());

      const offered = await ask('addToWishlist', 200, { body: { newWine: UNSURE } });
      expect(keysIn(offered.body)).toEqual(CANDIDATE_KEYS.map((k) => `candidates[].${k}`));

      await ask('addToWishlist', 400, { body: {} });
      await ask('addToWishlist', 400, { body: { wineDefinition: red, vintage: 'soon' } });
      expect((await ask('addToWishlist', 400, { body: { wineDefinition: red, shopUrl: 'javascript:alert(1)' } })).body.code).toBe('wishlist_shop_url_invalid');
      await ask('addToWishlist', 401, { token: 'addOnExpired', body: wish });
      expect((await ask('addToWishlist', 403, { token: 'addOnIdentityOnly', body: wish })).body).toEqual(notAllowed('wishlist_add'));
      // Not even the widest token of the member's own.
      await ask('addToWishlist', 403, { token: 'write', body: wish });
      expect((await ask('addToWishlist', 404, { body: { wineDefinition: ID_ZERO } })).body).toEqual({ error: 'Wine not found', code: 'wine_not_found' });
      await inFlight('contract-wish-0000002', '/api/wishlist');
      const wait = await ask('addToWishlist', 409, { headers: { 'Idempotency-Key': 'contract-wish-0000002' }, body: wish });
      expect(Number(wait.headers['retry-after'])).toBeGreaterThan(0);
      await ask('addToWishlist', 422, { headers: key, body: { wineDefinition: red, vintage: '2017' } });
      await usedUp({ adds: ADDON_LIMITS.addsPerDay }, async () => {
        pastLimit(await ask('addToWishlist', 429, { body: wish }), ADDON_LIMITS.addsPerDay);
      });
    });

    test('tell Cellarion about a wine: told, known, not sure; refusals', async () => {
      const key = { 'Idempotency-Key': 'contract-tell-0000001' };
      const told = await ask('tellAboutWine', 201, { headers: key, body: { newWine: NEW('Clos du Contrat') } });
      expect(told.body).toStrictEqual({ told: true, wine: { name: 'Clos du Contrat', producer: 'Domaine Nouveau' } });
      expect((await ask('tellAboutWine', 201, { body: { newWine: NEW('Clos du Contrat') } })).body).toEqual(told.body);
      // The producer is not known.
      expect((await ask('tellAboutWine', 201, { body: { newWine: { name: 'Clos Anonyme', country: 'France' } } })).body.wine).toEqual({ name: 'Clos Anonyme', producer: null });

      const known = await ask('tellAboutWine', 200, { body: { newWine: { name: 'Ardoise', producer: 'Roche et Fils', country: 'France' } } });
      expect(known.body).toEqual({ wine: (await ask('checkWine', 200, { body: { wineDefinition: ardoise } })).body.wine });
      expect(keysIn((await ask('tellAboutWine', 200, { body: { newWine: UNSURE } })).body)).toEqual(CANDIDATE_KEYS.map((k) => `candidates[].${k}`));

      await ask('tellAboutWine', 400, { body: {} });
      expect((await ask('tellAboutWine', 400, { body: { newWine: NEW('Clos Flou'), photo: 'no photo' } })).body.code).toBe('label_photo_invalid');
      await ask('tellAboutWine', 413, { body: { newWine: NEW('Clos Flou'), photo: 'x'.repeat(1024 * 1024) } });
      await ask('tellAboutWine', 401, { token: 'addOnExpired', body: { newWine: NEW('Clos Flou') } });
      expect((await ask('tellAboutWine', 403, { token: 'addOnIdentityOnly', body: { newWine: NEW('Clos Flou') } })).body).toEqual(notAllowed('wine_tell'));
      await ask('tellAboutWine', 403, { token: 'write', body: { newWine: NEW('Clos Flou') } });
      await inFlight('contract-tell-0000002', '/api/wines/tell');
      const wait = await ask('tellAboutWine', 409, { headers: { 'Idempotency-Key': 'contract-tell-0000002' }, body: { newWine: NEW('Clos Flou') } });
      expect(Number(wait.headers['retry-after'])).toBeGreaterThan(0);
      await ask('tellAboutWine', 422, { headers: key, body: { newWine: NEW('Clos Flou') } });
      await usedUp({ adds: ADDON_LIMITS.addsPerDay }, async () => {
        pastLimit(await ask('tellAboutWine', 429, { body: { newWine: NEW('Clos Flou') } }), ADDON_LIMITS.addsPerDay);
      });
      await usedUp({ newWines: ADDON_LIMITS.newWinesPerDay }, async () => {
        expect((await ask('tellAboutWine', 429, { body: { newWine: NEW('Clos Flou') } })).body).toMatchObject({ code: 'new_wine_limit', limit: ADDON_LIMITS.newWinesPerDay });
      });
      expect(await require('../models/WineDefinition').countDocuments({ name: 'Clos Flou' })).toBe(0);
    });

    test('check a wine: known, not sure and not known have the same seven keys; refusals', async () => {
      const KNOWN = [
        'wine._id', 'wine.appellation', 'wine.country._id', 'wine.country.name', 'wine.image', 'wine.name', 'wine.otherProducers', 'wine.producer', 'wine.region', 'wine.type', 'wine.url', 'candidates',
        'owned.bottles', 'owned.onOrder', 'owned.vintages[].bottles', 'owned.vintages[].onOrder', 'owned.vintages[].vintage',
        'rated.ratingScale', 'rated.vintages[].average', 'rated.vintages[].count', 'rated.vintages[].vintage', 'wished.onWishlist', 'wished.vintages[]', 'fit.missing', 'fit.percentile', 'similar',
      ];
      await require('../models/WishlistItem').create(['2019', '2016'].map((vintage) => (
        { user: world.users.dave._id, wineDefinition: ardoise, vintage, notes: 'For the summer', shopUrl: 'https://shop.example/ardoise' })));
      const known = await ask('checkWine', 200, { body: { wineDefinition: ardoise } });
      expect(keysIn(known.body)).toEqual([...KNOWN].sort());
      expect(known.headers['cache-control']).toBe('no-store');
      expect(known.body).toMatchObject({
        wine: { _id: ardoise, name: 'Ardoise', url: expect.any(String) },
        owned: { bottles: 3, onOrder: 1, vintages: [{ vintage: '2015', bottles: 2, onOrder: 0 }, { vintage: '2018', bottles: 0, onOrder: 1 }, { vintage: 'NV', bottles: 1, onOrder: 0 }] },
        rated: { ratingScale: '5', vintages: [{ vintage: '2012', average: 3, count: 1 }, { vintage: '2015', average: 4.5, count: 2 }] },
        wished: { onWishlist: true, vintages: ['2016', '2019'] },
      });
      // A wine he has nothing of: numbers, not nulls.
      expect((await ask('checkWine', 200, { body: { wineDefinition: String(world.wines.white._id) } })).body)
        .toMatchObject({ owned: { bottles: 0, onOrder: 0, vintages: [] }, rated: { ratingScale: '5', vintages: [] }, wished: { onWishlist: false, vintages: [] } });

      const unsure = await ask('checkWine', 200, { body: { newWine: UNSURE } });
      expect(keysIn(unsure.body)).toEqual([...CANDIDATE_KEYS.map((k) => `candidates[].${k}`), 'fit', 'owned', 'rated', 'similar', 'wine', 'wished']);
      const notKnown = await ask('checkWine', 200, { body: { newWine: { ...UNSURE, confirmCreate: true } } });
      expect(notKnown.body).toEqual({ wine: null, candidates: [], owned: null, rated: null, wished: null, fit: { percentile: null, missing: expect.any(String) }, similar: null });
      expect(await require('../models/WineDefinition').countDocuments({ name: UNSURE.name, createdBy: world.users.dave._id })).toBe(0);

      await ask('checkWine', 400, { body: {} });
      await ask('checkWine', 400, { body: { wineDefinition: red, newWine: NEW('Both') } });
      await ask('checkWine', 400, { body: { newWine: NEW('Clos Perdu', { country: 'Atlantis' }) } });
      await ask('checkWine', 401, { token: 'addOnExpired', body: { wineDefinition: red } });
      expect((await ask('checkWine', 403, { token: 'addOnIdentityOnly', body: { wineDefinition: red } })).body).toEqual(notAllowed('wine_match'));
      await ask('checkWine', 403, { token: 'read', body: { wineDefinition: red } });
      expect((await ask('checkWine', 404, { body: { wineDefinition: ID_ZERO } })).body).toEqual({ error: 'Wine not found', code: 'wine_not_found' });
      await usedUp({ checks: ADDON_LIMITS.checksPerDay }, async () => {
        pastLimit(await ask('checkWine', 429, { body: { wineDefinition: red } }), ADDON_LIMITS.checksPerDay);
      });
    });

    describe('reading what is the member\'s own', () => {
      const DETAILS = ['consumedNote', 'consumedRating', 'consumedRatingScale', 'currency', 'notes', 'ownFields', 'price', 'purchaseDate', 'purchaseLocation', 'rating', 'ratingScale'];

      test('the inventory: every cellar they can see, without a year of a drink window; 304 for its ETag; refusals', async () => {
        const { body, headers } = await ask('getAddOnInventory', 200);
        expect(headers['cache-control']).toBe('no-store');
        expect(body.cellars.map(({ name, role }) => [name, role]).sort()).toEqual([['Bob and Dave', 'editor'], ['Dave\'s', 'owner']]);
        const mine = body.bottles.filter((b) => b.wine === ardoise);
        expect(mine.map((b) => b.vintage).sort()).toEqual(['2015', '2015', 'NV']);
        expect(mine.map((b) => b.rating).sort()).toEqual([4, 5, null]);
        expect(JSON.stringify(body)).not.toMatch(/drinkFrom|peakFrom|peakUntil|drinkTo|"by"|"window"/);

        const all = await ask('getAddOnInventory', 200, { query: '?include=consumed' });
        expect(all.body.bottles.find((b) => b.vintage === '2012')).toMatchObject({ status: 'drank', consumedRating: 3 });
        expect(all.headers.etag).not.toBe(headers.etag);
        await ask('getAddOnInventory', 304, { headers: { 'If-None-Match': headers.etag } });
        await ask('getAddOnInventory', 400, { query: '?include=everything' });
        await ask('getAddOnInventory', 401, { token: 'addOnExpired' });
        expect((await ask('getAddOnInventory', 403, { token: 'addOnIdentityOnly' })).body).toEqual(notAllowed('cellar_read'));
        await ask('getAddOnInventory', 403, { token: 'read' });
      });

      test('without cellar_details the prices, ratings, notes and own fields are not there, not even as null, under another ETag', async () => {
        const [whole, plain] = [await ask('getAddOnInventory', 200), await ask('getAddOnInventory', 200, { token: 'addOnCellarOnly' })];
        const keys = ({ body }) => [...new Set(body.bottles.flatMap(Object.keys))].sort();
        expect(keys(whole).filter((key) => !keys(plain).includes(key))).toEqual(DETAILS);
        expect(plain.body.bottles.map((b) => b.id)).toEqual(whole.body.bottles.map((b) => b.id));
        expect(plain.headers.etag).not.toBe(whole.headers.etag);
      });

      test('the wishlist: what they still wish for, with their words; refusals', async () => {
        const { body } = await ask('listAddOnWishlist', 200);
        expect(body.total).toBe(body.wishes.length);
        expect(body.wishes.filter((wish) => wish.wine._id === ardoise).map((wish) => wish.vintage).sort()).toEqual(expect.arrayContaining(['2016', '2019']));
        await ask('listAddOnWishlist', 401, { token: 'addOnExpired' });
        expect((await ask('listAddOnWishlist', 403, { token: 'addOnIdentityOnly' })).body).toEqual(notAllowed('wishlist_read'));
      });

      test('the taste: counts and no wine by name; for somebody with an empty cellar too; refusals', async () => {
        const { body, text } = await ask('getAddOnTaste', 200);
        expect(body.wines).toBeGreaterThan(1);
        expect(body.types[0]).toMatchObject({ name: 'red', averageRating: null });
        expect(text).not.toMatch(/Ardoise"/);
        expect((await ask('getAddOnTaste', 200, { token: 'addOnNewcomer' })).body).toMatchObject({ wines: 0, ratedWines: 0, types: [], producers: [] });
        await ask('getAddOnTaste', 401, { token: 'addOnExpired' });
        expect((await ask('getAddOnTaste', 403, { token: 'addOnIdentityOnly' })).body).toEqual(notAllowed('taste_read'));
      });
    });

    test('mark a bottle as drunk: once, in a cellar they may change; refusals', async () => {
      const Bottle = require('../models/Bottle');
      const add = (over) => Bottle.create({ user: world.users.dave._id, cellar: daves, wineDefinition: ardoise, vintage: '2011', ...over });
      const [mine, coming, strangers] = [await add(), await add({ status: 'ordered' }), await add({ user: world.users.alice._id, cellar: world.cellars.home._id })];
      const drink = (status, bottle, opts = {}) => ask('drinkAddOnBottle', status, { params: { bottleId: String(bottle._id || bottle) }, body: {}, ...opts });
      try {
        const { body } = await drink(200, mine, { body: { rating: 4.5, note: 'With <b>friends</b>', drunkAt: '2026-01-05', reason: 'sold' } });
        expect(body.bottle).toEqual({ _id: String(mine._id), cellar: daves, wineDefinition: ardoise, vintage: '2011', status: 'drank', consumedAt: '2026-01-05T12:00:00.000Z' });
        const stored = await Bottle.findById(mine._id).select('+consumedAddOn').lean();
        expect(stored).toMatchObject({ consumedRating: 4.5, consumedRatingScale: '5', consumedNote: 'With friends', consumedAddOn: world.addOn.clientId });
        expect((await drink(409, mine, { body: { note: 'Again' } })).body.code).toBe('addon_bottle_gone');
        expect((await Bottle.findById(mine._id).lean()).consumedNote).toBe('With friends');
        expect((await drink(409, coming)).body.code).toBe('addon_bottle_gone');
        for (const nobodys of [strangers, ID_ZERO]) expect((await drink(404, nobodys)).body).toEqual({ error: 'Bottle not found', code: 'bottle_not_found' });

        const more = await add();
        await drink(400, more, { body: { rating: 9 } });
        await drink(401, more, { token: 'addOnExpired' });
        expect((await drink(403, more, { token: 'addOnCellarOnly' })).body).toEqual(notAllowed('bottles_drink'));
        await usedUp({ drinks: ADDON_LIMITS.drinksPerDay }, async () => { pastLimit(await drink(429, more), ADDON_LIMITS.drinksPerDay); });
        expect((await Bottle.findById(more._id).lean()).status).toBe('active');
      } finally {
        await Bottle.deleteMany({ vintage: '2011' });
      }
    });

    describe('changing and moving a bottle', () => {
      const Bottle = require('../models/Bottle');
      const Rack = require('../models/Rack');
      let first; let second; let ordered; let strangers; let shelf; let attic; let atticRack;
      const id = (doc) => String(doc._id || doc);
      const change = (status, bottle, body, opts = {}) => ask('changeAddOnBottle', status, { params: { bottleId: id(bottle) }, body, ...opts });
      const place = (status, bottle, body, opts = {}) => ask('placeAddOnBottle', status, { params: { bottleId: id(bottle) }, body, ...opts });
      const stored = (bottle) => Bottle.findById(bottle._id).select('+editedAddOn').lean();

      beforeAll(async () => {
        const add = (over) => Bottle.create({ user: world.users.dave._id, cellar: daves, wineDefinition: ardoise, vintage: '2010', price: 30, currency: 'EUR', notes: 'His own words', ...over });
        [first, second, ordered, strangers] = [await add(), await add(), await add({ status: 'ordered' }), await add({ user: world.users.alice._id, cellar: world.cellars.home._id })];
        attic = await require('../models/Cellar').create({ name: 'Attic', user: world.users.dave._id });
        const rack = (cellar, name) => Rack.create({ cellar, user: world.users.dave._id, name, type: 'grid', rows: 2, cols: 3 });
        [shelf, atticRack] = [await rack(daves, 'Shelf'), await rack(attic._id, 'Attic rack')];
      });
      afterAll(async () => {
        await Bottle.deleteMany({ vintage: { $in: ['2010', '2009'] } });
        await Rack.deleteMany({ name: { $in: ['Shelf', 'Attic rack'] } });
        await require('../models/Cellar').deleteOne({ _id: attic._id });
      });

      test('what is sent changes and the rest stays; what is the member\'s to decide is refused; refusals', async () => {
        const { body } = await change(200, first, { vintage: '2009', bottleSize: 'magnum', price: 45, notes: 'From the <i>add-on</i>', status: 'drank', user: String(world.users.bob._id) });
        expect(body).toEqual({ bottle: { _id: id(first), cellar: daves, wineDefinition: ardoise, vintage: '2009', bottleSize: '1500ml', status: 'active' }, changed: expect.any(Array) });
        expect(body.changed.sort()).toEqual(['bottleSize', 'notes', 'price', 'vintage']);
        expect(await stored(first)).toMatchObject({ price: 45, currency: 'EUR', notes: 'From the add-on', status: 'active', user: world.users.dave._id, editedAddOn: world.addOn.clientId });
        expect((await change(200, first, { price: 45 })).body.changed).toEqual(['price']); // what was sent, whatever stood there
        await change(200, second, { rating: 4, ratingScale: '5' });
        expect(await stored(second)).not.toHaveProperty('editedAddOn'); // a figure is nobody's words

        for (const field of ['drinkFrom', 'peakUntil', 'reservedFor', 'barcode', 'wineDefinition']) {
          expect((await change(400, second, { price: 1, [field]: '2030' })).body).toMatchObject({ code: 'addon_field_refused', field });
        }
        for (const wrong of [{}, { status: 'drank' }, { rating: 9 }, { bottleSize: 'huge' }, { vintage: 'soon' }]) await change(400, second, wrong);
        expect((await stored(second)).price).toBe(30);
        expect((await change(409, ordered, { price: 1 })).body.code).toBe('addon_bottle_gone');
        for (const nobodys of [strangers, ID_ZERO]) expect((await change(404, nobodys, { price: 1 })).body.code).toBe('bottle_not_found');
        await change(401, second, { price: 1 }, { token: 'addOnExpired' });
        expect((await change(403, second, { price: 1 }, { token: 'addOnCellarOnly' })).body).toEqual(notAllowed('bottles_change'));
        await usedUp({ changes: ADDON_LIMITS.changesPerDay }, async () => { pastLimit(await change(429, second, { price: 1 }), ADDON_LIMITS.changesPerDay); });
      });

      test('into a rack, out of it and to another cellar of the same owner; never onto another bottle or to somebody else', async () => {
        const at = (rack, position) => ({ rack: id(rack), position });
        expect((await place(200, first, at(shelf, 2))).body).toMatchObject({ bottle: { cellar: daves }, location: at(shelf, 2) });
        await place(200, second, at(shelf, 3));
        expect((await place(409, second, at(shelf, 2))).body.code).toBe('addon_slot_taken');
        expect((await place(200, second, at(shelf, 3))).body.location).toEqual(at(shelf, 3)); // where it is already
        expect((await place(200, second, { cellar: id(attic), ...at(atticRack, 1) })).body).toMatchObject({ bottle: { cellar: id(attic) }, location: at(atticRack, 1) });
        expect((await place(200, second, { cellar: daves })).body).toMatchObject({ bottle: { cellar: daves }, location: null });
        expect((await place(200, first, { rack: null })).body.location).toBeNull();
        expect((await Rack.find({ name: { $in: ['Shelf', 'Attic rack'] } }).lean()).flatMap((rack) => rack.slots)).toEqual([]);

        expect((await place(409, first, { cellar: bobs })).body.code).toBe('addon_other_owner');
        expect((await place(404, first, { cellar: id(world.cellars.home) })).body.code).toBe('cellar_not_found');
        expect((await place(404, first, at(atticRack, 1))).body.code).toBe('rack_not_found'); // a rack of another cellar than the bottle's
        for (const wrong of [{}, { position: 2 }, at(shelf, 99), { rack: id(shelf) }]) await place(400, first, wrong);
        expect((await stored(first)).cellar.toString()).toBe(daves);
        await place(404, strangers, at(shelf, 1));
        await place(401, first, at(shelf, 1), { token: 'addOnExpired' });
        await place(403, first, at(shelf, 1), { token: 'addOnCellarOnly' });
        await usedUp({ changes: ADDON_LIMITS.changesPerDay }, async () => { await place(429, first, at(shelf, 1)); });
      });
    });

    test('check a list: an answer or a refusal for each wine; refusals of the whole list', async () => {
      const wines = [{ wineDefinition: ardoise }, { newWine: UNSURE }, {}, { label: { lines: ['Ardoise, Roche et Fils 2015'] } }];
      const { body, headers } = await ask('checkWines', 200, { body: { wines } });
      expect(headers['cache-control']).toBe('no-store');
      const [byId, unsure, ...none] = body.results;
      expect(byId).toEqual((await ask('checkWine', 200, { body: wines[0] })).body);
      expect([unsure.wine, unsure.candidates.length]).toEqual([null, 1]);
      expect(none).toEqual([{ error: expect.any(String) }, { error: expect.any(String) }]); // a list takes no label

      for (const wrong of [{}, { wines: [] }, { wines: Array(ADDON_LIMITS.winesPerList + 1).fill(wines[0]) }]) {
        expect((await ask('checkWines', 400, { body: wrong })).body.code).toBe('wine_list_size');
      }
      await ask('checkWines', 401, { token: 'addOnExpired', body: { wines } });
      expect((await ask('checkWines', 403, { token: 'addOnIdentityOnly', body: { wines } })).body).toEqual(notAllowed('wine_match'));
      await ask('checkWines', 403, { token: 'read', body: { wines } });
      await usedUp({ checks: ADDON_LIMITS.checksPerDay - 3 }, async () => {
        expect((await ask('checkWines', 429, { body: { wines } })).body).toMatchObject({ code: 'addon_daily_limit', left: 3 });
        await ask('checkWines', 200, { body: { wines: wines.slice(1) } });
        await ask('checkWines', 429, { body: { wines: wines.slice(0, 1) } });
      });
    });

    test('check a wine by its label: sure, not sure and not known, each with what was read; refusals', async () => {
      const READ = ['read.by', 'read.vintage'];
      const { body: byId } = await ask('checkWine', 200, { body: { wineDefinition: ardoise } });
      const sure = await ask('checkWine', 200, { body: { label: { lines: ['MIS EN BOUTEILLE PAR', 'ROCHE ET FILS', 'ARDOISE', '2015', '13 % vol'], barcode: '3010000000099' } } });
      expect(sure.body).toEqual({ ...byId, candidates: expect.any(Array), read: { by: 'text', vintage: '2015' } });
      const inCandidates = CANDIDATE_KEYS.map((k) => `candidates[].${k}`);
      expect(keysIn(sure.body)).toEqual([...keysIn(byId).filter((k) => k !== 'candidates'), ...inCandidates, ...READ].sort());
      expect(sure.body.candidates).toHaveLength(4);

      const unsure = await ask('checkWine', 200, { body: { label: { lines: ['ROCHE ET FILS', 'CUVÉE DU FONDATEUR'] } } });
      expect(keysIn(unsure.body)).toEqual([...inCandidates, 'fit', 'owned', 'rated', ...READ, 'similar', 'wine', 'wished'].sort());
      expect(unsure.body).toMatchObject({ wine: null, owned: null, rated: null, wished: null, fit: null, read: { by: 'text', vintage: null } });
      expect(unsure.body.candidates).toHaveLength(5);

      for (const label of [{ lines: ['Riesling Kabinett', 'Weingut Beispiel'] }, { barcode: '3010000000099' }]) {
        const { body } = await ask('checkWine', 200, { body: { label } });
        expect(body).toEqual({ wine: null, candidates: [], owned: null, rated: null, wished: null, fit: null, similar: null, read: { by: 'text', vintage: null } });
      }

      for (const body of [{ label: {} }, { label: { lines: 'ARDOISE' } }, { label: { lines: ['ARDOISE'] }, wineDefinition: ardoise }]) await ask('checkWine', 400, { body });
    });

    test('a barcode of the registry answers alone', async () => {
      const WineDefinition = require('../models/WineDefinition');
      const barcode = doc.components.schemas.WineCheckRequest.properties.label.properties.barcode.examples[0];
      await WineDefinition.updateOne({ _id: ardoise }, { $set: { barcodes: [{ code: barcode, source: 'members' }] } });
      const { body } = await ask('checkWine', 200, { body: { label: { barcode } } });
      expect([body.wine._id, body.candidates, body.read]).toEqual([ardoise, [], { by: 'barcode', vintage: null }]);
    });

    test('the fit: why it is missing, and its number, for which the label of a wine without a vector is embedded once; and what is like it at home', async () => {
      const similarTo = async (body) => (await ask('checkWine', 200, { body })).body.similar;
      const fitOf = async (body, token = 'addOn') => (await ask('checkWine', 200, { token, body })).body.fit;
      /** As after a restart: what is stored counts at once. */
      const afresh = async (seed) => {
        await seed(world);
        require('../services/vectorStore').forget();
        require('../services/wineFit').forget();
      };
      const none = (missing) => ({ percentile: null, missing });
      const label = { newWine: NEW('Clos Lointain') };

      expect(await fitOf(label, 'addOnNewcomer')).toEqual(none('too_few_wines'));
      // Nothing to compare with yet: first his wines have no vectors, then there is no sample.
      expect(await fitOf(label)).toEqual(none('not_available'));
      await afresh(seedWineVectors);
      expect([await fitOf(label), await fitOf({ wineDefinition: ardoise })]).toEqual([none('not_available'), none('not_available')]);

      await afresh(seedLabelSample);
      // A wine with a vector of its own, and one whose type nobody said, need no embedding.
      expect(await fitOf({ wineDefinition: ardoise })).toEqual({ percentile: 100, missing: null });
      expect(await fitOf({ newWine: NEW('Clos Lointain', { type: undefined }) })).toEqual(none('type_needed'));
      const [nearest, ...others] = await similarTo({ wineDefinition: ardoise });
      expect(keysIn(nearest)).toEqual(expect.arrayContaining(['wine._id', 'wine.name', 'wine.url', 'owned.bottles', 'rated.ratingScale']));
      expect([nearest, ...others].map(({ wine }) => wine._id)).not.toContain(ardoise);
      expect(others.length).toBeLessThan(3);
      expect(mockAiCalls).toEqual([]);

      mockLabelVector = vectorAt(14);
      try {
        expect(await fitOf(label)).toEqual({ percentile: 85, missing: null });
        // Asked again, the vector is remembered. Other wines lie much nearer to this one than his do.
        expect(await fitOf(label)).toEqual({ percentile: 85, missing: null });
        expect(await similarTo(label)).toEqual([]);
        expect(mockAiCalls).toEqual([mockOneEmbedding]);
      } finally {
        mockLabelVector = null;
      }
    });
  });

  test('climate ingest', async () => {
    const res = await expectContract('ingestClimate', 202, {
      token: 'climate',
      body: { readings: [
        { channel: 'fridge', type: 'temperature', value: 12.4 },
        { channel: 'fridge', type: 'humidity', value: 'wet' },
        // The documented `unit`: °F is converted on arrival, anything else is rejected.
        { channel: 'fridge', type: 'temperature', value: 55, unit: 'F' },
        { channel: 'fridge', type: 'temperature', value: 12, unit: 'K' },
      ] },
    });
    expect(res.body).toMatchObject({ accepted: 2, rejected: 2 });
    await expectContract('ingestClimate', 400, { token: 'climate', body: { readings: [] } });
    await expectContract('ingestClimate', 401, { token: 'revoked', body: { readings: [] } });
    await expectContract('ingestClimate', 403, { token: 'read', body: { readings: [] } });
    await expectContract('ingestClimate', 404, { token: 'climateOrphan', body: { readings: [{ channel: 'a', type: 'temperature', value: 10 }] } });
  });

  test('cellar lights: the stream, the frame and the status report, with the controller\'s own token only', async () => {
    const LightController = require('../models/LightController');
    const controllerId = String(world.controllers.rackLights._id);

    const stream = await expectContract('streamLights', 200, { token: 'lights', headers: { Accept: 'text/event-stream' }, stream: true });
    expect(stream.body.startsWith('retry: 5000\n\nevent: hello\n')).toBe(true);
    const hello = JSON.parse(stream.body.match(/event: hello\ndata: (.*)\n/)[1]);
    expect(hello).toEqual({ protocol: 1, controller: { id: controllerId, name: 'Rack lights' }, heartbeatS: 25 });
    await expectContract('streamLights', 401, { token: 'revoked' });
    await expectContract('streamLights', 403, { token: 'read' });
    await expectContract('streamLights', 404, { token: 'lightsOrphan' });

    const frame = await expectContract('getLightFrame', 200, { token: 'lights' });
    expect(frame.body).toMatchObject({ ttl: 0, layers: [] });
    expect(frame.headers['cache-control']).toBe('no-store');
    await expectContract('getLightFrame', 401, { token: 'revoked' });
    await expectContract('getLightFrame', 403, { token: 'climate' });
    await expectContract('getLightFrame', 404, { token: 'lightsOrphan' });

    // What a test firmware sends: the protocol's fields and some of its own.
    const status = { protocol: 1, firmware: 'contract-1.0', outputs: [{ leds: 145, kind: 'rgb' }], budgetMa: 500, rssi: -70, uptimeS: 60, heap: 215000, ip: '192.0.2.10' };
    const kept = await expectContract('reportLightStatus', 200, { token: 'lights', body: status });
    expect(kept.body).toEqual({ ok: true });
    const stored = await LightController.findById(controllerId).lean();
    expect(stored).toMatchObject({ firmware: 'contract-1.0', outputs: [{ leds: 145, kind: 'rgb' }], budgetMa: 500, lastRssi: -70 });
    expect(stored.lastSeenAt).toBeInstanceOf(Date);
    expect(JSON.stringify(stored)).not.toContain('192.0.2.10');

    const tooMany = await expectContract('reportLightStatus', 400, { token: 'lights', body: { outputs: [{ leds: 2000 }, { leds: 49 }] } });
    expect(tooMany.body.code).toBe('lights_status_invalid');
    expect((await LightController.findById(controllerId).lean()).outputs).toEqual([{ leds: 145, kind: 'rgb' }]);
    await expectContract('reportLightStatus', 401, { token: 'revoked', body: status });
    await expectContract('reportLightStatus', 403, { token: 'read', body: status });
    await expectContract('reportLightStatus', 404, { token: 'lightsOrphan', body: status });
  });

  test('images: an unknown thumbnail is a 404', async () => {
    await expectContract('getThumbnail', 404, { params: { folder: 'processed', file: '00000000-aaaa-4bbb-8ccc-dddddddddddd.webp.webp' } });
  });

  test('tokens: a token revokes itself; a device token cannot', async () => {
    const res = await expectContract('revokeOwnToken', 200, { token: 'selfRevoke' });
    expect(res.body.id).toBe(String(world.tokens.selfRevoke.doc._id));
    await expectContract('revokeOwnToken', 401, { token: 'selfRevoke' });
    // An add-on's key ends the same way.
    await expectContract('revokeOwnToken', 200, { token: 'addOnSelfRevoke' });
    await expectContract('revokeOwnToken', 401, { token: 'addOnSelfRevoke' });
    await expectContract('revokeOwnToken', 403, { token: 'climate' });
    await expectContract('revokeOwnToken', 403, { token: 'lights' });
  });

  // Until the sunset a route a token used to reach still answers, announces
  // its end and is counted; from that day on it is refused like any route
  // outside the reference. Each side is tested only while it is true.
  const { SUNSET: DEPRECATION_SUNSET } = require('../config/apiDeprecations');
  const beforeSunset = Date.now() < DEPRECATION_SUNSET.getTime();

  (beforeSunset ? test.skip : test)('from the sunset on, an undocumented route a token used to reach answers 403', async () => {
    const home = String(world.cellars.home._id);
    const res = await fetch(`${base}/api/cellars/${home}/statistics`, {
      headers: { Authorization: `Bearer ${world.tokens.read.raw}` },
    });
    expect(res.status).toBe(403);
    expect(res.headers.get('deprecation')).toBeNull();
  });

  (beforeSunset ? test : test.skip)('an undocumented route a token used to reach still answers, announces its end, and is counted', async () => {
    const ApiDeprecatedUse = require('../models/ApiDeprecatedUse');
    const { SUNSET } = require('../config/apiDeprecations');
    const home = String(world.cellars.home._id);
    const res = await fetch(`${base}/api/cellars/${home}/statistics`, {
      headers: { Authorization: `Bearer ${world.tokens.read.raw}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('deprecation')).toMatch(/^@\d+$/);
    expect(res.headers.get('sunset')).toBe(SUNSET.toUTCString());
    expect(res.headers.get('link')).toMatch(/\/developers>; rel="deprecation"/);
    // The count is written beside the answer, and nobody waits for it but we.
    const counted = () => ApiDeprecatedUse.findOne({ route: 'GET /api/cellars/:id/statistics' }).lean();
    let row = await counted();
    for (let tries = 0; !row && tries < 50; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      row = await counted();
    }
    expect(row).toMatchObject({ count: 1, day: new Date().toISOString().slice(0, 10) });
    // Counts only: nothing about who.
    expect(Object.keys(row).filter((k) => k !== '_id' && k !== '__v').sort()).toEqual(['count', 'createdAt', 'day', 'route']);

    // A made-up path under a deprecated prefix answers an error and leaves
    // no row: the key is the matched route, never the requested path.
    const junk = await fetch(`${base}/api/cellars/${home}/made-up-${Date.now()}`, {
      headers: { Authorization: `Bearer ${world.tokens.read.raw}` },
    });
    expect(junk.status).toBeGreaterThanOrEqual(400);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await ApiDeprecatedUse.countDocuments()).toBe(1);

    // The token that called is marked with the route, and its owner is told
    // once, whatever it calls next (services/apiDeprecationNotices).
    const ApiToken = require('../models/ApiToken');
    const Notification = require('../models/Notification');
    const told = () => Notification.countDocuments({ user: world.users.alice._id, type: 'api_deprecation' });
    for (let i = 0; i < 40 && (await told()) === 0; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    const mark = (await ApiToken.findById(world.tokens.read.doc._id).lean()).deprecatedUse;
    expect(mark).toMatchObject({ sunset: SUNSET, routes: ['GET /api/cellars/:id/statistics'] });
    expect(mark.notifiedAt).toBeInstanceOf(Date);
    expect(await told()).toBe(1);
    await fetch(`${base}/api/cellars/${home}/statistics`, { headers: { Authorization: `Bearer ${world.tokens.read.raw}` } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await told()).toBe(1);
  });

  test('a path in another letter case cannot reach what tokens are kept from', async () => {
    // Express routes case-insensitively; the token checks must too.
    const home = String(world.cellars.home._id);
    for (const path of [`/api/cellars/${home}/Members`, `/api/cellars/${home}/AUDIT`, '/api/bottles/IMPORT/sessions']) {
      const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${world.tokens.read.raw}` } });
      expect([path, res.status]).toEqual([path, 403]);
    }
  });

  test('every documented status was exercised, or says why not', () => {
    const documented = v.operations().flatMap((o) => o.statuses.map((s) => `${o.operationId} ${s}`));
    const missing = documented.filter((k) => !seen.has(k) && !NOT_EXERCISED[k] && !NOT_EXERCISED_ANY_429(k));
    expect(missing).toEqual([]);
    expect(Object.keys(NOT_EXERCISED).filter((k) => !documented.includes(k))).toEqual([]);
    expect([...seen].filter((k) => NOT_EXERCISED[k])).toEqual([]);
  });

  test('nothing documented spent AI money, but for the one embedding of the case that may make it', async () => {
    // A consume queues its restock check; let it run before counting.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(mockAiCalls).toEqual([mockOneEmbedding]);
  });
});
