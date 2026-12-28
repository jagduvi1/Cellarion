/**
 * POST /api/bottles/bulk-add — a program adds many bottles to one cellar in
 * one call (routes/bottlesBulk.js). Each bottle goes through the single add's
 * body (services/apiBottleAdd, mocked here; the contract test runs it for
 * real) and is answered in `results`.
 *
 * Pinned: the app's sessions are not answered (a token's route); the cellar
 * is checked once, before any bottle; the results keep the bottles' order and
 * each one's status; one allowance of new wines is read only when a bottle
 * describes a wine, and shared; a bottle that throws is a 500 result and the
 * others still run; a call that added nothing frees its Idempotency-Key.
 */
const express = require('express');
const http = require('http');

jest.mock('../services/apiBottleAdd', () => ({ apiBottleInput: jest.fn(), addApiBottle: jest.fn() }));
jest.mock('../services/apiNewWines', () => ({ newWineAllowance: jest.fn(), BULK_ADD_MAX: 50 }));
jest.mock('../middleware/idempotency', () => ({ releaseKey: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('../services/bottleOps', () => ({
  updateBottleFields: jest.fn(), consumeBottle: jest.fn(), restoreBottle: jest.fn(), markArrived: jest.fn(),
}));
jest.mock('../services/rackOps', () => ({ MOVE_MIN_ROLE: 'editor', findMoveDestination: jest.fn(), moveBottleToCellar: jest.fn() }));
jest.mock('../services/bottleTrash', () => ({ TRASH_DAYS: 30, trashBottle: jest.fn(), restoreTrashed: jest.fn() }));
jest.mock('../models/Cellar', () => ({ findById: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn() }));
jest.mock('../models/DeletedBottle', () => ({}));
jest.mock('../models/User', () => ({ exists: jest.fn().mockResolvedValue(true) }));

const Cellar = require('../models/Cellar');
const { apiBottleInput, addApiBottle } = require('../services/apiBottleAdd');
const { newWineAllowance } = require('../services/apiNewWines');
const { releaseKey } = require('../middleware/idempotency');
const { logger } = require('../services/audit');
const bulkRouter = require('./bottlesBulk');

const USER = '64b000000000000000000001';
const OTHER = '64b000000000000000000002';
const OWNED = '64b0000000000000000000c1';
const VIEWONLY = '64b0000000000000000000c3';
const DELETED = '64b0000000000000000000c4';
const WINE = '64b0000000000000000000a1';

const CELLARS = {
  [OWNED]: { _id: OWNED, user: USER, deletedAt: null, members: [] },
  [VIEWONLY]: { _id: VIEWONLY, user: OTHER, deletedAt: null, members: [{ user: USER, role: 'viewer' }] },
  [DELETED]: { _id: DELETED, user: USER, deletedAt: new Date(), members: [] },
};

// The router as routes/bottles.js mounts it: behind its auth, which sets
// req.apiToken for a personal API token.
function app({ token = true } = {}) {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => {
    req.user = { id: USER, roles: ['user'] };
    if (token) req.apiToken = { _id: '64b0000000000000000000f1', scopes: ['write'] };
    next();
  });
  a.use('/api/bottles', bulkRouter);
  return a;
}

function post(a, body) {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const server = http.createServer(a);
    server.listen(0, () => {
      const req = http.request({
        port: server.address().port, path: '/api/bottles/bulk-add', method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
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

const ALLOWANCE = { limit: 1000, used: 0, left: 1000, resetsInS: 3600 };

beforeEach(() => {
  jest.clearAllMocks();
  Cellar.findById.mockImplementation(async (id) => CELLARS[String(id)] || null);
  newWineAllowance.mockResolvedValue({ ...ALLOWANCE });
  // What the real apiBottleInput does, in short: a bottle without a wine is refused.
  apiBottleInput.mockImplementation((b) => (b.wineDefinition || b.newWine
    ? { wineDefinition: b.wineDefinition, newWine: b.newWine, fields: { vintage: b.vintage } }
    : { wineDefinition: undefined, newWine: undefined, fields: {}, error: 'A wine (wineDefinition or newWine) is required' }));
});

describe('POST /api/bottles/bulk-add', () => {
  test('answers each bottle in order with its own status, sharing one allowance of new wines', async () => {
    const allowances = [];
    addApiBottle
      .mockResolvedValueOnce({ status: 201, body: { bottle: { _id: 'b0' }, wine: { _id: WINE, created: false } } })
      .mockImplementationOnce(async (_cellar, _input, _req, { allowance }) => {
        allowances.push(allowance);
        allowance.left -= 1;
        return { status: 201, body: { bottle: { _id: 'b1' }, wine: { _id: 'w1', created: true } } };
      })
      .mockImplementationOnce(async (_cellar, _input, _req, { allowance }) => {
        allowances.push(allowance);
        return { status: 429, body: { error: 'used up', code: 'new_wine_limit', limit: 1000 }, freesKey: true, retryAfterS: 3600 };
      })
      .mockResolvedValueOnce({ status: 200, body: { candidates: [{ wine: { _id: WINE }, score: 0.8 }] }, freesKey: true });

    const { status, body } = await post(app(), {
      cellar: OWNED,
      bottles: [
        { wineDefinition: WINE, vintage: '2016' },
        { newWine: { name: 'A' } },
        { vintage: '2018' },
        { newWine: { name: 'B' } },
        { newWine: { name: 'C' } },
      ],
    });

    expect(status).toBe(200);
    expect(body).toEqual({
      added: 2,
      results: [
        { index: 0, status: 201, bottle: { _id: 'b0' }, wine: { _id: WINE, created: false } },
        { index: 1, status: 201, bottle: { _id: 'b1' }, wine: { _id: 'w1', created: true } },
        { index: 2, status: 400, error: 'A wine (wineDefinition or newWine) is required' },
        { index: 3, status: 429, error: 'used up', code: 'new_wine_limit', limit: 1000, retryAfter: 3600 },
        { index: 4, status: 200, candidates: [{ wine: { _id: WINE }, score: 0.8 }] },
      ],
    });
    // The refused bottle never reached the add; the cellar is the checked one.
    expect(addApiBottle).toHaveBeenCalledTimes(4);
    expect(addApiBottle.mock.calls.every(([cellar]) => cellar === CELLARS[OWNED])).toBe(true);
    // Read once, at the first bottle that describes a wine, and shared.
    expect(newWineAllowance).toHaveBeenCalledTimes(1);
    expect(newWineAllowance).toHaveBeenCalledWith(USER);
    expect(addApiBottle.mock.calls[0][3]).toEqual({ allowance: null });
    expect(allowances[0]).toBe(allowances[1]);
    expect(allowances[1].left).toBe(999);
    // Bottles were added: the call's answer is kept under its key.
    expect(releaseKey).not.toHaveBeenCalled();
  });

  test('no allowance is read when every bottle names its wine', async () => {
    addApiBottle.mockResolvedValue({ status: 201, body: { bottle: {}, wine: {} } });
    const { body } = await post(app(), { cellar: OWNED, bottles: [{ wineDefinition: WINE }, { wineDefinition: WINE }] });
    expect(body.added).toBe(2);
    expect(newWineAllowance).not.toHaveBeenCalled();
  });

  test('a bottle that fails on the server is a 500 result, and the bottles after it still run', async () => {
    addApiBottle
      .mockResolvedValueOnce({ status: 201, body: { bottle: { _id: 'b0' }, wine: {} } })
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValueOnce({ status: 201, body: { bottle: { _id: 'b2' }, wine: {} } });

    const { status, body } = await post(app(), {
      cellar: OWNED, bottles: [{ wineDefinition: WINE }, { wineDefinition: WINE }, { wineDefinition: WINE }],
    });

    // Not a 500 for the call: the bottles before it are saved, and a 500
    // would free the key for a retry that adds them twice.
    expect(status).toBe(200);
    expect(body.added).toBe(2);
    expect(body.results.map((r) => r.status)).toEqual([201, 500, 201]);
    expect(body.results[1]).toEqual({ index: 1, status: 500, error: 'This bottle could not be added; the others were not affected.' });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ index: 1, cellar: OWNED }), expect.any(String));
    expect(releaseKey).not.toHaveBeenCalled();
  });

  test('a call that added no bottle frees its key', async () => {
    addApiBottle.mockResolvedValue({ status: 200, body: { candidates: [] }, freesKey: true });
    const { status, body } = await post(app(), { cellar: OWNED, bottles: [{ newWine: { name: 'A' } }, {}] });
    expect(status).toBe(200);
    expect(body.added).toBe(0);
    expect(releaseKey).toHaveBeenCalledTimes(1);
  });

  test('a signed-in session without a token is not answered', async () => {
    const { status } = await post(app({ token: false }), { cellar: OWNED, bottles: [{ wineDefinition: WINE }] });
    expect(status).toBe(404);
    expect(Cellar.findById).not.toHaveBeenCalled();
    expect(addApiBottle).not.toHaveBeenCalled();
  });

  test.each([
    ['no cellar', { bottles: [{ wineDefinition: WINE }] }, 400, 'A cellar is required'],
    ['a cellar that is not an id', { cellar: 'box', bottles: [{ wineDefinition: WINE }] }, 400, 'Invalid cellar ID'],
    ['no list', { cellar: OWNED }, 400, 'bottles must be a list of 1 to 50 bottles'],
    ['an empty list', { cellar: OWNED, bottles: [] }, 400, 'bottles must be a list of 1 to 50 bottles'],
    ['more than 50', { cellar: OWNED, bottles: Array.from({ length: 51 }, () => ({ wineDefinition: WINE })) }, 400, 'bottles must be a list of 1 to 50 bottles'],
    ['a bottle that is not an object', { cellar: OWNED, bottles: [{ wineDefinition: WINE }, 'magnum'] }, 400, 'Each bottle must be an object'],
    ['a missing cellar', { cellar: '64b0000000000000000000c9', bottles: [{ wineDefinition: WINE }] }, 404, 'Cellar not found'],
    ['a cellar being deleted', { cellar: DELETED, bottles: [{ wineDefinition: WINE }] }, 404, 'Cellar not found'],
    ['a cellar the caller only views', { cellar: VIEWONLY, bottles: [{ newWine: { name: 'A' } }] }, 403, 'Not authorized to add bottles to this cellar'],
  ])('refuses %s before any bottle is added', async (_what, payload, expected, error) => {
    const { status, body } = await post(app(), payload);
    const code = expected === 404 ? { code: 'cellar_not_found' } : {};
    expect([status, body]).toEqual([expected, { error, ...code }]);
    expect(addApiBottle).not.toHaveBeenCalled();
    expect(newWineAllowance).not.toHaveBeenCalled();
  });
});
