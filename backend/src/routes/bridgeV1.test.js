/**
 * /api/bridge/v1 — the Registry Bridge protocol (REGISTRY_LOCKDOWN_PLAN §6).
 *
 * WHY THIS TEST EXISTS:
 * This router is the one surface through which registry data reaches a
 * self-hosted install, so its shape IS the lockdown: search returns identities
 * only and never a canary or a pending row; a wine fetch is counted under the
 * key and a canary fetch alerts the admins; a change check answers only about
 * the ids the install sent; contributions land in the same intake services
 * the hosted site uses, attributed to the key; every route spends its quota.
 */
jest.mock('../models/WineDefinition', () => ({ find: jest.fn() }));
jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn(), aggregate: jest.fn().mockResolvedValue([]) }));
jest.mock('../models/RegistryDataValue', () => ({ aggregate: jest.fn().mockResolvedValue([]) }));
jest.mock('../models/User', () => ({ find: jest.fn() }));
jest.mock('../models/WineRequest', () => ({
  find: jest.fn(), updateOne: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({}),
}));
jest.mock('../services/search', () => ({ getIsAvailable: jest.fn(() => false), search: jest.fn(), searchTyped: jest.fn() }));
jest.mock('../services/wineVisibility', () => ({ findVisibleWine: jest.fn() }));
jest.mock('../services/photoState', () => ({ absoluteImageUrl: (p) => (p ? `https://api.test${p}` : null) }));
jest.mock('../services/registryReadTracker', () => ({ recordRead: jest.fn().mockResolvedValue({ distinct: 1 }) }));
jest.mock('../services/registryDataOps', () => ({ dataForWine: jest.fn(), suggestValue: jest.fn() }));
jest.mock('../services/wineProposalOps', () => ({ createFieldCorrection: jest.fn() }));
jest.mock('../services/accountOps', () => ({ createWineRequest: jest.fn() }));
// The contribution intake is unit-tested on its own
// (services/registryContributionIntake.test.js); here the route's wiring.
jest.mock('../services/registryContributionIntake', () => ({ parseContribution: jest.fn(), fileContribution: jest.fn() }));
jest.mock('../services/contributionGate', () => ({ checkContributionGate: jest.fn() }));
jest.mock('../services/contributionAutolink', () => ({ linkKnownContribution: jest.fn().mockResolvedValue(null) }));
jest.mock('../services/notifications', () => ({ createNotifications: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../utils/clientIp', () => ({ rateLimitKey: (req) => req.ip || '127.0.0.1' }));
jest.mock('../config/legal', () => ({ CURRENT_REGISTRY_TERMS_VERSION: '2026-09' }));
// The canary notification is throttled to one per key per day through this
// conditional update; `returnDocument: 'before'` returns the pre-update doc, so a truthy
// answer means "not told yet today".
jest.mock('../models/BridgeKey', () => ({
  findOneAndUpdate: jest.fn(() => ({ select: () => ({ lean: () => Promise.resolve({ _id: 'k1' }) }) })),
}));
// The key middleware and the quota are unit-tested on their own; here they are
// stand-ins that inject an owner and spend nothing, unless a test flips them.
jest.mock('../middleware/bridgeKeyAuth', () => ({
  requireBridgeKey: jest.fn((req, res, next) => {
    if (req.headers['x-test-key'] !== 'good') return res.status(401).json({ code: 'no_key' });
    req.user = { id: 'u1', roles: ['user'] };
    req.bridge = { key: { id: 'k1', name: 'Home NAS', prefix: 'cbr_12345678', instanceHost: 'cellar.example.org' }, keyDoc: { _id: 'k1', user: 'u1', createdAt: new Date(), termsVersion: '2026-09' } };
    next();
  }),
}));
// Quota kinds are wired at require time; jest.clearAllMocks in beforeEach would
// wipe the mock's call list, so they are also recorded on a plain array.
global.__bridgeQuotaKinds = [];
// __bridgeQuotaSpends records the middleware actually RUNNING, which is how a
// test can tell that validation refused a request before it cost a unit.
global.__bridgeQuotaSpends = [];
jest.mock('../services/bridgeQuota', () => ({
  quota: jest.fn((kind) => {
    global.__bridgeQuotaKinds.push(kind);
    return (req, res, next) => { global.__bridgeQuotaSpends.push(kind); next(); };
  }),
  usageFor: jest.fn().mockResolvedValue({ day: '2026-09-08', used: {}, caps: {} }),
  QUOTAS: { searches: 600, fetches: 300, changeChecks: 1, contributions: 50 },
  capsNow: () => ({ searches: 600, fetches: 300, changeChecks: 1, contributions: 50 }),
}));

const express = require('express');
const http = require('http');
const WineDefinition = require('../models/WineDefinition');
const WineVintageProfile = require('../models/WineVintageProfile');
const RegistryDataValue = require('../models/RegistryDataValue');
const User = require('../models/User');
const searchService = require('../services/search');
const { findVisibleWine } = require('../services/wineVisibility');
const { recordRead } = require('../services/registryReadTracker');
const { dataForWine, suggestValue } = require('../services/registryDataOps');
const { createFieldCorrection } = require('../services/wineProposalOps');
const { createWineRequest } = require('../services/accountOps');
const { parseContribution, fileContribution } = require('../services/registryContributionIntake');
const { checkContributionGate } = require('../services/contributionGate');
const { createNotifications } = require('../services/notifications');
const BridgeKey = require('../models/BridgeKey');
const { logAudit } = require('../services/audit');
const { quota } = require('../services/bridgeQuota');
const router = require('./bridgeV1');

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  // Same body budget app.js gives the router (a 5,000-id change check).
  app.use(express.json({ limit: '256kb' }));
  app.use('/api/bridge/v1', router);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });
beforeEach(() => {
  jest.clearAllMocks();
  WineVintageProfile.aggregate.mockResolvedValue([]);
  RegistryDataValue.aggregate.mockResolvedValue([]);
});

const call =(method, path, body, key = 'good') => fetch(`${baseUrl}${path}`, {
  method, headers: { 'x-test-key': key, 'Content-Type': 'application/json' },
  body: body && method !== 'GET' ? JSON.stringify(body) : undefined,
});
const chain = (result) => {
  const c = {};
  for (const m of ['select', 'populate', 'sort', 'limit']) c[m] = jest.fn(() => c);
  c.lean = jest.fn(() => Promise.resolve(result));
  return c;
};
const ID = 'a'.repeat(24);
const ID2 = 'b'.repeat(24);
const wine = (over = {}) => ({
  _id: ID, name: 'Salmos', producer: 'Torres', slug: 'torres-salmos', type: 'red', appellation: 'Priorat',
  region: { name: 'Catalonia' }, country: { name: 'Spain' }, grapes: [{ name: 'Cariñena' }, { name: 'Syrah' }],
  image: '/api/uploads/processed/x.png', imageCredit: 'Estate', updatedAt: new Date('2026-09-01'),
  aiProfile: { body: 'full', tannin: 'high', acidity: 'medium', sweetness: 'dry', flavors: ['plum'], foodPairings: ['lamb'], description: 'A dense Priorat.', servingTempMin: 16, servingTempMax: 18, needsAir: 'short', source: 'curator', generatedAt: new Date(), heldAt: null, producerNote: 'internal', inputsSnapshot: { x: 1 }, model: 'm' },
  ...over,
});

describe('auth and quota wiring', () => {
  test('every route sits behind the key middleware', async () => {
    for (const [m, p] of [['GET', '/api/bridge/v1/me'], ['GET', '/api/bridge/v1/search?q=salmos'], ['GET', `/api/bridge/v1/wines/${ID}`], ['POST', '/api/bridge/v1/wines/changes'], ['POST', '/api/bridge/v1/requests'], ['POST', '/api/bridge/v1/corrections'], ['POST', '/api/bridge/v1/values'], ['POST', '/api/bridge/v1/contributions']]) {
      expect((await call(m, p, {}, 'bad')).status).toBe(401);
    }
  });

  test('each data route spends its own quota kind', () => {
    const kinds = global.__bridgeQuotaKinds;
    expect(quota).toBeDefined();
    expect(kinds).toEqual(expect.arrayContaining(['searches', 'fetches', 'changeChecks', 'contributions']));
    // requests, corrections, values and contributed wines.
    expect(kinds.filter((k) => k === 'contributions')).toHaveLength(4);
  });

  test('GET /me reports the key, the quotas and the terms version', async () => {
    const body = await (await call('GET', '/api/bridge/v1/me')).json();
    expect(body).toMatchObject({ key: { id: 'k1', name: 'Home NAS', prefix: 'cbr_12345678' }, terms: { version: '2026-09', current: '2026-09' }, quotas: { fetches: 300 }, burstPerMinute: 60, protocol: 'v1' });
  });
});

describe('GET /search', () => {
  test('returns identities only — no profile — and excludes canary, non-wine and pending rows (Mongo fallback)', async () => {
    WineDefinition.find.mockReturnValue(chain([wine()]));
    const res = await call('GET', '/api/bridge/v1/search?q=salmos');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.wines[0]).toEqual({
      id: ID, slug: 'torres-salmos', producer: 'Torres', name: 'Salmos', type: 'red', colour: null, appellation: 'Priorat', classification: null, classifications: [],
      region: 'Catalonia', country: 'Spain', grapes: ['Cariñena', 'Syrah'], image: 'https://api.test/api/uploads/processed/x.png', imageCredit: 'Estate',
    });
    expect(body.wines[0]).not.toHaveProperty('profile');
    expect(body.wines[0]).not.toHaveProperty('aiProfile');
    const filter = WineDefinition.find.mock.calls[0][0];
    expect(filter).toMatchObject({ nonWine: { $ne: true }, pendingIdentity: { $ne: true }, canary: { $ne: true }, $text: { $search: 'salmos' } });
    expect(WineDefinition.find.mock.results[0].value.limit).toHaveBeenCalledWith(10);
  });

  test('uses Meilisearch when available, keeping its ranking and the same visibility filter', async () => {
    searchService.getIsAvailable.mockReturnValue(true);
    searchService.searchTyped.mockResolvedValue({ ids: [ID2, ID] });
    WineDefinition.find.mockReturnValue(chain([wine(), wine({ _id: ID2, name: 'Salmos Reserva' })]));
    const body = await (await call('GET', '/api/bridge/v1/search?q=salmos')).json();
    expect(searchService.searchTyped).toHaveBeenCalledWith('salmos', { limit: 10 });
    expect(WineDefinition.find.mock.calls[0][0]).toMatchObject({ _id: { $in: [ID2, ID] }, canary: { $ne: true } });
    expect(body.wines.map((w) => w.id)).toEqual([ID2, ID]);
    searchService.getIsAvailable.mockReturnValue(false);
  });

  test('a query shorter than 2 characters is a 400', async () => {
    expect((await call('GET', '/api/bridge/v1/search?q=a')).status).toBe(400);
  });
});

describe('GET /wines/:id', () => {
  test('one wine in full: identity, the registry profile fields only, reviewed windows, published values — and a counted read', async () => {
    findVisibleWine.mockResolvedValue(wine());
    WineVintageProfile.find.mockReturnValue(chain([{ vintage: '2019', relative: false, earlyFrom: 2022, earlyUntil: 2023, peakFrom: 2024, peakUntil: 2030, lateFrom: 2031, lateUntil: 2034 }]));
    dataForWine.mockResolvedValue({ ok: true, fields: [{ key: { name: 'ABV', unit: '%' }, value: 14.5, wineValue: 14.5, overrides: [], contributedBy: 'anna' }, { key: { name: 'Closure' }, value: null }] });
    const res = await call('GET', `/api/bridge/v1/wines/${ID}`);
    expect(res.status).toBe(200);
    const { wine: w } = await res.json();
    expect(findVisibleWine).toHaveBeenCalledWith(ID, expect.objectContaining({ userId: null, roles: [], lean: true }));
    expect(w).toMatchObject({ id: ID, producer: 'Torres', name: 'Salmos', region: 'Catalonia', profile: { body: 'full', description: 'A dense Priorat.', servingTempMin: 16, servingTempMax: 18, needsAir: 'short', source: 'curator' } });
    expect(w.profile).not.toHaveProperty('producerNote');
    expect(w.profile).not.toHaveProperty('inputsSnapshot');
    expect(w.profile).not.toHaveProperty('model');
    expect(w.windows).toEqual([{ vintage: '2019', relative: false, early: { from: 2022, until: 2023 }, peak: { from: 2024, until: 2030 }, late: { from: 2031, until: 2034 } }]);
    expect(WineVintageProfile.find).toHaveBeenCalledWith({ wineDefinition: ID, status: 'reviewed' });
    expect(w.values).toEqual([{ key: { name: 'ABV', unit: '%' }, value: 14.5, wineValue: 14.5, overrides: [] }]);
    expect(JSON.stringify(w.values)).not.toContain('anna');
    expect(recordRead).toHaveBeenCalledWith({ key: 'key:k1', kind: 'key' }, ID);
    expect(createNotifications).not.toHaveBeenCalled();
  });

  test('the profile carries the structure levels the wine has', async () => {
    const base = wine().aiProfile;
    findVisibleWine.mockResolvedValue(wine({ aiProfile: { ...base, bodyLevel: 5, acidityLevel: 4 } }));
    WineVintageProfile.find.mockReturnValue(chain([]));
    dataForWine.mockResolvedValue({ ok: true, fields: [] });
    const { wine: w } = await (await call('GET', `/api/bridge/v1/wines/${ID}`)).json();
    expect(w.profile).toMatchObject({ body: 'full', bodyLevel: 5, acidity: 'medium', acidityLevel: 4 });
    expect(w.profile).not.toHaveProperty('tanninLevel');
  });

  // The translated copy of the prose (utils/profileLanguage) belongs to the
  // member screens of the instance that wrote it: the Bridge sends the
  // English profile only, even while the copy is fresh there.
  test('a translated copy of the prose never travels: the profile is the English one', async () => {
    const aiConfig = require('../config/aiConfig');
    aiConfig.set({ aiTextLanguage: 'de' });
    try {
      const at = new Date('2026-11-13T10:00:00Z');
      const base = wine().aiProfile;
      findVisibleWine.mockResolvedValue(wine({ aiProfile: { ...base, generatedAt: at, localized: { lang: 'de', description: 'Ein dichter Priorat.', flavors: ['Pflaume'], foodPairings: ['Lamm'], generatedAt: at } } }));
      WineVintageProfile.find.mockReturnValue(chain([]));
      dataForWine.mockResolvedValue({ ok: true, fields: [] });
      const res = await call('GET', `/api/bridge/v1/wines/${ID}`);
      expect(res.status).toBe(200);
      const text = await res.text();
      const { wine: w } = JSON.parse(text);
      expect(w.profile).not.toHaveProperty('localized');
      expect(w.profile.description).toBe('A dense Priorat.');
      expect(text).not.toMatch(/localized|Ein dichter Priorat|Pflaume/);
    } finally {
      aiConfig.set({});
    }
  });

  test('a canary fetched through a key is served, audited and reported to the admins at once', async () => {
    findVisibleWine.mockResolvedValue(wine({ canary: true }));
    WineVintageProfile.find.mockReturnValue(chain([]));
    dataForWine.mockResolvedValue({ ok: true, fields: [] });
    User.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([{ _id: 'admin1' }]) }) });
    const res = await call('GET', `/api/bridge/v1/wines/${ID}`);
    expect(res.status).toBe(200);
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'bridge.canary_hit', { type: 'wine', id: ID }, expect.objectContaining({ key: 'k1', instanceHost: 'cellar.example.org' }));
    expect(createNotifications).toHaveBeenCalledWith([expect.objectContaining({ userId: 'admin1', type: 'registry_read_alert', message: expect.stringContaining('Home NAS') })]);
    const body = await res.json();
    expect(body.wine).not.toHaveProperty('canary');
  });

  test('hidden or non-wine rows are 404; a bad id is 400', async () => {
    findVisibleWine.mockResolvedValue(null);
    expect((await call('GET', `/api/bridge/v1/wines/${ID}`)).status).toBe(404);
    findVisibleWine.mockResolvedValue(wine({ nonWine: true }));
    expect((await call('GET', `/api/bridge/v1/wines/${ID}`)).status).toBe(404);
    expect((await call('GET', '/api/bridge/v1/wines/nope')).status).toBe(400);
    expect(recordRead).not.toHaveBeenCalled();
  });
});

describe('POST /wines/changes', () => {
  test('answers only about the ids sent: changed since, and removed (missing or now non-wine)', async () => {
    const ID3 = 'c'.repeat(24);
    WineDefinition.find.mockReturnValue(chain([
      { _id: ID, updatedAt: new Date('2026-09-05'), nonWine: false },
      { _id: ID2, updatedAt: new Date('2026-08-01'), nonWine: false },
    ]));
    const res = await call('POST', '/api/bridge/v1/wines/changes', { ids: [ID, ID2, ID3], since: '2026-09-01T00:00:00Z' });
    expect(res.status).toBe(200);
    const body = await res.json();
    // The same visibility as a single fetch: a hidden row reports as removed,
    // never as changed, so the check is not an existence oracle (audit
    // 2026-09-08).
    expect(WineDefinition.find).toHaveBeenCalledWith(expect.objectContaining({
      _id: { $in: [ID, ID2, ID3] },
      nonWine: { $ne: true },
      pendingIdentity: { $ne: true },
      canary: { $ne: true },
    }));
    expect(body.changed).toEqual([{ id: ID, updatedAt: '2026-09-05T00:00:00.000Z' }]);
    expect(body.removed).toEqual([ID3]);
    expect(body.checked).toBe(3);
  });

  // A sommelier reviewing a window, or a value being published, does not touch
  // the wine record, so the check also asks when those last changed. Without
  // it an install kept "awaiting staff review" for a window the registry had.
  test('a window reviewed or a value published after since marks the wine changed, at that time', async () => {
    const ID3 = 'c'.repeat(24);
    const ID4 = 'd'.repeat(24);
    WineDefinition.find.mockReturnValue(chain([
      { _id: ID, updatedAt: new Date('2026-08-01'), nonWine: false },
      { _id: ID2, updatedAt: new Date('2026-08-01'), nonWine: false },
      { _id: ID3, updatedAt: new Date('2026-08-01'), nonWine: false },
      { _id: ID4, updatedAt: new Date('2026-08-01'), nonWine: true },
    ]));
    WineVintageProfile.aggregate.mockResolvedValue([
      { _id: ID, at: new Date('2026-10-22T21:14:00Z') },
      { _id: ID3, at: new Date('2026-10-15') }, // before since: not a change
    ]);
    RegistryDataValue.aggregate.mockResolvedValue([{ _id: ID2, at: new Date('2026-10-24') }]);

    // A watermark past the cutover: windows and values compare to since.
    const body = await (await call('POST', '/api/bridge/v1/wines/changes', { ids: [ID, ID2, ID3, ID4], since: '2026-10-19T06:30:00Z' })).json();

    // The latest of the three is what the install compares its sync stamp to.
    expect(body.changed).toEqual([
      { id: ID, updatedAt: '2026-10-22T21:14:00.000Z' },
      { id: ID2, updatedAt: '2026-10-24T00:00:00.000Z' },
    ]);
    expect(body.removed).toEqual([ID4]);
    // Only wines present and still wine are asked about, and only reviewed
    // windows and published values count: what a fetch carries.
    const [winStages] = WineVintageProfile.aggregate.mock.calls[0];
    expect(winStages[0].$match).toEqual({ wineDefinition: { $in: [ID, ID2, ID3] }, status: 'reviewed' });
    expect(winStages[1].$group.at).toEqual({ $max: { $max: ['$updatedAt', '$setAt'] } });
    const [valStages] = RegistryDataValue.aggregate.mock.calls[0];
    expect(valStages[0].$match).toEqual({ wineDefinition: { $in: [ID, ID2, ID3] }, status: 'published' });
    expect(valStages[1].$group.at).toEqual({ $max: { $max: ['$updatedAt', '$decidedAt'] } });
  });

  // The backlog: a window reviewed between an install's copy and its last
  // check before windows counted was never reported, and is older than that
  // watermark. A since before the cutover reports every window/value change,
  // so the install's own sync-stamp skip fetches only the copies behind.
  test('a watermark from before windows counted is told about every window and value change', async () => {
    const ID3 = 'c'.repeat(24);
    WineDefinition.find.mockReturnValue(chain([
      { _id: ID, updatedAt: new Date('2026-09-01'), nonWine: false },
      { _id: ID2, updatedAt: new Date('2026-09-01'), nonWine: false },
      { _id: ID3, updatedAt: new Date('2026-09-01'), nonWine: false },
    ]));
    WineVintageProfile.aggregate.mockResolvedValue([{ _id: ID, at: new Date('2026-09-20') }]);
    RegistryDataValue.aggregate.mockResolvedValue([{ _id: ID2, at: new Date('2026-08-23') }]);

    const body = await (await call('POST', '/api/bridge/v1/wines/changes', { ids: [ID, ID2, ID3], since: '2026-10-12T06:30:00Z' })).json();

    expect(body.changed).toEqual([
      { id: ID, updatedAt: '2026-09-20T00:00:00.000Z' },
      // Reported for its value; the time is still the latest of the two.
      { id: ID2, updatedAt: '2026-09-01T00:00:00.000Z' },
    ]);
    // A wine with nothing attached still compares its record to since.
  });

  test("a wine record changed later than its window reports the wine's own time", async () => {
    WineDefinition.find.mockReturnValue(chain([{ _id: ID, updatedAt: new Date('2026-09-20'), nonWine: false }]));
    WineVintageProfile.aggregate.mockResolvedValue([{ _id: ID, at: new Date('2026-09-10') }]);
    const body = await (await call('POST', '/api/bridge/v1/wines/changes', { ids: [ID], since: '2026-09-01T00:00:00Z' })).json();
    expect(body.changed).toEqual([{ id: ID, updatedAt: '2026-09-20T00:00:00.000Z' }]);
  });

  test('no wine left to ask about → no window or value lookup', async () => {
    WineDefinition.find.mockReturnValue(chain([]));
    const body = await (await call('POST', '/api/bridge/v1/wines/changes', { ids: [ID], since: '2026-09-01T00:00:00Z' })).json();
    expect(body.removed).toEqual([ID]);
    expect(WineVintageProfile.aggregate).not.toHaveBeenCalled();
    expect(RegistryDataValue.aggregate).not.toHaveBeenCalled();
  });

  test('rejects an empty list, more than 5,000 ids, a bad id, or a bad date', async () => {
    expect((await call('POST', '/api/bridge/v1/wines/changes', { ids: [] })).status).toBe(400);
    expect((await call('POST', '/api/bridge/v1/wines/changes', { ids: Array(5001).fill(ID) })).status).toBe(400);
    expect((await call('POST', '/api/bridge/v1/wines/changes', { ids: ['nope'] })).status).toBe(400);
    expect((await call('POST', '/api/bridge/v1/wines/changes', { ids: [ID], since: 'yesterday' })).status).toBe(400);
    expect(WineDefinition.find).not.toHaveBeenCalled();
  });
});

describe('contributions', () => {
  test('a request goes through the hosted intake under the key owner and is audited with the instance', async () => {
    createWineRequest.mockResolvedValue({ wineRequest: { _id: 'r1', status: 'pending', wineName: 'Salmos 2019' } });
    const res = await call('POST', '/api/bridge/v1/requests', { wineName: 'Salmos 2019', sourceUrl: 'https://torres.es/salmos' });
    expect(res.status).toBe(201);
    // The third argument is what stamps the origin onto the record itself, so
    // the contributor stays findable after the audit rows expire.
    expect(createWineRequest).toHaveBeenCalledWith(
      'u1',
      { wineName: 'Salmos 2019', sourceUrl: 'https://torres.es/salmos', image: undefined },
      expect.objectContaining({ via: 'bridge' })
    );
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'bridge.request.forwarded', { type: 'wineRequest', id: 'r1' }, expect.objectContaining({ key: 'k1', instanceHost: 'cellar.example.org' }));
    createWineRequest.mockResolvedValue({ error: { status: 400, message: 'Wine name and source URL are required' } });
    expect((await call('POST', '/api/bridge/v1/requests', {})).status).toBe(400);
  });

  test('an install that says it follows the request (follow: true) has it marked at once; one that says nothing does not', async () => {
    const WineRequest = require('../models/WineRequest');
    createWineRequest.mockResolvedValue({ wineRequest: { _id: 'r3', status: 'pending', wineName: 'Salmos 2019' } });
    await call('POST', '/api/bridge/v1/requests', { wineName: 'Salmos 2019', sourceUrl: 'https://torres.es/salmos' });
    expect(WineRequest.updateOne).not.toHaveBeenCalled();
    expect((await call('POST', '/api/bridge/v1/requests', { wineName: 'Salmos 2019', sourceUrl: 'https://torres.es/salmos', follow: true })).status).toBe(201);
    expect(WineRequest.updateOne).toHaveBeenCalledWith({ _id: 'r3' }, { $set: { installFollowsAt: expect.any(Date) } });
    // follow is a flag for the route, never a field the intake sees.
    expect(createWineRequest.mock.calls[1][1]).not.toHaveProperty('follow');
  });

  test('a correction is filed via the shared service with via "bridge"; service codes map to statuses', async () => {
    createFieldCorrection.mockResolvedValue({ ok: true, proposal: { _id: 'p1', status: 'pending' } });
    const res = await call('POST', '/api/bridge/v1/corrections', { wineId: ID, fields: { producer: 'Familia Torres' }, reason: 'The label reads Familia Torres.', evidenceUrl: 'https://torres.es' });
    expect(res.status).toBe(201);
    expect(createFieldCorrection).toHaveBeenCalledWith('u1', { wineId: ID, fields: { producer: 'Familia Torres' }, reason: 'The label reads Familia Torres.', evidenceUrl: 'https://torres.es' }, expect.objectContaining({ via: 'bridge' }));
    expect((await res.json()).proposal).toEqual({ id: 'p1', status: 'pending', applied: false, amended: false });
    // The key owner's own pending proposal absorbed the fields: 200, and the
    // install learns it was an amendment.
    createFieldCorrection.mockResolvedValue({ ok: true, amended: true, proposal: { _id: 'p1', status: 'pending' } });
    const amended = await call('POST', '/api/bridge/v1/corrections', { wineId: ID, fields: { grapes: ['Garnacha'] }, reason: 'Back label lists Garnacha.' });
    expect(amended.status).toBe(200);
    expect((await amended.json()).proposal).toEqual({ id: 'p1', status: 'pending', applied: false, amended: true });
    for (const [code, status] of [['invalid', 400], ['banned', 403], ['limit', 429], ['not_found', 404], ['conflict', 409]]) {
      createFieldCorrection.mockResolvedValue({ ok: false, code, message: 'm' });
      const r = await call('POST', '/api/bridge/v1/corrections', { wineId: ID });
      expect(r.status).toBe(status);
      expect((await r.json()).code).toBe(code);
    }
  });

  test('a value suggestion is filed via the shared service with via "bridge"', async () => {
    suggestValue.mockResolvedValue({ ok: true, value: { _id: 'v1', status: 'suggested' } });
    const res = await call('POST', '/api/bridge/v1/values', { wineId: ID, keyName: 'ABV', value: 14.5, reason: 'Read from the label', vintage: '2019' });
    expect(res.status).toBe(201);
    expect(suggestValue).toHaveBeenCalledWith('u1', expect.objectContaining({ wineId: ID, keyName: 'ABV', value: 14.5, vintage: '2019' }), expect.objectContaining({ via: 'bridge' }));
    expect((await res.json()).suggestion).toEqual({ id: 'v1', status: 'suggested' });
  });
});

// ── Audit 2026-09-08 regressions ─────────────────────────────────────────────

describe('POST /contributions — a wine an install created, into the hosted intake', () => {
  beforeEach(() => checkContributionGate.mockResolvedValue({ ok: true }));
  const body = { name: 'Clos Example', producer: 'Domaine Example', windows: [{ vintage: '2019', peak: { from: 2024, until: 2030 } }] };
  const parsed = { name: 'Clos Example', producer: 'Domaine Example', hints: null, grapes: [], image: null, windows: [{ vintage: '2019', peakFrom: 2024, peakUntil: 2030 }] };

  test('files it under the key owner with via "bridge", audits it with the instance, answers 201', async () => {
    parseContribution.mockReturnValue({ contribution: parsed });
    fileContribution.mockResolvedValue({ wineRequest: { _id: 'r9', status: 'pending', wineName: 'Clos Example', proposedWindows: parsed.windows }, reused: false });
    global.__bridgeQuotaSpends.length = 0;
    const res = await call('POST', '/api/bridge/v1/contributions', body);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ request: { id: 'r9', status: 'pending', wineName: 'Clos Example', reused: false } });
    expect(parseContribution).toHaveBeenCalledWith(body);
    expect(fileContribution).toHaveBeenCalledWith('u1', parsed, expect.objectContaining({ via: 'bridge' }));
    expect(global.__bridgeQuotaSpends).toEqual(['contributions']);
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'bridge.contribution.forwarded', { type: 'wineRequest', id: 'r9' },
      expect.objectContaining({ key: 'k1', instanceHost: 'cellar.example.org', windows: 1 }));
  });

  test('a wine the registry already has is linked on arrival, and the answer says so', async () => {
    const { linkKnownContribution } = require('../services/contributionAutolink');
    const wineRequest = { _id: 'r10', status: 'pending', wineName: 'Clos Example' };
    parseContribution.mockReturnValue({ contribution: parsed });
    fileContribution.mockResolvedValue({ wineRequest, reused: false });
    linkKnownContribution.mockImplementationOnce(async (r) => { r.status = 'resolved'; return { _id: 'w1' }; });
    const res = await call('POST', '/api/bridge/v1/contributions', body);
    expect(linkKnownContribution).toHaveBeenCalledWith(wineRequest, { req: expect.anything() });
    expect(await res.json()).toEqual({ request: { id: 'r10', status: 'resolved', wineName: 'Clos Example', reused: false } });
  });

  test('the same wine still pending answers 200 with that request, and is not audited again', async () => {
    parseContribution.mockReturnValue({ contribution: parsed });
    fileContribution.mockResolvedValue({ wineRequest: { _id: 'r9', status: 'pending', wineName: 'Clos Example' }, reused: true });
    const res = await call('POST', '/api/bridge/v1/contributions', body);
    expect(res.status).toBe(200);
    expect((await res.json()).request).toMatchObject({ id: 'r9', reused: true });
    expect(logAudit).not.toHaveBeenCalled();
  });

  test('a malformed contribution is a 400 before it costs quota, and nothing is filed', async () => {
    parseContribution.mockReturnValue({ error: 'producer is required (at most 200 characters)' });
    global.__bridgeQuotaSpends.length = 0;
    const res = await call('POST', '/api/bridge/v1/contributions', { name: 'x' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'producer is required (at most 200 characters)', code: 'invalid' });
    expect(global.__bridgeQuotaSpends).toEqual([]);
    expect(fileContribution).not.toHaveBeenCalled();
  });

  test('an account banned from contributing is refused before the quota is spent; the tier budget is not applied', async () => {
    parseContribution.mockReturnValue({ contribution: parsed });
    checkContributionGate.mockResolvedValue({ ok: false, code: 'banned', message: 'You are banned from posting content visible to other users' });
    global.__bridgeQuotaSpends.length = 0;
    const res = await call('POST', '/api/bridge/v1/contributions', body);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'banned' });
    expect(checkContributionGate).toHaveBeenCalledWith('u1', { budget: false });
    expect(global.__bridgeQuotaSpends).toEqual([]);
    expect(fileContribution).not.toHaveBeenCalled();
  });
});

describe('audit 2026-09-08 — counting and the kill switch', () => {
  const rateLimitsConfig = require('../config/rateLimits');
  afterEach(() => rateLimitsConfig.set(JSON.parse(JSON.stringify(rateLimitsConfig.defaults))));

  test('a wine fetch counts on the OWNER as well as the key', async () => {
    findVisibleWine.mockResolvedValue(wine());
    await call('GET', `/api/bridge/v1/wines/${ID}`);
    // Detection has to survive key rotation: the two-key cap counts only
    // ACTIVE keys, so revoke-and-remint is free and a per-key row let one
    // account stay under the alert level forever.
    expect(recordRead).toHaveBeenCalledWith({ key: 'user:u1', kind: 'user' }, ID);
    expect(recordRead).toHaveBeenCalledWith({ key: 'key:k1', kind: 'key' }, ID);
  });

  test('a search counts the identities it hands out', async () => {
    searchService.getIsAvailable.mockReturnValue(false);
    WineDefinition.find.mockReturnValue(chain([{ _id: ID, name: 'Salmos' }, { _id: ID2, name: 'Mas La Plana' }]));
    const res = await call('GET', '/api/bridge/v1/search?q=salmos');
    expect(res.status).toBe(200);
    // Ten identities a call, hundreds of calls a day: counting only single
    // fetches left this path invisible to the copy detector.
    expect(recordRead).toHaveBeenCalledWith({ key: 'user:u1', kind: 'user' }, [ID, ID2]);
  });

  test('the kill switch closes the protocol with a 503, before the key is even read', async () => {
    rateLimitsConfig.set({ ...rateLimitsConfig.get(), bridge: { ...rateLimitsConfig.get().bridge, enabled: 0 } });
    const res = await call('GET', '/api/bridge/v1/me');
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe('closed');
  });

  test('a canary raises at most one notification per key per day; every hit is audited', async () => {
    findVisibleWine.mockResolvedValue(wine({ canary: true }));
    await call('GET', `/api/bridge/v1/wines/${ID}`);
    expect(createNotifications).toHaveBeenCalledTimes(1);

    // Second hit the same day: the conditional update matches nothing.
    BridgeKey.findOneAndUpdate.mockReturnValue({ select: () => ({ lean: () => Promise.resolve(null) }) });
    createNotifications.mockClear();
    logAudit.mockClear();
    await call('GET', `/api/bridge/v1/wines/${ID}`);
    expect(createNotifications).not.toHaveBeenCalled();
    // Canary ids are discoverable from public pages, so the alarm is
    // throttled — but the audit trail is not.
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'bridge.canary_hit', expect.anything(), expect.anything());
  });

  test('a malformed request is refused before it costs quota', async () => {
    global.__bridgeQuotaSpends.length = 0;
    expect((await call('POST', '/api/bridge/v1/wines/changes', { ids: [] })).status).toBe(400);
    expect((await call('GET', '/api/bridge/v1/search?q=a')).status).toBe(400);
    // With one change check a day, a single malformed call used to silence the
    // weekly refresh until UTC midnight.
    expect(global.__bridgeQuotaSpends).toEqual([]);

    // …and a well-formed one still spends.
    WineDefinition.find.mockReturnValue(chain([]));
    expect((await call('POST', '/api/bridge/v1/wines/changes', { ids: [ID] })).status).toBe(200);
    expect(global.__bridgeQuotaSpends).toEqual(['changeChecks']);
  });
});

describe('GET /requests — what became of the requests this install filed', () => {
  const WineRequest = require('../models/WineRequest');
  const RQ1 = 'c'.repeat(24); const RQ2 = 'd'.repeat(24);

  test('only the key owner\'s own bridge requests answer; a resolved one carries its visible wine', async () => {
    WineRequest.find.mockReturnValue(chain([
      { _id: RQ1, status: 'resolved', linkedWineDefinition: ID, adminNotes: 'Added', resolvedAt: new Date('2026-10-01T10:00:00Z') },
      { _id: RQ2, status: 'rejected', adminNotes: 'Not a wine', resolvedAt: new Date('2026-10-02T10:00:00Z') },
    ]));
    WineDefinition.find.mockReturnValue(chain([wine()]));
    const res = await call('GET', `/api/bridge/v1/requests?ids=${RQ1},${RQ2},not-an-id`);
    expect(res.status).toBe(200);
    expect(WineRequest.find).toHaveBeenCalledWith({ _id: { $in: [RQ1, RQ2] }, user: 'u1', via: 'bridge' });
    // A wine still pending identity or flagged non-wine never travels.
    expect(WineDefinition.find.mock.calls[0][0]).toMatchObject({ nonWine: { $ne: true }, pendingIdentity: { $ne: true } });
    const body = await res.json();
    expect(body.requests[0]).toMatchObject({ id: RQ1, status: 'resolved', notes: 'Added', wine: { id: ID, name: 'Salmos', producer: 'Torres' } });
    expect(body.requests[1]).toMatchObject({ id: RQ2, status: 'rejected', notes: 'Not a wine', wine: null });
  });

  test('asking about a pending request marks it followed by the install (once); decided ones are left alone', async () => {
    const RQ3 = 'e'.repeat(24);
    WineRequest.find.mockReturnValue(chain([
      { _id: RQ1, status: 'pending' },
      { _id: RQ2, status: 'resolved', linkedWineDefinition: ID },
      { _id: RQ3, status: 'pending', installFollowsAt: new Date('2026-10-01T10:00:00Z') },
    ]));
    WineDefinition.find.mockReturnValue(chain([]));
    expect((await call('GET', `/api/bridge/v1/requests?ids=${RQ1},${RQ2},${RQ3}`)).status).toBe(200);
    expect(WineRequest.updateMany).toHaveBeenCalledTimes(1);
    expect(WineRequest.updateMany).toHaveBeenCalledWith(
      { _id: { $in: [RQ1] }, installFollowsAt: null },
      { $set: { installFollowsAt: expect.any(Date) } }
    );
  });

  test('no usable id is a 400; more than 50 are capped', async () => {
    expect((await call('GET', '/api/bridge/v1/requests?ids=x,y')).status).toBe(400);
    WineRequest.find.mockReturnValue(chain([]));
    const many = Array.from({ length: 60 }, (_, i) => i.toString(16).padStart(24, '0')).join(',');
    expect((await call('GET', `/api/bridge/v1/requests?ids=${many}`)).status).toBe(200);
    expect(WineRequest.find.mock.calls[0][0]._id.$in).toHaveLength(50);
  });
});

// #1460: the extra links and the back label an install forwards reach the
// shared service the way the first link and the front photo do.
test('the extra links and the back label reach the shared service', async () => {
  createWineRequest.mockResolvedValue({ wineRequest: { _id: 'r2', status: 'pending', wineName: 'X' } });
  const res = await call('POST', '/api/bridge/v1/requests', {
    wineName: 'X', sourceUrl: 'https://a.example', sourceUrls: ['https://a.example', 'https://b.example'], backImage: 'https://a.example/back.jpg',
  });
  expect(res.status).toBe(201);
  expect(createWineRequest).toHaveBeenCalledWith(
    'u1',
    { wineName: 'X', sourceUrl: 'https://a.example', sourceUrls: ['https://a.example', 'https://b.example'], image: undefined, backImage: 'https://a.example/back.jpg' },
    expect.objectContaining({ via: 'bridge' })
  );
});
