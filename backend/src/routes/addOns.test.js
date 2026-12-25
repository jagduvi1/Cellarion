/**
 * /api/add-ons — who may reach the routes, and how the services' answers leave
 * them.
 *
 * WHY THIS TEST EXISTS:
 * The routes are thin, and what they add is what keeps strangers and mistakes
 * out: closed while the feature is off, a signed-in member and never a visitor
 * of the public demo, one limit on password guesses shared by the four that
 * take a password. Two answers hold a secret that is shown once, so no cache
 * may keep them. And a refusal has to arrive with its code, or the app cannot
 * say it in the member's language. The one exception from "closed" is what a
 * member connected: they can see and remove it also when the feature is off.
 * Two calls are the other way round: they are the add-on's own, and a signed-in
 * member has no use for them.
 *
 * The real router, flag and limiter; the services (services/addOnOps,
 * services/addOnPage, services/addOnDirectory, services/addOnConnections and
 * services/addOnMember, each its own suite) and the session are mocked. The pictures and
 * the check are in addOnPages.mongo.test.js.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('../services/addOnOps', () => ({
  registerAddOn: jest.fn(), updateAddOn: jest.fn(), replaceSecret: jest.fn(), removeAddOn: jest.fn(),
}));
jest.mock('../services/addOnPage', () => ({
  listForBuilder: jest.fn(), savePage: jest.fn(), addPicture: jest.fn(), askForCheck: jest.fn(), takeBackQuestion: jest.fn(),
}));
jest.mock('../services/addOnDirectory', () => ({ listDirectory: jest.fn(), directoryPage: jest.fn() }));
jest.mock('../services/addOnConnections', () => ({ consentView: jest.fn(), listConnected: jest.fn(), disconnect: jest.fn() }));
jest.mock('../services/addOnMember', () => ({ describeMember: jest.fn(), listEditableCellars: jest.fn() }));
let mockAuthMax = 1000;
jest.mock('../config/rateLimits', () => ({
  get: () => ({ auth: { max: mockAuthMax }, api: { max: 1000 }, write: { max: 1000 } }),
}));
// A request sent with x-demo plays an account of the public demo, one with
// x-key a token: 'addon' the key of an add-on, anything else a member's own.
jest.mock('../middleware/auth', () => ({
  requireAuth: (req, res, next) => {
    if (!req.headers.authorization) return res.status(401).json({ error: 'No token provided' });
    req.user = { id: 'u1', roles: ['user'], isDemo: req.headers['x-demo'] === '1' };
    const key = req.headers['x-key'];
    if (key) req.apiToken = { id: 't1', scopes: ['identity'], ...(key === 'addon' ? { addOn: { clientId: 'addon_1', name: 'Planner' } } : {}) };
    next();
  },
  requireNonDemo: (req, res, next) => (req.user.isDemo ? res.status(403).json({ error: 'Not available in the demo' }) : next()),
}));

const express = require('express');
const http = require('http');
const featureFlags = require('../config/featureFlags');
const ops = { ...require('../services/addOnOps'), ...require('../services/addOnPage'), ...require('../services/addOnDirectory'), ...require('../services/addOnConnections'), ...require('../services/addOnMember') };
const addOnsRouter = require('./addOns');

let server; let baseUrl;
beforeAll((done) => {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/api/add-ons', addOnsRouter);
  // The app's last handler answers what a route let through (app.js).
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => res.status(500).json({ error: 'Internal server error' }));
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.close(done); });

beforeEach(() => {
  jest.resetAllMocks();
  mockAuthMax = 1000;
  featureFlags.set({ addOns: { state: 'beta' } });
});
afterAll(() => featureFlags.set({}));

let ip = 0;
async function call(method, path, { body, headers = {}, from } = {}) {
  ip += 1;
  const res = await fetch(`${baseUrl}/api/add-ons${path}`, {
    method,
    headers: {
      Authorization: 'Bearer session', 'X-Forwarded-For': from || `10.1.${ip >> 8}.${ip & 255}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers,
    },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}

const ID = 'a'.repeat(24);
const CONSENT = '/consent?client_id=addon_1&redirect_uri=https%3A%2F%2Fa.example%2Fcb&scope=identity%20wine_match';
const ASKED = { clientId: 'addon_1', redirectUri: 'https://a.example/cb', scope: 'identity wine_match' };
// Every route the feature closes: how it is called, what the service answers, and the status of that answer.
const ROUTES = [
  ['the list', 'GET', '', 'listForBuilder', { addOns: [], max: 5, rules: { version: '2026-12' } }, 200],
  ['the approve screen', 'GET', CONSENT, 'consentView', { addOn: { name: 'Cellar Planner' }, held: [] }, 200],
  ['its page', 'PUT', `/${ID}/page`, 'savePage', { addOn: { id: ID } }, 200],
  ['registering', 'POST', '', 'registerAddOn', { addOn: { id: ID }, clientSecret: 's3cret' }, 201],
  ['changing', 'PATCH', `/${ID}`, 'updateAddOn', { addOn: { id: ID } }, 200],
  ['a new secret', 'POST', `/${ID}/secret`, 'replaceSecret', { addOn: { id: ID }, clientSecret: 's3cret' }, 200],
  ['removing', 'DELETE', `/${ID}`, 'removeAddOn', { message: 'Add-on removed' }, 200],
];
const WITH_PASSWORD = ROUTES.slice(3);
const bodyFor = (method) => (method === 'GET' ? undefined : { password: 'pw', name: 'Cellar Planner' });
const noOpRan = () => Object.values(ops).every((fn) => fn.mock.calls.length === 0);

describe.each(ROUTES)('%s', (_label, method, path, op, answer, status) => {
  const send = (over = {}) => call(method, path, { body: bodyFor(method), ...over });

  test('answers what the service answers, for the signed-in member', async () => {
    ops[op].mockResolvedValue(answer);
    const res = await send();
    expect([res.status, res.body]).toEqual([status, answer]);
    const args = ops[op].mock.calls[0];
    if (method === 'GET') {
      expect(args).toEqual(op === 'consentView' ? ['u1', ASKED] : ['u1']);
    } else {
      // The request is handed on for the audit row: who, from where.
      expect(args[0].req.user.id).toBe('u1');
      expect(args.slice(1)).toEqual(['u1', ...(path ? [ID] : []), bodyFor(method)]);
    }
  });

  test('a refusal arrives with its status, its words, its code and its values', async () => {
    ops[op].mockResolvedValue({ error: { status: 409, message: 'Taken.', code: 'addon_limit', max: 5 } });
    const res = await send();
    expect([res.status, res.body]).toEqual([409, { error: 'Taken.', code: 'addon_limit', max: 5 }]);
  });

  test('a fault is the app\'s ordinary 500 and says nothing about itself', async () => {
    ops[op].mockRejectedValue(new Error('hash 1234'));
    const res = await send();
    expect([res.status, res.body]).toEqual([500, { error: 'Internal server error' }]);
  });

  test('does not exist while the feature is off, for a signed-in member either', async () => {
    featureFlags.set({ addOns: { state: 'off' } });
    const res = await send();
    expect([res.status, res.body]).toEqual([404, { error: 'Route not found' }]);
    expect(noOpRan()).toBe(true);
  });

  test('needs a session, and one that is not the public demo\'s', async () => {
    expect((await send({ headers: { Authorization: '' } })).status).toBe(401);
    expect((await send({ headers: { 'x-demo': '1' } })).status).toBe(403);
    expect(noOpRan()).toBe(true);
  });
});

// Express reads `client_id[$ne]=` as an object and a repeated name as a list.
test('the approve screen asks with text or with nothing', async () => {
  ops.consentView.mockResolvedValue({ error: { status: 400, message: 'No.', code: 'addon_link_invalid' } });
  for (const query of ['', '?client_id[$ne]=&redirect_uri[]=https://a.example/cb&scope[toString]=1', '?client_id=a&client_id=b']) {
    expect((await call('GET', `/consent${query}`)).status).toBe(400);
    expect(ops.consentView).toHaveBeenLastCalledWith('u1', { clientId: '', redirectUri: '', scope: '' });
  }
});

describe('what a member connected', () => {
  const LIST = { connected: [{ clientId: 'addon_1', name: 'Cellar Planner', gone: false }] };

  test.each(featureFlags.STATES)('can be seen and removed while the feature is %s', async (state) => {
    featureFlags.set({ addOns: { state } });
    ops.listConnected.mockResolvedValue(LIST);
    ops.disconnect.mockResolvedValue({ message: 'Removed' });
    const list = await call('GET', '/connected');
    expect([list.status, list.body]).toEqual([200, LIST]);
    expect(ops.listConnected.mock.calls).toEqual([['u1']]);
    const removed = await call('DELETE', '/connected/addon_1');
    expect([removed.status, removed.body]).toEqual([200, { message: 'Removed' }]);
    // The request for the audit row; no password is asked for.
    expect(ops.disconnect.mock.calls).toEqual([[{ req: expect.objectContaining({ method: 'DELETE' }) }, 'u1', 'addon_1']]);
  });

  test('is the business of a signed-in member only', async () => {
    const headers = { Authorization: '' };
    expect((await call('GET', '/connected', { headers })).status).toBe(401);
    expect((await call('DELETE', '/connected/addon_1', { headers })).status).toBe(401);
    expect(noOpRan()).toBe(true);
  });

  test('a removal that is refused says why, and spends none of the password tries', async () => {
    mockAuthMax = 1;
    ops.disconnect.mockResolvedValue({ error: { status: 404, message: 'Not connected.', code: 'addon_not_connected' } });
    for (let n = 0; n < 3; n += 1) {
      const res = await call('DELETE', '/connected/addon_1', { from: '203.0.113.10' });
      expect([res.status, res.body]).toEqual([404, { error: 'Not connected.', code: 'addon_not_connected' }]);
    }
  });

  // DELETE /:id takes an add-on away from everybody.
  test('a removal without an id never reaches the add-ons the member builds', async () => {
    featureFlags.set({ addOns: { state: 'off' } });
    expect((await call('DELETE', '/connected')).status).toBe(404);
    expect(noOpRan()).toBe(true);
  });
});

describe('the calls of an add-on', () => {
  const ASKING = [
    ['/me', 'describeMember', ['u1', { clientId: 'addon_1', rights: ['identity'] }], { id: 'f'.repeat(32), username: 'anna' }],
    ['/cellars', 'listEditableCellars', ['u1'], { cellars: [{ _id: ID, name: 'Home', userRole: 'owner' }] }],
  ];

  test.each(ASKING)('%s answers its key, and no cache keeps it', async (path, op, args, answer) => {
    ops[op].mockResolvedValue(answer);
    const res = await call('GET', path, { headers: { 'x-key': 'addon' } });
    expect([res.status, res.body, res.headers.get('cache-control')]).toEqual([200, answer, 'no-store']);
    expect(ops[op].mock.calls).toEqual([args]);
  });

  test.each(ASKING)('%s is for no session and no other key, and is not there while the feature is off', async (path) => {
    for (const headers of [{}, { 'x-key': 'own' }]) {
      const res = await call('GET', path, { headers });
      expect([res.status, res.body.code]).toEqual([403, 'addon_key_required']);
    }
    featureFlags.set({ addOns: { state: 'off' } });
    expect((await call('GET', path, { headers: { 'x-key': 'addon' } })).body).toEqual({ error: 'Route not found' });
    expect(noOpRan()).toBe(true);
  });
});

test('a request without a body is answered, not crashed on', async () => {
  for (const [, method, path, op, answer, status] of WITH_PASSWORD) {
    ops[op].mockResolvedValue(answer);
    expect([op, (await call(method, path)).status]).toEqual([op, status]);
    expect(ops[op].mock.calls[0].at(-1)).toEqual({});
  }
});

test('the two answers that can hold a secret are kept by no cache', async () => {
  for (const [, , , op, answer] of ROUTES) ops[op].mockResolvedValue(answer);
  expect((await call('POST', '', { body: { password: 'pw' } })).headers.get('cache-control')).toBe('no-store');
  expect((await call('POST', `/${ID}/secret`, { body: { password: 'pw' } })).headers.get('cache-control')).toBe('no-store');
});

test('the four that take a password share one count of tries; the list is not counted', async () => {
  mockAuthMax = 3;
  for (const [, , , op, answer] of ROUTES) ops[op].mockResolvedValue(answer);
  const from = '203.0.113.9';
  const statuses = [];
  for (const [, method, path] of WITH_PASSWORD) statuses.push((await call(method, path, { body: bodyFor(method), from })).status);
  expect(statuses).toEqual([201, 200, 200, 429]);
  expect(ops.removeAddOn).not.toHaveBeenCalled();
  expect((await call('GET', '', { from })).status).toBe(200);
});
