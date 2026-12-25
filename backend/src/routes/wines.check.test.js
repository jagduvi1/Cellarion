/**
 * POST /api/wines/check — who may ask, how often, and how the answer leaves.
 *
 * WHY THIS TEST EXISTS:
 * What stands behind the question is private: what a member has, how they rated
 * it and what they wish for. So the count comes before the answer, and a count that fails stops
 * it. The real router, switch and key check; the service (services/wineCheck),
 * the counter (services/addOnUsage) and the sign-in are stand-ins, each with a
 * suite of its own.
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/search', () => ({
  search: jest.fn(), searchTyped: jest.fn(), getIsAvailable: jest.fn(() => false), indexWine: jest.fn(), removeWine: jest.fn(),
}));
jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('../services/wineCheck', () => ({ checkWine: jest.fn() }));
jest.mock('../services/addOnUsage', () => ({ takeOne: jest.fn() }));
// A request with x-key plays a token: 'addon' the key of an add-on, anything else a member's own.
jest.mock('../middleware/auth', () => {
  const pass = (req, res, next) => next();
  return {
    requireAuth: (req, res, next) => {
      if (!req.headers.authorization) return res.status(401).json({ error: 'No token provided' });
      req.user = { id: 'u1', roles: ['user'] };
      const key = req.headers['x-key'];
      if (key) req.apiToken = { id: 't1', scopes: ['wine_match'], ...(key === 'addon' ? { addOn: { clientId: 'addon_1', name: 'Planner' } } : {}) };
      next();
    },
    requireNonDemo: pass,
    optionalAuth: pass,
  };
});

const express = require('express');
const http = require('http');
const featureFlags = require('../config/featureFlags');
const { checkWine } = require('../services/wineCheck');
const { takeOne } = require('../services/addOnUsage');

let server; let url;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/wines', require('./wines'));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => res.status(500).json({ error: 'Internal server error' }));
  server = http.createServer(app);
  server.listen(0, () => { url = `http://127.0.0.1:${server.address().port}/api/wines/check`; done(); });
});
afterAll((done) => { featureFlags.set({}); server.close(done); });
beforeEach(() => {
  jest.resetAllMocks();
  featureFlags.set({ addOns: { state: 'beta' } });
  takeOne.mockResolvedValue({ refusal: null, newWines: 0 });
});

async function ask({ key = 'addon', body = { wineDefinition: 'w1' }, headers = {} } = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer x', ...(key ? { 'x-key': key } : {}), ...headers },
    body: body === null ? undefined : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}

test('the service answers, with what was sent, after the question was counted', async () => {
  const data = { wine: null, candidates: [], owned: null, rated: null, wished: null, fit: null };
  checkWine.mockImplementation(async () => { expect(takeOne).toHaveBeenCalledWith(expect.anything(), 'checks'); return { ok: true, data }; });
  const res = await ask();
  expect([res.status, res.body, res.headers.get('cache-control')]).toEqual([200, data, 'no-store']);
  expect(checkWine.mock.calls).toEqual([[{ req: expect.objectContaining({ method: 'POST' }), userId: 'u1', via: 'api' }, { wineDefinition: 'w1' }]]);
});

test('a refusal of the service leaves as it is, also for a request without a body', async () => {
  checkWine.mockResolvedValue({ ok: false, status: 404, body: { error: 'Wine not found', code: 'wine_not_found' } });
  const res = await ask({ body: null });
  expect([res.status, res.body]).toEqual([404, { error: 'Wine not found', code: 'wine_not_found' }]);
  expect(checkWine.mock.calls[0][1]).toEqual({});
});

test('past the daily limit nothing is asked, and the answer says when to come back', async () => {
  takeOne.mockResolvedValue({ refusal: { status: 429, body: { error: 'No more.', code: 'addon_daily_limit', limit: 200 }, retryAfterS: 90 } });
  const res = await ask();
  expect([res.status, res.body.code, res.headers.get('retry-after')]).toEqual([429, 'addon_daily_limit', '90']);
  expect(checkWine).not.toHaveBeenCalled();
});

test('a question that cannot be counted is not answered', async () => {
  takeOne.mockRejectedValue(new Error('mongo is away'));
  expect((await ask()).status).toBe(500);
  expect(checkWine).not.toHaveBeenCalled();
});

test('for the key of an add-on only, and not there while add-ons are switched off', async () => {
  for (const key of [null, 'own']) {
    const res = await ask({ key });
    expect([key, res.status, res.body.code]).toEqual([key, 403, 'addon_key_required']);
  }
  expect((await ask({ headers: { Authorization: '' } })).status).toBe(401);
  featureFlags.set({ addOns: { state: 'off' } });
  const res = await ask();
  expect([res.status, res.body]).toEqual([404, { error: 'Route not found' }]);
  expect(takeOne).not.toHaveBeenCalled();
});
