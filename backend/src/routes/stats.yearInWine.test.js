/**
 * GET /api/stats/year-in-wine — the route and the real services/yearInWine,
 * with the models mocked: the year is parsed from the query, a year that is
 * not one is a 400 before anything is read, and the answer carries the
 * member's currency.
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/Cellar', () => ({ find: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn() }));
jest.mock('../models/CellarValueSnapshot', () => ({}));
jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn() }));
jest.mock('../services/statsService', () => ({ computeOverview: jest.fn(), buildEmptyStats: jest.fn() }));
jest.mock('../utils/exchangeRates', () => ({
  getOrCreateDailySnapshot: jest.fn(async () => ({ rates: { USD: 1, SEK: 10 } })),
  getSnapshotsForDates: jest.fn(),
  getRatesForDays: jest.fn(async () => new Map()),
  convertCurrency: jest.fn((amount) => amount),
}));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const statsRouter = require('./stats');

const USER = '64b000000000000000000001';

function get(path) {
  const app = express();
  app.use('/api/stats', statsRouter);
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const req = http.request({
        port: server.address().port, path, method: 'GET',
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

beforeEach(() => {
  jest.clearAllMocks();
  User.findById.mockImplementation(() => ({ select: () => ({ lean: async () => ({ preferences: { currency: 'sek' } }) }) }));
  Cellar.find.mockReturnValue({ select: () => ({ lean: async () => [{ _id: 'c1' }] }) });
  const chain = { populate: () => chain, select: () => chain, lean: async () => [] };
  Bottle.find.mockReturnValue(chain);
});

test('a year that is not a year is a 400 before anything is read', async () => {
  for (const year of ['20x5', '1999', '3000', '2026.5']) {
    const res = await get(`/api/stats/year-in-wine?year=${year}`);
    expect([year, res.status]).toEqual([year, 400]);
    expect(res.body.error).toMatch(/^year must be a whole year from 2000 to \d{4}$/);
  }
  expect(User.findById).not.toHaveBeenCalled();
  expect(Bottle.find).not.toHaveBeenCalled();
});

test('the year asked for is the one read, in the member\'s currency', async () => {
  const res = await get('/api/stats/year-in-wine?year=2025&tz=Europe/Stockholm');
  expect(res.status).toBe(200);
  expect(res.body.yearInWine).toMatchObject({ year: 2025, level: 'none', currency: 'SEK' });
  // The read covers 2025 on a Stockholm clock (from 23:00 UTC on 31 December)
  // and 2025 as calendar days (to midnight UTC): the service keeps the year's
  // own bottles from it (services/yearInWine yearReader).
  expect(Bottle.find.mock.calls[0][0].consumedAt).toEqual({
    $gte: new Date('2024-12-31T23:00:00.000Z'), $lt: new Date('2026-01-01T00:00:00.000Z'),
  });
});

test('the running year is locked: a 400 that says when it opens, before anything is read', async () => {
  const running = new Date().getUTCFullYear();
  const res = await get(`/api/stats/year-in-wine?year=${running}`);
  expect(res.status).toBe(400);
  expect(res.body.error).toBe(`${running} is not over: its year in wine opens on 1 January ${running + 1}`);
  expect(User.findById).not.toHaveBeenCalled();
  expect(Bottle.find).not.toHaveBeenCalled();
});

test('no year is the last year that is over; a time zone the server does not know is read as UTC', async () => {
  const res = await get('/api/stats/year-in-wine?tz=Not/AZone');
  expect(res.status).toBe(200);
  const y = res.body.yearInWine.year;
  const now = new Date();
  expect(y).toBe(now.getUTCFullYear() - 1);
  expect(Bottle.find.mock.calls[0][0].consumedAt.$gte).toEqual(new Date(Date.UTC(y, 0, 1)));
});
