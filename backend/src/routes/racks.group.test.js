/**
 * Rack group on the REST routes:
 * POST passes the group to the shared grid creator, PUT stores it normalised
 * and clears it on '', and the update audit row names the cellar.
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../models/Rack', () => {
  const model = { findOne: jest.fn() };
  model.RACK_TYPES = ['grid', 'x-rack', 'hex', 'triangle', 'stack', 'cube', 'shelf', 'cabinet'];
  return model;
});
jest.mock('../models/Cellar', () => ({ findById: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn(), bulkWrite: jest.fn() }));
jest.mock('../models/CellarLayout', () => ({ findOne: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/rackOps', () => ({
  createGridRack: jest.fn(),
  normalizeRackGroup: jest.requireActual('../services/rackOps').normalizeRackGroup,
}));
// The real cabinet geometry: its gate and the plan of an edit are part of the
// pinned PUT contract.
jest.mock('../utils/rackGeometry', () => ({
  ...jest.requireActual('../utils/rackGeometry'),
  getMaxPosition: jest.fn(() => 32),
  validateDoubleHeightRows: jest.fn(() => null),
}));
jest.mock('../services/drunkRatings', () => ({ drunkRatingsForDisplay: jest.fn(async () => new Map()) }));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const Rack = require('../models/Rack');
const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const { createGridRack } = require('../services/rackOps');
const { logAudit } = require('../services/audit');
const racksRouter = require('./racks');

const OWNER_ID = '64b000000000000000000001';
const RACK_ID = '64b0000000000000000000aa';
const CELLAR_ID = '64b0000000000000000000bb';
const tokenFor = (id) => jwt.sign({ id, roles: ['user'] }, 'test-secret', { algorithm: 'HS256', expiresIn: '1h' });

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/racks', racksRouter);
  return app;
}
function request(app, method, url, body) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const port = server.address().port;
      const payload = body ? JSON.stringify(body) : null;
      const req = http.request({
        port, path: url, method,
        headers: { authorization: `Bearer ${tokenFor(OWNER_ID)}`, 'content-type': 'application/json', ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}) },
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { server.close(); const text = Buffer.concat(chunks).toString(); resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null }); });
      });
      req.on('error', () => { server.close(); resolve({ status: 0 }); });
      if (payload) req.write(payload);
      req.end();
    });
  });
}

// A rack document the PUT route can mutate and save.
const rackDoc = (over = {}) => {
  const doc = {
    _id: RACK_ID, cellar: CELLAR_ID, name: 'Left', group: null, type: 'grid', rows: 4, cols: 8,
    slots: [], disabledPositions: [], zones: [], ...over,
  };
  doc.save = jest.fn().mockResolvedValue(doc);
  doc.populate = jest.fn().mockResolvedValue(doc);
  doc.toObject = () => ({ ...doc });
  return doc;
};

// The opened bottles that remember a slot of the rack (none unless a test says so).
const openedBottles = (list) => Bottle.find.mockReturnValue({ select: () => ({ lean: async () => list }) });

beforeEach(() => {
  jest.clearAllMocks();
  Cellar.findById.mockResolvedValue({ _id: CELLAR_ID, user: OWNER_ID, members: [], deletedAt: null });
  openedBottles([]);
  Bottle.bulkWrite.mockResolvedValue({});
});

describe('PUT /api/racks/:id group', () => {
  test('stores the trimmed group and audits it with the cellar', async () => {
    const doc = rackDoc();
    Rack.findOne.mockResolvedValue(doc);
    const { status, body } = await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, { group: '  Basement ' });
    expect(status).toBe(200);
    expect(doc.group).toBe('Basement');
    expect(doc.save).toHaveBeenCalled();
    expect(body.rack.group).toBe('Basement');
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'rack.update',
      expect.objectContaining({ type: 'rack', id: RACK_ID, cellarId: CELLAR_ID }), { name: 'Left', group: 'Basement' });
  });

  test("an empty group clears it; a request without the field leaves it alone", async () => {
    const doc = rackDoc({ group: 'Basement' });
    Rack.findOne.mockResolvedValue(doc);
    await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, { group: '' });
    expect(doc.group).toBeNull();

    const untouched = rackDoc({ group: 'Basement' });
    Rack.findOne.mockResolvedValue(untouched);
    await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, { name: 'Left wall' });
    expect(untouched.group).toBe('Basement');
    expect(untouched.name).toBe('Left wall');
  });
});

describe('POST /api/racks group', () => {
  test('a grid rack passes the group through to the shared creator', async () => {
    createGridRack.mockResolvedValue({ rack: { _id: RACK_ID, name: 'Left', group: 'Basement' } });
    const { status, body } = await request(buildApp(), 'POST', '/api/racks', { cellar: CELLAR_ID, name: 'Left', rows: 4, cols: 8, group: 'Basement' });
    expect(status).toBe(201);
    expect(createGridRack).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ name: 'Left', group: 'Basement' }), expect.anything());
    expect(body.rack.group).toBe('Basement');
  });
});

describe('PUT /api/racks/:id group validation', () => {
  test('a non-string group is a 400, not a silent un-group', async () => {
    const doc = rackDoc({ group: 'Basement' });
    Rack.findOne.mockResolvedValue(doc);
    const { status } = await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, { group: 5 });
    expect(status).toBe(400);
    expect(doc.group).toBe('Basement');
    expect(doc.save).not.toHaveBeenCalled();
  });
});

// ── A cabinet's drawing-only options ─────────────────────────────────────────
// twoDeep and stagger change how the cabinet is DRAWN; capacity and slot
// numbering are untouched, so flipping them on a loaded rack must not move a
// bottle. A change of the shelves themselves is planned by the route (the
// describe after this one).
describe('PUT /api/racks/:id cabinet options', () => {
  const cabinet = (over = {}) => rackDoc({
    type: 'cabinet', rows: 3, cols: 4,
    typeConfig: { shelfRows: [2, 2, 2], twoDeep: true, stagger: true },
    slots: [{ position: 7, bottle: '64b0000000000000000000cc' }],
    ...over,
  });

  test('turning nesting off keeps the shape, the slots and the capacity', async () => {
    const doc = cabinet();
    Rack.findOne.mockResolvedValue(doc);
    const { status } = await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, {
      name: 'Fridge', group: '', typeConfig: { shelfRows: [2, 2, 2], twoDeep: true, stagger: false },
    });
    expect(status).toBe(200);
    expect(doc.typeConfig).toEqual({ shelfRows: [2, 2, 2], twoDeep: true, stagger: false });
    expect(doc.rows).toBe(3);
    expect(doc.cols).toBe(4);
    expect(doc.slots).toEqual([{ position: 7, bottle: '64b0000000000000000000cc' }]);
    expect(doc.save).toHaveBeenCalled();
  });

  test('a typeConfig that drops the shelf list is refused, so the shape cannot be lost', async () => {
    const doc = cabinet();
    Rack.findOne.mockResolvedValue(doc);
    const { status, body } = await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, {
      typeConfig: { twoDeep: false, stagger: false },
    });
    expect(status).toBe(400);
    expect(body.error).toMatch(/shelfRows is required/);
    expect(doc.save).not.toHaveBeenCalled();
  });

  test('a shelf list that no longer matches the shelf count is refused', async () => {
    const doc = cabinet();
    Rack.findOne.mockResolvedValue(doc);
    const { status, body } = await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, {
      typeConfig: { shelfRows: [2, 2], twoDeep: true, stagger: true },
    });
    expect(status).toBe(400);
    expect(body.error).toMatch(/one entry per shelf/);
  });

  test('the alternate flag rides along untouched, and a non-boolean one is refused', async () => {
    const doc = cabinet({ typeConfig: { shelfRows: [2, 2, 2], twoDeep: true, stagger: true, alternate: true }, slots: [] });
    Rack.findOne.mockResolvedValue(doc);
    const ok = await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, {
      typeConfig: { shelfRows: [2, 2, 2], twoDeep: false, stagger: true, alternate: true },
    });
    expect(ok.status).toBe(200);
    expect(doc.typeConfig).toEqual({ shelfRows: [2, 2, 2], twoDeep: false, stagger: true, alternate: true });

    const bad = await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, {
      typeConfig: { shelfRows: [2, 2, 2], twoDeep: true, stagger: true, alternate: 'yes' },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/alternate must be a boolean/);
  });

  test('per-shelf lists ride along, and a shelf wider than the cabinet is refused', async () => {
    const shape = { shelfRows: [2, 2, 2], twoDeep: true, stagger: true, alternate: false, shelfCols: [3, 4, 4], shelfAlternate: [false, true, true] };
    const doc = cabinet({ typeConfig: shape });
    Rack.findOne.mockResolvedValue(doc);
    const ok = await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, { typeConfig: { ...shape, stagger: false } });
    expect(ok.status).toBe(200);
    expect(doc.typeConfig).toEqual({ ...shape, stagger: false });

    const bad = await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, { typeConfig: { ...shape, shelfCols: [3, 5, 4] } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/cabinet width \(4\)/);
  });

  test('a narrower cols alone is checked against the stored per-shelf widths', async () => {
    const doc = cabinet({ typeConfig: { shelfRows: [2, 2, 2], shelfCols: [4, 3, 4], twoDeep: true, stagger: true } });
    Rack.findOne.mockResolvedValue(doc);
    const { status, body } = await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, { cols: 3 });
    expect(status).toBe(400);
    expect(body.error).toMatch(/shelfCols/);
    expect(doc.save).not.toHaveBeenCalled();
    // Narrowing to a width every shelf fits is still fine.
    const ok = cabinet({ typeConfig: { shelfRows: [2, 2, 2], shelfCols: [3, 3, 3], twoDeep: true, stagger: true } });
    Rack.findOne.mockResolvedValue(ok);
    expect((await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, { cols: 3 })).status).toBe(200);
  });

  test('a shape edit is audited with both sides; a rename carries no shape', async () => {
    const { logAudit } = require('../services/audit');
    Rack.findOne.mockResolvedValue(cabinet({ slots: [] }));
    await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, { typeConfig: { shelfRows: [2, 2, 2], twoDeep: false, stagger: true } });
    const meta = logAudit.mock.calls.find((c) => c[1] === 'rack.update')[3];
    expect(meta.shape.from.typeConfig.twoDeep).toBe(true);
    expect(meta.shape.to.typeConfig.twoDeep).toBe(false);
    logAudit.mockClear();
    Rack.findOne.mockResolvedValue(cabinet({ slots: [] }));
    await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, { name: 'Renamed' });
    expect(logAudit.mock.calls.find((c) => c[1] === 'rack.update')[3].shape).toBeUndefined();
  });

  test('renaming a cabinet without touching its shape still works', async () => {
    const doc = cabinet();
    Rack.findOne.mockResolvedValue(doc);
    const { status } = await request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, { name: 'Kitchen fridge' });
    expect(status).toBe(200);
    expect(doc.name).toBe('Kitchen fridge');
    expect(doc.typeConfig).toEqual({ shelfRows: [2, 2, 2], twoDeep: true, stagger: true });
  });
});

// A cabinet is numbered shelf after shelf, row after row. With three shelves
// of two rows, four across: shelf 1 holds 1–8, shelf 2 9–16, shelf 3 17–24.
describe('PUT /api/racks/:id changing the shelves of a cabinet in use', () => {
  const B1 = '64b0000000000000000000c1';
  const B2 = '64b0000000000000000000c2';
  const B3 = '64b0000000000000000000c3';
  const SHAPE = { shelfRows: [2, 2, 2], twoDeep: true, stagger: true };
  const cabinet = (over = {}) => rackDoc({ type: 'cabinet', rows: 3, cols: 4, typeConfig: { ...SHAPE }, ...over });
  const put = (body) => request(buildApp(), 'PUT', `/api/racks/${RACK_ID}`, body);
  const positions = (doc) => doc.slots.map((slot) => slot.position);
  // What a change that gives slots new numbers must state: the numbering the
  // client read. These racks were never renumbered.
  const READ = { expectRenumberedAt: null };

  test('a shelf that gains a row carries along everything numbered after it: bottles, switched-off slots and zones', async () => {
    const doc = cabinet({
      slots: [{ position: 7, bottle: B1 }, { position: 9, bottle: B2 }, { position: 24, bottle: B3 }],
      disabledPositions: [10, 3],
      zones: [{ name: 'Ready', positions: [9, 23] }],
    });
    Rack.findOne.mockResolvedValue(doc);
    const { status } = await put({ typeConfig: { ...SHAPE, shelfRows: [3, 2, 2] }, ...READ });
    expect(status).toBe(200);
    expect(doc.slots).toEqual([{ position: 7, bottle: B1 }, { position: 13, bottle: B2 }, { position: 28, bottle: B3 }]);
    expect(doc.disabledPositions).toEqual([3, 14]);
    expect(doc.zones).toEqual([{ name: 'Ready', positions: [13, 27] }]);
    expect(doc.typeConfig.shelfRows).toEqual([3, 2, 2]);
    expect(doc.renumberedAt).toBeInstanceOf(Date);
    expect(doc.save).toHaveBeenCalled();
  });

  test('an edit that would leave a bottle without a place is refused with the shelf named, and nothing changes', async () => {
    for (const typeConfig of [
      { ...SHAPE, shelfRows: [1, 2, 2] }, // the bottle's row goes
      { ...SHAPE, shelfCols: [2, 4, 4] }, // its place in the row goes
    ]) {
      const doc = cabinet({ slots: [{ position: 7, bottle: B1 }, { position: 9, bottle: B2 }] });
      Rack.findOne.mockResolvedValue(doc);
      const { status, body } = await put({ typeConfig });
      expect(status).toBe(400);
      expect(body).toMatchObject({ code: 'cabinet_edit_bottles_without_place', count: 1, shelves: '1' });
      expect(body.error).toMatch(/would leave 1 bottle\(s\) without a place, on shelf 1 /);
      expect(doc.save).not.toHaveBeenCalled();
      expect(positions(doc)).toEqual([7, 9]);
      expect(doc.typeConfig).toEqual(SHAPE);
      expect(doc.renumberedAt).toBeUndefined();
    }
  });

  test('a switched-off slot or a zone member whose place goes is dropped; the others follow their shelf', async () => {
    const doc = cabinet({ disabledPositions: [8], zones: [{ name: 'Ready', positions: [8, 9] }] });
    Rack.findOne.mockResolvedValue(doc);
    // Shelf 1 becomes three across: its rows are 1–3 and 4–6, shelf 2 starts at 7.
    expect((await put({ typeConfig: { ...SHAPE, shelfCols: [3, 4, 4] }, ...READ })).status).toBe(200);
    expect(doc.disabledPositions).toEqual([]);
    expect(doc.zones).toEqual([{ name: 'Ready', positions: [7] }]);
  });

  test('shelfOrigins: shelves change place, go and come with their bottles', async () => {
    // Shelves 1 and 2 change place.
    let doc = cabinet({ slots: [{ position: 7, bottle: B1 }, { position: 24, bottle: B3 }] });
    Rack.findOne.mockResolvedValue(doc);
    expect((await put({ typeConfig: { ...SHAPE }, shelfOrigins: [2, 1, 3], expectRenumberedAt: null })).status).toBe(200);
    expect(positions(doc)).toEqual([15, 24]);
    expect(doc.renumberedAt).toBeInstanceOf(Date);

    // The empty middle shelf goes: the bottom shelf moves up.
    doc = cabinet({ slots: [{ position: 7, bottle: B1 }, { position: 24, bottle: B3 }] });
    Rack.findOne.mockResolvedValue(doc);
    expect((await put({ rows: 2, typeConfig: { ...SHAPE, shelfRows: [2, 2] }, shelfOrigins: [1, 3], expectRenumberedAt: null })).status).toBe(200);
    expect(positions(doc)).toEqual([7, 16]);
    expect(doc.rows).toBe(2);

    // A shelf that holds a bottle cannot go.
    doc = cabinet({ slots: [{ position: 7, bottle: B1 }, { position: 24, bottle: B3 }] });
    Rack.findOne.mockResolvedValue(doc);
    const refused = await put({ rows: 2, typeConfig: { ...SHAPE, shelfRows: [2, 2] }, shelfOrigins: [2, 3], expectRenumberedAt: null });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: 'cabinet_edit_bottles_without_place', count: 1, shelves: '1' });
    expect(doc.rows).toBe(3);
    expect(doc.save).not.toHaveBeenCalled();

    // A new one-row shelf at the top pushes everything four numbers on.
    doc = cabinet({ slots: [{ position: 7, bottle: B1 }, { position: 24, bottle: B3 }] });
    Rack.findOne.mockResolvedValue(doc);
    expect((await put({ rows: 4, typeConfig: { ...SHAPE, shelfRows: [1, 2, 2, 2] }, shelfOrigins: [null, 1, 2, 3], expectRenumberedAt: null })).status).toBe(200);
    expect(positions(doc)).toEqual([11, 28]);
  });

  test('shelfOrigins is checked, and belongs to a change of a cabinet\'s shelves or of plain rows only', async () => {
    const tries = [
      [{ typeConfig: { ...SHAPE }, shelfOrigins: [1, 1, 3], expectRenumberedAt: null }, /names shelf 1 more than once/],
      [{ typeConfig: { ...SHAPE }, shelfOrigins: [1, 2], expectRenumberedAt: null }, /one entry per shelf of the new shape/],
      [{ typeConfig: { ...SHAPE }, shelfOrigins: [1, 2, 4], expectRenumberedAt: null }, /1 to 3/],
      [{ name: 'Fridge', shelfOrigins: [1, 2, 3], expectRenumberedAt: null }, /goes with a change of the shelves of a cabinet rack/],
    ];
    for (const [body, message] of tries) {
      const doc = cabinet({ slots: [{ position: 7, bottle: B1 }] });
      Rack.findOne.mockResolvedValue(doc);
      const res = await put(body);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(message);
      expect(doc.save).not.toHaveBeenCalled();
    }
    const cube = rackDoc({ type: 'cube' });
    Rack.findOne.mockResolvedValue(cube);
    const onCube = await put({ rows: 4, shelfOrigins: [1, 2, 3, 4], expectRenumberedAt: null });
    expect(onCube.status).toBe(400);
    expect(onCube.body.error).toMatch(/goes with a change of the shelves of a cabinet rack/);
  });

  // shelfOrigins counts the shelves as the rack is now, so the same request
  // sent twice would move them twice: a retry after a lost answer put the
  // bottles of a moved shelf on another shelf, with a 200.
  describe('what the client read (expectRenumberedAt)', () => {
    const MOVED = { typeConfig: { ...SHAPE }, shelfOrigins: [2, 1, 3] };

    test('shelfOrigins without it is refused', async () => {
      const doc = cabinet({ slots: [{ position: 7, bottle: B1 }] });
      Rack.findOne.mockResolvedValue(doc);
      const res = await put(MOVED);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/shelfOrigins needs expectRenumberedAt/);
      expect(doc.save).not.toHaveBeenCalled();
    });

    test('the same shelf move sent a second time is a 409, and the bottles stay where the first one put them', async () => {
      const doc = cabinet({ slots: [{ position: 7, bottle: B1 }] });
      Rack.findOne.mockResolvedValue(doc);
      expect((await put({ ...MOVED, expectRenumberedAt: null })).status).toBe(200);
      expect(positions(doc)).toEqual([15]);
      doc.save.mockClear();

      const again = await put({ ...MOVED, expectRenumberedAt: null });
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'rack_renumbered_since_read' });
      expect(positions(doc)).toEqual([15]);
      expect(doc.save).not.toHaveBeenCalled();
      // With what the rack says now, the move is a new one and goes through.
      expect((await put({ ...MOVED, expectRenumberedAt: doc.renumberedAt.toISOString() })).status).toBe(200);
      expect(positions(doc)).toEqual([7]);
    });

    test('a copy read before somebody else renumbered the rack cannot change it, not even its name', async () => {
      const doc = cabinet({ slots: [{ position: 7, bottle: B1 }], renumberedAt: new Date('2026-12-20T10:00:00Z') });
      Rack.findOne.mockResolvedValue(doc);
      for (const seen of [null, '2026-12-19T10:00:00.000Z']) {
        const res = await put({ name: 'Renamed', typeConfig: { ...SHAPE, shelfRows: [3, 2, 2] }, expectRenumberedAt: seen });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('rack_renumbered_since_read');
      }
      expect(doc.name).not.toBe('Renamed');
      expect(doc.save).not.toHaveBeenCalled();
      expect((await put({ typeConfig: { ...SHAPE, shelfRows: [3, 2, 2] }, expectRenumberedAt: '2026-12-20T10:00:00.000Z' })).status).toBe(200);
    });

    test('it must be a date or null; a request that does not state it is not held to anything', async () => {
      for (const bad of ['yesterday', 12, true, {}]) {
        const doc = cabinet();
        Rack.findOne.mockResolvedValue(doc);
        const res = await put({ typeConfig: { ...SHAPE }, expectRenumberedAt: bad });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/expectRenumberedAt must be/);
      }
      const doc = cabinet({ renumberedAt: new Date('2026-12-20T10:00:00Z') });
      Rack.findOne.mockResolvedValue(doc);
      expect((await put({ typeConfig: { ...SHAPE, stagger: false } })).status).toBe(200);
    });

    // A page that sends the whole shape with every save, a rename included,
    // and does not say what it read: the shape it once read must not go back
    // over a newer one, with the bottles renumbered to it.
    test('without it, a change that gives slots new numbers is refused; one that gives none goes through', async () => {
      const stored = { ...SHAPE, shelfRows: [3, 2, 2] };
      const doc = cabinet({ typeConfig: { ...stored }, slots: [{ position: 13, bottle: B1 }] });
      Rack.findOne.mockResolvedValue(doc);
      const stale = await put({ name: 'Renamed', typeConfig: { ...SHAPE } });
      expect(stale.status).toBe(400);
      expect(stale.body.error).toMatch(/needs expectRenumberedAt/);
      expect(stale.body.error).toMatch(/reload the page/);
      expect(doc.save).not.toHaveBeenCalled();
      expect(doc.name).not.toBe('Renamed');
      expect(doc.typeConfig).toEqual(stored);
      expect(positions(doc)).toEqual([13]);

      // The same page with the shape as it is stored: a rename.
      expect((await put({ name: 'Renamed', typeConfig: { ...stored } })).status).toBe(200);
      expect(doc.name).toBe('Renamed');
      expect(positions(doc)).toEqual([13]);
      expect(doc.renumberedAt).toBeUndefined();
      // And with places added after the last one: no slot gets a new number.
      expect((await put({ typeConfig: { ...stored, shelfRows: [3, 2, 3] } })).status).toBe(200);
      expect(positions(doc)).toEqual([13]);
    });

    test('two changes inside the same millisecond get different stamps, so the first one cannot be sent again', async () => {
      const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-22T12:00:00.000Z'));
      try {
        const doc = cabinet({ slots: [{ position: 7, bottle: B1 }] });
        Rack.findOne.mockResolvedValue(doc);
        expect((await put({ ...MOVED, expectRenumberedAt: null })).status).toBe(200);
        const first = doc.renumberedAt.toISOString();
        expect(first).toBe('2026-12-22T12:00:00.000Z');
        expect((await put({ ...MOVED, expectRenumberedAt: first })).status).toBe(200);
        expect(doc.renumberedAt.toISOString()).toBe('2026-12-22T12:00:00.001Z');
        expect((await put({ ...MOVED, expectRenumberedAt: first })).status).toBe(409);
      } finally {
        clock.mockRestore();
      }
    });
  });

  // Two deep decides which rows of an alternating shelf are the narrow ones,
  // and a bottle across the front of a stacked one-deep shelf leaves one fewer
  // on the levels above: both change the numbering, and both are planned.
  test('two deep on a shelf whose rows alternate changes with the bottles in place, each keeping its row', async () => {
    // Four rows, four across: two deep 4 / 3 / 3 / 4 (1–4, 5–7, 8–10, 11–14),
    // one deep 4 / 3 / 4 / 3 (1–4, 5–7, 8–11, 12–14).
    const shape = { shelfRows: [4, 1, 1], twoDeep: true, stagger: true, alternate: true };
    let doc = cabinet({ typeConfig: { ...shape }, slots: [{ position: 12, bottle: B1 }, { position: 16, bottle: B2 }] });
    Rack.findOne.mockResolvedValue(doc);
    expect((await put({ typeConfig: { ...shape, twoDeep: false }, ...READ })).status).toBe(200);
    expect(positions(doc)).toEqual([13, 16]);
    expect(doc.renumberedAt).toBeInstanceOf(Date);

    // The fourth place of row 4 exists two deep only.
    doc = cabinet({ typeConfig: { ...shape }, slots: [{ position: 14, bottle: B1 }] });
    Rack.findOne.mockResolvedValue(doc);
    const refused = await put({ typeConfig: { ...shape, shelfTwoDeep: [false, true, true] } });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: 'cabinet_edit_bottles_without_place', count: 1, shelves: '1' });
    expect(doc.save).not.toHaveBeenCalled();
  });

  test('a bottle across the front of a stacked one-deep shelf is switched with the bottles in place', async () => {
    // One deep, three rows: with the bottle across 4 / 3 / 3, without it 4 / 4 / 4.
    const shape = { shelfRows: [3, 1, 1], twoDeep: false, stagger: true, shelfSideways: ['front', '', ''] };
    let doc = cabinet({ typeConfig: { ...shape }, slots: [{ position: 9, bottle: B1 }, { position: 11, bottle: B2 }] });
    Rack.findOne.mockResolvedValue(doc);
    expect((await put({ typeConfig: { ...shape, shelfSideways: ['', '', ''] }, ...READ })).status).toBe(200);
    expect(positions(doc)).toEqual([10, 13]);

    // Back again: the fourth place of a row above the bottle across is gone.
    const plain = { shelfRows: [3, 1, 1], twoDeep: false, stagger: true };
    doc = cabinet({ typeConfig: { ...plain }, slots: [{ position: 8, bottle: B1 }] });
    Rack.findOne.mockResolvedValue(doc);
    expect((await put({ typeConfig: { ...plain, shelfSideways: ['front', '', ''] } })).status).toBe(400);
    doc = cabinet({ typeConfig: { ...plain }, slots: [{ position: 7, bottle: B1 }, { position: 13, bottle: B2 }] });
    Rack.findOne.mockResolvedValue(doc);
    expect((await put({ typeConfig: { ...plain, shelfSideways: ['front', '', ''] }, ...READ })).status).toBe(200);
    expect(positions(doc)).toEqual([7, 11]);
  });

  test('only an edit that gives a slot a new number is stamped', async () => {
    const stamped = async (body, over) => {
      const doc = cabinet({ slots: [{ position: 7, bottle: B1 }], ...over });
      Rack.findOne.mockResolvedValue(doc);
      expect((await put(body)).status).toBe(200);
      expect(positions(doc)).toEqual([7]);
      return doc.renumberedAt;
    };
    // Drawing only: nesting, head to tail, two deep on a plain shelf.
    expect(await stamped({ typeConfig: { ...SHAPE, stagger: false } })).toBeUndefined();
    expect(await stamped({ typeConfig: { ...SHAPE, shelfTwoDeep: [true, true, false], headToTail: true } })).toBeUndefined();
    // New places after the last one.
    expect(await stamped({ typeConfig: { ...SHAPE, shelfRows: [2, 2, 3] } })).toBeUndefined();
    // New places before others, on an EMPTY cabinet too: a number remembered
    // elsewhere (an undo, a deleted bottle) would name another place.
    expect(await stamped({ typeConfig: { ...SHAPE, shelfRows: [2, 3, 2] }, ...READ })).toBeInstanceOf(Date);
    const empty = cabinet();
    Rack.findOne.mockResolvedValue(empty);
    expect((await put({ typeConfig: { ...SHAPE, shelfRows: [3, 2, 2] }, ...READ })).status).toBe(200);
    expect(empty.renumberedAt).toBeInstanceOf(Date);
  });

  test('zones cannot ride along with an edit that renumbers; with one that does not, they are stored as sent', async () => {
    const zones = [{ name: 'Ready', positions: [9, 10] }];
    let doc = cabinet({ slots: [{ position: 7, bottle: B1 }], zones: [{ name: 'Old', positions: [17] }] });
    Rack.findOne.mockResolvedValue(doc);
    const both = await put({ typeConfig: { ...SHAPE, shelfRows: [3, 2, 2] }, zones, ...READ });
    expect(both.status).toBe(400);
    expect(both.body.error).toMatch(/gives slots of the cabinet new numbers. Send the zones in a request of their own/);
    expect(doc.save).not.toHaveBeenCalled();

    doc = cabinet({ slots: [{ position: 7, bottle: B1 }], zones: [{ name: 'Old', positions: [17] }] });
    Rack.findOne.mockResolvedValue(doc);
    expect((await put({ typeConfig: { ...SHAPE, stagger: false }, zones })).status).toBe(200);
    expect(doc.zones).toEqual([{ name: 'Ready', color: undefined, positions: [9, 10] }]);
  });

  test('the slot an opened bottle left follows its shelf, or is forgotten when its place goes', async () => {
    openedBottles([
      { _id: 'opened-kept', openedFromSlot: { rack: RACK_ID, position: 9 } },
      { _id: 'opened-gone', openedFromSlot: { rack: RACK_ID, position: 8 } },
      { _id: 'opened-same', openedFromSlot: { rack: RACK_ID, position: 2 } },
    ]);
    const doc = cabinet({ slots: [{ position: 7, bottle: B1 }] });
    Rack.findOne.mockResolvedValue(doc);
    // Shelf 1 becomes three across: 9 (shelf 2, first place) is now 7, and
    // place 4 of its second row (8) is gone.
    expect((await put({ typeConfig: { ...SHAPE, shelfCols: [3, 4, 4] }, ...READ })).status).toBe(200);
    expect(positions(doc)).toEqual([6]);
    expect(Bottle.find).toHaveBeenCalledWith({ cellar: CELLAR_ID, 'openedFromSlot.rack': RACK_ID });
    expect(Bottle.bulkWrite).toHaveBeenCalledTimes(1);
    expect(Bottle.bulkWrite.mock.calls[0][0]).toEqual([
      { updateOne: { filter: { _id: 'opened-kept', 'openedFromSlot.rack': RACK_ID, 'openedFromSlot.position': 9 }, update: { $set: { 'openedFromSlot.position': 7 } } } },
      { updateOne: { filter: { _id: 'opened-gone', 'openedFromSlot.rack': RACK_ID, 'openedFromSlot.position': 8 }, update: { $set: { openedFromSlot: null } } } },
    ]);
  });

  test('a rename of a cabinet plans nothing', async () => {
    const doc = cabinet({ slots: [{ position: 7, bottle: B1 }] });
    Rack.findOne.mockResolvedValue(doc);
    expect((await put({ name: 'Kitchen fridge' })).status).toBe(200);
    expect(Bottle.find).not.toHaveBeenCalled();
    expect(doc.renumberedAt).toBeUndefined();
  });
});
