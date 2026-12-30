/**
 * PUT /api/admin/wine-requests/:id/reject: what happens to the bottles.
 *
 * WHY THIS TEST EXISTS: import paths create bottles with `pendingWineRequest`
 * instead of `wineDefinition`, and the request holds the only name such a
 * bottle has. A decline that took the bottles off the request left them as
 * "Unknown wine" in the cellar. This suite pins: a declined request keeps its
 * bottles, their count is reported (response + audit log), their owners' data
 * version moves, and the member is told where the bottles are.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../../models/WineRequest', () => ({ findById: jest.fn(), findOneAndUpdate: jest.fn(), exists: jest.fn(), updateOne: jest.fn() }));
jest.mock('../../models/WineDefinition', () => {
  const ctor = jest.fn();
  ctor.findById = jest.fn();
  ctor.findOne = jest.fn();
  return ctor;
});
jest.mock('../../models/Bottle', () => ({ distinct: jest.fn(), countDocuments: jest.fn(), updateMany: jest.fn() }));
jest.mock('../../models/Country', () => ({ findById: jest.fn() }));
jest.mock('../../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
jest.mock('../../services/search', () => ({ indexWine: jest.fn() }));
jest.mock('../../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('../../services/dataVersion', () => ({ bumpDataVersion: jest.fn(), bumpWineOwners: jest.fn() }));
jest.mock('../../services/notifications', () => ({ createNotification: jest.fn() }));
jest.mock('../../utils/cellarCred', () => ({ incrementCred: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../utils/vintageProfile', () => ({ ensurePendingVintageProfile: jest.fn() }));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const WineRequest = require('../../models/WineRequest');
const Bottle = require('../../models/Bottle');
const { logAudit } = require('../../services/audit');
const { bumpDataVersion } = require('../../services/dataVersion');
const { createNotification } = require('../../services/notifications');
const wineRequestsRouter = require('./wineRequests');

const ADMIN_ID = '64b000000000000000000001';
const REQUEST_ID = '64b000000000000000000002';
const adminToken = () => jwt.sign({ id: ADMIN_ID, roles: ['admin'] }, 'test-secret');

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin/wine-requests', wineRequestsRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });

let requestDoc;
beforeEach(() => {
  jest.clearAllMocks();
  requestDoc = {
    _id: REQUEST_ID,
    status: 'pending',
    requestType: 'new_wine',
    wineName: 'Barolo del Comune',
    user: '64b000000000000000000003',
    save: jest.fn().mockResolvedValue({}),
    markModified: jest.fn(),
    populate: jest.fn().mockResolvedValue({}),
  };
  WineRequest.findById.mockResolvedValue(requestDoc);
  // The decision takes the request before it does anything (services/wineRequestOps.claimRequest).
  WineRequest.findOneAndUpdate.mockResolvedValue(requestDoc);
  WineRequest.updateOne.mockResolvedValue({});
  Bottle.countDocuments.mockResolvedValue(0);
  Bottle.distinct.mockResolvedValue([]);
});

// The owners' bottle lists show the decision: their data version must move, as
// it does on resolve, or the read caches keep the old answer for a while.
test('reject moves the data version of every owner of a bottle on the request', async () => {
  Bottle.distinct.mockResolvedValue(['64b000000000000000000003', '64b000000000000000000004']);
  Bottle.countDocuments.mockResolvedValue(2);

  const res = await reject();

  expect(res.status).toBe(200);
  expect(Bottle.distinct).toHaveBeenCalledWith('user', { pendingWineRequest: REQUEST_ID });
  expect(bumpDataVersion.mock.calls.map((c) => c[0])).toEqual(['64b000000000000000000003', '64b000000000000000000004']);
  // After the decision is stored, so no cache is filled again with the old one.
  expect(requestDoc.save.mock.invocationCallOrder[0]).toBeLessThan(bumpDataVersion.mock.invocationCallOrder[0]);
});

const reject = (body = { adminNotes: 'Not a real wine' }) =>
  fetch(`${baseUrl}/api/admin/wine-requests/${REQUEST_ID}/reject`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken()}` },
    body: JSON.stringify(body),
  });

test('a declined request keeps its bottles, which have their name from it', async () => {
  Bottle.countDocuments.mockResolvedValue(3);

  const res = await reject();
  expect(res.status).toBe(200);
  const data = await res.json();

  expect(Bottle.updateMany).not.toHaveBeenCalled();
  expect(data.bottlesKept).toBe(3);
  expect(requestDoc.status).toBe('rejected');
  expect(requestDoc.save).toHaveBeenCalled();

  // Audit log carries the affected-bottle count.
  const audit = logAudit.mock.calls.find((c) => c[1] === 'admin.request.reject');
  expect(audit[3]).toMatchObject({ bottlesKept: 3 });

  // The user is told the reason, that the bottles stay, and what to do.
  const [, , , message] = createNotification.mock.calls[0];
  expect(message).toContain('Not a real wine');
  expect(message).toContain('3 bottles');
  expect(message).toContain('Change wine…');
});

test('the answer holds the request, and a count of zero when no bottle is on it', async () => {
  const res = await reject();
  const data = await res.json();

  expect(res.status).toBe(200);
  expect(data.wineRequest).toBeDefined();
  expect(data.bottlesKept).toBe(0);
  // Nothing about bottles in the notification when there are none.
  const [, , , message] = createNotification.mock.calls[0];
  expect(message).not.toContain('bottle');
});

test('grape suggestions never touch bottles (no pendingWineRequest can reference them)', async () => {
  requestDoc.requestType = 'grape_suggestion';

  const res = await reject();
  expect(res.status).toBe(200);
  expect(Bottle.countDocuments).not.toHaveBeenCalled();
});

test('a non-pending request is refused before any bottle is read', async () => {
  requestDoc.status = 'rejected';

  const res = await reject();
  expect(res.status).toBe(400);
  expect(Bottle.countDocuments).not.toHaveBeenCalled();
});

test('missing adminNotes is refused before any bottle is read', async () => {
  const res = await reject({});
  expect(res.status).toBe(400);
  expect(Bottle.countDocuments).not.toHaveBeenCalled();
});

test('a failed read of the bottles leaves the request pending, to be decided again', async () => {
  Bottle.countDocuments.mockRejectedValue(new Error('connection reset'));

  const res = await reject();
  expect(res.status).toBe(500);
  expect(requestDoc.save).not.toHaveBeenCalled();
  expect(requestDoc.status).toBe('pending');
  expect(createNotification).not.toHaveBeenCalled();
});

test.each([
  ['a number', 5],
  ['an object', { $gt: '' }],
  ['a list', ['spam']],
])('admin notes that are %s are refused like missing ones, not answered with a 500', async (name, adminNotes) => {
  const res = await reject({ adminNotes });
  expect(res.status).toBe(400);
  expect((await res.json()).error).toBe('Admin notes are required when rejecting a request');
});

// A reject must not run beside a resolve that is at work on the same request.
test('a reject while another decision holds the request: 409, and nothing is decided', async () => {
  WineRequest.findOneAndUpdate.mockResolvedValue(null);
  WineRequest.exists.mockResolvedValue({ _id: REQUEST_ID });
  const res = await reject();

  expect(res.status).toBe(409);
  expect((await res.json()).error).toMatch(/Someone else is deciding this wine request/);
  expect(Bottle.updateMany).not.toHaveBeenCalled();
  expect(requestDoc.save).not.toHaveBeenCalled();
});

test('a reject that goes through clears the claim with the decision', async () => {
  const res = await reject();
  expect(res.status).toBe(200);
  expect(requestDoc.status).toBe('rejected');
  expect(requestDoc.claimedAt).toBeNull();
});
