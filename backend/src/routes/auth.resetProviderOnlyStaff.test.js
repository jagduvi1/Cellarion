/**
 * The password-reset flow never ADDS a password to a staff account that signs
 * in with a provider only.
 *
 * Staff: an account that holds a role beyond the member's, or the super
 * admin's (SUPER_ADMIN_EMAIL). Provider only: no password of its own and at
 * least one linked sign-in that the install offers now (utils/staffAccount).
 * For such an account /forgot-password answers as for an unknown address,
 * stores and sends nothing, and writes an audit row after its answer;
 * /reset-password answers a link the account still holds like an invalid one
 * and removes it. Staff with a password of their own, staff whose linked
 * sign-in the install no longer offers, and every member (also one who signs
 * in with a provider only), keep the flow as it is.
 *
 * Real User documents (the model's own token methods), no database: the
 * queries the routes make are stood in for, and the read /forgot-password
 * decides from returns only the fields it asks for.
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/authTokens', () => ({
  issueTokens: jest.fn(async () => 'access-token'),
  clearRefreshCookie: jest.fn(),
  clientHint: () => 'test',
  resolveRefreshSession: jest.fn(),
  removeSession: jest.fn(),
  revokeAllSessions: jest.fn(),
  sessionForCookie: jest.fn(),
  hashRefreshToken: jest.fn(),
  COOKIE_SECURE: false,
}));
jest.mock('../services/mailgun', () => ({
  EMAIL_VERIFICATION_ENABLED: true,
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
  indexDiscussion: jest.fn(),
  removeDiscussion: jest.fn(), fullSync: jest.fn(), fullSyncDiscussions: jest.fn(),
}));
jest.mock('../utils/clientIp', () => {
  let n = 0;
  return { rateLimitKey: () => `test-key-${n++}`, getClientIp: () => '127.0.0.1' };
});

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const mailgun = require('../services/mailgun');
const { logAudit } = require('../services/audit');
const { revokeAllSessions, clearRefreshCookie } = require('../services/authTokens');
const { revokeOAuthConnectionsForUser } = require('../services/mcpOAuth');
const authRouter = require('./auth');

const SUPER_ADMIN = 'boss@example.com';
const REFUSED = 'auth.password_reset.refused';
const NEW_PASSWORD = 'N3w-Password!long';
const ISSUER = 'https://id.example.com';
const GOOGLE = { provider: 'google', providerId: 'g-1' };
const OIDC = { provider: 'oidc', providerId: 's-1', issuer: ISSUER };
// What /forgot-password may read to decide, and how it asks for it.
const DECISION_FIELDS = 'username email roles password authProviders';

// The settings that make this install offer Google and OIDC sign-in.
const SSO_SETTINGS = {
  GOOGLE_CLIENT_ID: 'google-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  OIDC_CLIENT_ID: 'oidc-id',
  OIDC_CLIENT_SECRET: 'oidc-secret',
  OIDC_ISSUER: ISSUER,
  OIDC_AUTHORIZATION_URL: `${ISSUER}/authorize`,
  OIDC_TOKEN_URL: `${ISSUER}/token`,
  OIDC_USERINFO_URL: `${ISSUER}/userinfo`,
};

// Every kind of staff account, by what makes it staff.
const STAFF = [
  ['an admin', { username: 'anna', roles: ['user', 'admin'] }],
  ['a sommelier', { username: 'sam', roles: ['somm'] }],
  ['a moderator', { username: 'mo', roles: ['user', 'moderator'] }],
  ['the super admin (by address alone)', { username: 'boss', email: SUPER_ADMIN, roles: ['user'] }],
];

const byEmail = new Map();
const byId = new Map();
const byResetHash = new Map();
let server;
let baseUrl;
const savedEnv = {};
// Whether the answer had been sent when each audit row was written.
let answeredBeforeAudit;

// The plain data a narrow read returns: the fields asked for, and the id.
const narrow = (doc, fields) => {
  const all = doc.toObject();
  return Object.fromEntries(['_id', ...fields.split(' ')].filter((f) => f in all).map((f) => [f, all[f]]));
};

beforeAll((done) => {
  for (const key of ['SUPER_ADMIN_EMAIL', ...Object.keys(SSO_SETTINGS)]) savedEnv[key] = process.env[key];
  jest.spyOn(User, 'findOne').mockImplementation(async (query, fields, options) => {
    if (query && query.email) {
      const doc = byEmail.get(query.email);
      if (!doc) return null;
      return options && options.lean ? narrow(doc, fields) : doc;
    }
    if (query && query.passwordResetTokenHash) return byResetHash.get(query.passwordResetTokenHash) || null;
    return null;
  });
  jest.spyOn(User, 'findById').mockImplementation(async (id) => byId.get(String(id)) || null);
  jest.spyOn(User, 'updateOne').mockImplementation(async () => ({ matchedCount: 0, modifiedCount: 0 }));
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  server.closeAllConnections();
  server.close(done);
});
beforeEach(() => {
  jest.clearAllMocks();
  byEmail.clear();
  byId.clear();
  byResetHash.clear();
  // Read trimmed and in lower case, as the super-admin area reads it.
  process.env.SUPER_ADMIN_EMAIL = ' Boss@Example.com ';
  Object.assign(process.env, SSO_SETTINGS);
  answeredBeforeAudit = [];
  logAudit.mockImplementation((req) => { answeredBeforeAudit.push(req.res.writableEnded); });
});

// A real User document that the routes find by its address; its save is recorded, not run.
function account({ username, email = `${username}@example.com`, roles = ['user'], password, providers = [] }) {
  const doc = new User({ username, email, roles, password, authProviders: providers, emailVerified: true });
  doc.save = jest.fn(async () => doc);
  jest.spyOn(doc, 'setPasswordResetToken');
  byEmail.set(email, doc);
  byId.set(String(doc._id), doc);
  return doc;
}

// The account holds a reset link that is still good; returns the link's token.
function holdsResetLink(doc) {
  const token = doc.setPasswordResetToken();
  doc.setPasswordResetToken.mockClear();
  byResetHash.set(doc.passwordResetTokenHash, doc);
  return token;
}

const post = (path, body, headers = {}) => fetch(`${baseUrl}/api/auth${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});
const signedInAs = (doc) => ({
  Authorization: `Bearer ${jwt.sign({ id: String(doc._id), roles: doc.roles }, 'test-secret', { algorithm: 'HS256', expiresIn: '1h' })}`,
});
const answer = async (res) => ({ status: res.status, body: await res.json() });
const auditActions = () => logAudit.mock.calls.map(([, action]) => action);
const noEmailWasSent = () => {
  for (const send of Object.values(mailgun)) {
    if (jest.isMockFunction(send)) expect(send).not.toHaveBeenCalled();
  }
};

describe('forgot-password', () => {
  test.each(STAFF)('%s who signs in with a provider only gets the answer of an unknown address: no link stored, no email, an audit row', async (_who, fields) => {
    const staff = account({ ...fields, providers: [GOOGLE] });
    const unknown = await answer(await post('/forgot-password', { email: 'nobody@example.com' }));
    jest.clearAllMocks();

    const refused = await answer(await post('/forgot-password', { email: staff.email }));

    expect(refused).toEqual(unknown);
    expect(refused.status).toBe(200);
    expect(staff.setPasswordResetToken).not.toHaveBeenCalled();
    expect(staff.save).not.toHaveBeenCalled();
    expect(staff.passwordResetTokenHash).toBeNull();
    expect(staff.passwordResetExpiresAt).toBeNull();
    noEmailWasSent();
    expect(logAudit).toHaveBeenCalledTimes(1);
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), REFUSED,
      { type: 'user', id: staff._id },
      { username: staff.username, reason: 'staff_provider_only', step: 'request' });
  });

  test('a provider other than Google, or several providers, are a provider-only sign-in too', async () => {
    const oidc = account({ username: 'olga', roles: ['admin'], providers: [OIDC] });
    const both = account({ username: 'bo', roles: ['somm'], providers: [GOOGLE, OIDC] });
    for (const staff of [oidc, both]) {
      expect((await post('/forgot-password', { email: staff.email })).status).toBe(200);
      expect(staff.setPasswordResetToken).not.toHaveBeenCalled();
    }
    noEmailWasSent();
    expect(auditActions()).toEqual([REFUSED, REFUSED]);
  });

  test('before its answer the refusal does what the unknown-address answer does: the same narrow read and one write that matches no account', async () => {
    const staff = account({ username: 'anna', roles: ['admin'], providers: [GOOGLE] });

    await post('/forgot-password', { email: 'nobody@example.com' });
    const forUnknown = { reads: User.findOne.mock.calls.slice(), writes: User.updateOne.mock.calls.length };
    User.findOne.mockClear();
    User.updateOne.mockClear();
    await post('/forgot-password', { email: staff.email });

    expect(forUnknown.reads).toEqual([[{ email: 'nobody@example.com' }, DECISION_FIELDS, { lean: true }]]);
    expect(User.findOne.mock.calls).toEqual([[{ email: staff.email }, DECISION_FIELDS, { lean: true }]]);
    expect(forUnknown.writes).toBe(1);
    expect(User.updateOne).toHaveBeenCalledTimes(1);
    expect(String(User.updateOne.mock.calls[0][0]._id)).not.toBe(String(staff._id));
    // The whole account is loaded only to store a link.
    expect(User.findById).not.toHaveBeenCalled();
  });

  test('the audit row of a refusal is written after the answer has been sent', async () => {
    const staff = account({ username: 'anna', roles: ['admin'], providers: [GOOGLE] });

    await post('/forgot-password', { email: staff.email });

    expect(auditActions()).toEqual([REFUSED]);
    expect(answeredBeforeAudit).toEqual([true]);
  });

  test('a linked sign-in the install no longer offers does not count: that staff account gets the link', async () => {
    const googleOnly = account({ username: 'anna', roles: ['admin'], providers: [GOOGLE] });
    const otherIssuer = account({ username: 'olga', roles: ['somm'], providers: [{ ...OIDC, issuer: 'https://old.example.com' }] });
    const boss = account({ username: 'boss', email: SUPER_ADMIN, providers: [OIDC] });
    delete process.env.GOOGLE_CLIENT_SECRET; // Google is not offered
    delete process.env.OIDC_TOKEN_URL; // neither is OIDC

    for (const staff of [googleOnly, otherIssuer, boss]) {
      expect((await post('/forgot-password', { email: staff.email })).status).toBe(200);
      expect(staff.setPasswordResetToken).toHaveBeenCalledTimes(1);
      expect(staff.save).toHaveBeenCalledTimes(1);
      expect(mailgun.sendPasswordResetEmail).toHaveBeenCalledWith(staff.email, staff.username, expect.any(String));
    }
    expect(auditActions()).toEqual(Array(3).fill('auth.password_reset_requested'));
  });

  test('an OIDC sign-in of another issuer than the configured one does not count either', async () => {
    const staff = account({ username: 'olga', roles: ['admin'], providers: [{ ...OIDC, issuer: 'https://old.example.com' }] });

    expect((await post('/forgot-password', { email: staff.email })).status).toBe(200);

    expect(staff.setPasswordResetToken).toHaveBeenCalledTimes(1);
    expect(auditActions()).toEqual(['auth.password_reset_requested']);
  });

  test.each(STAFF)('%s with a password of their own still gets the link, with or without a linked provider', async (_who, fields) => {
    for (const providers of [[], [GOOGLE]]) {
      jest.clearAllMocks();
      const staff = account({ ...fields, password: 'Their-0wn-Password!', providers });

      expect((await post('/forgot-password', { email: staff.email })).status).toBe(200);

      expect(staff.setPasswordResetToken).toHaveBeenCalledTimes(1);
      expect(staff.save).toHaveBeenCalledTimes(1);
      expect(mailgun.sendPasswordResetEmail).toHaveBeenCalledWith(staff.email, staff.username, expect.any(String));
      expect(auditActions()).toEqual(['auth.password_reset_requested']);
    }
  });

  test('a member who signs in with a provider only still gets the link that sets a first password', async () => {
    const member = account({ username: 'mia', providers: [GOOGLE] });

    expect((await post('/forgot-password', { email: member.email })).status).toBe(200);

    expect(member.setPasswordResetToken).toHaveBeenCalledTimes(1);
    expect(member.save).toHaveBeenCalledTimes(1);
    expect(mailgun.sendPasswordResetEmail).toHaveBeenCalledWith('mia@example.com', 'mia', expect.any(String));
    expect(auditActions()).toEqual(['auth.password_reset_requested']);
  });

  test('a member with a password still gets the link', async () => {
    const member = account({ username: 'max', password: 'Their-0wn-Password!' });

    expect((await post('/forgot-password', { email: member.email })).status).toBe(200);

    expect(mailgun.sendPasswordResetEmail).toHaveBeenCalledWith('max@example.com', 'max', expect.any(String));
    expect(auditActions()).toEqual(['auth.password_reset_requested']);
  });
});

describe('reset-password', () => {
  test.each(STAFF)('a link held by %s who signs in with a provider only is answered like an invalid link, sets no password and is removed', async (_who, fields) => {
    const staff = account({ ...fields, providers: [GOOGLE] });
    const token = holdsResetLink(staff);
    const invalid = await answer(await post('/reset-password', { token: 'no-such-link', password: NEW_PASSWORD }));
    jest.clearAllMocks();

    const refused = await answer(await post('/reset-password', { token, password: NEW_PASSWORD }));

    expect(refused).toEqual(invalid);
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('reset_token_invalid');
    expect(staff.password).toBeUndefined();
    expect(staff.save).not.toHaveBeenCalled();
    expect(User.updateOne).toHaveBeenCalledTimes(1);
    expect(User.updateOne).toHaveBeenCalledWith(
      { _id: staff._id },
      { $set: { passwordResetTokenHash: null, passwordResetExpiresAt: null } });
    expect(revokeAllSessions).not.toHaveBeenCalled();
    expect(revokeOAuthConnectionsForUser).not.toHaveBeenCalled();
    expect(clearRefreshCookie).not.toHaveBeenCalled();
    noEmailWasSent();
    expect(logAudit).toHaveBeenCalledTimes(1);
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), REFUSED,
      { type: 'user', id: staff._id },
      { username: staff.username, reason: 'staff_provider_only', step: 'link' });
  });

  test('an account given its role after it was sent the link is held to the rule: the link sets nothing', async () => {
    const member = account({ username: 'newly', providers: [GOOGLE] });
    const token = holdsResetLink(member);
    member.roles = ['user', 'admin'];

    const res = await post('/reset-password', { token, password: NEW_PASSWORD });

    expect(res.status).toBe(400);
    expect(member.password).toBeUndefined();
    expect(member.save).not.toHaveBeenCalled();
    expect(auditActions()).toEqual([REFUSED]);
  });

  test('a link that has run out on such an account gets the invalid-link answer, with nothing written', async () => {
    const staff = account({ username: 'anna', roles: ['admin'], providers: [GOOGLE] });
    const token = holdsResetLink(staff);
    staff.passwordResetExpiresAt = new Date(Date.now() - 1000);

    const res = await post('/reset-password', { token, password: NEW_PASSWORD });

    expect(res.status).toBe(400);
    expect(staff.password).toBeUndefined();
    expect(staff.save).not.toHaveBeenCalled();
    expect(User.updateOne).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });

  test('a staff account whose linked sign-in the install no longer offers sets a first password with its link', async () => {
    const staff = account({ username: 'anna', roles: ['admin'], providers: [GOOGLE] });
    const token = holdsResetLink(staff);
    delete process.env.GOOGLE_CLIENT_ID;

    const res = await post('/reset-password', { token, password: NEW_PASSWORD });

    expect(res.status).toBe(200);
    expect(staff.password).toBe(NEW_PASSWORD);
    expect(staff.save).toHaveBeenCalledTimes(1);
    expect(auditActions()).toEqual(['auth.password_reset']);
  });

  test.each(STAFF)('%s with a password of their own still resets it', async (_who, fields) => {
    const staff = account({ ...fields, password: 'Their-0wn-Password!', providers: [GOOGLE] });
    const token = holdsResetLink(staff);

    const res = await post('/reset-password', { token, password: NEW_PASSWORD });

    expect(res.status).toBe(200);
    expect(staff.password).toBe(NEW_PASSWORD);
    expect(staff.passwordResetTokenHash).toBeNull();
    expect(staff.save).toHaveBeenCalledTimes(1);
    expect(revokeAllSessions).toHaveBeenCalledWith(staff);
    expect(auditActions()).toEqual(['auth.password_reset']);
  });

  test('a member who signs in with a provider only still sets a first password', async () => {
    const member = account({ username: 'mia', providers: [GOOGLE] });
    const token = holdsResetLink(member);

    const res = await post('/reset-password', { token, password: NEW_PASSWORD });

    expect(res.status).toBe(200);
    expect(member.password).toBe(NEW_PASSWORD);
    expect(member.passwordResetTokenHash).toBeNull();
    expect(member.save).toHaveBeenCalledTimes(1);
    expect(auditActions()).toEqual(['auth.password_reset']);
  });
});

describe('change-password', () => {
  const body = { currentPassword: 'Any-0ld-Password!', newPassword: NEW_PASSWORD };

  test('a staff account that signs in with a provider only is told that no password can be added, not to set one', async () => {
    const staff = account({ username: 'anna', roles: ['admin'], providers: [GOOGLE] });

    const { status, body: answered } = await answer(await post('/change-password', body, signedInAs(staff)));

    expect([status, answered.code]).toEqual([403, 'no_password']);
    expect(answered.error).toMatch(/no password can be added/i);
    expect(answered.error).not.toMatch(/set a password/i);
    expect(staff.password).toBeUndefined();
  });

  test('a member who signs in with a provider only is still pointed to "Set a password"', async () => {
    const member = account({ username: 'mia', providers: [GOOGLE] });

    const { status, body: answered } = await answer(await post('/change-password', body, signedInAs(member)));

    expect([status, answered.code]).toEqual([403, 'no_password']);
    expect(answered.error).toMatch(/set a password/i);
  });
});
