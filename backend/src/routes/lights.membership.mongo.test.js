/**
 * Cellar lights and the people of a shared cellar, through the REAL app
 * against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A light controller belongs to one member and is placed in a cellar they
 * own or edit. When that member is made a viewer, or removed, nothing of
 * their device may stay in the cellar: the controller leaves it dark, and the
 * cellar's answers no longer name the device or say whether it is connected.
 * A removed member's light maps there go (each with its audit row); a viewer's
 * stay, unlit, and light again once they edit and place the controller back.
 * A controller left placed by someone who may no longer edit lights nothing. A
 * cellar's lights take a signed-in session only, also while the deprecated
 * cellar reads still admit a `read` token. Creates sent at once never leave
 * a member more controllers than the cap, nor a token without its
 * controller. The service suites work on fakes; here the routes, the real
 * queries and the audit rows run as a member drives them.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_lights_members`, dropped before and after. Skipped
 * without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'cellar-lights-members-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'lights-meili-key-0123456789abcdef01';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'http://127.0.0.1:9';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const http = require('http');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { seedContractData, assertContractDb, PASSWORD } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_lights_members'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/lights.membership.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

// A 4 × 4 rack, one LED for each bottle, the strip running the same way in every row.
const ROWS = [[1, 0, 9], [2, 12, 21], [3, 24, 33], [4, 36, 45]];

describeWithMongo('cellar lights and the members of a shared cellar (real MongoDB)', () => {
  let server; let base; let world; let tokens; let lightBus;
  let sharedId; let aliceId; let rackId; let controllerId;
  let RackLightMap; let LightController; let AuditLog; let ApiToken; let Cellar;
  const stream = {
    written: [], destroyed: false, writableEnded: false,
    write(text) { this.written.push(text); }, end() { this.writableEnded = true; }, destroy() { this.destroyed = true; },
  };

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    world = await seedContractData();
    const { alice, bob, carol } = world.users;
    const sign = (u) => jwt.sign({ id: String(u._id), roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    tokens = { alice: sign(alice), bob: sign(bob), carol: sign(carol) };
    server = http.createServer(require('../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    lightBus = require('../services/lightBus');
    RackLightMap = require('../models/RackLightMap');
    LightController = require('../models/LightController');
    AuditLog = require('../models/AuditLog');
    ApiToken = require('../models/ApiToken');
    Cellar = require('../models/Cellar');
    // Bob owns "Shared"; Alice edits it.
    sharedId = String(world.cellars.shared._id);
    aliceId = String(alice._id);
  }, 180000);

  afterAll(async () => {
    require('../services/lightSceneOps').closeAll();
    if (lightBus) lightBus.closeAll();
    if (server) await new Promise((r) => server.close(r));
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  let ip = 0;
  const call = async (path, { token, method = 'GET', body } = {}) => {
    ip += 1;
    const res = await fetch(base + path, {
      method,
      headers: {
        'X-Forwarded-For': `10.8.${(ip >> 8) & 255}.${ip & 255}`,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, body: json };
  };
  // Audit rows are written without waiting for them.
  const rows = async (filter) => { await new Promise((r) => setTimeout(r, 300)); return AuditLog.find(filter).lean(); };
  const saveMap = () => call(`/api/racks/${rackId}/light-map`, {
    token: tokens.alice, method: 'PUT',
    body: { controllerId, output: 0, ledsPerPlace: 1, rows: ROWS.map(([row, ledFirst, ledLast]) => ({ row, ledFirst, ledLast })), nudges: [] },
  });

  test('an editor lights the owner\'s rack with a controller of her own, and the owner sees it connected', async () => {
    const made = await call('/api/lights/controllers', { token: tokens.alice, method: 'POST', body: { name: 'Shelf strip', cellarId: sharedId, password: PASSWORD } });
    expect(made.status).toBe(201);
    controllerId = String(made.body.controller.id);
    const rack = await call('/api/racks', { token: tokens.bob, method: 'POST', body: { cellar: sharedId, name: 'Bob rack', rows: 4, cols: 4, type: 'grid' } });
    expect(rack.status).toBe(201);
    rackId = String(rack.body.rack._id);
    expect((await saveMap()).status).toBe(200);
    const placed = await call(`/api/racks/${rackId}/slots/1`, { token: tokens.bob, method: 'PUT', body: { bottleId: String(world.bottles.bobs._id) } });
    expect(placed.status).toBe(200);
    expect(lightBus.attach({ controllerId, userId: aliceId, tokenId: 'shelf-strip-token' }, stream)).toEqual({ ok: true });

    const read = await call(`/api/cellars/${sharedId}/lights`, { token: tokens.bob });
    expect(read.body.racks).toEqual([{ id: rackId, name: 'Bob rack', state: 'usable', controller: controllerId, connected: true }]);
    const lit = await call(`/api/cellars/${sharedId}/lights/scene`, { token: tokens.bob, method: 'POST', body: { scene: 'lens', lens: 'type' } });
    expect(lit.body.lit).toBe(1);
    expect(lightBus.getFrame(controllerId).layers).toHaveLength(1);
  });

  test('made a viewer: her controller leaves the cellar dark; her map stays, lights nothing and names nothing', async () => {
    const demoted = await call(`/api/cellars/${sharedId}/members/${aliceId}`, { token: tokens.bob, method: 'PUT', body: { role: 'viewer' } });
    expect(demoted.status).toBe(200);

    expect(lightBus.getFrame(controllerId).layers).toEqual([]);
    expect((await LightController.findById(controllerId).lean()).cellar).toBeNull();
    expect(await RackLightMap.countDocuments({ cellar: sharedId })).toBe(1);
    expect(await rows({ action: 'lights.map.removed' })).toHaveLength(0);
    expect(await rows({ action: 'lights.controller.updated', 'detail.reason': 'member_made_viewer' })).toHaveLength(1);

    const read = await call(`/api/cellars/${sharedId}/lights`, { token: tokens.bob });
    expect(read.body).toMatchObject({ controllers: [], racks: [{ id: rackId, state: 'controller_away', controller: null, connected: false }] });
    expect(JSON.stringify(read.body)).not.toContain('Shelf strip');
    const map = await call(`/api/racks/${rackId}/light-map`, { token: tokens.bob });
    expect([map.status, map.body.usable, map.body.map.controller]).toEqual([200, false, { id: controllerId, mine: false, here: false }]);
  });

  test('a controller left placed by a member who may no longer edit lights nothing, names nothing and blocks no one', async () => {
    // Made an editor again and placed back: the kept map lights again.
    expect((await call(`/api/cellars/${sharedId}/members/${aliceId}`, { token: tokens.bob, method: 'PUT', body: { role: 'editor' } })).status).toBe(200);
    expect((await call(`/api/lights/controllers/${controllerId}`, { token: tokens.alice, method: 'PUT', body: { cellarId: sharedId } })).status).toBe(200);
    expect((await call(`/api/racks/${rackId}/light-map`, { token: tokens.bob })).body.usable).toBe(true);
    // Her edit rights go without the detach (a save that failed halfway, or a
    // request of hers racing the change): the rule holds on its own.
    await Cellar.updateOne({ _id: sharedId, 'members.user': aliceId }, { $set: { 'members.$.role': 'viewer' } });
    const read = await call(`/api/cellars/${sharedId}/lights`, { token: tokens.bob });
    expect(read.body).toMatchObject({ controllers: [], racks: [{ id: rackId, state: 'controller_away', controller: null }] });
    expect(JSON.stringify(read.body)).not.toContain('Shelf strip');
    const lit = await call(`/api/cellars/${sharedId}/lights/scene`, { token: tokens.bob, method: 'POST', body: { scene: 'lens', lens: 'type' } });
    expect(lit.body.lit).toBe(0);
    expect((await call(`/api/racks/${rackId}/light-map`, { token: tokens.bob, method: 'DELETE' })).status).toBe(200);
    await Cellar.updateOne({ _id: sharedId, 'members.user': aliceId }, { $set: { 'members.$.role': 'editor' } });
  });

  test('a map whose controller its owner moved away names no device to the cellar', async () => {
    expect((await call(`/api/cellars/${sharedId}/members/${aliceId}`, { token: tokens.bob, method: 'PUT', body: { role: 'editor' } })).status).toBe(200);
    expect((await call(`/api/lights/controllers/${controllerId}`, { token: tokens.alice, method: 'PUT', body: { cellarId: sharedId } })).status).toBe(200);
    expect((await saveMap()).status).toBe(200);
    // Alice takes it home; her map in Bob's cellar stays, and lights nothing.
    const home = String(world.cellars.home._id);
    expect((await call(`/api/lights/controllers/${controllerId}`, { token: tokens.alice, method: 'PUT', body: { cellarId: home } })).status).toBe(200);

    const map = await call(`/api/racks/${rackId}/light-map`, { token: tokens.bob });
    expect(map.body.map.controller).toEqual({ id: controllerId, mine: false, here: false });
    expect(map.body.usable).toBe(false);
    const read = await call(`/api/cellars/${sharedId}/lights`, { token: tokens.bob });
    expect(read.body.racks).toEqual([{ id: rackId, name: 'Bob rack', state: 'controller_away', controller: null, connected: false }]);
    expect(JSON.stringify([map.body, read.body])).not.toContain('Shelf strip');
  });

  test('removed from the cellar: her map there goes too, with its audit row', async () => {
    expect(await RackLightMap.countDocuments({ cellar: sharedId })).toBe(1);
    const gone = await call(`/api/cellars/${sharedId}/members/${aliceId}`, { token: tokens.bob, method: 'DELETE' });
    expect(gone.status).toBe(200);
    expect(await RackLightMap.countDocuments({ cellar: sharedId })).toBe(0);
    expect(await rows({ action: 'lights.map.removed', 'detail.reason': 'member_removed' })).toHaveLength(1);
    // Her controller is in her own cellar and stays there.
    expect(String((await LightController.findById(controllerId).lean()).cellar)).toBe(String(world.cellars.home._id));
  });

  test('a cellar\'s lights refuse every API token, while the other deprecated cellar reads still answer', async () => {
    const home = String(world.cellars.home._id);
    const read = await call(`/api/cellars/${home}/lights`, { token: world.tokens.read.raw });
    expect([read.status, read.body.error]).toEqual([403, 'API token scope insufficient for this request']);
    const scene = await call(`/api/cellars/${home}/lights/scene`, { token: world.tokens.write.raw, method: 'POST', body: { scene: 'off' } });
    expect(scene.status).toBe(403);
    const { SUNSET } = require('../config/apiDeprecations');
    if (Date.now() < SUNSET.getTime()) {
      const cellar = await call(`/api/cellars/${home}`, { token: world.tokens.read.raw });
      expect(cellar.status).toBe(200);
      expect(cellar.headers.get('deprecation')).toMatch(/^@\d+$/);
    }
  });

  test('creates sent at once never leave more controllers than the cap, nor a token without its controller', async () => {
    const carol = world.users.carol._id;
    const max = LightController.MAX_CONTROLLERS_PER_USER;
    const answers = await Promise.all(Array.from({ length: max + 3 }, (_, i) => call('/api/lights/controllers', {
      token: tokens.carol, method: 'POST', body: { name: `Strip ${i + 1}`, password: PASSWORD },
    })));
    const made = answers.filter((a) => a.status === 201);
    const refused = answers.filter((a) => a.status !== 201);
    expect(refused.every((a) => a.status === 400 && a.body.code === 'lights_controller_limit')).toBe(true);
    expect(made.length).toBeGreaterThan(0);
    const kept = await LightController.countDocuments({ user: carol });
    expect(kept).toBeLessThanOrEqual(max);
    expect(kept).toBe(made.length);
    expect(await ApiToken.countDocuments({ user: carol, scopes: 'lights' })).toBe(kept);
  });
});
