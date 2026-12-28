/**
 * /api/tokens management routes (docs/ha-push-events.md §3).
 *
 * WHY THIS TEST EXISTS:
 * Token creation mints a durable credential, so the route must (a) demand a
 * fresh password confirmation, (b) cap active tokens per user, (c) return the
 * plaintext exactly once while storing only the SHA-256, and (d) audit ids —
 * never token material. Revocation must be owner-scoped.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../config/rateLimits', () => ({
  get: () => ({ auth: { max: 1000 }, api: { max: 1000 }, write: { max: 1000 } }),
}));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/ApiToken', () => {
  const crypto = require('crypto');
  const mock = {
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn(),
    countDocuments: jest.fn(),
    updateOne: jest.fn(() => ({ catch: () => {} })),
    hashToken: (raw) => crypto.createHash('sha256').update(raw).digest('hex'),
    generateToken: () => 'cel_' + crypto.randomBytes(32).toString('hex'),
    TOKEN_PREFIX: 'cel_',
    TOKEN_SCOPES: ['read', 'consume', 'climate', 'lights'],
    DEVICE_SCOPES: ['climate', 'lights'],
    MAX_ACTIVE_TOKENS_PER_USER: 10,
  };
  return mock;
});

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const ApiToken = require('../models/ApiToken');
const { logAudit } = require('../services/audit');
const { ADDON_SCOPES } = require('../config/addOnRights');
const tokensRouter = require('./tokens');

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/tokens', tokensRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => {
  // fetch() keeps sockets alive — sever them or close() never calls back.
  server.closeAllConnections();
  server.close(done);
});
beforeEach(() => jest.clearAllMocks());

const authHeader = () =>
  `Bearer ${jwt.sign({ id: 'u1', roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256' })}`;

const request = (method, path, body, headers = {}) =>
  fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: authHeader(), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });

describe('POST /api/tokens', () => {
  const validBody = { name: 'Home Assistant', scopes: ['read', 'consume'], password: 'pw' };

  test('rejects without auth', async () => {
    const res = await fetch(`${baseUrl}/api/tokens`, { method: 'POST' });
    expect(res.status).toBe(401);
  });

  test.each([
    [{ ...validBody, name: '' }],
    [{ ...validBody, name: 'x'.repeat(101) }],
    [{ ...validBody, scopes: [] }],
    [{ ...validBody, scopes: ['read', 'admin'] }],
    [{ ...validBody, password: undefined }],
  ])('validates input → 400 (%#)', async (body) => {
    const res = await request('POST', '/api/tokens', body);
    expect(res.status).toBe(400);
  });

  test('SSO-only account (no password) → 403 with code no_password, pointing at set-password', async () => {
    User.findById.mockResolvedValue({ _id: 'u1', comparePassword: jest.fn().mockResolvedValue(false) });
    const res = await request('POST', '/api/tokens', validBody);
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe('no_password');
    expect(body.error).toMatch(/set one first/i);
    expect(ApiToken.create).not.toHaveBeenCalled();
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'token.create_failed', expect.anything(), { reason: 'no_password' });
  });

  test('a staff account that signs in with a provider only → 403 no_password, told that no password can be added, not to set one', async () => {
    // Staff, no password, a Google sign-in, on an install that offers Google (utils/staffAccount).
    const env = jest.replaceProperty(process, 'env', { ...process.env, GOOGLE_CLIENT_ID: 'google-id', GOOGLE_CLIENT_SECRET: 'google-secret' });
    const staff = { _id: 'u1', roles: ['user', 'admin'], authProviders: [{ provider: 'google', providerId: 'g-1' }] };
    User.findById.mockResolvedValue({ ...staff, comparePassword: jest.fn() });
    try {
      const res = await request('POST', '/api/tokens', validBody);
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.code).toBe('no_password');
      expect(body.error).toMatch(/no password can be added/i);
      expect(body.error).not.toMatch(/set one first|set a password/i);
    } finally {
      env.restore();
    }
    expect(ApiToken.create).not.toHaveBeenCalled();
  });

  test('wrong password → 403 (NOT 401 — apiFetch auto-refreshes and re-submits on 401) and an audit entry, no token created', async () => {
    User.findById.mockResolvedValue({ _id: 'u1', password: 'bcrypt-hash', comparePassword: jest.fn().mockResolvedValue(false) });
    const res = await request('POST', '/api/tokens', validBody);
    expect(res.status).toBe(403);
    expect(ApiToken.create).not.toHaveBeenCalled();
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'token.create_failed', expect.anything(), { reason: 'incorrect_password' });
  });

  test('active-token cap → 400', async () => {
    User.findById.mockResolvedValue({ _id: 'u1', password: 'bcrypt-hash', comparePassword: jest.fn().mockResolvedValue(true) });
    ApiToken.countDocuments.mockResolvedValue(10);
    const res = await request('POST', '/api/tokens', validBody);
    expect(res.status).toBe(400);
    expect(ApiToken.create).not.toHaveBeenCalled();
  });

  test('the cap counts the tokens the person made: a device token takes none of the places', async () => {
    User.findById.mockResolvedValue({ _id: 'u1', password: 'bcrypt-hash', comparePassword: jest.fn().mockResolvedValue(true) });
    ApiToken.countDocuments.mockResolvedValue(0);
    ApiToken.create.mockImplementation(async (doc) => ({ ...doc, _id: 't1', createdAt: new Date() }));
    await request('POST', '/api/tokens', validBody);
    expect(ApiToken.countDocuments).toHaveBeenCalledWith({ user: 'u1', revokedAt: null, scopes: { $nin: ['climate', 'lights', ...ADDON_SCOPES] } });
  });

  test.each([['climate'], ['lights']])('a %s token cannot be made here: it is minted with its device', async (scope) => {
    const res = await request('POST', '/api/tokens', { ...validBody, scopes: [scope] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Scopes must be a non-empty subset of: read, consume');
    expect(User.findById).not.toHaveBeenCalled();
    expect(ApiToken.create).not.toHaveBeenCalled();
  });

  test('happy path: returns plaintext once, stores only the hash, audits the id', async () => {
    User.findById.mockResolvedValue({ _id: 'u1', password: 'bcrypt-hash', comparePassword: jest.fn().mockResolvedValue(true) });
    ApiToken.countDocuments.mockResolvedValue(0);
    ApiToken.create.mockImplementation(async (doc) => ({ ...doc, _id: 't1', createdAt: new Date() }));

    const res = await request('POST', '/api/tokens', validBody);
    expect(res.status).toBe(201);
    const body = await res.json();

    expect(body.token).toMatch(/^cel_[0-9a-f]{64}$/);
    const stored = ApiToken.create.mock.calls[0][0];
    expect(stored.tokenHash).toBe(ApiToken.hashToken(body.token));
    expect(JSON.stringify(stored)).not.toContain(body.token);
    expect(stored.scopes).toEqual(['read', 'consume']);

    // Audit carries the id + metadata, never the token or hash. (Skip arg 0 —
    // the Express req is circular.)
    const auditJson = JSON.stringify(logAudit.mock.calls.map(c => c.slice(1)));
    expect(auditJson).toContain('token.created');
    expect(auditJson).not.toContain(body.token);
    expect(auditJson).not.toContain(stored.tokenHash);
  });

  test('duplicate scopes are de-duplicated', async () => {
    User.findById.mockResolvedValue({ _id: 'u1', password: 'bcrypt-hash', comparePassword: jest.fn().mockResolvedValue(true) });
    ApiToken.countDocuments.mockResolvedValue(0);
    ApiToken.create.mockImplementation(async (doc) => ({ ...doc, _id: 't1', createdAt: new Date() }));

    const res = await request('POST', '/api/tokens', { name: 'HA', scopes: ['read', 'read'], password: 'pw' });
    expect(res.status).toBe(201);
    expect(ApiToken.create.mock.calls[0][0].scopes).toEqual(['read']);
  });
});

describe('GET /api/tokens', () => {
  test('lists metadata only — no hash field in the response', async () => {
    const lean = jest.fn().mockResolvedValue([
      { _id: 't1', name: 'HA', scopes: ['read'], lastUsedAt: null, createdAt: new Date() },
    ]);
    ApiToken.find.mockReturnValue({ sort: () => ({ select: () => ({ lean }) }) });

    const res = await request('GET', '/api/tokens');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(1);
    expect(body[0]).toEqual(expect.objectContaining({ id: 't1', name: 'HA', scopes: ['read'] }));
    expect(JSON.stringify(body)).not.toContain('tokenHash');
    // Owner-scoped, active-only, and without the add-ons' keys, which have a
    // list of their own. $ne: no other key carries an audience to ask for.
    expect(ApiToken.find).toHaveBeenCalledWith({ user: 'u1', revokedAt: null, audience: { $ne: 'api' } });
  });

  // Settings warns on a token still calling routes on their way out
  // (services/apiDeprecationNotices); a new field, the rest unchanged.
  test('a token still calling deprecated routes carries them and the sunset; the others carry null', async () => {
    const { SUNSET } = require('../config/apiDeprecations');
    const DAY = 24 * 60 * 60 * 1000;
    const now = new Date(SUNSET.getTime() - 100 * DAY);
    // Only the clock is fixed; the HTTP round trip keeps real timers.
    jest.useFakeTimers({ now, doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'] });
    try {
      const lastAt = new Date(now.getTime() - DAY);
      const lean = jest.fn().mockResolvedValue([
        { _id: 't1', name: 'HA', scopes: ['read'], lastUsedAt: lastAt, createdAt: lastAt,
          deprecatedUse: { sunset: SUNSET, firstAt: lastAt, lastAt, routes: ['GET /api/cellars/:id'], notifiedAt: lastAt, reminders: [] } },
        { _id: 't2', name: 'Script', scopes: ['read'], lastUsedAt: null, createdAt: lastAt },
      ]);
      const select = jest.fn(() => ({ lean }));
      ApiToken.find.mockReturnValue({ sort: () => ({ select }) });

      const res = await request('GET', '/api/tokens');
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(select.mock.calls[0][0]).toContain('deprecatedUse');
      expect(body[0]).toEqual({
        id: 't1', name: 'HA', scopes: ['read'], lastUsedAt: lastAt.toISOString(), createdAt: lastAt.toISOString(),
        deprecatedUse: { routes: ['GET /api/cellars/:id'], firstAt: lastAt.toISOString(), lastAt: lastAt.toISOString(), sunset: SUNSET.toISOString() },
      });
      expect(body[1].deprecatedUse).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('DELETE /api/tokens/:id', () => {
  test('revokes an owned token and audits it', async () => {
    const save = jest.fn();
    ApiToken.findOne.mockResolvedValue({ _id: 't1', name: 'HA', save });

    const res = await request('DELETE', '/api/tokens/t1');
    expect(res.status).toBe(200);
    expect(ApiToken.findOne).toHaveBeenCalledWith({ _id: 't1', user: 'u1', revokedAt: null });
    expect(save).toHaveBeenCalled();
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'token.revoked', { type: 'apiToken', id: 't1' }, { name: 'HA' });
  });

  test("someone else's token (or already revoked) → 404", async () => {
    ApiToken.findOne.mockResolvedValue(null);
    const res = await request('DELETE', '/api/tokens/t2');
    expect(res.status).toBe(404);
  });
});

// A personal token revoking ITSELF — what an integration being removed can do
// with nothing but its own bearer (Home Assistant team, 2026-09-12).
describe('DELETE /api/tokens/self', () => {
  // requireAuth's cel_ path sets req.apiToken; here the JWT path runs and the
  // token identity is injected ahead of the router, exactly as the middleware
  // leaves it.
  const withApiToken = (apiToken) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { if (apiToken) req.apiToken = apiToken; next(); });
    app.use('/api/tokens', tokensRouter);
    return new Promise((resolve) => {
      const s = http.createServer(app);
      s.listen(0, async () => {
        const res = await fetch(`http://127.0.0.1:${s.address().port}/api/tokens/self`, { method: 'DELETE', headers: { Authorization: authHeader() } });
        const body = await res.json();
        s.closeAllConnections(); s.close();
        resolve({ status: res.status, body });
      });
    });
  };

  test('revokes exactly the calling token, audits it as a self-revoke, and drops its streams', async () => {
    const save = jest.fn();
    ApiToken.findOne.mockResolvedValue({ _id: 't1', name: 'Home Assistant (kitchen)', save });
    const { status, body } = await withApiToken({ id: 't1', scopes: ['read'] });
    expect(status).toBe(200);
    expect(body).toEqual({ message: 'Token revoked', id: 't1', name: 'Home Assistant (kitchen)' });
    expect(ApiToken.findOne).toHaveBeenCalledWith({ _id: 't1', user: 'u1', revokedAt: null });
    expect(save).toHaveBeenCalled();
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'token.revoked', { type: 'apiToken', id: 't1' }, { name: 'Home Assistant (kitchen)', self: true });
  });

  test('a signed-in session has no self token → 400 pointing at /:id; never reaches the model', async () => {
    const { status, body } = await withApiToken(null);
    expect(status).toBe(400);
    expect(body.error).toMatch(/DELETE \/api\/tokens\/:id/);
    expect(ApiToken.findOne).not.toHaveBeenCalled();
  });

  test('an already-revoked token → 404', async () => {
    ApiToken.findOne.mockResolvedValue(null);
    const { status } = await withApiToken({ id: 't9', scopes: ['read'] });
    expect(status).toBe(404);
  });
});

describe('DELETE /api/tokens/self refuses a climate device token (post-ship audit 2026-09-12)', () => {
  const selfRevokeAs = (scopes) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.apiToken = { id: 't5', scopes }; next(); });
    app.use('/api/tokens', tokensRouter);
    return new Promise((resolve) => {
      const s = http.createServer(app);
      s.listen(0, async () => {
        const res = await fetch(`http://127.0.0.1:${s.address().port}/api/tokens/self`, { method: 'DELETE', headers: { Authorization: authHeader() } });
        const b = await res.json();
        s.closeAllConnections(); s.close();
        resolve({ status: res.status, body: b });
      });
    });
  };

  test('a device token is retired through its device, not here — 403 and no write', async () => {
    const { status, body } = await selfRevokeAs(['climate']);
    expect(status).toBe(403);
    expect(body.error).toMatch(/climate\/devices/);
    expect(ApiToken.findOne).not.toHaveBeenCalled();
  });

  test('a light controller token is retired by removing its controller — 403 and no write', async () => {
    const { status, body } = await selfRevokeAs(['lights']);
    expect(status).toBe(403);
    expect(body.error).toMatch(/lights\/controllers/);
    expect(ApiToken.findOne).not.toHaveBeenCalled();
  });
});
