/**
 * POST /api/bottles/import/validate — no-AI installs share the registry-first
 * cascade.
 *
 * WHY THIS TEST EXISTS: `uniquePrs` (the dedup-by-wine-key list driving the
 * Pass 1a registry cascade) used to be built only when aiProvider
 * .isConfigured() — an explicitly supported self-hosted mode is running with
 * NO AI key, and for those installs every row fell through to Pass 3's
 * sequential per-row findWineMatches with zero dedup: a 2000-row import of a
 * mixed case cost one lookup PER ROW instead of per unique wine, slow enough
 * to hit the shipped 120s nginx proxy_read_timeout. This pins: with no AI
 * key, the cascade still runs once per unique wine key and its outcome is
 * shared across duplicate rows; only the AI fan-out itself stays gated.
 */

process.env.JWT_SECRET = 'test-secret';

// The one behavioural switch under test: AI is NOT configured. (The last
// block configures it and turns the look-up off in the server's import policy.)
jest.mock('../services/aiProvider', () => ({ isConfigured: jest.fn(() => false) }));

jest.mock('../services/search', () => ({
  getIsAvailable: () => false,
  search: async () => ({ ids: [] }),
  indexWine: () => {},
}));
jest.mock('../services/labelScan', () => ({ identifyWineFromText: jest.fn() }));
jest.mock('../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
// A row with no AI to ask is identified from its file; the registry look-up
// of a missing country is its own unit (services/importCountry.test.js).
jest.mock('../services/importCountry', () => ({
  withDerivedCountry: jest.fn(async (identity) => identity),
  readCountryColumns: jest.fn(async () => {}),
}));
jest.mock('../middleware/aiBurstLimiter', () => jest.fn((req, res, next) => next()));
jest.mock('../middleware/importValidateLimiter', () => jest.fn((req, res, next) => next()));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../utils/exchangeRates', () => ({
  getOrCreateDailySnapshot: jest.fn().mockResolvedValue(null),
}));
jest.mock('../utils/vintageProfile', () => ({
  ensurePendingVintageProfile: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../services/priceWarnings', () => ({
  computeUserMediansByCurrency: jest.fn().mockResolvedValue({}),
}));

jest.mock('../models/Cellar', () => ({ findById: jest.fn() }));
jest.mock('../models/Country', () => ({ findOne: jest.fn() }));
jest.mock('../models/ImportSession', () => ({}));
jest.mock('../models/Bottle', () => function Bottle() {});
jest.mock('../models/WineRequest', () => function WineRequest() {});
jest.mock('../models/AiUsage', () => ({ findOneAndUpdate: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/Rack', () => {
  const model = { find: jest.fn() };
  model.RACK_TYPES = ['grid'];
  return model;
});

// Registry mock: exact normalizedKey lookups + the MongoDB fallback candidate
// searches used by findWineMatches ($text, normalizedKey regex).
jest.mock('../models/WineDefinition', () => {
  const state = { exactByKey: new Map(), candidates: [] };
  const chain = (docs) => {
    const c = { populate: () => c, sort: () => c, limit: () => c, lean: async () => docs };
    return c;
  };
  const model = {
    findOne: jest.fn((filter) => ({
      populate: async () => state.exactByKey.get(filter?.normalizedKey) ?? null,
    })),
    find: jest.fn(() => chain(state.candidates)),
    findById: jest.fn(),
    __state: state,
  };
  return model;
});

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const Cellar = require('../models/Cellar');
const WineDefinition = require('../models/WineDefinition');
const { identifyWineFromText } = require('../services/labelScan');
const { findOrCreateWine } = require('../services/findOrCreateWine');
const importRouter = require('./import');

const USER_ID = '64b000000000000000000001';
const CELLAR_ID = '64b0000000000000000000bb';

const LA_TACHE = {
  _id: '64b0000000000000000000c1',
  name: 'La Tâche',
  producer: 'Domaine de la Romanée-Conti',
  appellation: null,
  type: 'red',
  image: null,
  country: { name: 'France' },
  region: { name: 'Burgundy' },
  normalizedKey: 'domaine de la romaneeconti:la tache:',
};

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/bottles/import', importRouter);
  return app;
}

function authToken() {
  return jwt.sign({ id: USER_ID, roles: ['user'] }, 'test-secret', { algorithm: 'HS256', expiresIn: '1h' });
}

function postJson(app, url, body) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const payload = JSON.stringify(body);
      const req = http.request(
        {
          port: server.address().port,
          path: url,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
            authorization: `Bearer ${authToken()}`,
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) });
          });
        }
      );
      req.on('error', (e) => { server.close(); reject(e); });
      req.write(payload);
      req.end();
    });
  });
}

const validate = (items) => postJson(buildApp(), '/api/bottles/import/validate', { cellarId: CELLAR_ID, items });

beforeEach(() => {
  jest.clearAllMocks();
  WineDefinition.__state.exactByKey.clear();
  WineDefinition.__state.candidates = [];
  Cellar.findById.mockResolvedValue({ _id: CELLAR_ID, user: USER_ID, deletedAt: null, members: [] });
  // The preview probe of a row the registry does not know.
  findOrCreateWine.mockResolvedValue({ wine: null, noMatch: true });
});

test('an exact registry wine resolves as "exact" via the cascade — not per-row fuzzy', async () => {
  WineDefinition.__state.exactByKey.set(LA_TACHE.normalizedKey, LA_TACHE);

  const res = await validate([
    { wineName: 'La Tâche', producer: 'Domaine de la Romanée-Conti', vintage: '2018' },
  ]);

  expect(res.status).toBe(200);
  expect(res.body.results[0].status).toBe('exact');
  expect(res.body.results[0].matches[0].wineId).toBe(LA_TACHE._id);
  expect(res.body.results[0].aiSkipped).toBeUndefined(); // full-quality outcome, not degradation
  expect(identifyWineFromText).not.toHaveBeenCalled();
  expect(findOrCreateWine).not.toHaveBeenCalled();
});

test('duplicate rows of one wine share ONE cascade lookup (the H3 per-row explosion)', async () => {
  const row = { wineName: 'Mystery Cuvée', producer: 'Unknown Estate' };
  const res = await validate([
    { ...row, vintage: '2019' },
    { ...row, vintage: '2020' },
    { ...row, vintage: '2021' },
  ]);

  expect(res.status).toBe(200);
  for (const r of res.body.results) expect(r.status).toBe('no_match');

  // The exact-key probe runs once per UNIQUE wine key (raw + prefix-stripped
  // variants ≤ 2 findOne calls), not once per row.
  expect(WineDefinition.findOne.mock.calls.length).toBeLessThanOrEqual(2);
  // findWineMatches (2 fallback `find` strategies with Meili unavailable) runs
  // once for the unique key and is REUSED by the other rows: 2 calls, not 6.
  expect(WineDefinition.find).toHaveBeenCalledTimes(2);
});

test('exact-scoring fuzzy candidates short-circuit to "exact" shared across rows', async () => {
  WineDefinition.__state.candidates = [LA_TACHE];

  const row = { wineName: 'La Tâche', producer: 'Domaine de la Romanée-Conti' };
  const res = await validate([{ ...row, vintage: '2018' }, { ...row, vintage: '2019' }]);

  for (const r of res.body.results) {
    expect(r.status).toBe('exact');
    expect(r.matches[0].wineId).toBe(LA_TACHE._id);
    expect(r.matches[0].score).toBeGreaterThanOrEqual(0.95);
  }
  // One shared cascade run: candidates fetched once, not once per row.
  expect(WineDefinition.find).toHaveBeenCalledTimes(2);
});

test('forceAi rows fall back to the shared cascade when there is no AI to force', async () => {
  WineDefinition.__state.exactByKey.set(LA_TACHE.normalizedKey, LA_TACHE);

  const res = await validate([
    { wineName: 'La Tâche', producer: 'Domaine de la Romanée-Conti', vintage: '2018', forceAi: true },
  ]);

  expect(res.body.results[0].status).toBe('exact');
  expect(res.body.results[0].matches[0].wineId).toBe(LA_TACHE._id);
  expect(identifyWineFromText).not.toHaveBeenCalled();
});

test('no-AI responses carry no degradation markers (aiSkipped / aiBudgetExhausted / aiDebug)', async () => {
  const res = await validate([{ wineName: 'Ghost', producer: 'Phantom', vintage: '2020' }]);

  expect(res.status).toBe(200);
  expect(res.body.results[0].status).toBe('no_match');
  expect(res.body.results[0].aiSkipped).toBeUndefined();
  expect(res.body.results[0].aiDebug).toBeUndefined();
  expect(res.body.summary.aiBudgetExhausted).toBeUndefined();
});

describe('a row the registry does not know is identified from its file', () => {
  const { withDerivedCountry } = require('../services/importCountry');

  test('a row that states name, producer and country is offered as a new wine, built from the file', async () => {
    const res = await validate([
      { wineName: 'Riesling Kabinett', producer: 'Weingut Beispiel', country: 'Germany', region: 'Mosel', type: 'white', vintage: '2021' },
    ]);

    const [row] = res.body.results;
    expect(row.status).toBe('ai_new');
    expect(row.aiBypassed).toBe(true);
    expect(row.aiProposed).toMatchObject({
      name: 'Riesling Kabinett', producer: 'Weingut Beispiel', country: 'Germany', region: 'Mosel', type: 'white',
    });
    expect(identifyWineFromText).not.toHaveBeenCalled();
    // The preview never writes: the registry is only probed.
    expect(findOrCreateWine).toHaveBeenCalledTimes(1);
    expect(findOrCreateWine.mock.calls[0][2]).toEqual({ matchOnly: true });
  });

  test('an incomplete row is offered too: a type the file does not state is left empty, never guessed', async () => {
    const res = await validate([{ wineName: 'Cuvée Sans Type', producer: 'Domaine Exemple', country: 'France', vintage: '2020' }]);

    const [row] = res.body.results;
    expect(row.status).toBe('ai_new');
    expect(row.aiProposed).toMatchObject({ name: 'Cuvée Sans Type', producer: 'Domaine Exemple', country: 'France' });
    expect(row.aiProposed.type ?? null).toBeNull();
  });

  test('a country the file does not state is taken from the registry when the registry is sure', async () => {
    withDerivedCountry.mockImplementationOnce(async (identity) => ({ ...identity, country: 'Italy' }));

    const res = await validate([{ wineName: 'Barolo Bussia', producer: 'Cantina Esempio', appellation: 'Barolo' }]);

    const [row] = res.body.results;
    expect(row.status).toBe('ai_new');
    expect(row.aiProposed).toMatchObject({ name: 'Barolo Bussia', producer: 'Cantina Esempio', country: 'Italy', appellation: 'Barolo' });
  });

  test('with no country anywhere the row cannot become a wine: it stays unmatched, to be matched or requested', async () => {
    const res = await validate([{ wineName: 'Mystery Cuvée', producer: 'Estate Nowhere' }]);

    const [row] = res.body.results;
    expect(row.status).toBe('no_match');
    expect(row.aiProposed).toBeUndefined();
  });

  test('a wine the registry already holds under the file\'s words is matched, not offered as new', async () => {
    findOrCreateWine.mockResolvedValue({ wine: LA_TACHE, created: false });

    const res = await validate([{ wineName: 'La Tache Grand Cru', producer: 'DRC', country: 'France' }]);

    const [row] = res.body.results;
    expect(row.status).toBe('ai_match');
    expect(row.matches[0].wineId).toBe(LA_TACHE._id);
  });

  test('six bottles of one new wine are one identification, shared by every row', async () => {
    const row = { wineName: 'Riesling Kabinett', producer: 'Weingut Beispiel', country: 'Germany' };
    const res = await validate(['2016', '2017', '2018', '2019', '2020', '2021'].map((vintage) => ({ ...row, vintage })));

    for (const r of res.body.results) expect(r.status).toBe('ai_new');
    // The file states the country: the registry is not asked for one.
    expect(withDerivedCountry).not.toHaveBeenCalled();
    expect(findOrCreateWine).toHaveBeenCalledTimes(1);
  });

  test('a producer\'s range with no country column asks the registry once, not once per wine', async () => {
    withDerivedCountry.mockImplementation(async (identity) => ({ ...identity, country: 'Germany' }));
    const res = await validate(['Kabinett', 'Spätlese', 'Auslese', 'Trocken'].map((tier) => (
      { wineName: `Riesling ${tier}`, producer: 'Weingut Beispiel', region: 'Mosel', vintage: '2021' })));

    for (const r of res.body.results) expect(r.aiProposed.country).toBe('Germany');
    expect(withDerivedCountry).toHaveBeenCalledTimes(1);
    withDerivedCountry.mockImplementation(async (identity) => identity);
  });

  test('a country column that names no country ("California") is not written back over what the registry derived', async () => {
    withDerivedCountry.mockImplementationOnce(async (identity) => ({ ...identity, country: 'United States' }));
    const res = await validate([{ wineName: 'Cabernet Sauvignon', producer: 'Example Cellars', country: 'California', region: 'Napa Valley' }]);

    const [row] = res.body.results;
    expect(row.status).toBe('ai_new');
    expect(row.aiProposed.country).toBe('United States');
  });

  test('a country column that names a region is settled before any row is matched, and the row is offered with its country', async () => {
    const { readCountryColumns } = require('../services/importCountry');
    readCountryColumns.mockImplementationOnce(async (items) => {
      for (const item of items) if (item.country === 'BORDEAUX') Object.assign(item, { country: 'France', region: 'Bordeaux' });
    });
    const res = await validate([
      { wineName: 'Château Exemple', producer: 'Château Exemple', country: 'BORDEAUX', type: 'red', vintage: '2016' },
      { producer: '', wineName: '' },
    ]);

    // Every row that can be matched is handed over, in one call; a row with an error is not.
    expect(readCountryColumns).toHaveBeenCalledTimes(1);
    expect(readCountryColumns.mock.calls[0][0]).toHaveLength(1);
    const [row] = res.body.results;
    expect(row.status).toBe('ai_new');
    expect(row.aiProposed).toMatchObject({ country: 'France', region: 'Bordeaux' });
    // The row the review screen sends back to /confirm carries the settled values.
    expect(row.item).toMatchObject({ country: 'France', region: 'Bordeaux' });
    // The file states the country now: the registry is not asked to derive one.
    expect(withDerivedCountry).not.toHaveBeenCalled();
  });

  test('a country the registry derived for one wine is not moved by another wine of the same producer', async () => {
    withDerivedCountry
      .mockImplementationOnce(async (identity) => ({ ...identity, country: 'Spain' }))
      .mockImplementationOnce(async (identity) => ({ ...identity, country: 'Chile' }));
    const res = await validate([
      { wineName: 'Mas La Plana', producer: 'Torres', appellation: 'Penedès' },
      { wineName: 'Manso de Velasco', producer: 'Torres', region: 'Curicó Valley' },
    ]);

    expect(res.body.results.map((r) => r.aiProposed.country)).toEqual(['Spain', 'Chile']);
  });
});

describe('an AI provider is configured, and the server’s import policy turns the look-up off', () => {
  const aiProvider = require('../services/aiProvider');
  const aiBurstLimiter = require('../middleware/aiBurstLimiter');
  const importPolicy = require('../config/importPolicy');

  beforeEach(() => {
    aiProvider.isConfigured.mockReturnValue(true);
    importPolicy.set({ aiLookup: false });
  });
  afterEach(() => {
    aiProvider.isConfigured.mockReturnValue(false);
    importPolicy.set({});
  });

  test('no row goes to the AI: an unknown wine is identified from the file', async () => {
    const res = await validate([
      { wineName: 'Riesling Kabinett', producer: 'Weingut Beispiel', country: 'Germany', vintage: '2021' },
      { wineName: 'Riesling Kabinett', producer: 'Weingut Beispiel', country: 'Germany', vintage: '2020', forceAi: true },
    ]);

    expect(res.status).toBe(200);
    for (const row of res.body.results) {
      expect(row.status).toBe('ai_new');
      expect(row.aiSkipped).toBeUndefined();
      expect(row.aiDebug).toBeUndefined();
    }
    expect(res.body.summary.aiBudgetExhausted).toBeUndefined();
    expect(identifyWineFromText).not.toHaveBeenCalled();
  });

  test('the AI burst limit does not pace an import that asks no AI', async () => {
    WineDefinition.__state.exactByKey.set(LA_TACHE.normalizedKey, LA_TACHE);
    const row = { wineName: 'La Tâche', producer: 'Domaine de la Romanée-Conti', vintage: '2018' };

    await validate([row]);
    expect(aiBurstLimiter).not.toHaveBeenCalled();
    // It is not unlimited either: it has a per-member limit of its own.
    expect(require('../middleware/importValidateLimiter')).toHaveBeenCalledTimes(1);

    // With the look-up on, the same request is paced as before.
    importPolicy.set({});
    await validate([row]);
    expect(aiBurstLimiter).toHaveBeenCalledTimes(1);
  });
});
