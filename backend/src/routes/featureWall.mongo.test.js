/**
 * A feature that only the super admin has (state `superadmin`, config/
 * featureFlags), on the REAL app against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * Add-ons and tastings are tried on the live site by one account while nobody
 * else may notice: not a member, not another admin, not a key or a code that
 * still exists. "Nobody notices" means the same answer as while the feature is
 * off, so every request is sent in both states and the two answers are compared
 * whole, with their headers. The routes are read off the routers themselves: one
 * that is added is in the comparison the same day. What does not hang on a router
 * of its own (the consent flow, the shared routes a key reaches, the public
 * documents, the tools of an assistant) is listed by hand below.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_feature_wall`, dropped before and after. Skipped without
 * it, except in CI, where a missing address is an error.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'feature-wall-suite-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'feature-wall-meili-key-0123456789';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'http://127.0.0.1:9';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const crypto = require('crypto');
const http = require('http');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const featureFlags = require('../config/featureFlags');
const { assertContractDb, PASSWORD } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_feature_wall'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the feature wall test needs a MongoDB');
  console.warn('routes/featureWall.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
}
jest.setTimeout(120000);

const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
// RFC 7636 Appendix B.
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const SITE = process.env.FRONTEND_URL;
const REDIRECT = 'https://planner.example/callback';
const RIGHTS = ['identity', 'wishlist_add', 'bottles_add', 'wine_match'];
const SUPER_ADMIN = 'super-admin@contract.test';
// The panel is open from this address alone; every request here comes from others.
const PANEL_IP = '192.0.2.1';
const OBJECT_ID = 'a'.repeat(24);
const CLOSED = [404, { error: 'Route not found' }];

describeWithMongo('a feature that only the super admin has (real app, real MongoDB)', () => {
  let server; let base; const models = {}; const people = {}; let addOn;
  const saved = { email: process.env.SUPER_ADMIN_EMAIL, ips: process.env.SUPER_ADMIN_IPS };
  const setFlags = (state) => featureFlags.set({ addOns: { state }, tastings: { state } });
  const inState = async (state, run) => {
    setFlags(state);
    try { return await run(); } finally { setFlags('superadmin'); }
  };

  // ── Requests ──────────────────────────────────────────────────────────────

  let ip = 0;
  /** One request, each from an address of its own so no limiter counts them together. */
  const call = async (method, path, { key, json, form, from } = {}) => {
    ip += 1;
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {
        'X-Forwarded-For': from || `10.8.${(ip >> 8) & 255}.${ip & 255}`,
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(json ? { 'Content-Type': 'application/json' } : {}),
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: json ? JSON.stringify(json) : (form ? new URLSearchParams(form).toString() : undefined),
    });
    const text = await res.text();
    let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
    // All that is told, but for the clock.
    const { date, 'ratelimit-reset': reset, ...headers } = Object.fromEntries(res.headers);
    return { status: res.status, headers, body, text };
  };
  const answer = (res) => [res.status, res.body ?? res.headers.location];

  // ── People and an add-on ──────────────────────────────────────────────────

  const newPerson = async (username, { roles = ['user'], email = `${username}@contract.test` } = {}) => {
    const [user] = await models.User.insertMany([{ username, email, password: PASSWORD_HASH, roles }]);
    const session = (options) => jwt.sign({ id: String(user._id), roles }, process.env.JWT_SECRET, { algorithm: 'HS256', ...options });
    return { _id: user._id, session: session({ expiresIn: '2h' }), expired: session({ expiresIn: -60 }) };
  };
  /** A key of this person's for the add-on, as /token stores one. */
  const newKey = async (person, over = {}) => {
    const [key, refreshToken] = [models.ApiToken.generateToken(), models.ApiToken.generateRefreshToken()];
    await models.ApiToken.create({
      user: person._id, name: 'Wine Planner', origin: 'oauth', audience: 'api', oauthClientId: addOn.clientId, scopes: RIGHTS,
      tokenHash: sha256(key), refreshTokenHash: sha256(refreshToken), expiresAt: new Date(Date.now() + 3600000), ...over,
    });
    return { key, refreshToken };
  };
  const newCode = async (person) => {
    const code = models.OAuthAuthCode.generateCode();
    await models.OAuthAuthCode.create({
      codeHash: sha256(code), clientId: addOn.clientId, user: person._id, redirectUri: REDIRECT, codeChallenge: CHALLENGE,
      codeChallengeMethod: 'S256', scopes: RIGHTS, expiresAt: new Date(Date.now() + 3600000),
    });
    return code;
  };

  const authorizePath = (over = {}) => `/api/mcp/oauth/authorize?${new URLSearchParams({
    client_id: addOn.clientId, redirect_uri: REDIRECT, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: RIGHTS.join(' '), state: 'a b&c=1', ...over,
  })}`;
  const consentPath = () => `/api/add-ons/consent?${new URLSearchParams({ client_id: addOn.clientId, redirect_uri: REDIRECT, scope: RIGHTS.join(' ') })}`;
  const approval = (over = {}) => ({
    client_id: addOn.clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: RIGHTS.join(' '), scopes: RIGHTS, approved: true, ...over,
  });
  const atToken = (form, clientId = addOn.clientId) => call('POST', '/api/mcp/oauth/token', { form: { client_id: clientId, ...form } });
  const exchange = (code, clientId) => atToken({ grant_type: 'authorization_code', code, code_verifier: VERIFIER }, clientId);
  const refresh = (refreshToken, clientId) => atToken({ grant_type: 'refresh_token', refresh_token: refreshToken }, clientId);

  beforeAll(async () => {
    process.env.SUPER_ADMIN_EMAIL = SUPER_ADMIN;
    process.env.SUPER_ADMIN_IPS = PANEL_IP;
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    for (const name of ['User', 'AddOn', 'OAuthClient', 'OAuthAuthCode', 'ApiToken', 'AuditLog', 'Notification', 'SiteConfig', 'Tasting']) models[name] = require(`../models/${name}`);
    await Promise.all(Object.values(models).map((model) => model.syncIndexes()));
    server = http.createServer(require('../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;

    people.builder = await newPerson('builder');
    people.member = await newPerson('member');
    people.admin = await newPerson('other-admin', { roles: ['user', 'admin', 'moderator', 'somm'] });
    people.superAdmin = await newPerson('super-admin', { roles: ['user', 'admin'], email: SUPER_ADMIN });
    addOn = await models.AddOn.create({
      owner: people.builder._id, name: 'Wine Planner', nameKey: 'winepianner', purpose: 'Plans where new bottles go.', operator: 'Example AB',
      website: 'https://planner.example/', privacyUrl: 'https://planner.example/privacy', contactEmail: 'builder@planner.example', cost: 'Free',
      clientId: models.OAuthClient.generateAddOnClientId(), rulesVersion: '2026-12', rulesAcceptedAt: new Date(),
    });
    await models.OAuthClient.create({
      clientId: addOn.clientId, clientName: addOn.name, audience: 'api', scopes: RIGHTS.slice(1), redirectUris: [REDIRECT],
      tokenEndpointAuthMethod: 'none', memberIdSalt: models.OAuthClient.generateMemberIdSalt(),
    });
  }, 180000);
  beforeEach(() => setFlags('superadmin'));

  afterAll(async () => {
    featureFlags.set({});
    for (const [name, value] of [['SUPER_ADMIN_EMAIL', saved.email], ['SUPER_ADMIN_IPS', saved.ips]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    if (server) await new Promise((r) => server.close(r));
    if (mongoose.connection.readyState === 1) {
      assertContractDb();
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  // ── Every surface ─────────────────────────────────────────────────────────

  const ROUTERS = {
    '/api/add-ons': '../routes/addOns',
    '/api/tastings': '../routes/tastings',
    '/api/tasting-guest': '../routes/tastingGuest',
    '/api/tasting-groups': '../routes/tastingGroups',
    '/api/tasting-writeups': '../routes/tastingWriteups',
  };
  /** Every route of a router, [method, path], with something in the place of each parameter. */
  const routesOf = ([mount, file]) => require(file).stack.filter((layer) => layer.route).flatMap(({ route }) => (
    Object.keys(route.methods).map((method) => [
      method.toUpperCase(),
      `${mount}${route.path === '/' ? '' : route.path.replace(/:letter/, 'A').replace(/:clientId/, 'addon_not_connected').replace(/:\w+/g, OBJECT_ID)}`,
    ])));

  // Members see and remove what they connected in every state.
  const isAlwaysOpen = (path) => path.startsWith('/api/add-ons/connected');

  // How each caller sends a request, and whether it is the super admin who does.
  const callers = async () => ({
    'signed out': {},
    'a member': { key: people.member.session },
    'a member whose session ran out': { key: people.member.expired },
    'an admin who is not the super admin': { key: people.admin.session },
    "a member's add-on key": { key: (await newKey(people.member)).key },
    "a member's add-on key that ran out": { key: (await newKey(people.member, { expiresAt: new Date(Date.now() - 1000) })).key },
    'an unknown key': { key: models.ApiToken.generateToken() },
    "a guest's key": { key: `ctg_${'0'.repeat(48)}` },
    'nonsense': { key: 'not.a.token' },
    'a session signed by somebody else': { key: jwt.sign({ id: String(people.superAdmin._id) }, 'another secret') },
    'the super admin': { key: people.superAdmin.session, isHim: true },
    'the super admin whose session ran out': { key: people.superAdmin.expired, isHim: true },
    "the super admin's add-on key": { key: (await newKey(people.superAdmin)).key, isHim: true },
    "the super admin's add-on key that ran out": { key: (await newKey(people.superAdmin, { expiresAt: new Date(Date.now() - 1000) })).key, isHim: true },
  });

  test('every route of the closed routers answers everybody else as while the feature is off, and the super admin as one that is there', async () => {
    const routes = Object.entries(ROUTERS).flatMap(routesOf);
    // A router that lost its routes to another way of mounting them would make this list say nothing.
    expect(routes.length).toBeGreaterThan(60);
    const who = await callers();
    for (const [name, { key, isHim }] of Object.entries(who)) {
      for (const [method, path] of routes) {
        const send = () => call(method, path, { key, ...(method === 'GET' ? {} : { json: {} }) });
        const off = await inState('off', send);
        const walled = await send();
        if (!isHim) expect([name, method, path, walled]).toEqual([name, method, path, off]);
        if (isAlwaysOpen(path)) continue;
        expect([name, method, path, ...answer(off)]).toEqual([name, method, path, ...CLOSED]);
        if (isHim) expect([name, method, path, ...answer(walled)]).not.toEqual([name, method, path, ...CLOSED]);
      }
    }
  });

  test('what an owner whose credential ran out is told: to renew it, and not that the feature is gone', async () => {
    const { key } = await newKey(people.superAdmin, { expiresAt: new Date(Date.now() - 1000) });
    expect(answer(await call('GET', '/api/add-ons/me', { key }))).toEqual([401, { error: 'Token expired' }]);
    expect(answer(await call('GET', '/api/tastings', { key: people.superAdmin.expired }))).toEqual([401, { error: 'Token expired' }]);
  });

  test('the routes a key shares with others, and the public documents, are the same for everybody else', async () => {
    const SHARED = [
      ['POST', '/api/wines/check', { json: { name: 'Barolo', producer: 'Somebody' } }],
      ['POST', '/api/bottles', { json: {} }],
      ['POST', '/api/bottles/bulk-add', { json: {} }],
      ['POST', '/api/wishlist', { json: {} }],
      ['GET', '/api/cellars'],
      ['GET', '/api/auth/me'],
      ['GET', '/api/auth/whoami'],
      ['GET', '/api/notifications'],
      ['GET', '/api/tokens'],
      ['GET', '/api/superadmin/features'],
      ['PATCH', '/api/superadmin/features/addOns', { json: { state: 'beta' } }],
      ['GET', '/api/site/features'],
      ['GET', '/api/openapi.json'],
      ['GET', '/api/registry/openapi.json'],
      ['GET', '/api/og/developers'],
      ['GET', '/api/og/help'],
      ['GET', '/api/help'],
      ['GET', '/.well-known/oauth-authorization-server'],
      ['GET', '/.well-known/oauth-protected-resource/api/mcp'],
      ['POST', '/api/mcp/oauth/approve', { json: approval() }],
      ['POST', '/api/mcp/oauth/approve', { json: approval({ approved: false }) }],
    ];
    const who = await callers();
    // Once first, so that neither run is the one that writes the day's first use of a credential.
    for (const { key } of Object.values(who)) await inState('off', () => call('GET', '/api/cellars', { key }));
    const differs = [];
    for (const [name, { key, isHim }] of Object.entries(who)) {
      for (const [method, path, options] of SHARED) {
        const send = () => call(method, path, { key, ...options });
        const off = await inState('off', send);
        const walled = await send();
        if (!isHim) expect([name, method, path, walled]).toEqual([name, method, path, off]);
        else if (JSON.stringify(walled) !== JSON.stringify(off)) differs.push(`${name}: ${method} ${path}`);
      }
    }
    // The panel stays shut for him here: it is open from its own address only.
    expect(differs).toEqual([
      'the super admin: POST /api/wines/check',
      'the super admin: GET /api/auth/me',
      'the super admin: POST /api/mcp/oauth/approve',
      'the super admin: POST /api/mcp/oauth/approve',
      'the super admin whose session ran out: POST /api/wines/check',
      "the super admin's add-on key: POST /api/wines/check",
      "the super admin's add-on key: POST /api/bottles",
      "the super admin's add-on key: POST /api/wishlist",
      "the super admin's add-on key that ran out: POST /api/wines/check",
    ]);
  });

  test('the signed-in user says which features only this account has, to nobody else', async () => {
    const userOf = async (person) => (await call('GET', '/api/auth/me', { key: person.session })).body.user;
    expect((await userOf(people.superAdmin)).superAdminFeatures).toEqual(['tastings', 'addOns']);
    for (const person of [people.member, people.admin, people.builder]) expect(await userOf(person)).not.toHaveProperty('superAdminFeatures');
    const listed = (await call('GET', '/api/site/features', { key: people.superAdmin.session })).body.features.map((f) => f.key);
    expect(listed).not.toContain('addOns');
    expect(listed).not.toContain('tastings');
  });

  // ── The consent flow ──────────────────────────────────────────────────────

  test('/authorize says the same whatever the state, and whether there is such an add-on or not', async () => {
    const page = (request) => `${SITE}/add-ons/connect?${new URLSearchParams(request)}`;
    const asked = { client_id: addOn.clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: RIGHTS.join(' '), state: 'a b&c=1' };
    const nobody = `addon_${'0'.repeat(48)}`;
    const evil = 'https://evil.example/steal';
    const requests = [
      [{}, page(asked)],
      [{ client_id: nobody }, page({ ...asked, client_id: nobody })],
      // Shown to nobody: the page asks the server about the address first.
      [{ redirect_uri: evil }, page({ ...asked, redirect_uri: evil })],
      [{ state: 'x'.repeat(2500) }, `${SITE}/add-ons/connect?error=request_too_long`],
    ];
    for (const state of ['off', 'superadmin']) {
      for (const [over, location] of requests) {
        const res = await inState(state, () => call('GET', authorizePath(over)));
        expect([state, over, res.status, res.headers.location]).toEqual([state, over, 302, location]);
      }
      // A parameter that is there twice is left out; the page then has no complete request.
      const twice = await inState(state, () => call('GET', `${authorizePath()}&redirect_uri=${encodeURIComponent(evil)}`));
      expect(new URL(twice.headers.location).searchParams.has('redirect_uri')).toBe(false);
    }
    const [off, walled] = [await inState('off', () => call('GET', authorizePath())), await call('GET', authorizePath())];
    expect(walled).toEqual(off);
  });

  test("another member's code and refresh token are answered as while the feature is off, and nothing of theirs is spent", async () => {
    for (const person of [people.member, people.admin]) {
      const [code, { key, refreshToken }] = [await newCode(person), await newKey(person)];
      const nobody = `addon_${'0'.repeat(48)}`;
      const asked = async () => [
        await exchange(code), await exchange('no such code'), await exchange(code, nobody), await atToken({ grant_type: 'authorization_code' }),
        await refresh(refreshToken), await refresh('no such token'), await refresh(refreshToken, nobody), await atToken({ grant_type: 'refresh_token' }),
        await atToken({}), await atToken({ grant_type: 'password' }),
      ];
      const off = await inState('off', asked);
      expect(await asked()).toEqual(off);
      for (const res of off) expect(answer(res)).toEqual([401, { error: 'invalid_client', error_description: 'client authentication failed' }]);
      // Back in the open, all of it still works.
      await inState('beta', async () => {
        expect((await call('GET', '/api/add-ons/me', { key })).status).toBe(200);
        expect([(await exchange(code)).status, (await refresh(refreshToken)).status]).toEqual([200, 200]);
      });
    }
  });

  test('ending a key works for everybody, in every state', async () => {
    for (const person of [people.member, people.superAdmin]) {
      const [own, revoked, listed] = [await newKey(person), await newKey(person), await newKey(person)];
      expect((await call('DELETE', '/api/tokens/self', { key: own.key })).status).toBe(200);
      expect((await call('POST', '/api/mcp/oauth/revoke', { form: { client_id: addOn.clientId, token: revoked.refreshToken } })).status).toBe(200);
      expect((await call('GET', '/api/add-ons/connected', { key: person.session })).body.connected.map((entry) => entry.name)).toEqual(['Wine Planner']);
      expect((await call('DELETE', `/api/add-ons/connected/${addOn.clientId}`, { key: person.session })).status).toBe(200);
      const rows = await models.ApiToken.find({ tokenHash: { $in: [own, revoked, listed].map(({ key }) => sha256(key)) } }).lean();
      expect(rows.map((row) => row.revokedAt instanceof Date)).toEqual([true, true, true]);
    }
  });

  /** From the button in the app to a key: the browser is sent to our page, the page reads, he allows, the app trades the code. */
  const connectHim = async () => {
    const page = new URL((await call('GET', authorizePath())).headers.location);
    expect(`${page.origin}${page.pathname}`).toBe(`${SITE}/add-ons/connect`);
    const given = Object.fromEntries(page.searchParams);
    const shown = await call('GET', `/api/add-ons/consent?${new URLSearchParams({ client_id: given.client_id, redirect_uri: given.redirect_uri, scope: given.scope })}`, { key: people.superAdmin.session });
    expect([shown.status, shown.body.addOn.name, shown.body.rights]).toEqual([200, 'Wine Planner', RIGHTS]);
    const allowed = await call('POST', '/api/mcp/oauth/approve', { key: people.superAdmin.session, json: { ...given, approved: true, scopes: RIGHTS, version: shown.body.version } });
    expect(allowed.status).toBe(200);
    const back = new URL(allowed.body.redirect);
    expect(back.searchParams.get('state')).toBe('a b&c=1');
    const code = back.searchParams.get('code');
    const traded = await exchange(code);
    expect(traded.status).toBe(200);
    return { code, key: traded.body.access_token, refreshToken: traded.body.refresh_token };
  };
  const whoami = (key) => call('GET', '/api/add-ons/me', { key });

  test('the super admin goes the whole way from an address the panel is closed to: asked, allowed, used, renewed', async () => {
    const first = await connectHim();
    const me = await whoami(first.key);
    expect([me.status, me.body.username, me.body.rights]).toEqual([200, 'super-admin', RIGHTS]);
    expect((await call('GET', '/api/add-ons/cellars', { key: first.key })).body).toEqual({ cellars: [] });

    const renewed = await refresh(first.refreshToken);
    expect(renewed.status).toBe(200);
    expect((await whoami(renewed.body.access_token)).status).toBe(200);
    // Its own code and an ended key are his still: the app is told to connect again, not that there is nothing.
    expect(answer(await exchange(first.code))[1].error).toBe('invalid_grant');
    expect((await call('DELETE', `/api/add-ons/connected/${addOn.clientId}`, { key: people.superAdmin.session })).status).toBe(200);
    expect(answer(await refresh(renewed.body.refresh_token))[1].error).toBe('invalid_grant');
    expect(answer(await whoami(renewed.body.access_token))).toEqual([401, { error: 'Invalid token' }]);
  });

  test('it is his only while his account has the address: moved, or none set, and all of it closes at once', async () => {
    const { key, refreshToken } = await connectHim();
    const isOpen = async () => {
      const answers = [await whoami(key), await call('GET', consentPath(), { key: people.superAdmin.session }), await call('GET', '/api/tastings', { key: people.superAdmin.session })];
      return answers.map((res) => res.status);
    };
    const [OPEN, SHUT] = [[200, 200, 200], [404, 404, 404]];
    expect(await isOpen()).toEqual(OPEN);

    await models.User.updateOne({ _id: people.superAdmin._id }, { $set: { email: 'moved@contract.test' } });
    try {
      expect(await isOpen()).toEqual(SHUT);
      expect((await refresh(refreshToken)).status).toBe(401);
      expect((await call('GET', '/api/auth/me', { key: people.superAdmin.session })).body.user).not.toHaveProperty('superAdminFeatures');
    } finally {
      await models.User.updateOne({ _id: people.superAdmin._id }, { $set: { email: SUPER_ADMIN } });
    }

    for (const address of [undefined, '', '  ', 'somebody-else@contract.test']) {
      if (address === undefined) delete process.env.SUPER_ADMIN_EMAIL;
      else process.env.SUPER_ADMIN_EMAIL = address;
      expect([address, await isOpen()]).toEqual([address, SHUT]);
    }
    process.env.SUPER_ADMIN_EMAIL = `  ${SUPER_ADMIN.toUpperCase()} `;
    expect(await isOpen()).toEqual(OPEN);
    process.env.SUPER_ADMIN_EMAIL = SUPER_ADMIN;
    expect((await refresh(refreshToken)).status).toBe(200);
  });

  // ── What it tells others ──────────────────────────────────────────────────

  test('switching it on tells nobody, and writes who did it', async () => {
    await models.User.updateMany({}, { $set: { 'preferences.earlyAccess': true } });
    setFlags('off');
    const changed = await call('PATCH', '/api/superadmin/features/addOns', { key: people.superAdmin.session, json: { state: 'superadmin' }, from: PANEL_IP });
    expect([changed.status, changed.body.feature.state, changed.body.feature.betaAt, changed.body.notified]).toEqual([200, 'superadmin', null, { announced: 0, thanked: 0 }]);
    expect(featureFlags.get('addOns').state).toBe('superadmin');
    expect(await models.Notification.countDocuments({})).toBe(0);
    // Read back the way a server that starts reads it.
    featureFlags.set({});
    await featureFlags.load();
    expect(featureFlags.get('addOns').state).toBe('superadmin');

    let row = null;
    for (let tries = 0; !row && tries < 100; tries += 1) {
      row = await models.AuditLog.findOne({ action: 'superadmin.feature_flag' }).lean();
      if (!row) await new Promise((r) => { setTimeout(r, 50); });
    }
    expect(row.detail).toMatchObject({ key: 'addOns', from: { state: 'off' }, to: { state: 'superadmin' } });
  });

  test('a member he invites to a tasting is not told of a page that is not there for them, and he is', async () => {
    const host = { key: people.superAdmin.session };
    const made = await call('POST', '/api/tastings', { ...host, json: { name: 'Behind the wall', mode: 'open', wines: [{ name: 'Mystery Rioja', producer: 'Unknown bodega' }] } });
    expect(made.status).toBe(201);
    const invite = (person) => call('POST', `/api/tastings/${made.body.tasting.id}/invitations`, { ...host, json: { userIds: [String(person._id)] } });
    const rung = async () => (await models.Notification.find({ type: 'tasting_invitation' }).lean()).map((row) => String(row.user));

    const invited = await invite(people.member);
    expect([invited.status, invited.body.invited, invited.body.quiet]).toEqual([200, 1, [String(people.member._id)]]);
    expect(await rung()).toEqual([]);
    expect(answer(await call('GET', '/api/tastings', { key: people.member.session }))).toEqual(CLOSED);

    await inState('beta', async () => { expect((await invite(people.builder)).body.quiet).toBeUndefined(); });
    expect(await rung()).toEqual([String(people.builder._id)]);
  });

  // ── An assistant's tools ──────────────────────────────────────────────────

  test('an assistant has the tools and the words of the feature for the super admin only, and a tool it lists already runs for nobody else', async () => {
    require('../mcp/tools');
    const { toolsForScopes, describedNow, allTools } = require('../mcp/registry');
    const { instructionsNow } = require('../mcp/instructions');
    const { openFeaturesFor } = require('../services/featureAccess');
    const SCOPES = ['read', 'consume', 'write'];
    // What mcp/server tells the client of a member with these roles.
    const toldTo = async (id, roles) => {
      const isOpen = await openFeaturesFor(id);
      return { instructions: instructionsNow(isOpen), tools: toolsForScopes(SCOPES, roles, isOpen).map((tool) => [tool.name, describedNow(tool, isOpen)]) };
    };
    const everyRole = ['user', 'admin', 'somm', 'moderator'];
    const others = [[undefined, []], [String(people.member._id), ['user']], [String(people.admin._id), everyRole]];
    for (const [id, roles] of others) {
      expect([id, await toldTo(id, roles)]).toEqual([id, await inState('off', () => toldTo(id, roles))]);
    }
    const flagged = allTools().filter((tool) => tool.feature === 'tastings');
    expect(flagged.length).toBeGreaterThan(10);
    const his = await toldTo(String(people.superAdmin._id), ['user', 'admin']);
    expect(his.tools.map(([name]) => name)).toEqual(expect.arrayContaining(flagged.map((tool) => tool.name)));
    expect(his).toEqual(await inState('beta', () => toldTo(String(people.superAdmin._id), ['user', 'admin'])));

    const run = (tool, id) => tool.handler({}, { user: { id, roles: everyRole }, scopes: SCOPES });
    for (const tool of flagged) {
      const refused = await run(tool, String(people.admin._id));
      expect([tool.name, refused]).toEqual([tool.name, await inState('off', () => run(tool, String(people.admin._id)))]);
      expect(JSON.parse(refused.content[0].text).error.code).toBe('unavailable');
    }
    const list = flagged.find((tool) => tool.name === 'list_tastings');
    expect((await run(list, String(people.superAdmin._id))).isError).toBeFalsy();
  });
});
