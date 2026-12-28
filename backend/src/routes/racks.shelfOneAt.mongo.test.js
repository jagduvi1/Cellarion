/**
 * Which shelf of a rack is called shelf 1 (Rack.shelfOneAt), stored and
 * carried — the REAL models on a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * The setting is a label: changing it must leave everything a slot position
 * numbers exactly as it was. And a rack stored without it must stay without
 * it (a rename, an export and import), or its owner sees other shelf numbers
 * than yesterday without having asked for them. Only stored documents show
 * "absent".
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_rack_shelf_one`, dropped before and after. Skipped
 * without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'rack-shelf-one-secret-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'rack-shelf-one-meili-key-0123456789';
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
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_rack_shelf_one'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/racks.shelfOneAt.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('which shelf of a rack is shelf 1 (real MongoDB)', () => {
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
  const create = (over) => call('POST', '', { cellar: String(cellar._id), rows: 3, cols: 5, ...over });
  const CABINET = { type: 'cabinet', typeConfig: { shelfRows: [2, 1, 1] } };
  const stored = (id) => Rack.findById(id).lean();
  // A rack without the setting unless `over` has one: written past the create
  // route, which always gives a shelf or a cabinet one.
  const oldRack = async (name, over = {}) => (await Rack.create({ cellar: cellar._id, user: user._id, name, rows: 3, cols: 5, ...CABINET, ...over })).toObject();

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
    user = await User.create({ username: 'shelfcounter', email: 'shelfcounter@contract.test', password: 'Contract-Test-Passw0rd!' });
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

  test('a new shelf or cabinet is stored counting from the top, or as the request says; every other rack without the field', async () => {
    const made = async (over) => {
      const res = await create(over);
      expect(res.status).toBe(201);
      const doc = await stored(res.body.rack._id);
      expect(res.body.rack.shelfOneAt).toBe(doc.shelfOneAt);
      return doc;
    };
    expect((await made({ name: 'Shelf', type: 'shelf' })).shelfOneAt).toBe('top');
    expect((await made({ name: 'Fridge', ...CABINET })).shelfOneAt).toBe('top');
    expect((await made({ name: 'Bottom fridge', ...CABINET, shelfOneAt: 'bottom' })).shelfOneAt).toBe('bottom');
    expect(await made({ name: 'Grid', type: 'grid' })).not.toHaveProperty('shelfOneAt');
    expect(await made({ name: 'Modular', isModular: true, modules: [{ type: 'shelf', rows: 2, cols: 3 }] })).not.toHaveProperty('shelfOneAt');
  });

  test('anything else is refused on create and on update, and nothing is stored', async () => {
    const wrongWord = { error: 'shelfOneAt must be "top" or "bottom"' };
    const wrongRack = { error: 'shelfOneAt applies to shelf and cabinet racks only' };
    expect(await create({ name: 'No', ...CABINET, shelfOneAt: 'middle' })).toEqual({ status: 400, body: wrongWord });
    expect(await create({ name: 'No', type: 'grid', shelfOneAt: 'top' })).toEqual({ status: 400, body: wrongRack });
    expect(await create({ name: 'No', isModular: true, modules: [{ type: 'shelf', rows: 2, cols: 3 }], shelfOneAt: 'top' })).toEqual({ status: 400, body: wrongRack });
    expect(await Rack.countDocuments({ name: 'No' })).toBe(0);

    const cabinet = await oldRack('Refused cabinet');
    const grid = await oldRack('Refused grid', { type: 'grid', typeConfig: undefined });
    for (const bad of [null, '', 'TOP', 1, ['top']]) {
      expect(await call('PUT', `/${cabinet._id}`, { shelfOneAt: bad })).toEqual({ status: 400, body: wrongWord });
    }
    expect(await call('PUT', `/${grid._id}`, { shelfOneAt: 'top' })).toEqual({ status: 400, body: wrongRack });
    expect(await stored(cabinet._id)).not.toHaveProperty('shelfOneAt');
  });

  test('changing it changes nothing a slot position numbers, and is no change of the shape', async () => {
    const rack = await oldRack('Numbers stay');
    const [placed, opened] = await Promise.all(['2010', '2011'].map((vintage) => Bottle.create({ user: user._id, cellar: cellar._id, wineDefinition: null, vintage })));
    expect((await call('PUT', `/${rack._id}/slots/7`, { bottleId: String(placed._id) })).status).toBe(200);
    expect((await call('POST', `/${rack._id}/slots/12/disable`)).status).toBe(200);
    expect((await call('PUT', `/${rack._id}`, { zones: [{ name: 'Whites', color: '#88a848', positions: [1, 16] }] })).status).toBe(200);
    await Bottle.updateOne({ _id: opened._id }, { $set: { openedFromSlot: { rack: rack._id, position: 18 } } });
    const before = await stored(rack._id);

    const res = await call('PUT', `/${rack._id}`, { shelfOneAt: 'top' });
    expect(res.status).toBe(200);
    expect(res.body.rack.shelfOneAt).toBe('top');
    const { shelfOneAt, updatedAt, __v, ...after } = await stored(rack._id);
    expect(shelfOneAt).toBe('top');
    const { updatedAt: _u, __v: _v, ...was } = before;
    expect(after).toEqual(was);
    expect(after).not.toHaveProperty('renumberedAt');
    expect((await Bottle.findById(opened._id).lean()).openedFromSlot.position).toBe(18);

    // The audit row says what changed, and that the shape did not.
    let row = null;
    for (let i = 0; i < 40 && !row; i++) {
      row = await AuditLog.findOne({ action: 'rack.update', 'resource.id': rack._id, 'detail.shelfOneAt': { $exists: true } }).lean();
      if (!row) await new Promise((r) => setTimeout(r, 50));
    }
    expect(row.detail.shelfOneAt).toEqual({ from: null, to: 'top' });
    expect(row.detail).not.toHaveProperty('shape');
  });

  test('a rename, a new group and a change of the shelves leave a rack without the setting without it, and keep a stored one', async () => {
    const old = await oldRack('Old cabinet');
    expect((await call('PUT', `/${old._id}`, { name: 'Renamed cabinet', group: 'Basement' })).status).toBe(200);
    expect((await call('PUT', `/${old._id}`, { typeConfig: { shelfRows: [2, 1, 3] } })).status).toBe(200);
    const after = await stored(old._id);
    expect(after).toMatchObject({ name: 'Renamed cabinet', typeConfig: { shelfRows: [2, 1, 3] } });
    expect(after).not.toHaveProperty('shelfOneAt');

    // The shape is replaced whole; the setting is not part of it.
    const set = await oldRack('Set cabinet', { shelfOneAt: 'top' });
    expect((await call('PUT', `/${set._id}`, { typeConfig: { shelfRows: [1, 2, 1] }, expectRenumberedAt: null })).status).toBe(200);
    expect(await stored(set._id)).toMatchObject({ shelfOneAt: 'top', typeConfig: { shelfRows: [1, 2, 1] } });
  });

  test('saved together with moved shelves both are stored; a refused save stores neither', async () => {
    // Two rows, one, one, five across: shelf 1 holds 1-10, shelf 2 11-15, shelf 3 16-20.
    const rack = await oldRack('Moved and set');
    const bottle = await Bottle.create({ user: user._id, cellar: cellar._id, wineDefinition: null, vintage: '2012' });
    expect((await call('PUT', `/${rack._id}/slots/18`, { bottleId: String(bottle._id) })).status).toBe(200);

    // The bottom shelf goes to the top, and its bottle with it.
    const move = { typeConfig: { shelfRows: [1, 2, 1] }, shelfOrigins: [3, 1, 2], expectRenumberedAt: null, shelfOneAt: 'top' };
    const saved = await call('PUT', `/${rack._id}`, move);
    expect(saved.status).toBe(200);
    expect(saved.body.rack.shelfOneAt).toBe('top');
    const after = await stored(rack._id);
    expect(after).toMatchObject({ shelfOneAt: 'top', typeConfig: { shelfRows: [1, 2, 1] } });
    expect(after.slots.map((s) => [s.position, String(s.bottle)])).toEqual([[3, String(bottle._id)]]);
    expect(after.renumberedAt).toBeInstanceOf(Date);

    // From a copy read before the move, and one that leaves the bottle's
    // shelf out: refused whole, the setting included.
    const stale = await call('PUT', `/${rack._id}`, { ...move, shelfOneAt: 'bottom' });
    expect(stale).toMatchObject({ status: 409, body: { code: 'rack_renumbered_since_read' } });
    const homeless = await call('PUT', `/${rack._id}`, {
      rows: 2, typeConfig: { shelfRows: [2, 1] }, shelfOrigins: [2, 3], expectRenumberedAt: after.renumberedAt.toISOString(), shelfOneAt: 'bottom',
    });
    expect(homeless).toMatchObject({ status: 400, body: { code: 'cabinet_edit_bottles_without_place', count: 1, shelves: '1' } });
    expect(await stored(rack._id)).toEqual(after);
  });

  // The page replaces its copy of the rack with these answers: one without the
  // setting would turn the numbers round on the screen.
  test('the answers of the slot routes and of the rack list carry it', async () => {
    const rack = await oldRack('Answers', { shelfOneAt: 'top' });
    const bottle = await Bottle.create({ user: user._id, cellar: cellar._id, wineDefinition: null, vintage: '2013' });
    const answers = [
      await call('PUT', `/${rack._id}/slots/4`, { bottleId: String(bottle._id) }),
      await call('POST', `/${rack._id}/slots/4/move`, { toPosition: 9 }),
      await call('DELETE', `/${rack._id}/slots/9`),
      await call('POST', `/${rack._id}/slots/12/disable`),
      await call('DELETE', `/${rack._id}/slots/12/disable`),
      await call('PUT', `/${rack._id}`, { zones: [{ name: 'Reds', color: '#a84848', positions: [1, 2] }] }),
    ];
    expect(answers.map((a) => [a.status, a.body.rack?.shelfOneAt])).toEqual(answers.map(() => [200, 'top']));

    const listed = await call('GET', `?cellar=${cellar._id}`);
    expect(listed.body.racks.find((r) => r._id === String(rack._id)).shelfOneAt).toBe('top');
  });

  test('a rack that becomes another type, or modular, loses the setting', async () => {
    const toGrid = await oldRack('To grid', { type: 'shelf', typeConfig: undefined, shelfOneAt: 'top' });
    expect((await call('PUT', `/${toGrid._id}`, { type: 'grid' })).status).toBe(200);
    expect(await stored(toGrid._id)).not.toHaveProperty('shelfOneAt');

    const toModular = await oldRack('To modular', { type: 'shelf', typeConfig: undefined, shelfOneAt: 'top' });
    expect((await call('PUT', `/${toModular._id}`, { isModular: true, modules: [{ type: 'grid', rows: 2, cols: 3 }] })).status).toBe(200);
    expect(await stored(toModular._id)).not.toHaveProperty('shelfOneAt');
  });

  test('the cellar export carries it and the import restores it; a rack without it comes back without it', async () => {
    const { buildCellarDataExport } = require('../services/cellarExport');
    const { parseCellarExport, importCellar } = require('../services/cellarImport');
    const source = await Cellar.create({ name: 'Source', user: user._id });
    const add = (name, over) => oldRack(name, { cellar: source._id, ...over });
    await add('Top', { shelfOneAt: 'top' });
    await add('Bottom', { type: 'shelf', typeConfig: undefined, shelfOneAt: 'bottom' });
    await add('Unset');
    await add('Grid', { type: 'grid', typeConfig: undefined });

    const { payload } = await buildCellarDataExport(user._id, source._id);
    const file = JSON.parse(JSON.stringify(payload));
    const exported = Object.fromEntries(file.cellars[0].racks.map((r) => [r.name, r]));
    expect(exported.Top.shelfOneAt).toBe('top');
    expect(exported.Bottom.shelfOneAt).toBe('bottom');
    expect(exported.Unset).not.toHaveProperty('shelfOneAt');

    // A hand-edited file cannot store what a request could not.
    exported.Grid.shelfOneAt = 'top';
    file.cellars[0].racks.push({ ...exported.Top, name: 'Nonsense', shelfOneAt: 'sideways' });

    const [parsed] = parseCellarExport(file).cellars;
    await importCellar(user._id, parsed, { targetName: 'Restored', mode: 'create', defaultCurrency: 'EUR' });
    const restored = await Cellar.findOne({ user: user._id, name: 'Restored' }).lean();
    const racks = Object.fromEntries((await Rack.find({ cellar: restored._id }).lean()).map((r) => [r.name, r]));
    expect(racks.Top).toMatchObject({ type: 'cabinet', shelfOneAt: 'top' });
    expect(racks.Bottom).toMatchObject({ type: 'shelf', shelfOneAt: 'bottom' });
    for (const name of ['Unset', 'Grid', 'Nonsense']) expect(racks[name]).not.toHaveProperty('shelfOneAt');
  });

  test('a rack an import creates is stored counting as its file does', async () => {
    const { createImportRacks } = require('../services/importRacks');
    const made = async (name, positionAnchor) => {
      await createImportRacks({
        req: { user: { id: String(user._id) }, headers: {} }, cellar, cellarId: cellar._id,
        items: [{ rackName: name, rackPosition: 1 }],
        rackConfigs: { [name]: { type: 'cabinet', rows: 2, cols: 4, typeConfig: { shelfRows: [1, 1] } } },
        positionAnchor,
      });
      return Rack.findOne({ cellar: cellar._id, name }).lean();
    };
    expect(await made('From the bottom', 'bottom-left')).toMatchObject({ type: 'cabinet', shelfOneAt: 'bottom' });
    expect(await made('From the top', 'top-left')).toMatchObject({ type: 'cabinet', shelfOneAt: 'top' });
  });
});
