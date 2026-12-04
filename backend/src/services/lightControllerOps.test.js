/**
 * services/lightControllerOps — the contract its callers build on.
 *
 * routes/lights.test.js pins every refusal through HTTP. This suite keeps the
 * two things a second caller of the same functions relies on: the result is
 * always { error: { status, message, … } } or the plain answer, never a
 * throw for a refusal; and each function that changes stored data writes its
 * own audit row, saying who called it when a caller names itself (`via`).
 * The test pattern changes nothing stored and writes none. Removing a
 * controller takes its light maps with it (lightMapOps, its own suite); a
 * member who loses a cellar takes their controllers out of it, dark, and
 * loses their maps there. Creates sent at once never leave more controllers
 * than the cap.
 */

jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('./eventBus', () => ({ dropToken: jest.fn() }));
jest.mock('./lightBus', () => ({ isConnected: jest.fn(() => false), setFrame: jest.fn(), clearSource: jest.fn(), dropController: jest.fn() }));
jest.mock('./lightMapOps', () => ({ removeMapsOfController: jest.fn(async () => 0), removeMapsOfMember: jest.fn(async () => 0) }));
jest.mock('../utils/cellarAccess', () => ({ getCellarRole: jest.fn(() => 'owner') }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/Cellar', () => ({ findOne: jest.fn() }));
jest.mock('../models/ApiToken', () => ({
  create: jest.fn(async (doc) => ({ ...doc, _id: 'tok9' })),
  updateOne: jest.fn(async () => ({})),
  deleteOne: jest.fn(async () => ({})),
  hashToken: () => 'hash',
  generateToken: () => 'cel_raw',
}));
jest.mock('../models/LightController', () => ({
  find: jest.fn(),
  findOne: jest.fn(),
  countDocuments: jest.fn(async () => 0),
  create: jest.fn(),
  updateMany: jest.fn(async () => ({})),
  deleteOne: jest.fn(async () => ({})),
  MAX_CONTROLLERS_PER_USER: 5,
  NAME_MAX: 100,
}));

const User = require('../models/User');
const LightController = require('../models/LightController');
const { logAudit } = require('./audit');
const lightBus = require('./lightBus');
const ApiToken = require('../models/ApiToken');
const { removeMapsOfController, removeMapsOfMember } = require('./lightMapOps');
const {
  listControllers, createController, updateController, removeController, detachFromCellar, testController,
} = require('./lightControllerOps');

const OID = 'a'.repeat(24);
const REQ = { ip: '203.0.113.7' };

const controller = (over = {}) => ({
  _id: OID, user: 'u1', cellar: null, name: 'Cellar rack', token: 'tok1', outputs: [],
  createdAt: new Date('2026-01-10T09:00:00.000Z'),
  save: jest.fn(async () => {}), deleteOne: jest.fn(async () => {}), ...over,
});
const found = (doc) => ({ populate: jest.fn(async () => doc) });

beforeEach(() => {
  jest.clearAllMocks();
  User.findById.mockResolvedValue({ _id: 'u1', password: 'hash', comparePassword: jest.fn(async () => true) });
  LightController.create.mockImplementation(async (doc) => controller(doc));
  LightController.countDocuments.mockImplementation(async () => 0);
  LightController.deleteOne.mockImplementation(async () => ({}));
  ApiToken.create.mockImplementation(async (doc) => ({ ...doc, _id: 'tok9' }));
});

test('a refusal is an answer, not a throw: status, the English and the code', async () => {
  expect(await createController({ req: REQ }, 'u1', { password: 'pw' })).toEqual({
    error: { status: 400, message: 'A light controller needs a name of at most 100 characters.', code: 'lights_controller_name_invalid', max: 100 },
  });
  LightController.findOne.mockReturnValue(found(null));
  expect(await updateController({ req: REQ }, 'u1', OID, { name: 'Hall rack' })).toEqual({
    error: { status: 404, message: 'Light controller not found', code: 'lights_controller_not_found' },
  });
  expect(await removeController({ req: REQ }, 'u1', 'not-an-id')).toEqual({
    error: { status: 404, message: 'Light controller not found', code: 'lights_controller_not_found' },
  });
  LightController.findOne.mockReturnValue(found(controller()));
  expect(await testController({ req: REQ }, 'u1', OID)).toEqual({
    error: { status: 409, message: 'The light controller is not connected right now.', code: 'lights_controller_not_connected' },
  });
  expect(logAudit).not.toHaveBeenCalled();
});

test('an account that is gone is answered, not crashed on', async () => {
  User.findById.mockResolvedValue(null);
  expect(await createController({ req: REQ }, 'u1', { name: 'Cellar rack', password: 'pw' }))
    .toEqual({ error: { status: 404, message: 'User not found' } });
});

test('creates sent at once never pass the cap: one counted past it is removed with its token, and the cap is answered', async () => {
  // Four of five places taken; three creates race for the last one.
  const store = ['lc1', 'lc2', 'lc3', 'lc4'].map((_id) => ({ _id }));
  let made = 0;
  LightController.countDocuments.mockImplementation(async () => store.length);
  LightController.create.mockImplementation(async (doc) => { const c = controller({ ...doc, _id: `new${made}` }); store.push(c); return c; });
  LightController.deleteOne.mockImplementation(async ({ _id }) => { store.splice(store.findIndex((c) => c._id === _id), 1); return {}; });
  ApiToken.create.mockImplementation(async (doc) => ({ ...doc, _id: `tok-${made++}` }));
  // The password check is slow: every request has counted before any is saved.
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  User.findById.mockResolvedValue({ _id: 'u1', password: 'hash', comparePassword: jest.fn(async () => { await gate; return true; }) });

  const racing = Promise.all([1, 2, 3].map((n) => createController({ req: REQ }, 'u1', { name: `Rack ${n}`, password: 'pw' })));
  open();
  const results = await racing;

  expect(store.length).toBeLessThanOrEqual(5);
  const kept = results.filter((r) => r.token);
  const refused = results.filter((r) => r.error);
  expect(kept.length + refused.length).toBe(3);
  expect(store.length).toBe(4 + kept.length);
  for (const r of refused) {
    expect(r).toEqual({ error: { status: 400, message: expect.any(String), code: 'lights_controller_limit', max: 5 } });
  }
  // Each one refused after it was saved leaves nothing behind: its token is deleted, never just its controller.
  expect(ApiToken.deleteOne).toHaveBeenCalledTimes(refused.length);
  expect(LightController.deleteOne).toHaveBeenCalledTimes(refused.length);
  expect(logAudit.mock.calls.filter((c) => c[1] === 'lights.controller.created')).toHaveLength(kept.length);
});

test('a create that finds the cap already reached saves nothing', async () => {
  LightController.countDocuments.mockResolvedValueOnce(5);
  expect(await createController({ req: REQ }, 'u1', { name: 'Rack 6', password: 'pw' }))
    .toEqual({ error: { status: 400, message: expect.any(String), code: 'lights_controller_limit', max: 5 } });
  expect(LightController.create).not.toHaveBeenCalled();
});

test('the list is the caller\'s only and carries the cap', async () => {
  LightController.find.mockReturnValue({ sort: () => ({ populate: async () => [controller()] }) });
  const result = await listControllers('u1');
  expect(LightController.find).toHaveBeenCalledWith({ user: 'u1' });
  expect(result.maxControllers).toBe(5);
  expect(result.controllers.map((c) => c.name)).toEqual(['Cellar rack']);
  expect(result.controllers[0].connected).toBe(false);
});

test('the test pattern goes to the light store and is answered with the frame sent; nothing is audited', async () => {
  LightController.findOne.mockReturnValue(found(controller({ outputs: [{ leds: 60, kind: 'rgb' }] })));
  lightBus.isConnected.mockReturnValueOnce(true);
  lightBus.setFrame.mockImplementation((id, { layers, ttlS }) => ({ frame: { rev: 7, ttl: ttlS, layers } }));

  const result = await testController({ req: REQ, via: 'mcp' }, 'u1', OID);

  expect(result).toEqual({ frame: { rev: 7, ttl: 30, layers: [{ color: '00FF40', effect: 'pulse', level: 100, leds: [[0, 0, 3]] }] } });
  expect(logAudit).not.toHaveBeenCalled();
});

test('a test pattern that would break the protocol is a bug, thrown, never sent quietly', async () => {
  LightController.findOne.mockReturnValue(found(controller()));
  lightBus.isConnected.mockReturnValueOnce(true);
  lightBus.setFrame.mockReturnValueOnce({ problems: ['ttl must be 1 to 3600 seconds'] });
  await expect(testController({ req: REQ }, 'u1', OID)).rejects.toThrow(/broke the lights protocol/);
});

describe('each function writes its own audit row, with the request it was given', () => {
  test('create', async () => {
    const result = await createController({ req: REQ }, 'u1', { name: 'Cellar rack', password: 'pw' });
    expect(result.token).toBe('cel_raw');
    expect(logAudit).toHaveBeenCalledWith(REQ, 'lights.controller.created', { type: 'lightController', id: OID },
      { name: 'Cellar rack', cellar: null, tokenId: 'tok9' });
  });

  test('update', async () => {
    LightController.findOne.mockReturnValue(found(controller()));
    await updateController({ req: REQ }, 'u1', OID, { name: 'Hall rack' });
    expect(logAudit).toHaveBeenCalledWith(REQ, 'lights.controller.updated', { type: 'lightController', id: OID },
      { name: 'Hall rack', cellar: null });
    // A new name leaves what it shows alone; only leaving a cellar ends its scene light.
    expect(lightBus.clearSource).not.toHaveBeenCalled();
  });

  test('remove', async () => {
    LightController.findOne.mockReturnValue(found(controller()));
    await removeController({ req: REQ }, 'u1', OID);
    expect(logAudit).toHaveBeenCalledWith(REQ, 'lights.controller.deleted', { type: 'lightController', id: OID },
      { name: 'Cellar rack' });
  });

  test('remove takes the controller\'s light maps with it, passing the request on for their audit rows', async () => {
    const doc = controller();
    LightController.findOne.mockReturnValue(found(doc));
    await removeController({ req: REQ, via: 'mcp' }, 'u1', OID);
    expect(removeMapsOfController).toHaveBeenCalledWith({ req: REQ, via: 'mcp' }, OID);
    expect(removeMapsOfController.mock.invocationCallOrder[0]).toBeLessThan(doc.deleteOne.mock.invocationCallOrder[0]);
  });

  test('a member who loses the cellar: their controllers placed there leave it and go dark, each audited, and their maps there go', async () => {
    const CELLAR = 'c'.repeat(24);
    const placed = [{ _id: 'lcA' }, { _id: 'lcB' }];
    LightController.find.mockReturnValue({ select: () => ({ lean: async () => placed }) });
    removeMapsOfMember.mockResolvedValueOnce(3);

    expect(await detachFromCellar({ req: REQ }, CELLAR, 'u2')).toEqual({ controllers: 2, maps: 3 });

    expect(LightController.find).toHaveBeenCalledWith({ cellar: CELLAR, user: 'u2' });
    expect(LightController.updateMany).toHaveBeenCalledWith({ cellar: CELLAR, user: 'u2', _id: { $in: ['lcA', 'lcB'] } }, { $set: { cellar: null } });
    // The cellar's scene light goes out with them, as on a move; nothing else of the frame is touched.
    expect(lightBus.clearSource.mock.calls).toEqual([['lcA', 'base'], ['lcA', 'highlight'], ['lcB', 'base'], ['lcB', 'highlight']]);
    expect(logAudit.mock.calls.map((c) => [c[1], c[2], c[3]])).toEqual([
      ['lights.controller.updated', { type: 'lightController', id: 'lcA' }, { cellar: null, reason: 'member_removed' }],
      ['lights.controller.updated', { type: 'lightController', id: 'lcB' }, { cellar: null, reason: 'member_removed' }],
    ]);
    expect(removeMapsOfMember).toHaveBeenCalledWith({ req: REQ }, CELLAR, 'u2');
  });

  test('a member made a viewer: their controllers leave the cellar, their maps stay (unlit) for when they edit again', async () => {
    const cellar = 'd'.repeat(24);
    LightController.find.mockReturnValue({ select: () => ({ lean: async () => [{ _id: 'lcA' }] }) });

    expect(await detachFromCellar({ req: REQ }, cellar, 'u2', { removed: false })).toEqual({ controllers: 1, maps: 0 });

    expect(LightController.updateMany).toHaveBeenCalledWith({ cellar: cellar, user: 'u2', _id: { $in: ['lcA'] } }, { $set: { cellar: null } });
    expect(logAudit.mock.calls.map((c) => [c[1], c[2], c[3]])).toEqual([
      ['lights.controller.updated', { type: 'lightController', id: 'lcA' }, { cellar: null, reason: 'member_made_viewer' }],
    ]);
    expect(removeMapsOfMember).not.toHaveBeenCalled();
  });

  test('a member with no controller there still loses their maps there; nothing else is touched', async () => {
    LightController.find.mockReturnValue({ select: () => ({ lean: async () => [] }) });
    expect(await detachFromCellar({ req: REQ, via: 'mcp' }, 'c'.repeat(24), 'u2')).toEqual({ controllers: 0, maps: 0 });
    expect(LightController.updateMany).not.toHaveBeenCalled();
    expect(lightBus.clearSource).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
    expect(removeMapsOfMember).toHaveBeenCalledWith({ req: REQ, via: 'mcp' }, 'c'.repeat(24), 'u2');
  });

  test('a caller that names itself is named in the row, failed attempts included', async () => {
    await createController({ req: REQ, via: 'mcp' }, 'u1', { name: 'Cellar rack', password: 'pw' });
    expect(logAudit.mock.calls[0][3]).toEqual({ via: 'mcp', name: 'Cellar rack', cellar: null, tokenId: 'tok9' });

    logAudit.mockClear();
    User.findById.mockResolvedValue({ _id: 'u1', password: 'hash', comparePassword: jest.fn(async () => false) });
    await createController({ req: REQ, via: 'mcp' }, 'u1', { name: 'Cellar rack', password: 'pw' });
    expect(logAudit).toHaveBeenCalledWith(REQ, 'lights.controller.create_failed', { type: 'user', id: 'u1' },
      { via: 'mcp', reason: 'incorrect_password' });
  });
});
