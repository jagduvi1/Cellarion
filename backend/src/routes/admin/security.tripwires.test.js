/**
 * /api/admin/security/tripwires: the admin's list of tripwire accounts
 * (services/tripwires).
 *
 * WHY THIS TEST EXISTS:
 * Which account is bait must stay out of the database, and the audit log is
 * in the database: the audit row of a change may hold a count, never the
 * account. Only an admin may see or change the list, and a refused change
 * must say why and write nothing.
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../../models/User', () => ({
  findById: jest.fn(),
  exists: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../services/securityAlertJob', () => ({ getSecuritySummary: jest.fn() }));
jest.mock('../../services/securityWatch', () => ({ listSecurityEvents: jest.fn() }));
jest.mock('../../services/tripwires', () => ({
  loadTripwires: jest.fn(),
  addTripwire: jest.fn(),
  removeTripwire: jest.fn(),
}));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const User = require('../../models/User');
const { logAudit } = require('../../services/audit');
const { loadTripwires, addTripwire, removeTripwire } = require('../../services/tripwires');
const router = require('./security');

const ADMIN_ID = '64b000000000000000000001';
const BAIT_ID = '64b000000000000000000009';
const token = (roles) => jwt.sign({ id: ADMIN_ID, roles }, 'test-secret');

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin/security', router);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });
beforeEach(() => { jest.clearAllMocks(); User.exists.mockResolvedValue(true); });

const call = (method, path = '', body, roles = ['admin']) => fetch(`${baseUrl}/api/admin/security/tripwires${path}`, {
  method,
  headers: { Authorization: `Bearer ${token(roles)}`, 'Content-Type': 'application/json' },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

const ONE = { accounts: [{ id: BAIT_ID, username: 'ops-backup-7f3', setAt: '2026-03-01T10:00:00.000Z' }], lost: 0 };

test('GET lists the tripwire accounts and how many are lost', async () => {
  loadTripwires.mockResolvedValue({ ...ONE, lost: 1 });

  const res = await call('GET');

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ...ONE, lost: 1 });
});

test('POST makes an account a tripwire, and the audit row holds a count and no account', async () => {
  addTripwire.mockResolvedValue({ ok: true, ...ONE });

  const res = await call('POST', '', { username: 'ops-backup-7f3' });

  expect(res.status).toBe(201);
  expect(await res.json()).toEqual(ONE);
  expect(addTripwire).toHaveBeenCalledWith('ops-backup-7f3', ADMIN_ID);
  expect(logAudit).toHaveBeenCalledTimes(1);
  const [, action, resource, detail] = logAudit.mock.calls[0];
  expect(action).toBe('admin.settings.tripwires.update');
  expect(resource).toEqual({});
  expect(detail).toEqual({ accounts: 1 });
  expect(JSON.stringify([resource, detail])).not.toMatch(/ops-backup-7f3|64b000000000000000000009/);
});

test.each([
  ['invalid', 400, 'An account that holds a role cannot be a tripwire: bait must have no power'],
  ['not_found', 404, 'No account has that username'],
  ['conflict', 409, 'That account is already a tripwire'],
])('POST refused as %s answers %i with the reason and audits nothing', async (code, status, message) => {
  addTripwire.mockResolvedValue({ ok: false, code, message });

  const res = await call('POST', '', { username: 'someone' });

  expect(res.status).toBe(status);
  expect(await res.json()).toEqual({ error: message });
  expect(logAudit).not.toHaveBeenCalled();
});

test('DELETE stops watching an account and audits the count', async () => {
  removeTripwire.mockResolvedValue({ ok: true, accounts: [], lost: 0 });

  const res = await call('DELETE', `/${BAIT_ID}`);

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ accounts: [], lost: 0 });
  expect(removeTripwire).toHaveBeenCalledWith(BAIT_ID, ADMIN_ID);
  expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'admin.settings.tripwires.update', {}, { accounts: 0 });
});

test('DELETE with something that is not an account id is refused before anything is looked up', async () => {
  expect((await call('DELETE', '/not-an-id')).status).toBe(400);
  expect(removeTripwire).not.toHaveBeenCalled();
});

test('DELETE of an account that is not a tripwire is a 404', async () => {
  removeTripwire.mockResolvedValue({ ok: false, code: 'not_found', message: 'That account is not a tripwire' });

  expect((await call('DELETE', `/${BAIT_ID}`)).status).toBe(404);
  expect(logAudit).not.toHaveBeenCalled();
});

test.each([[['user']], [['somm']], [['moderator']]])('roles %j can neither see nor change the list', async (roles) => {
  expect((await call('GET', '', undefined, roles)).status).toBe(403);
  expect((await call('POST', '', { username: 'x' }, roles)).status).toBe(403);
  expect((await call('DELETE', `/${BAIT_ID}`, undefined, roles)).status).toBe(403);
  expect(loadTripwires).not.toHaveBeenCalled();
  expect(addTripwire).not.toHaveBeenCalled();
  expect(removeTripwire).not.toHaveBeenCalled();
});
