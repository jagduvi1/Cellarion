/**
 * GET /api/cellars/:id/drunk-rating?wine=&vintage= — the rating a bottle of a
 * wine and vintage would show once added to this cellar, for the add-bottle
 * form's hint under its rating field. The rules live in
 * services/drunkRatings (drunkRatingForNewBottle, tested there); this pins the
 * route: its input checks, the stranger's 404 and what it hands the service.
 *
 * Real router + real requireAuth (HS256 test token); the models are fakes.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/bottleSearch', () => ({ searchBottles: jest.fn(), bottleFacets: jest.fn(), compareMatch: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('../services/rackOps', () => ({ createCellar: jest.fn() }));
jest.mock('../services/notifications', () => ({ createNotification: jest.fn() }));
jest.mock('../services/cellarTransfer', () => ({ transferCellarOwnership: jest.fn() }));
jest.mock('../services/mailgun', () => ({ sendCellarInviteEmail: jest.fn() }));
jest.mock('../services/drunkRatings', () => ({
  ...jest.requireActual('../services/drunkRatings'),
  drunkRatingForNewBottle: jest.fn(),
}));
jest.mock('../utils/exchangeRates', () => ({ getSnapshotsForDates: jest.fn(), getOrCreateDailySnapshot: jest.fn(), convertCurrency: jest.fn() }));
jest.mock('../models/Cellar', () => ({ findById: jest.fn(), find: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn(), findOne: jest.fn(), countDocuments: jest.fn(), aggregate: jest.fn() }));
jest.mock('../models/Rack', () => ({ find: jest.fn() }));
jest.mock('../models/CellarLayout', () => ({ findOne: jest.fn() }));
jest.mock('../models/BottleImage', () => ({ find: jest.fn() }));
jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ findById: jest.fn() }));
jest.mock('../models/User', () => ({}));
jest.mock('../models/AuditLog', () => ({}));
jest.mock('../models/PendingShare', () => ({}));
jest.mock('../models/ClimateDevice', () => ({}));
jest.mock('../models/LightController', () => ({}));
jest.mock('../models/WineRequest', () => ({}));
jest.mock('../models/Country', () => ({}));
jest.mock('../models/Region', () => ({}));
jest.mock('../models/Grape', () => ({}));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const Cellar = require('../models/Cellar');
const { drunkRatingForNewBottle } = require('../services/drunkRatings');
const cellarsRouter = require('./cellars');

const USER_ID = '64b000000000000000000001';
const STRANGER = '64b000000000000000000002';
const CELLAR_ID = '64b0000000000000000000c1';
const WINE = '64b0000000000000000000aa';

function request(url, userId = USER_ID) {
  const app = express();
  app.use('/api/cellars', cellarsRouter);
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const req = http.request({
        port: server.address().port, path: url, method: 'GET',
        headers: { authorization: `Bearer ${jwt.sign({ id: userId, roles: ['user'] }, 'test-secret', { algorithm: 'HS256', expiresIn: '1h' })}` },
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      req.end();
    });
  });
}

const cellarDoc = { _id: CELLAR_ID, user: USER_ID, members: [], deletedAt: null };
const url = (q) => `/api/cellars/${CELLAR_ID}/drunk-rating?${q}`;

beforeEach(() => {
  jest.clearAllMocks();
  Cellar.findById.mockReturnValue({ select: () => ({ lean: async () => cellarDoc }) });
});

test('answers the drunk rating of that wine and vintage for the cellar', async () => {
  drunkRatingForNewBottle.mockResolvedValue({ rating: 81.3, count: 2 });
  const res = await request(url(`wine=${WINE}&vintage=2019`));
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ drunkRating: { rating: 81.3, count: 2 } });
  expect(drunkRatingForNewBottle).toHaveBeenCalledWith(USER_ID, { cellar: CELLAR_ID, wineDefinition: WINE, vintage: '2019' });
});

test('none drunk answers null', async () => {
  drunkRatingForNewBottle.mockResolvedValue(null);
  const res = await request(url(`wine=${WINE}&vintage=NV`));
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ drunkRating: null });
});

test('a bad wine id or a missing vintage is a 400, before any read', async () => {
  expect((await request(url('wine=nope&vintage=2019'))).status).toBe(400);
  expect((await request(url(`wine=${WINE}`))).status).toBe(400);
  expect((await request(url(`wine=${WINE}&vintage=%20`))).status).toBe(400);
  expect(Cellar.findById).not.toHaveBeenCalled();
  expect(drunkRatingForNewBottle).not.toHaveBeenCalled();
});

test('a stranger to the cellar gets 404 and nothing is looked up', async () => {
  const res = await request(url(`wine=${WINE}&vintage=2019`), STRANGER);
  expect(res.status).toBe(404);
  expect(drunkRatingForNewBottle).not.toHaveBeenCalled();
});
