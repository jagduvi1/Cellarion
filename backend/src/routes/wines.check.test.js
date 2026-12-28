/**
 * POST /api/wines/check and /check-list — who may ask, how often, and how the answer leaves.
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
jest.mock('../services/wineCheck', () => ({ checkWine: jest.fn(), checkWines: jest.fn() }));
jest.mock('../services/addOnUsage', () => ({ takeOne: jest.fn(), takeChecks: jest.fn() }));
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
const { ADDON_LIMITS } = require('../config/addOnRights');
const { checkWine, checkWines } = require('../services/wineCheck');
const { takeOne, takeChecks } = require('../services/addOnUsage');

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
  takeChecks.mockResolvedValue({ refusal: null });
});

async function ask({ key = 'addon', body = { wineDefinition: 'w1' }, headers = {}, path = '' } = {}) {
  const res = await fetch(url + path, {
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

describe('a whole list', () => {
  const askList = (wines, opts) => ask({ path: '-list', body: { wines }, ...opts });
  const data = { wine: null, candidates: [], owned: null, rated: null, wished: null, fit: null };

  test('is counted wine by wine, and has an answer or a refusal for each in the order they were sent', async () => {
    const wines = [{ wineDefinition: 'w1' }, {}, { wineDefinition: 'w3' }];
    const none = { error: 'A wine (wineDefinition, newWine or label) is required' };
    checkWines.mockImplementation(async () => {
      expect(takeChecks).toHaveBeenCalledWith(expect.anything(), 3);
      return [{ ok: true, data }, { ok: false, status: 400, body: none }, { ok: true, data }];
    });
    const res = await askList(wines);
    expect([res.status, res.body, res.headers.get('cache-control')]).toEqual([200, { results: [data, none, data] }, 'no-store']);
    expect(checkWines.mock.calls).toEqual([[{ req: expect.objectContaining({ method: 'POST' }), userId: 'u1', via: 'api' }, wines]]);
  });

  test('takes wines and no text to find them in: a label among them counts as nothing sent', async () => {
    checkWines.mockResolvedValue([]);
    await askList([{ label: { lines: ['Barolo'] } }, { newWine: { name: 'Barolo' }, label: { lines: ['Barolo'] } }, null]);
    expect(checkWines.mock.calls[0][1]).toEqual([{}, { newWine: { name: 'Barolo' } }, {}]);
  });

  test('that is none, is empty or is too long is refused before anything is counted', async () => {
    const max = ADDON_LIMITS.winesPerList;
    checkWines.mockResolvedValue([]);
    for (const wines of [undefined, 'w1', { length: 3 }, [], Array(max + 1).fill({ wineDefinition: 'w1' })]) {
      const res = await askList(wines);
      expect([res.status, res.body]).toEqual([400, { error: `Send a list of 1 to ${max} wines.`, code: 'wine_list_size', max }]);
    }
    expect(takeChecks).not.toHaveBeenCalled();
    expect((await askList(Array(max).fill({ wineDefinition: 'w1' }))).status).toBe(200);
  });

  test('that does not fit into the day is not asked at all', async () => {
    takeChecks.mockResolvedValue({ refusal: { status: 429, body: { error: 'No more.', code: 'addon_daily_limit', limit: 500, left: 2 }, retryAfterS: 90 } });
    const res = await askList([{}, {}, {}]);
    expect([res.status, res.body.left, res.headers.get('retry-after')]).toEqual([429, 2, '90']);
    expect(checkWines).not.toHaveBeenCalled();
  });
});

test('for the key of an add-on only, and not there while add-ons are switched off', async () => {
  for (const [key, path] of [[null, ''], ['own', ''], [null, '-list'], ['own', '-list']]) {
    const res = await ask({ key, path });
    expect([key, path, res.status, res.body.code]).toEqual([key, path, 403, 'addon_key_required']);
  }
  expect((await ask({ headers: { Authorization: '' } })).status).toBe(401);
  featureFlags.set({ addOns: { state: 'off' } });
  for (const path of ['', '-list']) {
    const res = await ask({ path });
    expect([path, res.status, res.body]).toEqual([path, 404, { error: 'Route not found' }]);
  }
  expect(takeOne).not.toHaveBeenCalled();
  expect(takeChecks).not.toHaveBeenCalled();
});
