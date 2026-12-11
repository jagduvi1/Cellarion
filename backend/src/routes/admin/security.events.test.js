/**
 * GET /api/admin/security/events: what the security watch
 * (services/securityWatch) reported, for the admin area.
 *
 * WHY THIS TEST EXISTS:
 * The list names staff accounts and what was done with them, so only an admin
 * may read it. A read that fails must answer, not hang.
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../../models/User', () => ({
  findById: jest.fn(),
  exists: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../services/securityAlertJob', () => ({ getSecuritySummary: jest.fn() }));
jest.mock('../../services/securityWatch', () => ({ listSecurityEvents: jest.fn() }));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const User = require('../../models/User');
const { listSecurityEvents } = require('../../services/securityWatch');
const router = require('./security');

const ADMIN_ID = '64b000000000000000000001';
const token = (roles) => jwt.sign({ id: ADMIN_ID, roles }, 'test-secret');

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin/security', router);
  app.use((_err, _req, res, _next) => res.status(500).json({ error: 'Internal server error' }));
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });
beforeEach(() => { jest.clearAllMocks(); User.exists.mockResolvedValue(true); });

const call = (roles) => fetch(`${baseUrl}/api/admin/security/events`, {
  headers: roles ? { Authorization: `Bearer ${token(roles)}` } : {},
});

const LIST = {
  days: 30,
  events: [{ kind: 'roles_changed', at: '2026-03-01T10:04:00.000Z', title: 'account roles changed', text: 'The roles of "mia" changed from user to user, admin, by "anna".' }],
  emailed: { mailConfigured: true, contactEmailSet: true },
};

test('an admin reads the events and whether they are emailed', async () => {
  listSecurityEvents.mockResolvedValue(LIST);

  const res = await call(['admin']);

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(LIST);
});

test.each([[['user']], [['somm']], [['moderator']]])('roles %j cannot read them', async (roles) => {
  expect((await call(roles)).status).toBe(403);
  expect(listSecurityEvents).not.toHaveBeenCalled();
});

test('without a session it is refused', async () => {
  expect((await call(null)).status).toBe(401);
  expect(listSecurityEvents).not.toHaveBeenCalled();
});

test('a read that fails answers with an error', async () => {
  listSecurityEvents.mockRejectedValue(new Error('buffering timed out'));

  const res = await call(['admin']);

  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: 'Internal server error' });
});
