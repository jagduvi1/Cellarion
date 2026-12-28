/**
 * PUT /api/racks/:id with a rack's rows: rows added or taken out at the top or
 * the bottom while bottles lie in it — the REAL models on a REAL MongoDB.
 *
 * A row at the top gives every place below it a new number, and the number is
 * all that says where a bottle lies: the bottles, the switched-off slots, the
 * zones and the slot an opened bottle left must all follow, in one save, or a
 * member finds another wine where the app says theirs is.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_rack_rows`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'rack-rows-secret-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'rack-rows-meili-key-0123456789';
process.env.MEILI_URL = 'http://127.0.0.1:1';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here
// searches through it.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const mongoose = require('mongoose');
const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const { assertContractDb } = require('../openapi/contract.fixtures');

jest.setTimeout(90000);

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_rack_rows'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/racks.rows.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('rows added to and taken out of a rack in use (real MongoDB)', () => {
  let server; let base; let token;
  let Rack; let Bottle; let Cellar; let AuditLog; let user; let cellar;

  const call = async (method, path, body) => {
    const res = await fetch(`${base}/api/racks${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    const User = require('../models/User');
    Cellar = require('../models/Cellar');
    Rack = require('../models/Rack');
    Bottle = require('../models/Bottle');
    AuditLog = require('../models/AuditLog');
    await Rack.syncIndexes();
    user = await User.create({ username: 'rowkeeper', email: 'rowkeeper@contract.test', password: 'Contract-Test-Passw0rd!' });
    cellar = await Cellar.create({ name: 'Cellar', user: user._id });
    token = jwt.sign({ id: String(user._id), roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });

    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use('/api/racks', require('./racks'));
    server = http.createServer(app).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  }, 120000);

  afterAll(async () => {
    // The audit rows of the last test are written after it returns.
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (server) { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
    if (mongoose.connection.readyState === 1) {
      assertContractDb();
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  let wine;
  const WINES = 4;
  const makeBottles = async (over = {}) => Bottle.insertMany(Array.from({ length: WINES }, () => ({ cellar: cellar._id, user: user._id, wineDefinition: wine, vintage: '2020', ...over })));
  // An open shelf of 4 rows of 3: bottles in rows 2 and 3 (slots 4, 6, 7 and 9).
  const shelfInUse = async (name, over = {}) => {
    const bottles = await makeBottles();
    const rack = await Rack.create({
      cellar: cellar._id, user: user._id, name, type: 'shelf', rows: 4, cols: 3,
      slots: [4, 6, 7, 9].map((position, i) => ({ position, bottle: bottles[i]._id })),
      disabledPositions: [2, 5], zones: [{ name: 'Whites', positions: [3, 8] }], ...over,
    });
    return { id: String(rack._id), bottles };
  };
  const stored = (id) => Rack.findById(id).lean();
  const places = (rack) => rack.slots.map((s) => [s.position, String(s.bottle)]).sort((a, b) => a[0] - b[0]);

  beforeAll(() => { wine = new mongoose.Types.ObjectId(); });

  test('the empty top row goes: bottles, switched-off slots, zones and the slot an opened bottle left move up with their rows', async () => {
    const { id, bottles } = await shelfInUse('Top');
    const [opened] = await makeBottles({ openedFromSlot: { rack: id, position: 8 } });

    const res = await call('PUT', `/${id}`, { rows: 3, shelfOrigins: [2, 3, 4], expectRenumberedAt: null });
    expect(res.status).toBe(200);
    const rack = await stored(id);
    expect(rack.rows).toBe(3);
    expect(places(rack)).toEqual([1, 3, 4, 6].map((p, i) => [p, String(bottles[i]._id)]));
    expect(rack.disabledPositions).toEqual([2]);
    expect(rack.zones[0].positions).toEqual([5]);
    expect(rack.renumberedAt).toBeInstanceOf(Date);
    expect((await Bottle.findById(opened._id).lean()).openedFromSlot.position).toBe(5);

    // The same request again (the answer got lost) must not move them twice.
    const again = await call('PUT', `/${id}`, { rows: 3, shelfOrigins: [2, 3, 4], expectRenumberedAt: null });
    expect([again.status, again.body.code]).toEqual([409, 'rack_renumbered_since_read']);
    expect(places(await stored(id))).toEqual(places(rack));
  });

  test('a row added at the top moves them down, one added at the bottom moves nothing', async () => {
    const { id, bottles } = await shelfInUse('Add');
    expect((await call('PUT', `/${id}`, { rows: 5, shelfOrigins: [1, 2, 3, 4, null], expectRenumberedAt: null })).status).toBe(200);
    const below = await stored(id);
    expect(places(below).map(([p]) => p)).toEqual([4, 6, 7, 9]);
    expect(below.renumberedAt).toBeFalsy();
    expect((await call('PUT', `/${id}`, { rows: 6, shelfOrigins: [null, 1, 2, 3, 4, 5], expectRenumberedAt: null })).status).toBe(200);
    expect(places(await stored(id))).toEqual([7, 9, 10, 12].map((p, i) => [p, String(bottles[i]._id)]));
  });

  test('a row that holds bottles stays, and nothing is changed', async () => {
    const { id } = await shelfInUse('Held');
    const before = await stored(id);
    const res = await call('PUT', `/${id}`, { rows: 2, shelfOrigins: [3, 4], expectRenumberedAt: null });
    expect([res.status, res.body.code, res.body.count]).toEqual([400, 'rack_rows_hold_bottles', 2]);
    expect(await stored(id)).toEqual(before);
  });

  test('refused: without the numbering it was read with, together with another shape, and for a rack without plain rows', async () => {
    const { id } = await shelfInUse('Rules');
    expect((await call('PUT', `/${id}`, { rows: 3, shelfOrigins: [2, 3, 4] })).status).toBe(400);
    expect((await call('PUT', `/${id}`, { rows: 3, cols: 4, shelfOrigins: [2, 3, 4], expectRenumberedAt: null })).status).toBe(400);
    expect((await call('PUT', `/${id}`, { rows: 3, shelfOrigins: [2, 3], expectRenumberedAt: null })).status).toBe(400);
    const double = await shelfInUse('Double', { type: 'grid', typeConfig: { doubleHeightRows: [2] } });
    expect((await call('PUT', `/${double.id}`, { rows: 3, shelfOrigins: [2, 3, 4], expectRenumberedAt: null })).status).toBe(400);
  });

  test('the change is in the log of the cellar, with the rows it was before', async () => {
    const { id } = await shelfInUse('Log');
    await call('PUT', `/${id}`, { rows: 3, shelfOrigins: [2, 3, 4], expectRenumberedAt: null });
    let row = null;
    for (let i = 0; i < 40 && !row; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      row = await AuditLog.findOne({ action: 'rack.update', 'resource.id': id }).lean();
    }
    expect(row.detail.shape.from.rows).toBe(4);
    expect(row.detail.shape.to.rows).toBe(3);
    expect(row.detail.shelfOrigins).toEqual([2, 3, 4]);
  });
});
