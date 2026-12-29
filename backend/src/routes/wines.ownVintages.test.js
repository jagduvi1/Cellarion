/**
 * GET /api/wines/:id/own-vintages — the caller's own vintages of a wine. The
 * counting lives in services/ownVintages (its own suite); this pins the
 * route: signed in only, a valid id, and asked for the caller.
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/search', () => ({ getIsAvailable: jest.fn(() => false), search: jest.fn() }));
jest.mock('../services/ownHiddenWines', () => ({ findOwnHiddenWineIds: jest.fn() }));
jest.mock('../services/labelScan', () => ({ scanLabelFull: jest.fn(), identifyWineFromQuery: jest.fn() }));
jest.mock('../services/imageSanitizer', () => ({ sanitizeImageBuffer: jest.fn(), detectImageFormat: jest.fn() }));
jest.mock('../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
jest.mock('../services/wineMatching', () => ({ findBestMatch: jest.fn() }));
jest.mock('../services/indexNow', () => ({ submitUrls: jest.fn() }));
jest.mock('../services/communityPrice', () => ({ getReleaseCurve: jest.fn() }));
jest.mock('../middleware/aiBurstLimiter', () => (req, res, next) => next());
jest.mock('../services/aiBudget', () => ({ tryDebitAi: jest.fn(), isRefundableFailure: jest.fn(), isRefundableScanError: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('../models/Discussion', () => ({ find: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ find: jest.fn(), findById: jest.fn(), findOne: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../services/ownVintages', () => ({ ownVintages: jest.fn() }));

const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const { ownVintages } = require('../services/ownVintages');
const winesRouter = require('./wines');

const USER_ID = '64b000000000000000000001';
const WINE = '64b0000000000000000000c1';
let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use('/api/wines', winesRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });
const get = (id, signedIn = true) => fetch(`${baseUrl}/api/wines/${id}/own-vintages`, {
  headers: signedIn ? { Authorization: `Bearer ${jwt.sign({ id: USER_ID, roles: ['user'] }, 'test-secret')}` } : {},
});

test('the vintages of the caller, and of nobody else', async () => {
  ownVintages.mockResolvedValue([{ vintage: '2016', bottles: 2 }]);
  const res = await get(WINE);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ vintages: [{ vintage: '2016', bottles: 2 }] });
  expect(ownVintages).toHaveBeenCalledWith(USER_ID, WINE);
});

test('signed out → 401; not an id → 400; neither is looked up', async () => {
  ownVintages.mockClear();
  expect((await get(WINE, false)).status).toBe(401);
  expect((await get('not-an-id')).status).toBe(400);
  expect(ownVintages).not.toHaveBeenCalled();
});
