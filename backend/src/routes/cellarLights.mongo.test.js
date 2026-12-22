/**
 * A cellar's light scenes through the REAL app against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * The scene service's own suite works on fakes. Here the whole path runs as
 * a member drives it: a 7 × 7 rack is made, its light map saved through the
 * set-up route with the rows of the real Rack A (a strip of 145 LEDs snaking
 * up from the bottom left, one LED for each bottle), two bottles placed, and
 * the controller connected. A viewer lights the rack view, the owner finds a
 * bottle, and when that bottle is drunk through the ordinary route its place
 * goes dark within about a second: the audit funnel tells the scenes, no
 * client asks again. Someone who is no member is told the cellar is not
 * found. An assistant lights a move with the MCP tool light_places, on the
 * same lights. Nothing a scene does is stored.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_lights`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'cellar-lights-scenes-'.repeat(3);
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
const { seedContractData, assertContractDb } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_lights'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/cellarLights.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

// Rack A: each row's first and last LED, row 1 at the top.
const RACK_A_ROWS = [[1, 125, 143], [2, 122, 104], [3, 83, 101], [4, 81, 63], [5, 42, 60], [6, 40, 22], [7, 1, 19]];

describeWithMongo('a cellar\'s light scenes (real MongoDB)', () => {
  let server; let base; let world; let tokens; let lightBus; let rackId; let controllerId; let cellarId;
  const stream = { written: [], destroyed: false, writableEnded: false, write(text) { this.written.push(text); }, end() { this.writableEnded = true; } };

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    world = await seedContractData();
    const { alice, bob, carol } = world.users;
    const Cellar = require('../models/Cellar');
    // Carol may look at Alice's cellar; Bob may not.
    await Cellar.updateOne({ _id: world.cellars.home._id }, { $push: { members: { user: carol._id, role: 'viewer' } } });
    const sign = (u) => jwt.sign({ id: String(u._id), roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    tokens = { alice: sign(alice), bob: sign(bob), carol: sign(carol) };
    server = http.createServer(require('../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    lightBus = require('../services/lightBus');
    cellarId = String(world.cellars.home._id);
    controllerId = String(world.controllers.rackLights._id);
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
        'X-Forwarded-For': `10.9.${(ip >> 8) & 255}.${ip & 255}`,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json };
  };
  const frame = () => lightBus.getFrame(controllerId);
  const until = async (test, what, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (test()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`timed out: ${what}`);
  };

  test('the rack, its lights and two bottles in it', async () => {
    const made = await call('/api/racks', { token: tokens.alice, method: 'POST', body: { cellar: cellarId, name: 'Rack A', rows: 7, cols: 7, type: 'grid' } });
    expect(made.status).toBe(201);
    rackId = made.body.rack._id;
    const saved = await call(`/api/racks/${rackId}/light-map`, {
      token: tokens.alice, method: 'PUT',
      body: { controllerId, output: 0, ledsPerPlace: 1, rows: RACK_A_ROWS.map(([row, ledFirst, ledLast]) => ({ row, ledFirst, ledLast })), nudges: [] },
    });
    expect([saved.status, saved.body.usable]).toEqual([200, true]);
    for (const [position, bottle] of [[1, world.bottles.b2], [25, world.bottles.b3]]) {
      const placed = await call(`/api/racks/${rackId}/slots/${position}`, { token: tokens.alice, method: 'PUT', body: { bottleId: String(bottle._id) } });
      expect(placed.status).toBe(200);
    }
    expect(lightBus.attach({ controllerId, userId: String(world.users.alice._id), tokenId: String(world.tokens.lights.doc._id) }, stream)).toEqual({ ok: true });
  });

  test('a viewer reads what the lights can do and lights the rack view', async () => {
    const read = await call(`/api/cellars/${cellarId}/lights`, { token: tokens.carol });
    expect(read.status).toBe(200);
    expect(read.body.controllers).toEqual([{ id: controllerId, name: 'Rack lights', connected: true }]);
    expect(read.body.racks).toEqual([{ id: rackId, name: 'Rack A', state: 'usable', controller: controllerId, connected: true }]);

    const lit = await call(`/api/cellars/${cellarId}/lights/scene`, { token: tokens.carol, method: 'POST', body: { scene: 'lens', lens: 'type' } });
    expect(lit.status).toBe(200);
    expect(lit.body).toMatchObject({ layer: 'base', scene: 'lens', lens: 'type', secondsLeft: 300, lit: 2 });
    expect(frame().layers).toEqual([
      { color: 'FF0018', effect: 'steady', level: 35, leds: [[0, 125, 1]] }, // the red at place 1
      { color: 'FFD060', effect: 'steady', level: 35, leds: [[0, 72, 1]] }, // the white at place 25
    ]);
  });

  test('the owner finds the red; it pulses over the rack view', async () => {
    const found = await call(`/api/cellars/${cellarId}/lights/scene`, {
      token: tokens.alice, method: 'POST', body: { scene: 'locate', bottles: [String(world.bottles.b2._id), String(world.bottles.b1._id)] },
    });
    expect(found.status).toBe(200);
    expect(found.body.lit).toBe(1);
    // b1 is in the fridge, which has no lights.
    expect(found.body.notShownBottles).toEqual([{ id: String(world.bottles.b1._id), reason: 'rack_without_lights' }]);
    expect(frame().layers.at(-1)).toEqual({ color: 'FFFFFF', effect: 'pulse', level: 100, leds: [[0, 125, 1]] });
    expect(frame().ttl).toBe(180);
    expect(stream.written.filter((t) => t.startsWith('event: frame')).length).toBeGreaterThanOrEqual(2);
  });

  test('when the red is drunk its place goes dark by itself, and the white stays', async () => {
    const drunk = await call(`/api/bottles/${world.bottles.b2._id}/consume`, { token: tokens.alice, method: 'POST', body: { reason: 'drank' } });
    expect(drunk.status).toBe(200);
    await until(() => !JSON.stringify(frame().layers).includes('[0,125,1]'), 'place 1 to go dark');
    expect(frame().layers).toEqual([{ color: 'FFD060', effect: 'steady', level: 35, leds: [[0, 72, 1]] }]);
  });

  test('someone who is no member is told the cellar is not found', async () => {
    for (const [path, method, body] of [['', 'GET'], ['/scene', 'POST', { scene: 'off' }]]) {
      const res = await call(`/api/cellars/${cellarId}/lights${path}`, { token: tokens.bob, method, body });
      expect([res.status, res.body.code]).toEqual([404, 'cellar_not_found']);
    }
  });

  test('an assistant lights a move with light_places: the place it leaves steady, the place it goes to pulsing, in red', async () => {
    require('../mcp/tools/lights');
    const lightPlaces = require('../mcp/registry').allTools().find((t) => t.name === 'light_places');
    const user = { id: String(world.users.alice._id) };
    const answer = await lightPlaces.handler({
      cellar_id: cellarId,
      moves: [
        { from: { rack_id: rackId, position: 2 }, to: { rack_id: rackId, position: 3 } },
        { to: { rack_id: rackId, position: 99 } }, // the rack has 49 places
      ],
    }, { user, req: { user } });
    const { summary, data } = JSON.parse(answer.content[0].text);
    expect(summary).toBe('2 of 3 place(s) lit for 3 minutes');
    expect(data.moves).toEqual([
      { color: 'red', from: { rack_id: rackId, position: 2, lit: true }, to: { rack_id: rackId, position: 3, lit: true } },
      { color: 'white', to: { rack_id: rackId, position: 99, lit: false, reason: 'place_without_light' } },
    ]);
    // Over the rack view, which still shows the white at place 25.
    expect(frame().layers).toEqual([
      { color: 'FFD060', effect: 'steady', level: 35, leds: [[0, 72, 1]] },
      { color: 'FF0000', effect: 'steady', level: 100, leds: [[0, 128, 1]] }, // place 2
      { color: 'FF0000', effect: 'pulse', level: 100, leds: [[0, 131, 1]] }, // place 3
    ]);
  });

  test('off makes it dark, and nothing of the scenes was stored', async () => {
    const off = await call(`/api/cellars/${cellarId}/lights/scene`, { token: tokens.carol, method: 'POST', body: { scene: 'off' } });
    expect(off.body).toEqual({ off: ['base', 'highlight'] });
    expect(frame().layers).toEqual([]);
    const AuditLog = require('../models/AuditLog');
    await new Promise((r) => setTimeout(r, 200)); // audit rows are written without waiting
    expect(await AuditLog.countDocuments({ action: /^lights\.scene/ })).toBe(0);
    expect(await AuditLog.countDocuments({ action: 'lights.map.saved' })).toBe(1);
  });
});
