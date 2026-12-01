/**
 * /api/cellars/:id/lights — the HTTP side of a cellar's light scenes.
 *
 * WHY THIS TEST EXISTS:
 * The routes are thin wrappers over services/lightSceneOps (its own suite
 * holds the rules): each needs a signed-in session, hands the cellar id from
 * the mount path, the caller and the body to the service, and answers a
 * refusal with its status, the English and the code, never a thrown
 * message. Mounted as app.js mounts it, under a path with the cellar id in it.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() }, onCellarChange: jest.fn() }));
jest.mock('../services/lightSceneOps', () => ({ getCellarLights: jest.fn(), setScene: jest.fn() }));
jest.mock('../middleware/auth', () => ({
  requireAuth: (req, res, next) => {
    if (!req.headers.authorization) return res.status(401).json({ error: 'No token provided' });
    req.user = { id: req.headers['x-test-user'] || 'u1', roles: ['user'] };
    return next();
  },
}));

const express = require('express');
const http = require('http');
const ops = require('../services/lightSceneOps');
const { logAudit } = require('../services/audit');
const router = require('./cellarLights');

const CELLAR = 'c'.repeat(24);
let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/cellars/:id/lights', router);
  // The app's last handler answers what a route let through (app.js).
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => res.status(500).json({ error: 'Internal server error' }));
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => {
  server.closeAllConnections();
  server.close(done);
});
beforeEach(() => jest.clearAllMocks());

const request = async (method, path, body, headers = { Authorization: 'Bearer session' }) => {
  const res = await fetch(`${baseUrl}/api/cellars/${CELLAR}/lights${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
};

const ROUTES = [
  ['GET', '', 'getCellarLights', undefined],
  ['POST', '/scene', 'setScene', { scene: 'locate', bottles: ['b'.repeat(24)] }],
];

test.each(ROUTES)('%s %s without a session → 401, the service is not asked', async (method, path, fn, body) => {
  const { status } = await request(method, path, body, {});
  expect(status).toBe(401);
  expect(ops[fn]).not.toHaveBeenCalled();
});

test.each(ROUTES)('%s %s hands the cellar, the caller and the body to %s and answers what it returns', async (method, path, fn, body) => {
  ops[fn].mockResolvedValue({ answer: fn });
  const { status, body: answer } = await request(method, path, body);
  expect(status).toBe(200);
  expect(answer).toEqual({ answer: fn });
  const args = ops[fn].mock.calls[0];
  expect(args[0]).toEqual({ req: expect.any(Object) });
  expect(args.slice(1, 3)).toEqual(['u1', CELLAR]);
  if (body) expect(args[3]).toEqual(body);
});

test('a refusal is answered with its status, its English and its code and fields', async () => {
  ops.setScene.mockResolvedValue({ error: {
    status: 400, message: 'The lights cannot show that. Check what was asked for and try again.', code: 'lights_scene_invalid', problems: ['lens must be one of type, maturity, age, rating'],
  } });
  expect(await request('POST', '/scene', { scene: 'lens', lens: 'price' })).toEqual({
    status: 400,
    body: {
      error: 'The lights cannot show that. Check what was asked for and try again.',
      code: 'lights_scene_invalid',
      problems: ['lens must be one of type, maturity, age, rating'],
    },
  });
  ops.getCellarLights.mockResolvedValue({ error: { status: 404, message: 'Cellar not found', code: 'cellar_not_found' } });
  expect(await request('GET', '')).toEqual({ status: 404, body: { error: 'Cellar not found', code: 'cellar_not_found' } });
});

test('a service that throws is the app\'s 500, never its message', async () => {
  ops.setScene.mockRejectedValue(new Error('database away'));
  expect(await request('POST', '/scene', { scene: 'off' })).toEqual({ status: 500, body: { error: 'Internal server error' } });
});

test('scenes have a limit for each person, and say so when it is reached', async () => {
  ops.setScene.mockResolvedValue({ off: ['base', 'highlight'] });
  const statuses = [];
  // Someone the other tests did not count yet.
  const headers = { Authorization: 'Bearer session', 'X-Test-User': 'u-limit' };
  for (let i = 0; i < 301; i += 1) statuses.push((await request('POST', '/scene', { scene: 'off' }, headers)).status);
  expect(statuses.slice(0, 300).every((s) => s === 200)).toBe(true);
  expect(statuses[300]).toBe(429);
  expect(ops.setScene).toHaveBeenCalledTimes(300);
  expect(logAudit).toHaveBeenCalledWith(expect.any(Object), 'system.rate_limit_exceeded', {}, { limiter: 'lights_scene', limit: 300 });
}, 60000);
