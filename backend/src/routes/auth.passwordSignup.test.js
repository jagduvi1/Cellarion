/**
 * POST /api/auth/register on an install that switched password sign-up off
 * (PASSWORD_SIGNUP_ENABLED=false, per the agreement on #2100).
 *
 * WHY THIS TEST EXISTS:
 * A private install decides who gets in. With the switch off, /register must
 * answer 403 with a translatable code and must not create the account — while
 * an install that never set the variable (or set it empty, as docker-compose
 * does for unset vars) keeps open sign-up. SSO is unaffected: the switch is
 * only read by /register and by /sso/providers (which reports it), never by
 * the OAuth callback routes.
 */
process.env.JWT_SECRET = 'test-secret';

const mockCreated = [];
jest.mock('../models/User', () => {
  function User(doc) { Object.assign(this, doc); this._id = 'u-new'; mockCreated.push(this); }
  User.prototype.save = jest.fn(async function save() { return this; });
  User.prototype.toJSON = function toJSON() { return { id: this._id, username: this.username }; };
  User.findOne = jest.fn(async () => null);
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
jest.mock('../services/search', () => ({
  initialize: jest.fn(), getIsAvailable: () => false, search: async () => ({ ids: [] }),
  searchDiscussions: async () => ({ ids: [] }),
  indexWine: jest.fn(), removeWine: jest.fn(),
  indexDiscussion: jest.fn(), removeDiscussion: jest.fn(),
  fullSync: jest.fn(), fullSyncDiscussions: jest.fn(),
}));
jest.mock('../utils/clientIp', () => {
  let n = 0;
  return { rateLimitKey: () => `test-key-${n++}`, getClientIp: () => '127.0.0.1' };
});

const express = require('express');
const http = require('http');
const authRouter = require('./auth');
const oauthRouter = require('./oauth');

const saved = process.env.PASSWORD_SIGNUP_ENABLED;
let server;
let baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  app.use('/api/auth', oauthRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => {
  if (saved === undefined) delete process.env.PASSWORD_SIGNUP_ENABLED;
  else process.env.PASSWORD_SIGNUP_ENABLED = saved;
  server.closeAllConnections();
  server.close(done);
});
beforeEach(() => { jest.clearAllMocks(); mockCreated.length = 0; });

const register = () => fetch(`${baseUrl}/api/auth/register`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    username: 'anna', email: 'anna@example.com', password: 'Correct-horse-9',
    consentPrivacyPolicy: true, consentDataProcessing: true,
  }),
});
const providers = () => fetch(`${baseUrl}/api/auth/sso/providers`).then((r) => r.json());

test('switch off: /register answers 403 password_signup_disabled and creates nothing', async () => {
  process.env.PASSWORD_SIGNUP_ENABLED = 'false';
  const res = await register();
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({
    error: 'Password sign-up is disabled on this server.',
    code: 'password_signup_disabled',
  });
  expect(mockCreated).toHaveLength(0);
});

test('switch off: /sso/providers reports passwordSignup:false so the login page can fall back', async () => {
  process.env.PASSWORD_SIGNUP_ENABLED = 'false';
  expect(await providers()).toMatchObject({ passwordSignup: false });
});

test('unset or empty keeps open sign-up, and providers reports passwordSignup:true', async () => {
  delete process.env.PASSWORD_SIGNUP_ENABLED;
  expect((await register()).status).not.toBe(403);
  expect(await providers()).toMatchObject({ passwordSignup: true });

  process.env.PASSWORD_SIGNUP_ENABLED = ''; // what docker-compose passes for an unset var
  expect((await register()).status).not.toBe(403);
  expect(await providers()).toMatchObject({ passwordSignup: true });
});
