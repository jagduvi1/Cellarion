const jwt = require('jsonwebtoken');

// Use a fixed test secret so we can sign real tokens
process.env.JWT_SECRET = 'test-secret';

// requireAuth does a demo-session existence check (User.exists) for isDemo tokens
// only; mock it so those paths are testable without a DB. Real-user tokens never
// trigger the lookup, so the mock is inert for the rest of the suite.
jest.mock('../models/User', () => ({ exists: jest.fn() }));
const User = require('../models/User');

const { requireAuth, optionalAuth, requireRole, requireNonDemo, requireSommOrAdmin, isSommOrAdmin } = require('./auth');

// ─── Helpers ────────────────────────────────────────��────────────────────────

function makeReq(overrides = {}) {
  return { headers: {}, ...overrides };
}

function makeRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json   = jest.fn().mockReturnValue(res);
  return res;
}

function signToken(payload, secret = 'test-secret', opts = {}) {
  return jwt.sign(payload, secret, { algorithm: 'HS256', expiresIn: '1h', ...opts });
}

// ─── requireAuth ─────────────────────��───────────────────────────────────────

describe('requireAuth', () => {
  test('401 when Authorization header is absent', async () => {
    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();

    await requireAuth(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('401 when header does not start with "Bearer "', async () => {
    const req = makeReq({ headers: { authorization: 'Token abc' } });
    const res = makeRes();
    const next = jest.fn();

    await requireAuth(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('401 for an invalid/malformed token', async () => {
    const req = makeReq({ headers: { authorization: 'Bearer not.a.valid.token' } });
    const res = makeRes();
    const next = jest.fn();

    await requireAuth(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: 'Invalid token' }));
  });

  test('401 for an expired token', async () => {
    const token = signToken({ id: 'u1', roles: ['user'] }, 'test-secret', { expiresIn: -1 });
    const req = makeReq({ headers: { authorization: `Bearer ${token}` } });
    const res = makeRes();
    const next = jest.fn();

    await requireAuth(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: 'Token expired' }));
  });

  test('401 when token is signed with the wrong secret', async () => {
    const token = signToken({ id: 'u1', roles: ['user'] }, 'wrong-secret');
    const req = makeReq({ headers: { authorization: `Bearer ${token}` } });
    const res = makeRes();
    const next = jest.fn();

    await requireAuth(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('attaches req.user and calls next for a valid token with roles array', async () => {
    const token = signToken({ id: 'u1', roles: ['admin'], plan: 'patron' });
    const req = makeReq({ headers: { authorization: `Bearer ${token}` } });
    const res = makeRes();
    const next = jest.fn();

    await requireAuth(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user).toMatchObject({ id: 'u1', roles: ['admin'], plan: 'patron' });
  });

  test('supports legacy tokens that carry a single "role" string', async () => {
    const token = signToken({ id: 'u2', role: 'admin' });
    const req = makeReq({ headers: { authorization: `Bearer ${token}` } });
    const res = makeRes();
    const next = jest.fn();

    await requireAuth(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user.roles).toEqual(['admin']);
  });

  test('defaults to ["user"] role and "free" plan when absent from token', async () => {
    const token = signToken({ id: 'u3' });
    const req = makeReq({ headers: { authorization: `Bearer ${token}` } });
    const res = makeRes();
    const next = jest.fn();

    await requireAuth(req, res, next);

    expect(req.user.roles).toEqual(['user']);
    expect(req.user.plan).toBe('free');
  });

  test('downgrades expired plan to free', async () => {
    const expired = new Date(Date.now() - 60000).toISOString();
    const token = signToken({ id: 'u4', roles: ['user'], plan: 'patron', planExpiresAt: expired });
    const req = makeReq({ headers: { authorization: `Bearer ${token}` } });
    const res = makeRes();
    const next = jest.fn();

    await requireAuth(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user.plan).toBe('free');
  });
});

// ─── optionalAuth ────────────────────────────────────────────────────────────

describe('optionalAuth', () => {
  test('sets req.user = null and calls next when Authorization header is absent', async () => {
    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();

    await optionalAuth(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user).toBeNull();
    expect(res.status).not.toHaveBeenCalled();
  });

  test('sets req.user = null when header is malformed (no "Bearer " prefix)', async () => {
    const req = makeReq({ headers: { authorization: 'Token abc' } });
    const res = makeRes();
    const next = jest.fn();

    await optionalAuth(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user).toBeNull();
    expect(res.status).not.toHaveBeenCalled();
  });

  test('sets req.user = null for an invalid token (does NOT 401)', async () => {
    const req = makeReq({ headers: { authorization: 'Bearer not.a.valid.token' } });
    const res = makeRes();
    const next = jest.fn();

    await optionalAuth(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user).toBeNull();
    expect(res.status).not.toHaveBeenCalled();
  });

  test('sets req.user = null for an expired token', async () => {
    const token = signToken({ id: 'u1', roles: ['user'] }, 'test-secret', { expiresIn: -1 });
    const req = makeReq({ headers: { authorization: `Bearer ${token}` } });
    const res = makeRes();
    const next = jest.fn();

    await optionalAuth(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user).toBeNull();
    expect(req.tokenRefused).toBe(true);
  });

  test('a visitor without a token is not one whose token was refused', async () => {
    const req = makeReq();
    await optionalAuth(req, makeRes(), jest.fn());
    expect(req.tokenRefused).toBeUndefined();
  });

  test('attaches req.user for a valid token', async () => {
    const token = signToken({ id: 'u1', roles: ['admin'], plan: 'patron' });
    const req = makeReq({ headers: { authorization: `Bearer ${token}` } });
    const res = makeRes();
    const next = jest.fn();

    await optionalAuth(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user).toMatchObject({ id: 'u1', roles: ['admin'], plan: 'patron' });
  });

  test('carries the public-demo flag, so member-only content can tell a demo apart', async () => {
    const res = makeRes();
    const demo = makeReq({ headers: { authorization: `Bearer ${signToken({ id: 'd1', roles: ['user'], isDemo: true })}` } });
    await optionalAuth(demo, res, jest.fn());
    expect(demo.user.isDemo).toBe(true);
    const member = makeReq({ headers: { authorization: `Bearer ${signToken({ id: 'u1', roles: ['user'] })}` } });
    await optionalAuth(member, res, jest.fn());
    expect(member.user.isDemo).toBe(false);
  });

  test('downgrades expired plan to free (matches requireAuth behavior)', async () => {
    const expired = new Date(Date.now() - 60000).toISOString();
    const token = signToken({ id: 'u4', roles: ['user'], plan: 'patron', planExpiresAt: expired });
    const req = makeReq({ headers: { authorization: `Bearer ${token}` } });
    const res = makeRes();
    const next = jest.fn();

    await optionalAuth(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user.plan).toBe('free');
  });
});

// ─── requireRole ──────────────────────────────────���──────────────────────────

describe('requireRole', () => {
  test('401 when req.user is not set', () => {
    const middleware = requireRole('admin');
    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();

    middleware(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('403 when user does not have the required role', () => {
    const middleware = requireRole('admin');
    const req = { user: { roles: ['user'] } };
    const res = makeRes();
    const next = jest.fn();

    middleware(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  test('calls next when user has the required role', () => {
    const middleware = requireRole('admin');
    const req = { user: { roles: ['admin'] } };
    const res = makeRes();
    const next = jest.fn();

    middleware(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  test('user with multiple roles passes if any match', () => {
    const middleware = requireRole('somm');
    const req = { user: { roles: ['user', 'somm'] } };
    const res = makeRes();
    const next = jest.fn();

    middleware(req, res, next);

    expect(next).toHaveBeenCalled();
  });
});

// ─── requireSommOrAdmin ─────────────────────────��─────────────────────────────

describe('requireSommOrAdmin', () => {
  test('401 when req.user is not set', () => {
    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();

    requireSommOrAdmin(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
  });

  test('403 for a plain user role', () => {
    const req = { user: { roles: ['user'] } };
    const res = makeRes();
    const next = jest.fn();

    requireSommOrAdmin(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  test('calls next for somm role', () => {
    const req = { user: { roles: ['somm'] } };
    const res = makeRes();
    const next = jest.fn();

    requireSommOrAdmin(req, res, next);

    expect(next).toHaveBeenCalled();
  });

  test('calls next for admin role', () => {
    const req = { user: { roles: ['admin'] } };
    const res = makeRes();
    const next = jest.fn();

    requireSommOrAdmin(req, res, next);

    expect(next).toHaveBeenCalled();
  });

  test('calls next when user has both somm and admin roles', () => {
    const req = { user: { roles: ['somm', 'admin'] } };
    const res = makeRes();
    const next = jest.fn();

    requireSommOrAdmin(req, res, next);

    expect(next).toHaveBeenCalled();
  });
});

// The check behind requireSommOrAdmin, also used where a route answers a
// curator with more than a member (routes/somm/maturity.js, prices.js).
describe('isSommOrAdmin', () => {
  test.each([
    [['somm'], true],
    [['admin'], true],
    [['user', 'somm'], true],
    [['user'], false],
    [['moderator'], false],
    [[], false],
  ])('roles %j → %s', (roles, expected) => {
    expect(isSommOrAdmin({ roles })).toBe(expected);
  });

  test('no user, or a user without roles, is not a curator and does not throw', () => {
    expect(isSommOrAdmin(undefined)).toBe(false);
    expect(isSommOrAdmin(null)).toBe(false);
    expect(isSommOrAdmin({})).toBe(false);
    expect(isSommOrAdmin({ roles: 'admin' })).toBe(false);
  });
});

// ─── requireNonDemo ───────────────────────────────────────────────────────────

describe('requireNonDemo', () => {
  test('401 when unauthenticated', () => {
    const req = {};
    const res = makeRes();
    const next = jest.fn();

    requireNonDemo(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('403 for a demo account', () => {
    const req = { user: { id: 'u1', isDemo: true } };
    const res = makeRes();
    const next = jest.fn();

    requireNonDemo(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  test('calls next for a normal (non-demo) user', () => {
    const req = { user: { id: 'u1', isDemo: false } };
    const res = makeRes();
    const next = jest.fn();

    requireNonDemo(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  test('calls next when isDemo is absent (defensive)', () => {
    const req = { user: { id: 'u1' } };
    const res = makeRes();
    const next = jest.fn();

    requireNonDemo(req, res, next);

    expect(next).toHaveBeenCalled();
  });
});

// ─── requireAuth — demo session existence check ───────────────────────────────

describe('requireAuth demo-session existence check', () => {
  test('demo token passes and attaches isDemo when the account still exists', async () => {
    User.exists.mockResolvedValue({ _id: 'u1' });
    const req = makeReq({ headers: { authorization: `Bearer ${signToken({ id: 'u1', roles: ['user'], isDemo: true })}` } });
    const res = makeRes();
    const next = jest.fn();

    await requireAuth(req, res, next);

    expect(User.exists).toHaveBeenCalledWith({ _id: 'u1', isDemo: true });
    expect(next).toHaveBeenCalled();
    expect(req.user.isDemo).toBe(true);
  });

  test('401 when the demo account has been reaped (zombie token)', async () => {
    User.exists.mockResolvedValue(null);
    const req = makeReq({ headers: { authorization: `Bearer ${signToken({ id: 'u1', roles: ['user'], isDemo: true })}` } });
    const res = makeRes();
    const next = jest.fn();

    await requireAuth(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('a normal (non-demo) token never triggers the existence lookup', async () => {
    User.exists.mockClear();
    const req = makeReq({ headers: { authorization: `Bearer ${signToken({ id: 'u1', roles: ['user'] })}` } });
    const res = makeRes();
    const next = jest.fn();

    await requireAuth(req, res, next);

    expect(User.exists).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
    expect(req.user.isDemo).toBe(false);
  });
});
