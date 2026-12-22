/**
 * The Registry API keeps its promises: every operation in
 * openapi/registryDocument.js, called with a real app key on the REAL app
 * (app.js: every mount, limiter and middleware) against a REAL MongoDB seeded
 * through the models (contract.fixtures.js), answers with a documented status
 * and a body that matches the document.
 *
 * Coverage is by construction, as in openapi/contract.test.js: the suite
 * fails when a documented status has no case below, unless NOT_EXERCISED
 * gives the reason. And nothing documented spends AI money.
 *
 * Needs a MongoDB: CONTRACT_MONGO_URI, whose database name must start with
 * "cellarion_contract". It uses its own database,
 * `cellarion_contract_registry`, so it can run beside the public API contract
 * test, and drops it before and after. Skipped without it, except in CI.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'contract-'.repeat(8);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'contract-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';

// Every call that would spend AI money, recorded.
const mockAiCalls = [];
function mockTrap(name, actual, spending, overrides = {}) {
  const out = { ...actual, ...overrides };
  for (const fn of spending) {
    out[fn] = () => {
      mockAiCalls.push(`${name}.${fn}`);
      throw new Error(`registry contract test: ${name}.${fn} would spend AI money`);
    };
  }
  return out;
}
jest.mock('../services/aiProvider', () => mockTrap('aiProvider', jest.requireActual('../services/aiProvider'),
  ['getChatClient'], { isConfigured: () => true, assertConfigured: () => {} }));
jest.mock('../services/embedding', () => mockTrap('embedding', jest.requireActual('../services/embedding'),
  ['embed', 'embedSingle'], { isEmbeddingConfigured: () => true }));
jest.mock('../services/labelScan', () => mockTrap('labelScan', jest.requireActual('../services/labelScan'),
  ['scanLabelFull', 'scanLabelBack', 'identifyWineFromText', 'identifyWineFromQuery', 'suggestDrinkWindow', 'suggestPrice', 'suggestProfile']));
jest.mock('../services/enrichmentJob', () => mockTrap('enrichmentJob', jest.requireActual('../services/enrichmentJob'), ['enrichWineById']));
// The Meilisearch client is ESM-only (Jest cannot load it); search falls back
// to MongoDB's text index, as it does when Meilisearch is down.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in the contract test')); }
  },
}));

const http = require('http');
const mongoose = require('mongoose');
const { buildRegistryDocument } = require('./registryDocument');
const { createValidator } = require('./validator');
const { seedContractData, assertContractDb } = require('./contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_registry'; return u.toString(); })() : null;
const doc = buildRegistryDocument({ version: require('../../package.json').version });
const v = createValidator(doc);

const NOT_EXERCISED = {
  'correctRegistryWine 403': 'needs an account banned from contributing',
};
const NOT_EXERCISED_ANY = (key) => key.endsWith(' 429') // a daily quota or a limiter
  || key.endsWith(' 503'); // only while an admin has closed the Registry API

const ID_ZERO = '0123456789abcdef01234567';
const ATTRIBUTION = 'Wine data from the Cellarion registry (cellarion.app), ODbL';
let world;
let keys;
let server;
let base;
const seen = new Set();
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the Registry API contract test needs a MongoDB');
  // eslint-disable-next-line no-console
  console.warn('openapi/registryContract.test.js skipped: set CONTRACT_MONGO_URI to a cellarion_contract* database to run it');
}

describeWithMongo('Registry API contract', () => {
  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    world = await seedContractData();
    const WineDefinition = require('../models/WineDefinition');
    // The search fallback needs the text index to exist.
    await WineDefinition.syncIndexes();
    const BridgeKey = require('../models/BridgeKey');
    const { CURRENT_REGISTRY_TERMS_VERSION } = require('../config/legal');
    const mint = async (user, name) => {
      const raw = BridgeKey.generateKey();
      await BridgeKey.create({
        user: user._id, name, kind: 'app', appUrl: 'https://app.example/',
        keyHash: BridgeKey.hashKey(raw), prefix: BridgeKey.displayPrefix(raw),
        termsVersion: CURRENT_REGISTRY_TERMS_VERSION, termsAcceptedAt: new Date(),
      });
      return raw;
    };
    keys = { alice: await mint(world.users.alice, 'Contract app'), bob: await mint(world.users.bob, 'Other app') };
    const app = require('../app');
    server = http.createServer(app).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    mockAiCalls.length = 0;
  }, 180000);

  afterAll(async () => {
    if (server) server.close();
    if (mongoose.connection.readyState === 1) {
      assertContractDb();
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  async function call(operationId, { key = 'alice', params = {}, query = '', body } = {}) {
    const entry = v.operations().find((o) => o.operationId === operationId);
    if (!entry) throw new Error(`unknown operation ${operationId}`);
    const path = entry.path.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(params[k]));
    const headers = {};
    if (key) headers.Authorization = `Bearer ${keys[key]}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${path}${query}`, { method: entry.method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let parsed;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: res.status, contentType: res.headers.get('content-type'), headers: Object.fromEntries(res.headers), body: parsed, text };
  }

  async function expectContract(operationId, status, opts) {
    const res = await call(operationId, opts);
    if (res.status !== status) throw new Error(`${operationId}: expected ${status}, got ${res.status}: ${String(res.text).slice(0, 300)}`);
    const errs = v.validateResponse(operationId, res);
    if (errs.length) throw new Error(`${operationId} ${status} does not match the document:\n  ${errs.join('\n  ')}`);
    seen.add(`${operationId} ${status}`);
    return res;
  }

  const red = () => String(world.wines.red._id);
  const white = () => String(world.wines.white._id);

  test('the document itself, without a key', async () => {
    const res = await expectContract('getRegistryDocument', 200, { key: null });
    expect(res.body.paths).toEqual(doc.paths);
    expect(res.headers['access-control-allow-origin']).toBe('*');
  });

  test('every keyed operation refuses without a key', async () => {
    for (const o of v.operations().filter((op) => op.statuses.includes('401'))) {
      await expectContract(o.operationId, 401, {
        key: null, params: { wineId: red() }, query: o.operationId === 'searchRegistry' ? '?q=exemple' : '',
        body: String(o.method).toLowerCase() === 'get' ? undefined : {},
      });
    }
  });

  test('the key: an app key, its website and the licence', async () => {
    const res = await expectContract('getRegistryKey', 200);
    expect(res.body.key).toMatchObject({ kind: 'app', appUrl: 'https://app.example/' });
    expect(res.body.licence.data.attribution).toBe(ATTRIBUTION);
  });

  test('search: identities with their page link, a photo only when asked', async () => {
    const res = await expectContract('searchRegistry', 200, { query: '?q=exemple&include=image' });
    const found = res.body.wines.find((w) => w.id === red());
    expect(found).toBeDefined();
    expect(found.url).toMatch(/\/wines\/.+/);
    expect('image' in found).toBe(true);
    const plain = await expectContract('searchRegistry', 200, { query: '?q=exemple' });
    expect(plain.body.wines.every((w) => !('image' in w))).toBe(true);
    await expectContract('searchRegistry', 400, { query: '?q=e' });
  });

  test('one wine: the open layer, never windows or the structured profile', async () => {
    const res = await expectContract('getRegistryWine', 200, { params: { wineId: red() } });
    for (const field of ['windows', 'communityRating', 'lwin']) expect(res.body.wine).not.toHaveProperty(field);
    if (res.body.wine.profile) expect(Object.keys(res.body.wine.profile).sort()).toEqual(['description', 'source']);
    await expectContract('getRegistryWine', 400, { params: { wineId: 'not-an-id' } });
    await expectContract('getRegistryWine', 404, { params: { wineId: ID_ZERO } });
  });

  test('the change check: only about the ids sent', async () => {
    const res = await expectContract('checkRegistryChanges', 200, { body: { ids: [red(), ID_ZERO], since: '2020-01-01T00:00:00.000Z' } });
    expect(res.body.removed).toEqual([ID_ZERO]);
    expect(res.body.changed.map((c) => c.id)).toEqual([red()]);
    await expectContract('checkRegistryChanges', 400, { body: { ids: [] } });
  });

  test('a wine request, then following it', async () => {
    const filed = await expectContract('requestRegistryWine', 201, { body: { wineName: 'Domaine Contrat 2020', sourceUrl: 'https://www.example.com/domaine-contrat' } });
    await expectContract('requestRegistryWine', 400, { body: { sourceUrl: 'https://www.example.com/x' } });
    const followed = await expectContract('followRegistryRequests', 200, { query: `?ids=${filed.body.request.id}` });
    expect(followed.body.requests).toEqual([expect.objectContaining({ id: String(filed.body.request.id), status: 'pending', wine: null })]);
    await expectContract('followRegistryRequests', 400, { query: '?ids=' });
  });

  test('corrections: filed, amended, refused', async () => {
    const reason = 'The producer page names a different appellation for this wine.';
    await expectContract('correctRegistryWine', 201, { body: { wineId: white(), fields: { appellation: 'Graves' }, reason, evidenceUrl: 'https://www.example.com/white' } });
    await expectContract('correctRegistryWine', 200, { body: { wineId: white(), fields: { appellation: 'Pessac-Léognan' }, reason, evidenceUrl: 'https://www.example.com/white' } });
    // Someone else's correction to the red is already waiting.
    await expectContract('correctRegistryWine', 201, { key: 'bob', body: { wineId: red(), fields: { appellation: 'Saint-Julien' }, reason, evidenceUrl: 'https://www.example.com/red' } });
    await expectContract('correctRegistryWine', 409, { body: { wineId: red(), fields: { appellation: 'Margaux' }, reason, evidenceUrl: 'https://www.example.com/red' } });
    await expectContract('correctRegistryWine', 400, { body: { wineId: white(), fields: { appellation: 'Graves' }, reason: 'short' } });
    await expectContract('correctRegistryWine', 404, { body: { wineId: ID_ZERO, fields: { appellation: 'Graves' }, reason } });
  });

  test('every documented status was exercised, or says why not', () => {
    const documented = v.operations().flatMap((o) => o.statuses.map((s) => `${o.operationId} ${s}`));
    const missing = documented.filter((k) => !seen.has(k) && !NOT_EXERCISED[k] && !NOT_EXERCISED_ANY(k));
    expect(missing).toEqual([]);
    expect(Object.keys(NOT_EXERCISED).filter((k) => !documented.includes(k))).toEqual([]);
  });

  test('nothing documented spent AI money', async () => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(mockAiCalls).toEqual([]);
  });
});
