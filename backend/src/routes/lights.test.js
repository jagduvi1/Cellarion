/**
 * /api/lights/controllers — the light controllers of the signed-in user.
 *
 * WHY THIS TEST EXISTS:
 * Adding a controller mints a durable credential, so it must (a) confirm the
 * account password and refuse without one, (b) stop at the cap, (c) hand the
 * raw token out exactly once and store only its hash, and (d) leave no token
 * behind when the controller itself could not be saved. A controller may only
 * be placed in a cellar its owner owns or edits. Removing one ends its token
 * and closes what that token holds open. The test pattern lights only a
 * connected controller of the caller's own. Every refusal a person can meet
 * carries its error code.
 *
 * The real router and the real ops service; the models and the in-memory
 * light store (services/lightBus, its own suite) are mocked.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('../services/eventBus', () => ({ dropToken: jest.fn() }));
jest.mock('../services/lightBus', () => ({
  isConnected: jest.fn(() => false),
  setFrame: jest.fn(),
  clearSource: jest.fn(),
  dropController: jest.fn(),
}));
// A removed controller's light maps go with it: services/lightMapOps, its own suite.
jest.mock('../services/lightMapOps', () => ({ removeMapsOfController: jest.fn(async () => 0) }));
jest.mock('../config/rateLimits', () => ({
  get: () => ({ auth: { max: 1000 }, api: { max: 1000 }, write: { max: 1000 } }),
}));
jest.mock('../utils/cellarAccess', () => ({ getCellarRole: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/Cellar', () => ({ findOne: jest.fn() }));
jest.mock('../models/ApiToken', () => {
  const crypto = require('crypto');
  return {
    create: jest.fn(),
    updateOne: jest.fn(async () => ({})),
    deleteOne: jest.fn(async () => ({})),
    hashToken: (raw) => crypto.createHash('sha256').update(raw).digest('hex'),
    generateToken: () => 'cel_' + crypto.randomBytes(32).toString('hex'),
  };
});
jest.mock('../models/LightController', () => ({
  find: jest.fn(),
  findOne: jest.fn(),
  countDocuments: jest.fn(),
  create: jest.fn(),
  MAX_CONTROLLERS_PER_USER: 5,
  NAME_MAX: 100,
}));
// The session is what these routes need. That no API token reaches them is
// the allowlist's doing, pinned in middleware/apiTokenAuth.test.js. A request
// sent with x-demo plays an account of the public demo.
jest.mock('../middleware/auth', () => ({
  requireAuth: (req, res, next) => {
    if (!req.headers.authorization) return res.status(401).json({ error: 'No token provided' });
    req.user = { id: 'u1', roles: ['user'], isDemo: req.headers['x-demo'] === '1' };
    next();
  },
  requireNonDemo: (req, res, next) => (req.user.isDemo ? res.status(403).json({ error: 'Not available in the demo' }) : next()),
}));

const express = require('express');
const http = require('http');
const User = require('../models/User');
const Cellar = require('../models/Cellar');
const ApiToken = require('../models/ApiToken');
const LightController = require('../models/LightController');
const { getCellarRole } = require('../utils/cellarAccess');
const { logAudit, logger } = require('../services/audit');
const eventBus = require('../services/eventBus');
const lightBus = require('../services/lightBus');
const { removeMapsOfController } = require('../services/lightMapOps');
const lightsRouter = require('./lights');

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/lights', lightsRouter);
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

const OID = 'a'.repeat(24);
const CELLAR_ID = 'c'.repeat(24);

const request = async (method, path, body, headers = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer session', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
};

const fakeController = (over = {}) => ({
  _id: OID,
  user: 'u1',
  cellar: null,
  name: 'Cellar rack',
  token: 'tok1',
  firmware: '',
  outputs: [],
  budgetMa: null,
  lastRssi: null,
  lastSeenAt: null,
  createdAt: new Date('2026-01-10T09:00:00.000Z'),
  save: jest.fn(async function save() { return this; }),
  deleteOne: jest.fn(async () => ({})),
  ...over,
});
// findOne(...).populate(...) and find(...).sort(...).populate(...)
const found = (doc) => ({ populate: jest.fn(async () => doc) });
const listed = (docs) => ({ sort: jest.fn(() => ({ populate: jest.fn(async () => docs) })) });
const withPassword = (matches = true) => ({ _id: 'u1', password: 'bcrypt-hash', comparePassword: jest.fn().mockResolvedValue(matches) });
const liveCellar = { _id: CELLAR_ID, name: 'Home cellar', deletedAt: null };

const auditOf = (action) => logAudit.mock.calls.filter((c) => c[1] === action).map((c) => c.slice(2));

describe('signed-in sessions only', () => {
  test.each([
    ['GET', '/api/lights/controllers'],
    ['POST', '/api/lights/controllers'],
    ['PUT', `/api/lights/controllers/${OID}`],
    ['DELETE', `/api/lights/controllers/${OID}`],
    ['POST', `/api/lights/controllers/${OID}/test`],
  ])('%s %s without a session → 401', async (method, path) => {
    const res = await fetch(`${baseUrl}${path}`, { method });
    expect(res.status).toBe(401);
    expect(LightController.find).not.toHaveBeenCalled();
    expect(LightController.findOne).not.toHaveBeenCalled();
  });
});

describe('GET /api/lights/controllers', () => {
  test('lists the caller\'s controllers, newest first, with the cap; never the token', async () => {
    const chain = listed([
      fakeController({
        cellar: liveCellar, firmware: '1.0.0', outputs: [{ leds: 145, kind: 'rgb' }], budgetMa: 500,
        lastRssi: -70, lastSeenAt: new Date('2026-02-01T10:00:00.000Z'),
      }),
      fakeController({ _id: 'b'.repeat(24), name: 'Old shelf', cellar: { _id: CELLAR_ID, name: 'Gone', deletedAt: new Date() } }),
    ]);
    LightController.find.mockReturnValue(chain);

    const { status, body } = await request('GET', '/api/lights/controllers');

    expect(status).toBe(200);
    expect(LightController.find).toHaveBeenCalledWith({ user: 'u1' });
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
    expect(body.maxControllers).toBe(5);
    expect(body.controllers[0]).toEqual({
      id: OID, name: 'Cellar rack', cellar: { id: CELLAR_ID, name: 'Home cellar' },
      firmware: '1.0.0', outputs: [{ leds: 145, kind: 'rgb' }], budgetMa: 500,
      lastSeenAt: '2026-02-01T10:00:00.000Z', lastRssi: -70, connected: false, createdAt: '2026-01-10T09:00:00.000Z',
    });
    // A cellar in the trash is not a placement.
    expect(body.controllers[1].cellar).toBeNull();
    expect(JSON.stringify(body)).not.toContain('tok1');
  });

  test('says which controllers hold their stream open right now', async () => {
    LightController.find.mockReturnValue(listed([fakeController(), fakeController({ _id: 'b'.repeat(24), name: 'Hall shelf' })]));
    lightBus.isConnected.mockImplementation((id) => String(id) === 'b'.repeat(24));

    const { body } = await request('GET', '/api/lights/controllers');

    expect(body.controllers.map((c) => [c.name, c.connected])).toEqual([['Cellar rack', false], ['Hall shelf', true]]);
  });
});

describe('POST /api/lights/controllers', () => {
  const validBody = { name: 'Cellar rack', password: 'pw' };
  const mintable = () => {
    User.findById.mockResolvedValue(withPassword());
    LightController.countDocuments.mockResolvedValue(0);
    ApiToken.create.mockImplementation(async (doc) => ({ ...doc, _id: 'tok9' }));
    LightController.create.mockImplementation(async (doc) => fakeController({ ...doc }));
  };

  test.each([
    [{ password: 'pw' }],
    [{ name: '   ', password: 'pw' }],
    [{ name: 'x'.repeat(101), password: 'pw' }],
    [{ name: 42, password: 'pw' }],
  ])('a name is needed, at most 100 characters → 400 with its code (%#)', async (payload) => {
    const { status, body } = await request('POST', '/api/lights/controllers', payload);
    expect([status, body.code, body.max]).toEqual([400, 'lights_controller_name_invalid', 100]);
    expect(body.error).toBe('A light controller needs a name of at most 100 characters.');
    expect(User.findById).not.toHaveBeenCalled();
  });

  test('no password sent → 400 with its code, before any lookup', async () => {
    const { status, body } = await request('POST', '/api/lights/controllers', { name: 'Cellar rack' });
    expect([status, body.code]).toEqual([400, 'password_confirmation_required']);
    expect(User.findById).not.toHaveBeenCalled();
  });

  test('an account without a password → 403 with code no_password, pointing at set-password; audited, nothing minted', async () => {
    User.findById.mockResolvedValue({ _id: 'u1', comparePassword: jest.fn() });
    const { status, body } = await request('POST', '/api/lights/controllers', validBody);
    expect([status, body.code]).toEqual([403, 'no_password']);
    expect(body.error).toMatch(/set one first/i);
    expect(ApiToken.create).not.toHaveBeenCalled();
    expect(auditOf('lights.controller.create_failed')).toEqual([[{ type: 'user', id: 'u1' }, { reason: 'no_password' }]]);
  });

  test('a staff account that signs in with a provider only → 403 no_password, told that no password can be added, not to set one', async () => {
    // Staff, no password, a Google sign-in, on an install that offers Google (utils/staffAccount).
    const env = jest.replaceProperty(process, 'env', { ...process.env, GOOGLE_CLIENT_ID: 'google-id', GOOGLE_CLIENT_SECRET: 'google-secret' });
    const staff = { _id: 'u1', roles: ['user', 'admin'], authProviders: [{ provider: 'google', providerId: 'g-1' }] };
    User.findById.mockResolvedValue({ ...staff, comparePassword: jest.fn() });
    try {
      const { status, body } = await request('POST', '/api/lights/controllers', validBody);
      expect(status).toBe(403);
      expect(body.code).toBe('no_password');
      expect(body.error).toMatch(/no password can be added/i);
      expect(body.error).not.toMatch(/set one first|set a password/i);
    } finally {
      env.restore();
    }
    expect(ApiToken.create).not.toHaveBeenCalled();
  });

  test('a wrong password → 403, never 401 (the app answers a 401 by sending the request again); audited, nothing minted', async () => {
    User.findById.mockResolvedValue(withPassword(false));
    const { status, body } = await request('POST', '/api/lights/controllers', validBody);
    expect([status, body.code, body.error]).toEqual([403, 'password_incorrect', 'Password is incorrect']);
    expect(ApiToken.create).not.toHaveBeenCalled();
    expect(LightController.create).not.toHaveBeenCalled();
    expect(auditOf('lights.controller.create_failed')).toEqual([[{ type: 'user', id: 'u1' }, { reason: 'incorrect_password' }]]);
  });

  test('at the cap → 400 with the cap in the answer', async () => {
    mintable();
    LightController.countDocuments.mockResolvedValue(5);
    const { status, body } = await request('POST', '/api/lights/controllers', validBody);
    expect([status, body.code, body.max]).toEqual([400, 'lights_controller_limit', 5]);
    expect(body.error).toBe('You can have at most 5 light controllers. Remove one first.');
    expect(LightController.countDocuments).toHaveBeenCalledWith({ user: 'u1' });
    expect(ApiToken.create).not.toHaveBeenCalled();
  });

  test('mints a lights token shown once, stores only its hash, creates the controller and audits it', async () => {
    mintable();

    const { status, body } = await request('POST', '/api/lights/controllers', { ...validBody, name: '  <b>Cellar rack</b>  ' });

    expect(status).toBe(201);
    expect(body.token).toMatch(/^cel_[0-9a-f]{64}$/);
    expect(body.controller).toMatchObject({ id: OID, name: 'Cellar rack', cellar: null, firmware: '', outputs: [], lastSeenAt: null });

    const storedToken = ApiToken.create.mock.calls[0][0];
    expect(storedToken).toMatchObject({ user: 'u1', name: 'Light controller: Cellar rack', scopes: ['lights'] });
    expect(storedToken.tokenHash).toBe(ApiToken.hashToken(body.token));
    expect(JSON.stringify(storedToken)).not.toContain(body.token);

    expect(LightController.create).toHaveBeenCalledWith({ user: 'u1', cellar: null, name: 'Cellar rack', token: 'tok9' });

    expect(auditOf('lights.controller.created')).toEqual([[
      { type: 'lightController', id: OID }, { name: 'Cellar rack', cellar: null, tokenId: 'tok9' },
    ]]);
    expect(JSON.stringify(logAudit.mock.calls.map((c) => c.slice(1)))).not.toContain(body.token);
  });

  test('a long name still gives a token name the token model accepts', async () => {
    mintable();
    await request('POST', '/api/lights/controllers', { name: 'r'.repeat(100), password: 'pw' });
    expect(ApiToken.create.mock.calls[0][0].name).toHaveLength(100);
  });

  test.each([['owner'], ['editor']])('placed in a cellar the caller is %s of', async (role) => {
    mintable();
    Cellar.findOne.mockResolvedValue(liveCellar);
    getCellarRole.mockReturnValue(role);

    const { status, body } = await request('POST', '/api/lights/controllers', { ...validBody, cellarId: CELLAR_ID });

    expect(status).toBe(201);
    expect(Cellar.findOne).toHaveBeenCalledWith({ _id: CELLAR_ID, deletedAt: null });
    expect(LightController.create.mock.calls[0][0].cellar).toBe(CELLAR_ID);
    expect(body.controller.cellar).toEqual({ id: CELLAR_ID, name: 'Home cellar' });
  });

  test.each([
    ['a cellar the caller only views', liveCellar, 'viewer', CELLAR_ID],
    ['a cellar that is someone else\'s', liveCellar, null, CELLAR_ID],
    ['a cellar that does not exist or is in the trash', null, null, CELLAR_ID],
    ['something that is not an id', liveCellar, 'owner', 'not-an-id'],
  ])('%s is refused → 400 with its code, nothing minted', async (_, cellar, role, cellarId) => {
    mintable();
    Cellar.findOne.mockResolvedValue(cellar);
    getCellarRole.mockReturnValue(role);

    const { status, body } = await request('POST', '/api/lights/controllers', { ...validBody, cellarId });

    expect([status, body.code]).toEqual([400, 'lights_cellar_not_found']);
    expect(ApiToken.create).not.toHaveBeenCalled();
    expect(LightController.create).not.toHaveBeenCalled();
  });

  test('a controller that could not be saved leaves no token behind', async () => {
    mintable();
    LightController.create.mockRejectedValue(new Error('duplicate key'));

    const { status, body } = await request('POST', '/api/lights/controllers', validBody);

    expect(status).toBe(500);
    expect(body).toEqual({ error: 'Internal server error' });
    expect(ApiToken.deleteOne).toHaveBeenCalledWith({ _id: 'tok9' });
    expect(auditOf('lights.controller.created')).toEqual([]);
  });

  test('and when the token cannot be removed either, that is logged with the token id', async () => {
    mintable();
    LightController.create.mockRejectedValue(new Error('duplicate key'));
    ApiToken.deleteOne.mockRejectedValueOnce(new Error('database away'));

    const { status } = await request('POST', '/api/lights/controllers', validBody);

    expect(status).toBe(500);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ tokenId: 'tok9' }), expect.any(String));
  });

  test('the public demo cannot add a controller', async () => {
    const { status } = await request('POST', '/api/lights/controllers', validBody, { 'x-demo': '1' });
    expect(status).toBe(403);
    expect(User.findById).not.toHaveBeenCalled();
  });
});

describe('PUT /api/lights/controllers/:id', () => {
  test('renames; the cellar stays as it was', async () => {
    const controller = fakeController({ cellar: liveCellar });
    LightController.findOne.mockReturnValue(found(controller));

    const { status, body } = await request('PUT', `/api/lights/controllers/${OID}`, { name: '  Hall rack ' });

    expect(status).toBe(200);
    expect(LightController.findOne).toHaveBeenCalledWith({ _id: OID, user: 'u1' });
    expect(controller.save).toHaveBeenCalledTimes(1);
    expect(body.controller).toMatchObject({ name: 'Hall rack', cellar: { id: CELLAR_ID, name: 'Home cellar' } });
    expect(auditOf('lights.controller.updated')).toEqual([[{ type: 'lightController', id: OID }, { name: 'Hall rack', cellar: CELLAR_ID }]]);
    // Still in its cellar: what it shows stays.
    expect(lightBus.clearSource).not.toHaveBeenCalled();
  });

  test('places it in a cellar the caller edits', async () => {
    const controller = fakeController();
    LightController.findOne.mockReturnValue(found(controller));
    Cellar.findOne.mockResolvedValue(liveCellar);
    getCellarRole.mockReturnValue('editor');

    const { status, body } = await request('PUT', `/api/lights/controllers/${OID}`, { cellarId: CELLAR_ID });

    expect(status).toBe(200);
    expect(controller.cellar).toBe(CELLAR_ID);
    expect(body.controller.cellar).toEqual({ id: CELLAR_ID, name: 'Home cellar' });
    // A scene of the cellar it was in (none here) goes out with it.
    expect(lightBus.clearSource.mock.calls).toEqual([[OID, 'base'], [OID, 'highlight']]);
  });

  test.each([[null], ['']])('cellarId %p takes it out of its cellar', async (cellarId) => {
    const controller = fakeController({ cellar: liveCellar });
    LightController.findOne.mockReturnValue(found(controller));

    const { status, body } = await request('PUT', `/api/lights/controllers/${OID}`, { cellarId });

    expect(status).toBe(200);
    expect(controller.cellar).toBeNull();
    expect(body.controller.cellar).toBeNull();
    expect(Cellar.findOne).not.toHaveBeenCalled();
    expect(auditOf('lights.controller.updated')[0][1]).toEqual({ name: 'Cellar rack', cellar: null });
    // The scene light of the cellar it leaves goes out with it.
    expect(lightBus.clearSource.mock.calls).toEqual([[OID, 'base'], [OID, 'highlight']]);
  });

  test('a cellar the caller may not edit → 400, nothing saved', async () => {
    const controller = fakeController();
    LightController.findOne.mockReturnValue(found(controller));
    Cellar.findOne.mockResolvedValue(liveCellar);
    getCellarRole.mockReturnValue('viewer');

    const { status, body } = await request('PUT', `/api/lights/controllers/${OID}`, { cellarId: CELLAR_ID });

    expect([status, body.code]).toEqual([400, 'lights_cellar_not_found']);
    expect(controller.save).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });

  test('an empty name → 400, nothing saved', async () => {
    const controller = fakeController();
    LightController.findOne.mockReturnValue(found(controller));

    const { status, body } = await request('PUT', `/api/lights/controllers/${OID}`, { name: '' });

    expect([status, body.code]).toEqual([400, 'lights_controller_name_invalid']);
    expect(controller.save).not.toHaveBeenCalled();
  });

  test('someone else\'s controller, or none → 404 with its code', async () => {
    LightController.findOne.mockReturnValue(found(null));
    const { status, body } = await request('PUT', `/api/lights/controllers/${OID}`, { name: 'Hall rack' });
    expect([status, body.code, body.error]).toEqual([404, 'lights_controller_not_found', 'Light controller not found']);
  });

  test('an id that is not one → 404 without a query', async () => {
    const { status, body } = await request('PUT', '/api/lights/controllers/not-an-id', { name: 'Hall rack' });
    expect([status, body.code]).toEqual([404, 'lights_controller_not_found']);
    expect(LightController.findOne).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/lights/controllers/:id', () => {
  test('ends the token, closes what it holds open, removes the controller, audits it', async () => {
    const controller = fakeController();
    LightController.findOne.mockReturnValue(found(controller));

    const { status, body } = await request('DELETE', `/api/lights/controllers/${OID}`);

    expect(status).toBe(200);
    expect(body).toEqual({ message: 'Light controller removed' });
    expect(ApiToken.updateOne).toHaveBeenCalledWith({ _id: 'tok1' }, { $set: { revokedAt: expect.any(Date) } });
    expect(eventBus.dropToken).toHaveBeenCalledWith('tok1');
    expect(lightBus.dropController).toHaveBeenCalledWith(OID);
    expect(removeMapsOfController).toHaveBeenCalledWith(expect.objectContaining({ req: expect.any(Object) }), OID);
    expect(controller.deleteOne).toHaveBeenCalledTimes(1);
    expect(auditOf('lights.controller.deleted')).toEqual([[{ type: 'lightController', id: OID }, { name: 'Cellar rack' }]]);
  });

  test('someone else\'s controller, or none → 404, no token touched', async () => {
    LightController.findOne.mockReturnValue(found(null));
    const { status, body } = await request('DELETE', `/api/lights/controllers/${OID}`);
    expect([status, body.code]).toEqual([404, 'lights_controller_not_found']);
    expect(ApiToken.updateOne).not.toHaveBeenCalled();
    expect(eventBus.dropToken).not.toHaveBeenCalled();
    expect(lightBus.dropController).not.toHaveBeenCalled();
    expect(removeMapsOfController).not.toHaveBeenCalled();
  });

  test('an id that is not one → 404 without a query', async () => {
    const { status } = await request('DELETE', '/api/lights/controllers/not-an-id');
    expect(status).toBe(404);
    expect(LightController.findOne).not.toHaveBeenCalled();
  });
});

describe('POST /api/lights/controllers/:id/test', () => {
  const sent = (layers) => ({ frame: { rev: 1, ttl: 30, layers } });
  beforeEach(() => {
    lightBus.isConnected.mockReturnValue(true);
    lightBus.setFrame.mockImplementation((id, { layers }) => sent(layers));
  });

  test('pulses the first three LEDs of every strip the controller reported, green, for 30 seconds; no audit row', async () => {
    LightController.findOne.mockReturnValue(found(fakeController({ outputs: [{ leds: 145, kind: 'rgb' }, { leds: 2, kind: 'rgbw' }] })));

    const { status, body } = await request('POST', `/api/lights/controllers/${OID}/test`);

    expect(status).toBe(200);
    expect(LightController.findOne).toHaveBeenCalledWith({ _id: OID, user: 'u1' });
    expect(lightBus.isConnected).toHaveBeenCalledWith(OID);
    const layers = [{ color: '00FF40', effect: 'pulse', level: 100, leds: [[0, 0, 3], [1, 0, 2]] }];
    expect(lightBus.setFrame).toHaveBeenCalledWith(OID, { layers, ttlS: 30 });
    expect(body).toEqual(sent(layers));
    expect(logAudit).not.toHaveBeenCalled();
  });

  test('a controller that has not reported its strips yet lights the start of the first one', async () => {
    LightController.findOne.mockReturnValue(found(fakeController({ outputs: [] })));
    await request('POST', `/api/lights/controllers/${OID}/test`);
    expect(lightBus.setFrame.mock.calls[0][1].layers[0].leds).toEqual([[0, 0, 3]]);
  });

  test('a controller that is not connected → 409 with its code, nothing sent', async () => {
    LightController.findOne.mockReturnValue(found(fakeController()));
    lightBus.isConnected.mockReturnValue(false);

    const { status, body } = await request('POST', `/api/lights/controllers/${OID}/test`);

    expect([status, body.code, body.error]).toEqual([409, 'lights_controller_not_connected', 'The light controller is not connected right now.']);
    expect(lightBus.setFrame).not.toHaveBeenCalled();
  });

  test('someone else\'s controller, or none → 404, nothing sent', async () => {
    LightController.findOne.mockReturnValue(found(null));
    const { status, body } = await request('POST', `/api/lights/controllers/${OID}/test`);
    expect([status, body.code]).toEqual([404, 'lights_controller_not_found']);
    expect(lightBus.setFrame).not.toHaveBeenCalled();
  });

  test('an id that is not one → 404 without a query', async () => {
    const { status } = await request('POST', '/api/lights/controllers/not-an-id/test');
    expect(status).toBe(404);
    expect(LightController.findOne).not.toHaveBeenCalled();
  });
});
