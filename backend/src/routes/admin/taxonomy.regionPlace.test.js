/**
 * PUT /api/admin/taxonomy/regions/:id with a `place`: an admin moves the dot of a region on
 * the map of the statistics, or takes it away, for example after a member's report. What
 * they decide has to outlast the checked list, which speaks on every start of the server.
 */
jest.mock('../../middleware/auth', () => ({ requireAuth: (req, res, next) => { req.user = { id: 'a1', roles: ['admin'] }; next(); }, requireAdmin: (req, res, next) => next(), requireRole: () => (req, res, next) => next() }));
jest.mock('../../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn(), error: jest.fn() } }));
jest.mock('../../services/search', () => ({ fullSync: jest.fn() }));

const http = require('http');
const express = require('express');
const mongoose = require('mongoose');
const Region = require('../../models/Region');
const { logAudit } = require('../../services/audit');

const ID = 'b'.repeat(24);
let server; let region;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/', require('./taxonomy'));
  server = http.createServer(app).listen(0, done);
});
afterAll((done) => { server.close(done); });
beforeEach(() => {
  jest.clearAllMocks();
  region = new Region({ _id: ID, name: 'Tuscany', normalizedName: 'tuscany', country: new mongoose.Types.ObjectId(), createdBy: new mongoose.Types.ObjectId(), place: { lat: 43.4, lng: 11.2, ref: 'Q1273' } });
  region.save = jest.fn(async () => { await region.validate(); });
  region.populate = jest.fn();
  jest.spyOn(Region, 'findById').mockResolvedValue(region);
});
const put = async (body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/regions/${ID}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return res.status;
};
const stored = () => { const { place, placeByHand } = region.toObject(); return [place, placeByHand]; };

test('a moved dot is the admin\'s from then on, without the source the old point had', async () => {
  expect(await put({ place: { lat: 43.32, lng: 11.33 } })).toBe(200);
  expect(stored()).toEqual([{ lat: 43.32, lng: 11.33 }, true]);
  expect(logAudit.mock.calls[0].slice(1)).toEqual(['admin.taxonomy.update', { type: 'region', id: region._id }, { name: 'Tuscany', place: { lat: 43.32, lng: 11.33 } }]);
});

test('no dot is a decision too', async () => {
  expect(await put({ place: null })).toBe(200);
  expect(stored()).toEqual([undefined, true]);
});

test('an edit that says nothing of the place leaves it to the list', async () => {
  expect(await put({ description: 'Sangiovese.' })).toBe(200);
  expect(stored()).toEqual([{ lat: 43.4, lng: 11.2, ref: 'Q1273' }, undefined]);
});

test.each([[{ lat: 91, lng: 0 }], [{ lat: 0, lng: 181 }], [{ lat: 43 }], [{ lat: '43', lng: '11' }], ['Siena'], [false]])('%j is no place, and changes nothing', async (place) => {
  expect(await put({ place })).toBe(400);
  expect(region.save).not.toHaveBeenCalled();
});
