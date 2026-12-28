/**
 * Registry lockdown (2026-09-06, L3/L4) on GET /api/wines/:idOrSlug/public:
 * an anonymous visitor gets the prose-only profile, a signed-in member the
 * full one on the SAME endpoint; every read is counted and an anonymous
 * address past the daily distinct cap is refused; a canary page is served
 * with noindex and never says it is one.
 */
const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

jest.mock('../services/search', () => ({
  indexWine: jest.fn(), removeWine: jest.fn(), getIsAvailable: jest.fn(() => false), search: jest.fn(),
}));
// The page around the wine has its own tests; here it would query models
// this suite does not mock.
jest.mock('../services/winePageContext', () => ({ buildWinePageContext: jest.fn(async () => null) }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/labelScan', () => ({ identifyWineFromText: jest.fn(), scanLabel: jest.fn() }));
jest.mock('../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn(), findOrCreateRegion: jest.fn() }));
jest.mock('../services/wineCommit', () => ({ validateNewWineFields: jest.fn(), MAX_WINE_FIELD: 200, MAX_GRAPES: 20 }));
jest.mock('../middleware/aiBurstLimiter', () => (req, res, next) => next());
jest.mock('../models/Bottle', () => ({ find: jest.fn(), countDocuments: jest.fn(), aggregate: jest.fn(), distinct: jest.fn() }));
jest.mock('../models/Country', () => ({ find: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/Region', () => ({ find: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/Grape', () => ({ find: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({
  find: jest.fn(), findOne: jest.fn(), findById: jest.fn(), countDocuments: jest.fn(),
  slugFilter: jest.fn((slug) => ({ $or: [{ slug: String(slug).toLowerCase() }] })),
}));
jest.mock('../models/WineTextTranslation', () => ({ findOne: jest.fn(() => ({ select: () => ({ lean: async () => null }) })) }));
const mockGate = jest.fn();
jest.mock('../services/registryReadTracker', () => ({
  gateAnonymousRead: (...a) => mockGate(...a),
  CAP_MESSAGE: 'Daily reading limit for anonymous access reached. Sign in to keep reading, or come back tomorrow.',
}));

const WineDefinition = require('../models/WineDefinition');

const PROFILE = {
  description: 'Dark cherry, tar and roses.', body: 'full', tannin: 'firm', acidity: 'high', sweetness: 'dry',
  flavors: ['cherry', 'tar'], foodPairings: ['braised beef'], confidence: 0.8, source: 'curator',
};
const WINE = { _id: 'w1', name: 'Barolo', producer: 'Cà di Bruno', slug: 'barolo', aiProfile: PROFILE, canary: false };

let server;
let base;
beforeAll((done) => {
  const a = express();
  a.set('trust proxy', true);
  a.use(express.json());
  a.use('/api/wines', require('./wines'));
  server = http.createServer(a);
  server.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });

const get = async (headers = {}, lang = '') => {
  const res = await fetch(`${base}/api/wines/barolo/public${lang && `?lang=${lang}`}`, { headers });
  return { status: res.status, robots: res.headers.get('x-robots-tag'), body: await res.json() };
};
const memberToken = () => jwt.sign({ id: 'a'.repeat(24), roles: ['user'], plan: 'free' }, process.env.JWT_SECRET, { expiresIn: '5m' });

beforeEach(() => {
  jest.clearAllMocks();
  mockGate.mockResolvedValue({ allowed: true, distinct: 1 });
  WineDefinition.findOne.mockReturnValue({ populate: () => ({ select: () => Promise.resolve({ ...WINE }) }) });
});

test('an anonymous visitor gets the prose-only profile', async () => {
  const { status, body } = await get();
  expect(status).toBe(200);
  expect(body.wine.aiProfile).toEqual({ description: PROFILE.description, style: 'full-bodied, firm tannin, high acidity, dry', source: 'curator' });
  expect(body.wine).not.toHaveProperty('canary');
});

test('a signed-in member gets the full profile on the same endpoint', async () => {
  const { status, body } = await get({ authorization: `Bearer ${memberToken()}` });
  expect(status).toBe(200);
  expect(body.wine.aiProfile).toEqual(PROFILE);
  expect(mockGate).toHaveBeenCalledTimes(1);
});

test('a public-demo session reads as a visitor: prose-only profile, no drink windows', async () => {
  const { buildWinePageContext } = require('../services/winePageContext');
  const demo = jwt.sign({ id: 'd'.repeat(24), roles: ['user'], plan: 'free', isDemo: true }, process.env.JWT_SECRET, { expiresIn: '5m' });
  const res = await fetch(`${base}/api/wines/barolo/public`, { headers: { authorization: `Bearer ${demo}` } });
  const body = await res.json();
  expect(body.wine.aiProfile).toEqual({ description: PROFILE.description, style: 'full-bodied, firm tannin, high acidity, dry', source: 'curator' });
  expect(buildWinePageContext.mock.calls[0][1]).toEqual({ full: false });
  expect(res.headers.get('vary')).toMatch(/Authorization/i);

  buildWinePageContext.mockClear();
  await get({ authorization: `Bearer ${memberToken()}` });
  expect(buildWinePageContext.mock.calls[0][1]).toEqual({ full: true });
});

test('every read is counted, and an anonymous address past the daily cap is refused', async () => {
  mockGate.mockResolvedValue({ allowed: false, distinct: 301 });
  const { status, body } = await get();
  expect(status).toBe(429);
  expect(body.error).toMatch(/Daily reading limit/);
  expect(mockGate.mock.calls[0][1]).toBe('w1');
});

test('a canary page is served with noindex and never says it is one', async () => {
  WineDefinition.findOne.mockReturnValue({ populate: () => ({ select: () => Promise.resolve({ ...WINE, canary: true }) }) });
  const { status, robots, body } = await get();
  expect(status).toBe(200);
  expect(robots).toBe('noindex, nofollow');
  expect(body.wine).not.toHaveProperty('canary');
  expect(body.wine.name).toBe('Barolo');
});

test('a real wine page carries no robots header', async () => {
  const { robots } = await get();
  expect(robots).toBeNull();
});

// The translated prose (utils/profileLanguage, SuperAdmin → AI): shown on the
// wine page while it is fresh — the description for everyone, the lists on
// the member tier that has them — and never in a language no longer set or
// for English text it was not made from.
describe('the translated copy of the prose', () => {
  const aiConfig = require('../config/aiConfig');
  const AT = new Date('2026-11-13T10:00:00Z');
  const COPY = { lang: 'de', description: 'Dunkle Kirsche, Teer und Rosen.', flavors: ['Kirsche', 'Teer'], foodPairings: ['Schmorbraten'], generatedAt: AT };
  const serve = (profile) => WineDefinition.findOne.mockReturnValue({
    populate: () => ({ select: () => Promise.resolve({ ...WINE, aiProfile: profile }) }),
  });
  afterEach(() => aiConfig.set({}));

  test('a member gets the fresh copy beside the English, which stays as it is', async () => {
    aiConfig.set({ aiTextLanguage: 'de' });
    serve({ ...PROFILE, generatedAt: AT, localized: COPY });
    const { body } = await get({ authorization: `Bearer ${memberToken()}` }, 'de');
    expect(body.wine.aiProfile.description).toBe(PROFILE.description);
    expect(body.wine.aiProfile.flavors).toEqual(PROFILE.flavors);
    expect(body.wine.aiProfile.localized).toEqual({ ...COPY, generatedAt: AT.toISOString() });
  });

  test('a visitor gets the translated description only, as the tier gives the English', async () => {
    aiConfig.set({ aiTextLanguage: 'de' });
    serve({ ...PROFILE, generatedAt: AT, localized: COPY });
    const { body } = await get({}, 'de');
    expect(body.wine.aiProfile).toEqual({
      description: PROFILE.description, style: 'full-bodied, firm tannin, high acidity, dry', source: 'curator',
      localized: { lang: 'de', description: COPY.description },
    });
  });

  test('a reader in another language, or in English, gets no copy that is not in theirs', async () => {
    serve({ ...PROFILE, generatedAt: AT, localized: COPY });
    for (const lang of ['fr', '']) {
      const member = await get({ authorization: `Bearer ${memberToken()}` }, lang);
      const { localized, ...english } = member.body.wine.aiProfile;
      expect(english).toEqual({ ...PROFILE, generatedAt: AT.toISOString() });
      // At most the words the files know (services/wineTexts), nothing of the copy.
      expect(localized?.description).toBeUndefined();
      expect(localized?.lang).toBe(lang || undefined);
      const visitor = await get({}, lang);
      expect(visitor.body.wine.aiProfile).not.toHaveProperty('localized');
    }
  });

  test('stale by a newer English text: the profile was written again after the copy', async () => {
    aiConfig.set({ aiTextLanguage: 'de' });
    serve({ ...PROFILE, generatedAt: new Date('2026-11-14T08:00:00Z'), localized: COPY });
    const { body } = await get({ authorization: `Bearer ${memberToken()}` }, 'de');
    expect(body.wine.aiProfile.localized?.description).toBeUndefined();
    expect(body.wine.aiProfile.description).toBe(PROFILE.description);
  });

  test('with no copy stored the answer is the one it always was, setting on or off', async () => {
    for (const setting of [{}, { aiTextLanguage: 'de' }]) {
      aiConfig.set(setting);
      serve(PROFILE);
      const { body } = await get({ authorization: `Bearer ${memberToken()}` });
      expect(body.wine.aiProfile).toEqual(PROFILE);
    }
  });
});
