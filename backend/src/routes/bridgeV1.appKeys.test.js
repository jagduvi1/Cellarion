/**
 * The Registry API for apps: the protocol router (routes/bridgeV1.js) answering
 * an APP key, at /api/registry/v1 as at /api/bridge/v1.
 *
 * WHY THIS TEST EXISTS:
 * The Registry Data Terms promise app keys the open layer and nothing more:
 * identities, page links, the description prose and public values; a member's
 * photo only when the app asks, and never a picture that carries a credit
 * (someone else's, shown here with permission); never drink windows, the
 * structured profile or the community rating. Every app reply carries the
 * licence it is given under. And a photo that arrives through any key is
 * re-encoded before it is stored, so no camera data (GPS included) is kept.
 * The key's kind decides all of this, not the address it was sent to.
 */
jest.mock('../models/WineDefinition', () => ({ find: jest.fn() }));
jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn(), aggregate: jest.fn().mockResolvedValue([]) }));
jest.mock('../models/RegistryDataValue', () => ({ aggregate: jest.fn().mockResolvedValue([]) }));
jest.mock('../models/User', () => ({ find: jest.fn() }));
jest.mock('../models/BottleImage', () => ({ find: jest.fn() }));
jest.mock('../models/WineRequest', () => ({
  find: jest.fn(), updateOne: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({}),
}));
jest.mock('../services/search', () => ({ getIsAvailable: jest.fn(() => false), search: jest.fn() }));
jest.mock('../services/wineVisibility', () => ({ findVisibleWine: jest.fn() }));
jest.mock('../services/photoState', () => ({ absoluteImageUrl: (p) => (p ? (/^https?:/.test(p) ? p : `https://api.test${p}`) : null) }));
jest.mock('../services/registryReadTracker', () => ({ recordRead: jest.fn().mockResolvedValue({ distinct: 1 }) }));
jest.mock('../services/registryDataOps', () => ({ dataForWine: jest.fn(), suggestValue: jest.fn() }));
jest.mock('../services/wineProposalOps', () => ({ createFieldCorrection: jest.fn() }));
jest.mock('../services/accountOps', () => ({ createWineRequest: jest.fn() }));
jest.mock('../services/registryContributionIntake', () => ({ parseContribution: jest.fn(), fileContribution: jest.fn() }));
jest.mock('../services/contributionGate', () => ({ checkContributionGate: jest.fn() }));
jest.mock('../services/notifications', () => ({ createNotifications: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../utils/clientIp', () => ({ rateLimitKey: (req) => req.ip || '127.0.0.1' }));
jest.mock('../config/legal', () => ({ CURRENT_REGISTRY_TERMS_VERSION: '2026-12' }));
jest.mock('../models/BridgeKey', () => ({
  findOneAndUpdate: jest.fn(() => ({ select: () => ({ lean: () => Promise.resolve({ _id: 'k1' }) }) })),
}));
// The key stand-in: `x-test-kind: app` makes it an app key; anything else an
// install key written before kinds existed (no field at all).
jest.mock('../middleware/bridgeKeyAuth', () => ({
  requireBridgeKey: jest.fn((req, res, next) => {
    if (req.headers['x-test-key'] !== 'good') return res.status(401).json({ code: 'no_key' });
    const app = req.headers['x-test-kind'] === 'app';
    req.user = { id: 'u1', roles: ['user'] };
    req.bridge = {
      key: { id: 'k1', name: app ? 'Tasting app' : 'Home NAS', prefix: 'cbr_12345678', instanceHost: app ? null : 'cellar.example.org' },
      keyDoc: { _id: 'k1', user: 'u1', createdAt: new Date(), termsVersion: '2026-12', ...(app ? { kind: 'app', appUrl: 'https://tasting.example/' } : {}) },
    };
    next();
  }),
}));
global.__appQuotaSpends = [];
global.__appQuotaFull = false;
jest.mock('../services/bridgeQuota', () => ({
  quota: jest.fn((kind) => (req, res, next) => {
    if (global.__appQuotaFull) return res.status(429).json({ code: 'quota', kind });
    global.__appQuotaSpends.push(kind);
    next();
  }),
  usageFor: jest.fn().mockResolvedValue({ day: '2026-12-03', used: {}, caps: {} }),
  QUOTAS: { searches: 600, fetches: 300, changeChecks: 1, contributions: 50 },
  capsNow: () => ({ searches: 600, fetches: 300, changeChecks: 1, contributions: 50 }),
}));

const express = require('express');
const http = require('http');
const sharp = require('sharp');
const WineDefinition = require('../models/WineDefinition');
const WineVintageProfile = require('../models/WineVintageProfile');
const WineRequest = require('../models/WineRequest');
const BottleImage = require('../models/BottleImage');
const { findVisibleWine } = require('../services/wineVisibility');
const { dataForWine } = require('../services/registryDataOps');
const { createWineRequest } = require('../services/accountOps');
const { parseContribution, fileContribution } = require('../services/registryContributionIntake');
const { checkContributionGate } = require('../services/contributionGate');
const router = require('./bridgeV1');

let server;
let baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json({ limit: '1200kb' }));
  app.use('/api/bridge/v1', router);
  app.use('/api/registry/v1', router);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });
beforeEach(() => {
  jest.clearAllMocks();
  global.__appQuotaSpends.length = 0;
  global.__appQuotaFull = false;
  // The default wine's photo was taken by a member of their own bottle.
  BottleImage.find.mockReturnValue(chain([{ processedUrl: '/api/uploads/processed/x.webp', originalUrl: null }]));
});

const call = (method, path, { kind = 'app', body } = {}) => fetch(`${baseUrl}${path}`, {
  method,
  headers: { 'x-test-key': 'good', 'x-test-kind': kind, 'Content-Type': 'application/json' },
  body: body && method !== 'GET' ? JSON.stringify(body) : undefined,
});
const chain = (result) => {
  const c = {};
  for (const m of ['select', 'populate', 'sort', 'limit']) c[m] = jest.fn(() => c);
  c.lean = jest.fn(() => Promise.resolve(result));
  return c;
};
const ID = 'a'.repeat(24);
const wine = (over = {}) => ({
  _id: ID, name: 'Salmos', producer: 'Torres', slug: 'torres-salmos', type: 'red', appellation: 'Priorat',
  region: { name: 'Catalonia' }, country: { name: 'Spain' }, grapes: [{ name: 'Cariñena' }],
  image: '/api/uploads/processed/x.webp', imageCredit: null, lwin: { lwin7: '1234567' }, updatedAt: new Date('2026-09-01'),
  communityRating: { averageNormalized: 0.9, reviewCount: 4 },
  aiProfile: { body: 'full', tannin: 'high', acidity: 'medium', sweetness: 'dry', flavors: ['plum'], foodPairings: ['lamb'], description: 'A dense Priorat.', source: 'curator' },
  ...over,
});
const ATTRIBUTION = 'Wine data from the Cellarion registry (cellarion.app), ODbL';

describe('the licence and the key on GET /me', () => {
  test('an app key is told its kind, its website and the licence; an install key its kind only', async () => {
    const app = await (await call('GET', '/api/registry/v1/me')).json();
    expect(app.key).toMatchObject({ kind: 'app', appUrl: 'https://tasting.example/' });
    expect(app.licence.data).toEqual({ name: 'ODbL-1.0', url: 'https://opendatacommons.org/licenses/odbl/1-0/', contents: 'DbCL-1.0', attribution: ATTRIBUTION });
    expect(app.licence.photos.credit).toBe('Photo: Cellarion registry');
    expect(app.protocol).toBe('v2');

    const install = await (await call('GET', '/api/bridge/v1/me', { kind: 'install' })).json();
    expect(install.key.kind).toBe('install');
    expect(install).not.toHaveProperty('licence');
    expect(install.key).not.toHaveProperty('appUrl');
  });
});

describe('GET /search for an app key', () => {
  test('identities with their page link and the licence, no photo unless asked, the current protocol without a header', async () => {
    WineDefinition.find.mockReturnValue(chain([wine()]));
    const body = await (await call('GET', '/api/registry/v1/search?q=salmos')).json();
    expect(body.licence.data.attribution).toBe(ATTRIBUTION);
    const w = body.wines[0];
    expect(w).toMatchObject({ id: ID, name: 'Salmos', url: 'https://cellarion.app/wines/torres-salmos' });
    expect(w).not.toHaveProperty('image');
    expect(w).not.toHaveProperty('imageCredit');
    // v2 without asking: the label sweetness travels as its own field.
    expect(w).toHaveProperty('labelSweetness');
  });

  test('with include=image: a member photo as a link; a credited picture, an outside link and no picture as null', async () => {
    WineDefinition.find.mockReturnValue(chain([
      wine(),
      wine({ _id: 'b'.repeat(24), slug: 'credited', imageCredit: 'Estate' }),
      wine({ _id: 'c'.repeat(24), slug: 'linked', image: 'https://producer.example/bottle.jpg' }),
      wine({ _id: 'd'.repeat(24), slug: 'none', image: null }),
    ]));
    const body = await (await call('GET', '/api/registry/v1/search?q=salmos&include=image')).json();
    expect(body.wines.map((w) => w.image)).toEqual(['https://api.test/api/uploads/processed/x.webp', null, null, null]);
    expect(body.wines.every((w) => !('imageCredit' in w))).toBe(true);
  });

  test('with include=image: a photo attached straight to the wine, not from a member\'s bottle, is null', async () => {
    WineDefinition.find.mockReturnValue(chain([wine({ image: '/api/uploads/processed/attached.webp' })]));
    BottleImage.find.mockReturnValue(chain([]));
    const body = await (await call('GET', '/api/registry/v1/search?q=salmos&include=image')).json();
    expect(body.wines[0].image).toBeNull();
    expect(BottleImage.find.mock.calls[0][0].bottle).toEqual({ $ne: null });
  });

  test('a repeated or non-string include is no request for photos', async () => {
    WineDefinition.find.mockReturnValue(chain([wine()]));
    const body = await (await call('GET', '/api/registry/v1/search?q=salmos&include=image&include=image')).json();
    expect(body.wines[0]).not.toHaveProperty('image');
  });

  test('an install key keeps its picture fields and gets no licence block, at either address', async () => {
    for (const path of ['/api/bridge/v1/search?q=salmos', '/api/registry/v1/search?q=salmos']) {
      WineDefinition.find.mockReturnValue(chain([wine({ imageCredit: 'Estate' })]));
      const body = await (await call('GET', path, { kind: 'install' })).json();
      expect(body).not.toHaveProperty('licence');
      expect(body.wines[0]).toMatchObject({ image: 'https://api.test/api/uploads/processed/x.webp', imageCredit: 'Estate' });
    }
  });
});

describe('GET /wines/:id for an app key', () => {
  beforeEach(() => {
    findVisibleWine.mockResolvedValue(wine());
    dataForWine.mockResolvedValue({ ok: true, fields: [{ key: { name: 'ABV' }, value: 14.5, wineValue: 14.5, overrides: [] }] });
  });

  test('the open layer only: identity, link, the description prose and public values; no windows, structure, rating or LWIN', async () => {
    const body = await (await call('GET', `/api/registry/v1/wines/${ID}`)).json();
    expect(body.licence.data.name).toBe('ODbL-1.0');
    expect(body.wine).toMatchObject({
      id: ID, url: 'https://cellarion.app/wines/torres-salmos',
      values: [{ key: { name: 'ABV' }, value: 14.5, wineValue: 14.5, overrides: [] }],
    });
    // The style sentence is the structured profile in words: not open data.
    expect(body.wine.profile).toEqual({ description: 'A dense Priorat.', source: 'curator' });
    // LWIN codes are Liv-ex's and almost no wine has one: not part of the app reply.
    for (const field of ['windows', 'communityRating', 'image', 'imageCredit', 'lwin']) expect(body.wine).not.toHaveProperty(field);
    // The window query is not even run for an app key.
    expect(WineVintageProfile.find).not.toHaveBeenCalled();
  });

  test('the photo on request', async () => {
    const body = await (await call('GET', `/api/registry/v1/wines/${ID}?include=image`)).json();
    expect(body.wine.image).toBe('https://api.test/api/uploads/processed/x.webp');
  });

  test('a quarantined non-wine is not found, for an app key or an install key', async () => {
    findVisibleWine.mockResolvedValue(wine({ nonWine: true }));
    expect((await call('GET', `/api/registry/v1/wines/${ID}`)).status).toBe(404);
    expect((await call('GET', `/api/bridge/v1/wines/${ID}`, { kind: 'install' })).status).toBe(404);
    expect(findVisibleWine.mock.calls[0][1].select).toMatch(/\bnonWine\b/);
  });

  test('the classification rows are read as search reads them', async () => {
    findVisibleWine.mockResolvedValue(wine({ classifications: [{ _id: 'c1', name: 'Grand Cru', kind: 'vineyard_rank' }] }));
    const body = await (await call('GET', `/api/registry/v1/wines/${ID}`)).json();
    expect(body.wine.classifications).toEqual([expect.objectContaining({ name: 'Grand Cru', kind: 'vineyard_rank' })]);
    expect(findVisibleWine.mock.calls[0][1].populate).toEqual(expect.arrayContaining([{ path: 'classifications', select: 'name kind' }]));
  });

  test('an install key still gets the wine in full', async () => {
    WineVintageProfile.find.mockReturnValue(chain([{ vintage: '2019', peakFrom: 2024, peakUntil: 2030 }]));
    const body = await (await call('GET', `/api/bridge/v1/wines/${ID}`, { kind: 'install' })).json();
    expect(body.wine.windows).toHaveLength(1);
    expect(body.wine.lwin).toEqual({ lwin7: '1234567' });
    expect(body.wine.profile).toMatchObject({ flavors: ['plum'], foodPairings: ['lamb'] });
    expect(body.wine).toHaveProperty('communityRating');
    expect(body).not.toHaveProperty('licence');
  });
});

describe('POST /wines/changes for an app key', () => {
  const ask = (kind) => call('POST', `/api/${kind === 'app' ? 'registry' : 'bridge'}/v1/wines/changes`, { kind, body: { ids: [ID], since: '2026-11-01T00:00:00Z' } });

  test('a reviewed drink window is no change to an app key, which never receives windows', async () => {
    WineDefinition.find.mockReturnValue(chain([{ _id: ID, updatedAt: new Date('2026-09-01') }]));
    WineVintageProfile.aggregate.mockResolvedValue([{ _id: ID, at: new Date('2026-11-20') }]);
    const body = await (await ask('app')).json();
    expect(body.changed).toEqual([]);
    expect(WineVintageProfile.aggregate).not.toHaveBeenCalled();
  });

  test('an install key is still told about it', async () => {
    WineDefinition.find.mockReturnValue(chain([{ _id: ID, updatedAt: new Date('2026-09-01') }]));
    WineVintageProfile.aggregate.mockResolvedValue([{ _id: ID, at: new Date('2026-11-20') }]);
    const body = await (await ask('install')).json();
    expect(body.changed.map((c) => c.id)).toEqual([ID]);
  });
});

describe('GET /requests for an app key', () => {
  test('a resolved request carries the wine as an app sees it, and the reply the licence', async () => {
    WineRequest.find.mockReturnValue(chain([{ _id: 'e'.repeat(24), status: 'resolved', linkedWineDefinition: ID, adminNotes: null, resolvedAt: null, installFollowsAt: new Date() }]));
    WineDefinition.find.mockReturnValue(chain([wine({ imageCredit: 'Estate' })]));
    const body = await (await call('GET', `/api/registry/v1/requests?ids=${'e'.repeat(24)}&include=image`)).json();
    expect(body.licence.data.attribution).toBe(ATTRIBUTION);
    expect(body.requests[0].wine).toMatchObject({ id: ID, url: 'https://cellarion.app/wines/torres-salmos', image: null });
    expect(body.requests[0].wine).not.toHaveProperty('imageCredit');
  });
});

describe('a photo that arrives through a key is re-encoded before it is stored', () => {
  const photoWithCameraData = async () => {
    const jpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#7a1f2b' } })
      .jpeg()
      .withExif({ IFD0: { Copyright: 'camera-owner', Make: 'PhoneMaker' } })
      .toBuffer();
    expect((await sharp(jpeg).metadata()).exif).toBeDefined();
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  };
  const decode = (dataUrl) => Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');

  test('a wine request: WebP without the camera data, front and back', async () => {
    createWineRequest.mockResolvedValue({ wineRequest: { _id: 'f'.repeat(24), status: 'pending', wineName: 'X' } });
    const photo = await photoWithCameraData();
    const res = await call('POST', '/api/registry/v1/requests', { body: { wineName: 'X', sourceUrl: 'https://a.example', image: photo, backImage: photo } });
    expect(res.status).toBe(201);
    const sent = createWineRequest.mock.calls[0][1];
    for (const field of ['image', 'backImage']) {
      expect(sent[field].startsWith('data:image/webp;base64,')).toBe(true);
      const meta = await sharp(decode(sent[field])).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.exif).toBeUndefined();
    }
  });

  test('from an install key too, and a link passes as it is', async () => {
    createWineRequest.mockResolvedValue({ wineRequest: { _id: 'f'.repeat(24), status: 'pending', wineName: 'X' } });
    const photo = await photoWithCameraData();
    await call('POST', '/api/bridge/v1/requests', { kind: 'install', body: { wineName: 'X', sourceUrl: 'https://a.example', image: photo, backImage: 'https://a.example/back.jpg' } });
    const sent = createWineRequest.mock.calls[0][1];
    expect(sent.image.startsWith('data:image/webp;base64,')).toBe(true);
    expect(sent.backImage).toBe('https://a.example/back.jpg');
  });

  test('an inline photo that cannot be read is refused before the quota is spent', async () => {
    const res = await call('POST', '/api/registry/v1/requests', { body: { wineName: 'X', sourceUrl: 'https://a.example', image: 'data:image/jpeg;base64,bm90LWFuLWltYWdl' } });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('invalid');
    expect(createWineRequest).not.toHaveBeenCalled();
    expect(global.__appQuotaSpends).toEqual([]);
  });

  const svgAsPng = `data:image/png;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="7900" height="7900"/>').toString('base64')}`;
  const jpegStartOnly = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from('not really a jpeg')]).toString('base64')}`;

  test('bytes that are not a JPEG, PNG or WebP are refused before the quota, whatever type is declared', async () => {
    const res = await call('POST', '/api/registry/v1/requests', { body: { wineName: 'X', sourceUrl: 'https://a.example', image: svgAsPng } });
    expect(res.status).toBe(400);
    expect(global.__appQuotaSpends).toEqual([]);
    expect(createWineRequest).not.toHaveBeenCalled();
  });

  test('a key out of quota never has its photo decoded', async () => {
    global.__appQuotaFull = true;
    // Decoded first, this photo would answer 400; the quota answers before any decode.
    const res = await call('POST', '/api/registry/v1/requests', { body: { wineName: 'X', sourceUrl: 'https://a.example', image: jpegStartOnly } });
    expect(res.status).toBe(429);
    expect(createWineRequest).not.toHaveBeenCalled();
  });

  test('a photo that starts as a JPEG but cannot be decoded is refused after the quota', async () => {
    const res = await call('POST', '/api/registry/v1/requests', { body: { wineName: 'X', sourceUrl: 'https://a.example', backImage: jpegStartOnly } });
    expect(res.status).toBe(400);
    expect(global.__appQuotaSpends).toEqual(['contributions']);
    expect(createWineRequest).not.toHaveBeenCalled();
  });

  test('a space in front cannot carry a photo past the re-encode, and a list is refused', async () => {
    createWineRequest.mockResolvedValue({ wineRequest: { _id: 'f'.repeat(24), status: 'pending', wineName: 'X' } });
    const photo = await photoWithCameraData();
    const res = await call('POST', '/api/registry/v1/requests', { body: { wineName: 'X', sourceUrl: 'https://a.example', image: ` ${photo}` } });
    expect(res.status).toBe(201);
    const sent = createWineRequest.mock.calls[0][1];
    expect(sent.image.startsWith('data:image/webp;base64,')).toBe(true);
    expect((await sharp(decode(sent.image)).metadata()).exif).toBeUndefined();

    createWineRequest.mockClear();
    const listed = await call('POST', '/api/registry/v1/requests', { body: { wineName: 'X', sourceUrl: 'https://a.example', image: [photo] } });
    expect(listed.status).toBe(400);
    expect(createWineRequest).not.toHaveBeenCalled();
  });

  test('a contributed wine whose photo is not an image is refused before the quota', async () => {
    parseContribution.mockReturnValue({ contribution: { ref: 'w1', name: 'Clos Example', producer: 'Domaine Example', hints: null, grapes: [], image: svgAsPng, windows: [] } });
    checkContributionGate.mockResolvedValue({ ok: true });
    const res = await call('POST', '/api/registry/v1/contributions', { body: { ref: 'w1' } });
    expect(res.status).toBe(400);
    expect(global.__appQuotaSpends).toEqual([]);
    expect(fileContribution).not.toHaveBeenCalled();
  });

  test('a contributed wine: its photo re-encoded the same way', async () => {
    const photo = await photoWithCameraData();
    parseContribution.mockReturnValue({ contribution: { ref: 'w1', name: 'Clos Example', producer: 'Domaine Example', hints: null, grapes: [], image: photo, windows: [] } });
    checkContributionGate.mockResolvedValue({ ok: true });
    fileContribution.mockResolvedValue({ wineRequest: { _id: 'f'.repeat(24), status: 'pending', wineName: 'Clos Example', proposedWindows: [] }, reused: false });
    const res = await call('POST', '/api/registry/v1/contributions', { body: { ref: 'w1' } });
    expect(res.status).toBe(201);
    const filed = fileContribution.mock.calls[0][1];
    expect((await sharp(decode(filed.image)).metadata()).exif).toBeUndefined();
  });
});
