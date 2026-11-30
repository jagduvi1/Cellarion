/**
 * POST /api/auth/demo-login on an install that switched the demo off
 * (DEMO_ENABLED=false, config/demo).
 *
 * WHY THIS TEST EXISTS:
 * A private install decides who gets in. With the demo off nobody may be given
 * a throwaway account, and the refusal must carry a code the app can
 * translate. An install that never set the variable keeps its demo, also when
 * docker-compose passes the unset variable as an empty string.
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../models/User', () => {
  function User() {}
  User.BCRYPT_COST = 12;
  return User;
});
jest.mock('../services/authTokens', () => ({
  issueTokens: jest.fn(async () => 'access-token'),
  clearRefreshCookie: jest.fn(),
  clientHint: () => 'test',
  resolveRefreshSession: jest.fn(),
  removeSession: jest.fn(),
  revokeAllSessions: jest.fn(),
  sessionForCookie: jest.fn(),
  hashRefreshToken: jest.fn(),
}));
jest.mock('../services/mailgun', () => ({
  EMAIL_VERIFICATION_ENABLED: false,
  sendVerificationEmail: jest.fn().mockResolvedValue(undefined),
  sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined),
  sendAccountLockoutAlert: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/pendingShares', () => ({ resolvePendingShares: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/mcpOAuth', () => ({ revokeOAuthConnectionsForUser: jest.fn().mockResolvedValue(0) }));
jest.mock('../services/demoAccount', () => ({ createDemoAccountWithinCeiling: jest.fn() }));
// Every request in a test comes from one visitor, so the per-visitor allowance
// (demo.createMax) is what a counted attempt would use up.
let mockVisitor;
jest.mock('../utils/clientIp', () => ({ rateLimitKey: () => mockVisitor, getClientIp: () => '127.0.0.1' }));

const express = require('express');
const http = require('http');
const { createDemoAccountWithinCeiling } = require('../services/demoAccount');
const { logAudit } = require('../services/audit');
const rateLimitsConfig = require('../config/rateLimits');
const authRouter = require('./auth');

const saved = process.env.DEMO_ENABLED;
let server;
let baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => {
  if (saved === undefined) delete process.env.DEMO_ENABLED;
  else process.env.DEMO_ENABLED = saved;
  server.closeAllConnections();
  server.close(done);
});
beforeEach(() => {
  jest.clearAllMocks();
  createDemoAccountWithinCeiling.mockResolvedValue({
    _id: 'demo-1',
    demoExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    toJSON: () => ({ id: 'demo-1', isDemo: true }),
  });
});

const tryDemo = () => fetch(`${baseUrl}/api/auth/demo-login`, { method: 'POST' });

test('with the demo switched off nobody gets a demo account, and the refusal is not counted against the visitor', async () => {
  mockVisitor = 'visitor-on-a-closed-install';
  process.env.DEMO_ENABLED = 'false';
  const allowance = rateLimitsConfig.get().demo.createMax;

  for (let attempt = 0; attempt < allowance + 2; attempt += 1) {
    const res = await tryDemo();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'The demo is switched off on this server.', code: 'demo_disabled' });
  }
  expect(createDemoAccountWithinCeiling).not.toHaveBeenCalled();
  expect(logAudit).not.toHaveBeenCalled();

  // Switched on again, the same visitor still has the whole allowance.
  delete process.env.DEMO_ENABLED;
  for (let attempt = 0; attempt < allowance; attempt += 1) {
    expect((await tryDemo()).status).toBe(201);
  }
  expect((await tryDemo()).status).toBe(429);
});

test('an install that never set DEMO_ENABLED keeps its demo: an empty value is not "off"', async () => {
  mockVisitor = 'visitor-on-an-open-install';
  process.env.DEMO_ENABLED = '';

  const res = await tryDemo();

  expect(res.status).toBe(201);
  expect(await res.json()).toMatchObject({ token: 'access-token', persistent: false });
  expect(createDemoAccountWithinCeiling).toHaveBeenCalledTimes(1);
});
