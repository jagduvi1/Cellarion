/**
 * A cabinet rack through the REST routes, its shelves edited while it is in
 * use — the REAL models on a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * utils/rackGeometry.cabinetEdit.test.js pins the plan of an edit; this pins
 * that the plan reaches everything the database numbers by a slot position.
 * A cabinet is numbered shelf after shelf, row after row, so changing one
 * shelf renumbers every slot after it, and four things carry such a number:
 * the placed bottles, the switched-off slots, the zones, and the slot an
 * opened bottle left (on the Bottle, not on the rack). Only the stored
 * documents can show that all four moved together and that a refused edit
 * changed nothing.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_rack_cabinet`, dropped before and after. Skipped
 * without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'rack-cabinet-secret-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'rack-cabinet-meili-key-0123456789';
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
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_rack_cabinet'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/racks.cabinet.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('the shelves of a cabinet rack edited through the REST routes (real MongoDB)', () => {
  let server; let base; let token;
  let Rack; let Bottle; let user; let cellar;

  const call = async (method, path, body) => {
    const res = await fetch(`${base}/api/racks${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const bottle = (vintage) => Bottle.create({ user: user._id, cellar: cellar._id, wineDefinition: null, vintage });
  const stored = (id) => Rack.findById(id).lean();
  const placed = async (id) => Object.fromEntries((await stored(id)).slots.map((s) => [String(s.bottle), s.position]));
  const put = async (rack, position, b) => {
    expect((await call('PUT', `/${rack._id}/slots/${position}`, { bottleId: String(b._id) })).status).toBe(200);
  };

  // Three shelves, five bottles across, two deep: shelf 1 holds rows 1–5 and
  // 6–10, shelf 2 rows 11–15 and 16–20, shelf 3 rows 21–25, 26–30 and 31–35.
  const SHELVES = { shelfRows: [2, 2, 3] };
  const newCabinet = async (name) => {
    const res = await call('POST', '', { cellar: String(cellar._id), name, type: 'cabinet', rows: 3, cols: 5, typeConfig: SHELVES });
    expect(res.status).toBe(201);
    return res.body.rack;
  };

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    const User = require('../models/User');
    const Cellar = require('../models/Cellar');
    Rack = require('../models/Rack');
    Bottle = require('../models/Bottle');
    await Rack.syncIndexes();
    user = await User.create({ username: 'cabinetmaker', email: 'cabinetmaker@contract.test', password: 'Contract-Test-Passw0rd!' });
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

  test('changing the shelves of a cabinet in use keeps bottles, switched-off slots, zones and the slot an opened bottle left on their shelf, row and place', async () => {
    const rack = await newCabinet('Edited cabinet');
    const [top, middle, bottom, opened, openedHigh] = await Promise.all(['2010', '2011', '2012', '2013', '2014'].map(bottle));
    await put(rack, 3, top);       // shelf 1, row 1, place 3
    await put(rack, 14, middle);   // shelf 2, row 1, place 4
    await put(rack, 27, bottom);   // shelf 3, row 2, place 2
    expect((await call('POST', `/${rack._id}/slots/33/disable`)).status).toBe(200);   // shelf 3, row 3, place 3
    expect((await call('PUT', `/${rack._id}`, { zones: [{ name: 'Whites', color: '#88a848', positions: [21, 22] }] })).status).toBe(200);
    await Bottle.updateOne({ _id: opened._id }, { $set: { openedFromSlot: { rack: rack._id, position: 18 } } });   // shelf 2, row 2, place 3

    // Shelf 1 gets two more rows and the rows of shelf 2 start to alternate
    // (5 in front of 4). New numbering: shelf 1 rows at 1, 6, 11, 16; shelf 2
    // at 21–25 and 26–29; shelf 3 at 30–34, 35–39 and 40–44.
    const grown = await call('PUT', `/${rack._id}`, { typeConfig: { shelfRows: [4, 2, 3], shelfAlternate: [false, true, false] }, expectRenumberedAt: null });
    expect(grown.status).toBe(200);
    let after = await stored(rack._id);
    expect(await placed(rack._id)).toEqual({ [String(top._id)]: 3, [String(middle._id)]: 24, [String(bottom._id)]: 36 });
    expect(after.disabledPositions).toEqual([42]);
    expect(after.zones.map((z) => z.positions)).toEqual([[30, 31]]);
    expect((await Bottle.findById(opened._id).lean()).openedFromSlot.position).toBe(28);
    // What the answer carries is what was stored.
    expect(grown.body.rack.slots.map((s) => s.position).sort((a, b) => a - b)).toEqual([3, 24, 36]);

    // The two new rows of shelf 1 get a switched-off slot and the slot of an
    // opened bottle; then the rows go again. Both marks go with them, and
    // everything else moves back up.
    expect((await call('POST', `/${rack._id}/slots/12/disable`)).status).toBe(200);
    await Bottle.updateOne({ _id: openedHigh._id }, { $set: { openedFromSlot: { rack: rack._id, position: 17 } } });
    const shrunk = await call('PUT', `/${rack._id}`, { typeConfig: { shelfRows: [2, 2, 3], shelfAlternate: [false, true, false] }, expectRenumberedAt: after.renumberedAt.toISOString() });
    expect(shrunk.status).toBe(200);
    after = await stored(rack._id);
    expect(await placed(rack._id)).toEqual({ [String(top._id)]: 3, [String(middle._id)]: 14, [String(bottom._id)]: 26 });
    expect(after.disabledPositions).toEqual([32]);
    expect(after.zones.map((z) => z.positions)).toEqual([[20, 21]]);
    expect((await Bottle.findById(opened._id).lean()).openedFromSlot.position).toBe(18);
    expect((await Bottle.findById(openedHigh._id).lean()).openedFromSlot).toBeNull();
  });

  test('an edit that would leave a bottle without a place is refused with the shelf named, and changes nothing', async () => {
    const rack = await newCabinet('Loaded cabinet');
    const [atTheEnd, inTheMiddle] = await Promise.all(['2015', '2016'].map(bottle));
    await put(rack, 30, atTheEnd);      // shelf 3, row 2, place 5
    await put(rack, 33, inTheMiddle);   // shelf 3, row 3, place 3

    // The bottom shelf becomes one deep with alternating rows: 5 / 4 / 5, so
    // its second row has no fifth place.
    const oneDeepBottom = { typeConfig: { shelfRows: [2, 2, 3], shelfTwoDeep: [true, true, false], shelfAlternate: [false, false, true] } };
    const refused = await call('PUT', `/${rack._id}`, oneDeepBottom);
    expect(refused).toMatchObject({
      status: 400,
      body: {
        code: 'cabinet_edit_bottles_without_place',
        count: 1,
        shelves: '3',
        error: 'This change would leave 1 bottle(s) without a place, on shelf 3 (counted from the top, as the cabinet is now). Move them first, then change the shelves.',
      },
    });
    const untouched = await stored(rack._id);
    expect(untouched.typeConfig.shelfTwoDeep).toBeUndefined();
    expect(untouched.typeConfig.shelfAlternate).toBeUndefined();
    expect(untouched.renumberedAt).toBeUndefined();
    expect(await placed(rack._id)).toEqual({ [String(atTheEnd._id)]: 30, [String(inTheMiddle._id)]: 33 });

    // Once that bottle lies one place to the left, the same edit goes through:
    // the third row now starts one number earlier.
    expect((await call('DELETE', `/${rack._id}/slots/30`)).status).toBe(200);
    await put(rack, 29, atTheEnd);
    expect((await call('PUT', `/${rack._id}`, { ...oneDeepBottom, expectRenumberedAt: null })).status).toBe(200);
    expect(await placed(rack._id)).toEqual({ [String(atTheEnd._id)]: 29, [String(inTheMiddle._id)]: 32 });
    expect((await stored(rack._id)).typeConfig).toMatchObject({ shelfTwoDeep: [true, true, false], shelfAlternate: [false, false, true] });
  });

  test('shelves moved, added and removed with shelfOrigins: every bottle goes with its shelf', async () => {
    const rack = await newCabinet('Rebuilt cabinet');
    const [onTop, atTheBottom] = await Promise.all(['2017', '2018'].map(bottle));
    await put(rack, 3, onTop);          // shelf 1, row 1, place 3
    await put(rack, 27, atTheBottom);   // shelf 3, row 2, place 2

    // The bottom shelf goes to the top, a new one-row shelf comes under it,
    // the old top shelf goes to the bottom and the old middle shelf is taken
    // out. New numbering: 1–15, 16–20, 21–30.
    const read = async () => { const at = (await stored(rack._id)).renumberedAt; return at ? at.toISOString() : null; };
    const rebuilt = await call('PUT', `/${rack._id}`, { rows: 3, typeConfig: { shelfRows: [3, 1, 2] }, shelfOrigins: [3, null, 1], expectRenumberedAt: await read() });
    expect(rebuilt.status).toBe(200);
    expect(await placed(rack._id)).toEqual({ [String(atTheBottom._id)]: 7, [String(onTop._id)]: 23 });
    expect((await stored(rack._id)).typeConfig.shelfRows).toEqual([3, 1, 2]);
    // The audit row (written after the answer) says which shelf each one was.
    const AuditLog = require('../models/AuditLog');
    let audited = null;
    for (let i = 0; i < 40 && !audited; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      audited = await AuditLog.findOne({ action: 'rack.update', 'resource.id': rack._id }).lean();
    }
    expect(audited.detail.shelfOrigins).toEqual([3, null, 1]);

    // A shelf that holds a bottle cannot be taken out, named or not.
    const named = await call('PUT', `/${rack._id}`, { rows: 2, typeConfig: { shelfRows: [3, 1] }, shelfOrigins: [1, 2], expectRenumberedAt: await read() });
    expect(named).toMatchObject({ status: 400, body: { code: 'cabinet_edit_bottles_without_place', count: 1, shelves: '3' } });
    const unnamed = await call('PUT', `/${rack._id}`, { rows: 2, typeConfig: { shelfRows: [3, 1] } });
    expect(unnamed).toMatchObject({ status: 400, body: { code: 'cabinet_edit_bottles_without_place', count: 1, shelves: '3' } });
    // The empty middle shelf can.
    const dropped = await call('PUT', `/${rack._id}`, { rows: 2, typeConfig: { shelfRows: [3, 2] }, shelfOrigins: [1, 3], expectRenumberedAt: await read() });
    expect(dropped.status).toBe(200);
    expect(await placed(rack._id)).toEqual({ [String(atTheBottom._id)]: 7, [String(onTop._id)]: 18 });

    // The list is checked against the cabinet as it is, and goes with a change of the shelves only.
    const twice = await call('PUT', `/${rack._id}`, { rows: 2, typeConfig: { shelfRows: [3, 2] }, shelfOrigins: [1, 1], expectRenumberedAt: await read() });
    expect(twice).toMatchObject({ status: 400, body: { error: 'shelfOrigins names shelf 1 more than once' } });
    const unknown = await call('PUT', `/${rack._id}`, { rows: 2, typeConfig: { shelfRows: [3, 2] }, shelfOrigins: [1, 3], expectRenumberedAt: await read() });
    expect(unknown.body.error).toMatch(/the number of a shelf the cabinet has now, 1 to 2/);
    const alone = await call('PUT', `/${rack._id}`, { name: 'Renamed', shelfOrigins: [2, 1], expectRenumberedAt: await read() });
    expect(alone.body.error).toMatch(/shelfOrigins goes with a change of the shelves/);
    expect((await stored(rack._id)).name).toBe('Rebuilt cabinet');
  });

  // The answer to a shelf move is lost and the same request goes out again;
  // or a page opened before the move saves its own, older, copy of the shelves.
  test('a shelf move sent twice, or a shape from a copy read before the move, is refused and moves nothing', async () => {
    // One deep, 6 across: shelf 1 holds 1–6, shelf 2 (two rows) 7–18, shelf 3 19–24.
    const res = await call('POST', '', { cellar: String(cellar._id), name: 'Moved twice', type: 'cabinet', rows: 3, cols: 6, typeConfig: { shelfRows: [1, 2, 1], twoDeep: false } });
    const rack = res.body.rack;
    const three = await Promise.all(['2001', '2002', '2003'].map(bottle));
    for (const [i, b] of three.entries()) await put(rack, 7 + i, b);
    const where = async () => Object.values(await placed(rack._id)).sort((a, b) => a - b);

    // The two-row shelf moves to the bottom: its bottles go to 13–15.
    const move = { typeConfig: { shelfRows: [1, 1, 2], twoDeep: false }, shelfOrigins: [1, 3, 2], expectRenumberedAt: null };
    expect((await call('PUT', `/${rack._id}`, move)).status).toBe(200);
    expect(await where()).toEqual([13, 14, 15]);

    const again = await call('PUT', `/${rack._id}`, move);
    expect(again).toMatchObject({ status: 409, body: { code: 'rack_renumbered_since_read' } });
    expect(await where()).toEqual([13, 14, 15]);

    // The older copy, saved from a page that read the rack before the move.
    const stale = await call('PUT', `/${rack._id}`, { name: 'Renamed elsewhere', typeConfig: { shelfRows: [1, 2, 1], twoDeep: false }, expectRenumberedAt: null });
    expect(stale.status).toBe(409);
    const now = await stored(rack._id);
    expect(now.name).toBe('Moved twice');
    expect(now.typeConfig.shelfRows).toEqual([1, 1, 2]);
    expect(await where()).toEqual([13, 14, 15]);

    // The same older copy from a page that sends the shelves with every save
    // and never says what it read: a rename there must not put the old shelves
    // back and renumber the bottles to them.
    const unstated = await call('PUT', `/${rack._id}`, { name: 'Renamed elsewhere', typeConfig: { shelfRows: [1, 2, 1], twoDeep: false } });
    expect(unstated.status).toBe(400);
    expect(unstated.body.error).toMatch(/needs expectRenumberedAt/);
    expect((await stored(rack._id)).name).toBe('Moved twice');
    expect((await stored(rack._id)).typeConfig.shelfRows).toEqual([1, 1, 2]);
    expect(await where()).toEqual([13, 14, 15]);
    // With the shelves as they are stored, that page's rename goes through.
    expect((await call('PUT', `/${rack._id}`, { name: 'Renamed by an older page', typeConfig: { shelfRows: [1, 1, 2], twoDeep: false } })).status).toBe(200);
    expect(await where()).toEqual([13, 14, 15]);

    // A rename that sends no shape needs no such statement and moves nothing.
    expect((await call('PUT', `/${rack._id}`, { name: 'Renamed' })).status).toBe(200);
    expect(await where()).toEqual([13, 14, 15]);
  });

  test('an edit that gives slots new numbers is stamped on the rack; a rename, a change of the drawing and rows added at the end are not', async () => {
    const AuditLog = require('../models/AuditLog');
    const rack = await newCabinet('Stamped');
    const stamp = async () => (await stored(rack._id)).renumberedAt;

    // What the edit form sends for a rename: the name with the unchanged shape.
    expect((await call('PUT', `/${rack._id}`, { name: 'Stamped cabinet', rows: 3, cols: 5, typeConfig: SHELVES })).status).toBe(200);
    expect(await stamp()).toBeUndefined();
    expect((await call('PUT', `/${rack._id}`, { typeConfig: { ...SHELVES, stagger: false } })).status).toBe(200);
    expect(await stamp()).toBeUndefined();
    expect((await call('PUT', `/${rack._id}`, { typeConfig: { shelfRows: [2, 2, 4], stagger: false } })).status).toBe(200);
    expect(await stamp()).toBeUndefined();

    const before = Date.now();
    expect((await call('PUT', `/${rack._id}`, { typeConfig: { shelfRows: [3, 2, 4], stagger: false }, expectRenumberedAt: null })).status).toBe(200);
    const at = await stamp();
    expect(at).toBeInstanceOf(Date);
    expect(at.getTime()).toBeGreaterThanOrEqual(before - 1000);

    // The audit rows are written after the answers.
    let rows = [];
    for (let i = 0; i < 40 && rows.length < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      rows = await AuditLog.find({ action: 'rack.update', 'resource.id': rack._id }).sort({ timestamp: 1 }).lean();
    }
    expect(rows).toHaveLength(4);
    expect(rows[0].detail).not.toHaveProperty('shape');
    expect(rows[3].detail.shape.from.typeConfig.shelfRows).toEqual([2, 2, 4]);
    expect(rows[3].detail.shape.to.typeConfig.shelfRows).toEqual([3, 2, 4]);
  });

  test('zones cannot ride along with an edit that renumbers; with one that does not, they are welcome', async () => {
    const rack = await newCabinet('Zoned');
    expect((await call('PUT', `/${rack._id}`, { zones: [{ name: 'Whites', positions: [11, 12] }] })).status).toBe(200);

    // Shelf 1 grows a row: 11 and 12 become 16 and 17. Zones sent with it
    // could be in either numbering.
    const grown = { typeConfig: { shelfRows: [3, 2, 3] }, expectRenumberedAt: null };
    const both = await call('PUT', `/${rack._id}`, { ...grown, zones: [{ name: 'Whites', positions: [11, 12] }] });
    expect(both).toMatchObject({ status: 400, body: { error: expect.stringMatching(/new numbers. Send the zones in a request of their own/) } });
    expect((await stored(rack._id)).zones.map((z) => z.positions)).toEqual([[11, 12]]);
    // Alone, the edit carries the zone along.
    expect((await call('PUT', `/${rack._id}`, grown)).status).toBe(200);
    expect((await stored(rack._id)).zones.map((z) => z.positions)).toEqual([[16, 17]]);
    // Rows added to the last shelf give no slot a new number.
    const atTheEnd = await call('PUT', `/${rack._id}`, { typeConfig: { shelfRows: [3, 2, 4] }, zones: [{ name: 'Reds', positions: [41, 42] }] });
    expect(atTheEnd.status).toBe(200);
    expect((await stored(rack._id)).zones.map((z) => z.positions)).toEqual([[41, 42]]);
  });
});
