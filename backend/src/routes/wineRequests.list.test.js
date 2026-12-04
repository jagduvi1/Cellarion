/**
 * GET /api/wine-requests — a member's own request list populates the wine it
 * was linked to. The populate is projected like a bottle list: it never names
 * who contributed the wine or carries the curation internals.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/registryBridge', () => ({}));
jest.mock('../services/accountOps', () => ({ createWineRequest: jest.fn() }));
jest.mock('../models/WineRequest', () => ({ find: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ findOne: jest.fn() }));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const WineRequest = require('../models/WineRequest');
const wineRequestsRouter = require('./wineRequests');

const USER_ID = '64b000000000000000000001';

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/wine-requests', wineRequestsRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });

test('the linked wine is populated without contributor fields, curation internals or aiProfile', async () => {
  const rows = [{ _id: 'r1', wineName: 'Blanc', status: 'resolved', linkedWineDefinition: { name: 'Blanc', producer: 'Example Estate' } }];
  const query = {};
  query.select = jest.fn(() => query);
  query.populate = jest.fn(() => query);
  query.sort = jest.fn(() => Promise.resolve(rows));
  WineRequest.find.mockReturnValue(query);

  const res = await fetch(`${baseUrl}/api/wine-requests`, {
    headers: { Authorization: `Bearer ${jwt.sign({ id: USER_ID, roles: ['user'] }, 'test-secret')}` },
  });
  expect(res.status).toBe(200);
  expect((await res.json()).requests[0].linkedWineDefinition).toEqual({ name: 'Blanc', producer: 'Example Estate' });

  const linked = query.populate.mock.calls.find(([path]) => path === 'linkedWineDefinition');
  const fields = String(linked[1] || '').split(/\s+/);
  expect(fields).toEqual(expect.arrayContaining([
    '-createdBy', '-contribution', '-createdVia', '-canary', '-identityProvenance',
    '-normalizedKey', '-canonicalKey', '-scanImage', '-aiProfile',
  ]));
});

test('the list never carries the request photos: it does not show them, and a member who contributed many wines would download every one', async () => {
  const query = {};
  query.select = jest.fn(() => query);
  query.populate = jest.fn(() => query);
  query.sort = jest.fn(() => Promise.resolve([]));
  WineRequest.find.mockReturnValue(query);

  const res = await fetch(`${baseUrl}/api/wine-requests`, {
    headers: { Authorization: `Bearer ${jwt.sign({ id: USER_ID, roles: ['user'] }, 'test-secret')}` },
  });
  expect(res.status).toBe(200);
  expect(query.select).toHaveBeenCalledWith('-image -backImage');
});

describe('the status filter', () => {
  const auth = () => ({ Authorization: `Bearer ${jwt.sign({ id: USER_ID, roles: ['user'] }, 'test-secret')}` });
  const emptyList = () => {
    const query = {};
    query.select = jest.fn(() => query);
    query.populate = jest.fn(() => query);
    query.sort = jest.fn(() => Promise.resolve([]));
    WineRequest.find.mockReset();
    WineRequest.find.mockReturnValue(query);
  };

  test('one of the four statuses filters the list', async () => {
    emptyList();
    const res = await fetch(`${baseUrl}/api/wine-requests?status=resolved`, { headers: auth() });
    expect(res.status).toBe(200);
    expect(WineRequest.find).toHaveBeenCalledWith({ user: USER_ID, status: 'resolved' });
  });

  test('no status, or an empty one, lists every request', async () => {
    emptyList();
    expect((await fetch(`${baseUrl}/api/wine-requests`, { headers: auth() })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/wine-requests?status=`, { headers: auth() })).status).toBe(200);
    expect(WineRequest.find.mock.calls).toEqual([[{ user: USER_ID }], [{ user: USER_ID }]]);
  });

  test.each([
    ['another word', 'status=approved'],
    ['an operator object', 'status[$ne]=pending'],
    ['an operator object with an allowed value', 'status[$in]=pending'],
    ['a repeated key (an array)', 'status=pending&status=rejected'],
  ])('%s is refused with a 400 and never reaches the query', async (_label, qs) => {
    emptyList();
    const res = await fetch(`${baseUrl}/api/wine-requests?${qs}`, { headers: auth() });
    expect(res.status).toBe(400);
    expect(WineRequest.find).not.toHaveBeenCalled();
  });
});
