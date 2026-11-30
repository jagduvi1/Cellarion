/**
 * /api/racks/:id/light-map — the HTTP side of a rack's light map.
 *
 * WHY THIS TEST EXISTS:
 * The routes are thin wrappers over services/lightMapOps (its own suite holds
 * the rules): each needs a signed-in session, hands the rack id from the
 * mount path, the caller and the body to the service, and answers a refusal
 * with its status, the English and the code. Mounted as app.js mounts it,
 * under a path with the rack id in it.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('../services/lightMapOps', () => ({
  getLightMap: jest.fn(),
  saveLightMap: jest.fn(),
  removeLightMap: jest.fn(),
  suggestLightRows: jest.fn(),
  probeLights: jest.fn(),
}));
jest.mock('../middleware/auth', () => ({
  requireAuth: (req, res, next) => {
    if (!req.headers.authorization) return res.status(401).json({ error: 'No token provided' });
    req.user = { id: 'u1', roles: ['user'] };
    return next();
  },
}));

const express = require('express');
const http = require('http');
const ops = require('../services/lightMapOps');
const router = require('./rackLightMap');

const RACK = 'a'.repeat(24);
let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/racks/:id/light-map', router);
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
  const res = await fetch(`${baseUrl}/api/racks/${RACK}/light-map${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
};

const ROUTES = [
  ['GET', '', 'getLightMap', undefined],
  ['PUT', '', 'saveLightMap', { controllerId: 'b'.repeat(24), rows: [{ row: 1, ledFirst: 1, ledLast: 19 }] }],
  ['DELETE', '', 'removeLightMap', undefined],
  ['POST', '/suggest', 'suggestLightRows', { controllerId: 'b'.repeat(24), marked: [] }],
  ['POST', '/probe', 'probeLights', { controllerId: 'b'.repeat(24), led: 3 }],
];

test.each(ROUTES)('%s %s without a session → 401, the service is not asked', async (method, path, fn, body) => {
  const { status } = await request(method, path, body, {});
  expect(status).toBe(401);
  expect(ops[fn]).not.toHaveBeenCalled();
});

test.each(ROUTES)('%s %s hands the rack, the caller and the body to %s and answers what it returns', async (method, path, fn, body) => {
  ops[fn].mockResolvedValue({ answer: fn });
  const { status, body: answer } = await request(method, path, body);
  expect(status).toBe(200);
  expect(answer).toEqual({ answer: fn });
  const args = ops[fn].mock.calls[0];
  expect(args[0]).toEqual({ req: expect.any(Object) });
  expect(args.slice(1, 3)).toEqual(['u1', RACK]);
  if (body) expect(args[3]).toEqual(body);
});

test('a refusal is answered with its status, its English and its code and fields', async () => {
  ops.probeLights.mockResolvedValue({ error: {
    status: 409, message: 'The light controller is not connected right now.', code: 'lights_controller_not_connected',
  } });
  expect(await request('POST', '/probe', { controllerId: 'b'.repeat(24), led: 3 })).toEqual({
    status: 409, body: { error: 'The light controller is not connected right now.', code: 'lights_controller_not_connected' },
  });

  ops.saveLightMap.mockResolvedValue({ error: { status: 400, message: 'Rows 1 and 3 use the same LEDs.', code: 'lights_map_rows_overlap', row: 1, otherRow: 3 } });
  expect((await request('PUT', '', { rows: [] })).body).toEqual({ error: 'Rows 1 and 3 use the same LEDs.', code: 'lights_map_rows_overlap', row: 1, otherRow: 3 });
});

test('a service that throws is the app\'s 500, never its message', async () => {
  ops.getLightMap.mockRejectedValue(new Error('database away'));
  expect(await request('GET', '')).toEqual({ status: 500, body: { error: 'Internal server error' } });
});
