/**
 * GET /api/stats/value-history — the "Collection Value Over Time" chart.
 *
 * A weekly snapshot holds both figures in every supported currency
 * (services/cellarValueSnapshotJob): the chart shows the member's currency
 * as stored, so what was paid stays at its purchase day's rate and a
 * currency swing alone never moves the line. A snapshot stored before those
 * figures existed holds USD only and converts at its own day's rates.
 *
 * Real router + real requireAuth (HS256 test tokens); models mocked.
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/Cellar', () => ({ find: jest.fn() }));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/CellarValueSnapshot', () => ({ find: jest.fn() }));
jest.mock('../services/statsService', () => ({ computeOverview: jest.fn(), buildEmptyStats: jest.fn() }));
jest.mock('../services/yearInWine', () => ({ computeYearInWine: jest.fn() }));
jest.mock('../utils/exchangeRates', () => ({
  getOrCreateDailySnapshot: jest.fn(),
  getSnapshotsForDates: jest.fn(),
  convertCurrency: jest.requireActual('../utils/exchangeRates').convertCurrency,
}));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Cellar = require('../models/Cellar');
const CellarValueSnapshot = require('../models/CellarValueSnapshot');
const { getOrCreateDailySnapshot, getSnapshotsForDates } = require('../utils/exchangeRates');
const statsRouter = require('./stats');

const USER = 'a'.repeat(24);
const CELLAR = 'c'.repeat(24);

function getValueHistory() {
  const app = express();
  app.use('/api/stats', statsRouter);
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const req = http.request({
        port: server.address().port, path: '/api/stats/value-history', method: 'GET',
        headers: { authorization: `Bearer ${jwt.sign({ id: USER, roles: ['user'] }, 'test-secret', { algorithm: 'HS256', expiresIn: '1h' })}` },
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

function setup(snapshots) {
  User.findById.mockReturnValue({ select: () => ({ lean: async () => ({ preferences: { currency: 'NOK' } }) }) });
  Cellar.find.mockReturnValue({ select: () => ({ lean: async () => [{ _id: CELLAR, name: 'Home' }] }) });
  CellarValueSnapshot.find.mockReturnValue({ sort: () => ({ lean: async () => snapshots }) });
  // The day's rates: 1 USD = 11 NOK on the newer week, 10 NOK on the older.
  getSnapshotsForDates.mockResolvedValue(new Map([
    ['2026-11-01', { USD: 1, NOK: 10 }],
    ['2026-12-06', { USD: 1, NOK: 11 }],
  ]));
  getOrCreateDailySnapshot.mockResolvedValue({ rates: { USD: 1, NOK: 12 } });
}

beforeEach(() => jest.clearAllMocks());

test('a snapshot with figures in every currency is shown as stored, in the member\'s currency', async () => {
  setup([{
    cellar: CELLAR, date: '2026-12-06', bottleCount: 3,
    totalValue: 50, replacementValue: 60,
    paidIn: { USD: 50, NOK: 450 }, estimatedIn: { USD: 60, NOK: 660 },
  }]);

  const { status, body } = await getValueHistory();

  expect(status).toBe(200);
  const [point] = body.valueHistory.snapshots;
  expect(body.valueHistory.currency).toBe('NOK');
  expect(point.totalValue).toBe(450); // not 50 × 11
  expect(point.replacementValue).toBe(660);
  expect(point.cellars[0].value).toBe(450);
});

test('an older snapshot with USD only converts at the rates of its own day', async () => {
  setup([
    { cellar: CELLAR, date: '2026-11-01', bottleCount: 3, totalValue: 50, replacementValue: 60 },
    {
      cellar: CELLAR, date: '2026-12-06', bottleCount: 3, totalValue: 50, replacementValue: 60,
      paidIn: { USD: 50, NOK: 450 }, estimatedIn: { USD: 60, NOK: 660 },
    },
  ]);

  const { body } = await getValueHistory();

  const [older, newer] = body.valueHistory.snapshots;
  expect(older.totalValue).toBe(500); // 50 USD at that day's 10 NOK
  expect(older.replacementValue).toBe(600);
  expect(newer.totalValue).toBe(450);
  expect(body.valueHistory.latestTotal).toBe(450);
});
