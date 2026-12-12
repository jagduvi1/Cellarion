/**
 * POST /api/bottles/bulk-edit — a different vintage / price / currency per
 * bottle, many bottles in one request (the analytics table's edit mode).
 *
 * Pinned: each bottle goes through the shared updateBottleFields with only
 * the edit whitelist, access is editor+ per bottle's cellar (a viewer's
 * bottle reads as not_found), a refused value skips THAT bottle while the
 * others are saved, a bad price never reaches the shared update, and one
 * summary audit row is written per cellar.
 */
const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

jest.mock('../services/search', () => ({
  indexWine: jest.fn(),
  getIsAvailable: jest.fn(() => false),
}));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/embeddingJob', () => ({ embedSinglePair: jest.fn().mockResolvedValue(undefined), reembedActiveVintages: jest.fn() }));
jest.mock('../services/enrichmentJob', () => ({ enrichWineById: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/restockChecker', () => ({ checkRestockAlerts: jest.fn(), checkOnConsume: jest.fn(), checkRestockGap: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/imageProcessor', () => ({ unlinkImageFiles: jest.fn() }));
jest.mock('../services/priceWarnings', () => ({ gatherPriceWarnings: jest.fn().mockResolvedValue([]) }));
jest.mock('../services/communityPrice', () => ({ getCurrentRelease: jest.fn().mockResolvedValue(null) }));
jest.mock('../services/wineVisibility', () => ({ findVisibleWine: jest.fn() }));
jest.mock('../services/rackOps', () => ({ moveBottleToCellar: jest.fn() }));
jest.mock('../services/bottleOps', () => ({
  addBottle: jest.fn(), validateBottleCommitFields: jest.fn(), updateBottleFields: jest.fn(), consumeBottle: jest.fn(),
  restoreBottle: jest.fn(), removeFromRacks: jest.fn(), removeBottleCascade: jest.fn(),
  openBottle: jest.fn(), pourFromBottle: jest.fn(), closeBottle: jest.fn(), markArrived: jest.fn(),
}));
jest.mock('../utils/exchangeRates', () => ({ getSnapshotForDate: jest.fn().mockResolvedValue(null) }));
jest.mock('../utils/vintageProfile', () => ({ ensurePendingVintageProfile: jest.fn() }));
jest.mock('../models/Cellar', () => ({ findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ findById: jest.fn() }));
jest.mock('../models/Rack', () => ({ findOne: jest.fn(), updateMany: jest.fn() }));
jest.mock('../models/CellarLayout', () => ({ findOne: jest.fn() }));
jest.mock('../models/Country', () => ({}));
jest.mock('../models/Region', () => ({}));
jest.mock('../models/Grape', () => ({}));
jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn() }));
jest.mock('../models/PriceTrackingRequest', () => ({}));
jest.mock('../models/PriceTrackingSkip', () => ({}));
jest.mock('../models/BottleImage', () => ({ findOne: jest.fn(), findById: jest.fn() }));
jest.mock('../models/WineRequest', () => ({}));
jest.mock('../models/Bottle', () => ({ findById: jest.fn(), find: jest.fn() }));
// The auth middleware checks a demo token's account still exists.
jest.mock('../models/User', () => ({ exists: jest.fn().mockResolvedValue(true) }));

const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const { updateBottleFields } = require('../services/bottleOps');
const { logAudit } = require('../services/audit');
const bottlesRouter = require('./bottles');

jest.setTimeout(20000);

const USER = '64b000000000000000000001';
const OTHER = '64b000000000000000000002';
const OWNED = '64b0000000000000000000c1';
const EDITABLE = '64b0000000000000000000c2'; // someone else's cellar, shared with USER as editor
const VIEWONLY = '64b0000000000000000000c3'; // shared with USER as viewer
const B = (n) => `64b0000000000000000000b${n}`;

const CELLARS = {
  [OWNED]:    { _id: OWNED, user: USER, name: 'Mine', deletedAt: null, members: [] },
  [EDITABLE]: { _id: EDITABLE, user: OTHER, name: 'Theirs (editor)', deletedAt: null, members: [{ user: USER, role: 'editor' }] },
  [VIEWONLY]: { _id: VIEWONLY, user: OTHER, name: 'Theirs (viewer)', deletedAt: null, members: [{ user: USER, role: 'viewer' }] },
};

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/bottles', bottlesRouter);
  return a;
}

function postJson(a, path, body) {
  const token = jwt.sign({ id: USER, roles: ['user'] }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const server = http.createServer(a);
    server.listen(0, () => {
      const req = http.request({
        port: server.address().port, path, method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      req.end(payload);
    });
  });
}

// The shared update, as far as this route sees it: it applies what it is
// given to the bottle document and reports the bottle back.
const applyingUpdate = async (bottle, fields) => {
  Object.assign(bottle, fields);
  return { bottle, changes: fields, prev: {} };
};

beforeEach(() => {
  jest.clearAllMocks();
  Cellar.findById.mockImplementation(async (id) => CELLARS[String(id)] || null);
  Bottle.find.mockResolvedValue([]);
  updateBottleFields.mockImplementation(applyingUpdate);
});

describe('POST /api/bottles/bulk-edit', () => {
  test('saves a different value per bottle in owner + editor cellars, skips a viewer cellar', async () => {
    Bottle.find.mockResolvedValue([
      { _id: B(1), cellar: OWNED, vintage: '2013', price: null, currency: 'SEK' },
      { _id: B(2), cellar: EDITABLE, vintage: '2019', price: 299, currency: 'SEK' },
      { _id: B(3), cellar: VIEWONLY, vintage: '2015', price: null, currency: 'SEK' },
    ]);
    const { status, body } = await postJson(app(), '/api/bottles/bulk-edit', {
      edits: [
        { id: B(1), fields: { price: 180, currency: 'SEK' } },
        { id: B(2), fields: { vintage: '2018', notes: 'not on the edit list' } },
        { id: B(3), fields: { price: 99 } },
      ],
    });
    expect(status).toBe(200);
    expect(body.saved).toEqual([
      { id: B(1), vintage: '2013', price: 180, currency: 'SEK' },
      { id: B(2), vintage: '2018', price: 299, currency: 'SEK' },
    ]);
    expect(body.skipped).toEqual([{ id: B(3), reason: 'not_found' }]);
    // Only the edit whitelist reaches the shared update.
    expect(updateBottleFields).toHaveBeenCalledTimes(2);
    expect(updateBottleFields.mock.calls[1][1]).toEqual({ vintage: '2018' });
  });

  test('a value the shared update refuses skips that bottle and the others are still saved', async () => {
    Bottle.find.mockResolvedValue([
      { _id: B(1), cellar: OWNED, vintage: '2013' },
      { _id: B(2), cellar: OWNED, vintage: '2013' },
    ]);
    updateBottleFields.mockImplementation(async (bottle, fields) => (fields.vintage === '20x3'
      ? { error: { status: 400, message: 'Invalid vintage "20x3" — expected a year, "NV", or "Unknown"' } }
      : applyingUpdate(bottle, fields)));
    const { status, body } = await postJson(app(), '/api/bottles/bulk-edit', {
      edits: [{ id: B(1), fields: { vintage: '20x3' } }, { id: B(2), fields: { vintage: '2014' } }],
    });
    expect(status).toBe(200);
    expect(body.skipped).toEqual([{ id: B(1), reason: 'invalid', error: expect.stringMatching(/Invalid vintage/) }]);
    expect(body.saved).toEqual([{ id: B(2), vintage: '2014', price: null, currency: null }]);
  });

  test('a price that is not a number of 0 or more never reaches the shared update', async () => {
    Bottle.find.mockResolvedValue([
      { _id: B(1), cellar: OWNED }, { _id: B(2), cellar: OWNED }, { _id: B(3), cellar: OWNED },
    ]);
    const { body } = await postJson(app(), '/api/bottles/bulk-edit', {
      edits: [
        { id: B(1), fields: { price: 'abc' } },
        { id: B(2), fields: { price: -5 } },
        { id: B(3), fields: { price: '' } },
      ],
    });
    expect(body.skipped.map((s) => [s.id, s.reason])).toEqual([[B(1), 'invalid'], [B(2), 'invalid']]);
    // An empty price clears it.
    expect(updateBottleFields).toHaveBeenCalledTimes(1);
    expect(updateBottleFields.mock.calls[0][1]).toEqual({ price: null });
  });

  test('two changes to one bottle are merged, the later value winning', async () => {
    Bottle.find.mockResolvedValue([{ _id: B(1), cellar: OWNED }]);
    await postJson(app(), '/api/bottles/bulk-edit', {
      edits: [
        { id: B(1), fields: { price: 100, vintage: '2010' } },
        { id: B(1), fields: { price: 120 } },
      ],
    });
    expect(updateBottleFields).toHaveBeenCalledTimes(1);
    expect(updateBottleFields.mock.calls[0][1]).toEqual({ price: 120, vintage: '2010' });
  });

  test('writes one bulk_update summary row per cellar', async () => {
    Bottle.find.mockResolvedValue([
      { _id: B(1), cellar: OWNED }, { _id: B(2), cellar: OWNED }, { _id: B(3), cellar: EDITABLE },
    ]);
    await postJson(app(), '/api/bottles/bulk-edit', {
      edits: [
        { id: B(1), fields: { price: 10 } },
        { id: B(2), fields: { vintage: '2001' } },
        { id: B(3), fields: { price: 20 } },
      ],
    });
    const summaries = logAudit.mock.calls.filter((c) => c[1] === 'bottle.bulk_update');
    expect(summaries).toHaveLength(2);
    expect(summaries[0][2]).toEqual({ type: 'cellar', id: OWNED, cellarId: OWNED });
    expect(summaries[0][3]).toEqual({ requested: 2, done: 2, skipped: 0, fields: ['price', 'vintage'] });
    expect(summaries[1][3]).toEqual({ requested: 1, done: 1, skipped: 0, fields: ['price'] });
  });

  test.each([
    ['no edits', {}],
    ['an empty list', { edits: [] }],
    ['a change without fields', { edits: [{ id: '64b0000000000000000000b1' }] }],
    ['a change without an id', { edits: [{ fields: { price: 1 } }] }],
    ['a bad id', { edits: [{ id: 'nope', fields: { price: 1 } }] }],
  ])('refuses %s with 400 before touching anything', async (_label, body) => {
    const res = await postJson(app(), '/api/bottles/bulk-edit', body);
    expect(res.status).toBe(400);
    expect(updateBottleFields).not.toHaveBeenCalled();
  });
});
