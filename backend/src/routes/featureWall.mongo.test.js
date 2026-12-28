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
 * documents, the tools of an assistant) is listed by hand below. Two more
 * things have to hold behind the wall: nobody else can use the one account to get
 * something, and what it does there leaves nothing with another member.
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
const { DEJA_BU } = require('../config/builtInAddOn');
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
const DAY_S = 24 * 60 * 60;
// Our own app, as a server that is not cellarion.app knows it, and one a member registered while add-ons were open.
const OURS = { name: DEJA_BU.name, clientId: DEJA_BU.clientId, redirectUri: 'https://scan.cellarion.app/connected/own' };
const THEIRS = { name: 'Wine Planner', clientId: `addon_${'7'.repeat(48)}`, redirectUri: 'https://planner.example/callback' };
const RIGHTS = ['identity', 'wishlist_add', 'bottles_add', 'wine_match', 'wine_tell'];
const SUPER_ADMIN = 'super-admin@contract.test';
// The panel is open from this address alone; every request here comes from others.
const PANEL_IP = '192.0.2.1';
const OBJECT_ID = 'a'.repeat(24);
const CLOSED = [404, { error: 'Route not found' }];

describeWithMongo('a feature that only the super admin has (real app, real MongoDB)', () => {
  let server; let base; const models = {}; const people = {};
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

  // ── People and two add-ons ────────────────────────────────────────────────

  const newPerson = async (username, { roles = ['user'], email = `${username}@contract.test` } = {}) => {
    const [user] = await models.User.insertMany([{ username, email, password: PASSWORD_HASH, roles }]);
    const session = (options) => jwt.sign({ id: String(user._id), roles }, process.env.JWT_SECRET, { algorithm: 'HS256', ...options });
    return { _id: user._id, session: session({ expiresIn: '2h' }), expired: session({ expiresIn: -60 }), longExpired: session({ expiresIn: -DAY_S - 60 }) };
  };
  /** A key of this person's for the add-on, as /token stores one. */
  const newKey = async (person, over = {}, app = OURS) => {
    const [key, refreshToken] = [models.ApiToken.generateToken(), models.ApiToken.generateRefreshToken()];
    await models.ApiToken.create({
      user: person._id, name: app.name, origin: 'oauth', audience: 'api', oauthClientId: app.clientId, scopes: RIGHTS,
      tokenHash: sha256(key), refreshTokenHash: sha256(refreshToken), expiresAt: new Date(Date.now() + 3600000), ...over,
    });
    return { key, refreshToken };
  };
  /** A personal API token of this person's. */
  const newToken = async (person, over = {}) => {
    const token = models.ApiToken.generateToken();
    await models.ApiToken.create({ user: person._id, name: 'Home Assistant', scopes: ['read'], tokenHash: sha256(token), ...over });
    return token;
  };
  const newCode = async (person, app = OURS) => {
    const code = models.OAuthAuthCode.generateCode();
    await models.OAuthAuthCode.create({
      codeHash: sha256(code), clientId: app.clientId, user: person._id, redirectUri: app.redirectUri, codeChallenge: CHALLENGE,
      codeChallengeMethod: 'S256', scopes: RIGHTS, expiresAt: new Date(Date.now() + 3600000),
    });
    return code;
  };

  const authorizePath = (over = {}, app = OURS) => `/api/mcp/oauth/authorize?${new URLSearchParams({
    client_id: app.clientId, redirect_uri: app.redirectUri, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: RIGHTS.join(' '), state: 'a b&c=1', ...over,
  })}`;
  const consentPath = (app = OURS) => `/api/add-ons/consent?${new URLSearchParams({ client_id: app.clientId, redirect_uri: app.redirectUri, scope: RIGHTS.join(' ') })}`;
  const approval = (over = {}, app = OURS) => ({
    client_id: app.clientId, redirect_uri: app.redirectUri, code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: RIGHTS.join(' '), scopes: RIGHTS, approved: true, ...over,
  });
  const atToken = (form, clientId = OURS.clientId) => call('POST', '/api/mcp/oauth/token', { form: { client_id: clientId, ...form } });
  const exchange = (code, clientId) => atToken({ grant_type: 'authorization_code', code, code_verifier: VERIFIER }, clientId);
  const refresh = (refreshToken, clientId) => atToken({ grant_type: 'refresh_token', refresh_token: refreshToken }, clientId);

  beforeAll(async () => {
    process.env.SUPER_ADMIN_EMAIL = SUPER_ADMIN;
    process.env.SUPER_ADMIN_IPS = PANEL_IP;
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    for (const name of ['User', 'AddOn', 'OAuthClient', 'OAuthAuthCode', 'ApiToken', 'AuditLog', 'Notification', 'SiteConfig', 'Tasting', 'TastingGroup', 'Cellar', 'Bottle', 'WineDefinition']) models[name] = require(`../models/${name}`);
    await Promise.all(Object.values(models).map((model) => model.syncIndexes()));
    server = http.createServer(require('../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;

    people.builder = await newPerson('builder');
    people.member = await newPerson('member');
    people.admin = await newPerson('other-admin', { roles: ['user', 'admin', 'moderator', 'somm'] });
    people.superAdmin = await newPerson('super-admin', { roles: ['user', 'admin'], email: SUPER_ADMIN });
    await require('../services/builtInAddOn').ensureBuiltInAddOn();
    await models.AddOn.create({
      owner: people.builder._id, name: THEIRS.name, nameKey: 'winepianner', purpose: 'Plans where new bottles go.', operator: 'Example AB',
      website: 'https://planner.example/', privacyUrl: 'https://planner.example/privacy', contactEmail: 'builder@planner.example', cost: 'Free',
      clientId: THEIRS.clientId, rulesVersion: '2026-12', rulesAcceptedAt: new Date(),
    });
    await models.OAuthClient.create({
      clientId: THEIRS.clientId, clientName: THEIRS.name, audience: 'api', scopes: RIGHTS.slice(1), redirectUris: [THEIRS.redirectUri],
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

  // The calls that only an add-on's key can make.
  const isForAKey = (path) => ['me', 'cellars', 'inventory', 'wishlist', 'taste'].some((call) => path === `/api/add-ons/${call}`) || path.startsWith('/api/add-ons/bottles/');
  // Nobody signs in on these two, so they stay shut to the super admin as well.
  const isForGuests = (path) => path.startsWith('/api/tasting-guest') || path.startsWith('/api/tasting-writeups');

  // How each caller sends a request, and `as`: whether it is the super admin, by a session or by our own app's key.
  const callers = async () => {
    const ranOut = { expiresAt: new Date(Date.now() - 1000) };
    const ended = { revokedAt: new Date(Date.now() - 1000) };
    return {
      'signed out': {},
      'a member': { key: people.member.session },
      'a member whose session ran out': { key: people.member.expired },
      'an admin who is not the super admin': { key: people.admin.session },
      "a member's key": { key: (await newKey(people.member)).key },
      "a member's key that ran out": { key: (await newKey(people.member, ranOut)).key },
      "a member's key for another add-on": { key: (await newKey(people.member, {}, THEIRS)).key },
      'an unknown key': { key: models.ApiToken.generateToken() },
      "a guest's key": { key: `ctg_${'0'.repeat(48)}` },
      'nonsense': { key: 'not.a.token' },
      'a session signed by somebody else': { key: jwt.sign({ id: String(people.superAdmin._id) }, 'another secret') },
      // What others may hold of his, and what no longer signs him in, is worth as much as a stranger's.
      "the super admin's key for another add-on": { key: (await newKey(people.superAdmin, {}, THEIRS)).key },
      "the super admin's personal token": { key: await newToken(people.superAdmin) },
      "the super admin's personal token that was ended": { key: await newToken(people.superAdmin, ended) },
      'the super admin whose session ran out a day ago': { key: people.superAdmin.longExpired },
      'the super admin': { key: people.superAdmin.session, as: 'session' },
      'the super admin whose session ran out': { key: people.superAdmin.expired, as: 'session' },
      "the super admin's key": { key: (await newKey(people.superAdmin)).key, as: 'key' },
      "the super admin's key that ran out": { key: (await newKey(people.superAdmin, ranOut)).key, as: 'key' },
      "the super admin's key that was ended": { key: (await newKey(people.superAdmin, ended)).key, as: 'key' },
    };
  };

  test('every route of the closed routers answers everybody else as while the feature is off, and the super admin as one that is there', async () => {
    const routes = Object.entries(ROUTERS).flatMap(routesOf);
    // A router that lost its routes to another way of mounting them would make this list say nothing.
    expect(routes.length).toBeGreaterThan(60);
    const who = await callers();
    for (const [name, { key, as }] of Object.entries(who)) {
      for (const [method, path] of routes) {
        const send = () => call(method, path, { key, ...(method === 'GET' ? {} : { json: {} }) });
        const off = await inState('off', send);
        const walled = await send();
        const isOpen = !isAlwaysOpen(path) && !isForGuests(path) && as === (isForAKey(path) ? 'key' : 'session');
        if (!isOpen) expect([name, method, path, walled]).toEqual([name, method, path, off]);
        if (isAlwaysOpen(path)) continue;
        expect([name, method, path, ...answer(off)]).toEqual([name, method, path, ...CLOSED]);
        if (isOpen) expect([name, method, path, ...answer(walled)]).not.toEqual([name, method, path, ...CLOSED]);
      }
    }
  });

  test('a closed route does the same work for everybody else in both states, so the time it takes tells nothing', async () => {
    const who = Object.values(await callers()).filter(({ as }) => !as);
    const requests = [
      ...who.flatMap(({ key }) => ['/api/add-ons', '/api/add-ons/me', '/api/tastings', '/api/tasting-groups', `/api/tasting-guest/invite/${OBJECT_ID}`, `/api/tasting-writeups/${OBJECT_ID}`]
        .map((path) => () => call('GET', path, { key }))),
      ...['check', 'tell'].map((ask) => () => call('POST', `/api/wines/${ask}`, { key: models.ApiToken.generateToken(), json: {} })),
      ...[OURS, THEIRS].flatMap(({ clientId }) => [() => exchange('no such code', clientId), () => refresh('no such token', clientId)]),
    ];
    const queriesOf = async () => {
      const queries = [];
      // The indexes a start of the server builds in the background are no request's work.
      mongoose.set('debug', (collection, method) => { if (method !== 'createIndex') queries.push(`${collection}.${method}`); });
      try { for (const send of requests) await send(); } finally { mongoose.set('debug', false); }
      return queries;
    };
    // Whose address it is, is asked once a minute, by whoever comes first.
    await call('GET', '/api/tastings', { key: people.member.session });
    const walled = await queriesOf();
    expect(walled.length).toBeGreaterThan(0);
    expect(walled).toEqual(await inState('off', queriesOf));
  });

  test('the super admin reads how to build an add-on, and the document everybody reads says nothing of it', async () => {
    const chapter = (body) => JSON.stringify(body).includes('## Build an add-on');
    const own = await call('GET', '/api/add-ons/guide', { key: people.superAdmin.session });
    expect([own.status, chapter(own.body)]).toEqual([200, true]);
    const everybodys = await call('GET', '/api/openapi.json', { key: people.superAdmin.session });
    expect([everybodys.status, chapter(everybodys.body)]).toEqual([200, false]);
  });

  test('what an owner whose credential ran out is told: to renew it, and not that the feature is gone', async () => {
    const { key } = await newKey(people.superAdmin, { expiresAt: new Date(Date.now() - 1000) });
    expect(answer(await call('GET', '/api/add-ons/me', { key }))).toEqual([401, { error: 'Token expired' }]);
    expect(answer(await call('GET', '/api/tastings', { key: people.superAdmin.expired }))).toEqual([401, { error: 'Token expired' }]);
  });

  test('the routes a key shares with others, and the public documents, are the same for everybody else', async () => {
    const SHARED = [
      ['POST', '/api/wines/check', { json: { name: 'Barolo', producer: 'Somebody' } }],
      ['POST', '/api/wines/check-list', { json: { wines: [{ newWine: { name: 'Barolo', producer: 'Somebody' } }] } }],
      ['POST', '/api/wines/tell', { json: { name: 'Barolo', producer: 'Somebody' } }],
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
    for (const [name, { key, as }] of Object.entries(who)) {
      for (const [method, path, options] of SHARED) {
        const send = () => call(method, path, { key, ...options });
        const off = await inState('off', send);
        const walled = await send();
        if (!as) expect([name, method, path, walled]).toEqual([name, method, path, off]);
        else if (JSON.stringify(walled) !== JSON.stringify(off)) differs.push(`${name}: ${method} ${path}`);
      }
    }
    // The panel stays shut for him here: it is open from its own address only.
    expect(differs).toEqual([
      'the super admin: GET /api/auth/me',
      'the super admin: POST /api/mcp/oauth/approve',
      'the super admin: POST /api/mcp/oauth/approve',
      "the super admin's key: POST /api/wines/check",
      "the super admin's key: POST /api/wines/check-list",
      "the super admin's key: POST /api/wines/tell",
      "the super admin's key: POST /api/bottles",
      "the super admin's key: POST /api/wishlist",
      "the super admin's key that ran out: POST /api/wines/check",
      "the super admin's key that ran out: POST /api/wines/check-list",
      "the super admin's key that ran out: POST /api/wines/tell",
      "the super admin's key that was ended: POST /api/wines/check",
      "the super admin's key that was ended: POST /api/wines/check-list",
      "the super admin's key that was ended: POST /api/wines/tell",
    ]);
  });

  test('the signed-in user says which features only this account has, to nobody else, and does so from the sign-in on', async () => {
    const userOf = async (person) => (await call('GET', '/api/auth/me', { key: person.session })).body.user;
    expect((await userOf(people.superAdmin)).superAdminFeatures).toEqual(['tastings', 'addOns']);
    const signedIn = async (username) => (await call('POST', '/api/auth/login', { json: { username, password: PASSWORD } })).body.user;
    expect((await signedIn('super-admin')).superAdminFeatures).toEqual(['tastings', 'addOns']);
    expect(await signedIn('member')).not.toHaveProperty('superAdminFeatures');
    for (const person of [people.member, people.admin, people.builder]) expect(await userOf(person)).not.toHaveProperty('superAdminFeatures');
    const listed = (await call('GET', '/api/site/features', { key: people.superAdmin.session })).body.features.map((f) => f.key);
    expect(listed).not.toContain('addOns');
    expect(listed).not.toContain('tastings');
  });

  // ── The consent flow ──────────────────────────────────────────────────────

  test('/authorize says the same whatever the state, and whether there is such an add-on or not', async () => {
    const page = (request) => `${SITE}/add-ons/connect?${new URLSearchParams(request)}`;
    const asked = { client_id: OURS.clientId, redirect_uri: OURS.redirectUri, code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: RIGHTS.join(' '), state: 'a b&c=1' };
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

  test("a code and a refresh token of another member, or for another add-on, are answered as while the feature is off, and nothing of it is spent", async () => {
    for (const [person, app] of [[people.member, OURS], [people.admin, OURS], [people.member, THEIRS], [people.superAdmin, THEIRS]]) {
      const [code, { key, refreshToken }] = [await newCode(person, app), await newKey(person, {}, app)];
      const nobody = `addon_${'0'.repeat(48)}`;
      const asked = async () => [
        await exchange(code, app.clientId), await exchange('no such code'), await exchange(code, nobody), await atToken({ grant_type: 'authorization_code' }),
        await refresh(refreshToken, app.clientId), await refresh('no such token'), await refresh(refreshToken, nobody), await atToken({ grant_type: 'refresh_token' }),
        await atToken({}), await atToken({ grant_type: 'password' }),
      ];
      const off = await inState('off', asked);
      expect(await asked()).toEqual(off);
      for (const res of off) expect(answer(res)).toEqual([401, { error: 'invalid_client', error_description: 'client authentication failed' }]);
      // Back in the open, all of it still works.
      await inState('beta', async () => {
        expect((await call('GET', '/api/add-ons/me', { key })).status).toBe(200);
        expect([(await exchange(code, app.clientId)).status, (await refresh(refreshToken, app.clientId)).status]).toEqual([200, 200]);
      });
    }
  });

  test('another add-on that the super admin allowed while add-ons were open is closed to them too: no link of its builder shows it, gets an answer or a key', async () => {
    const { key, refreshToken } = await newKey(people.superAdmin, {}, THEIRS);
    const { version } = (await inState('beta', () => call('GET', consentPath(THEIRS), { key: people.superAdmin.session }))).body;
    const his = { key: people.superAdmin.session };
    expect(answer(await call('GET', consentPath(THEIRS), his))).toEqual([404, { error: expect.any(String), code: 'addon_not_found' }]);
    for (const approved of [true, false]) {
      const sent = await call('POST', '/api/mcp/oauth/approve', { ...his, json: approval({ approved, version }, THEIRS) });
      expect([approved, ...answer(sent)]).toEqual([approved, 400, { error: expect.any(String), code: 'addon_link_invalid' }]);
    }
    expect(answer(await refresh(refreshToken, THEIRS.clientId))[0]).toBe(401);
    expect(answer(await call('GET', '/api/add-ons/me', { key }))).toEqual(CLOSED);
    expect((await call('POST', '/api/bottles', { key, json: {} })).body).toEqual({ error: 'API token scope insufficient for this request' });
  });

  test('ending a key works for everybody, in every state', async () => {
    for (const [person, app] of [[people.member, OURS], [people.superAdmin, OURS], [people.superAdmin, THEIRS]]) {
      await models.ApiToken.deleteMany({ user: person._id });
      const [own, revoked, listed] = [await newKey(person, {}, app), await newKey(person, {}, app), await newKey(person, {}, app)];
      expect((await call('DELETE', '/api/tokens/self', { key: own.key })).status).toBe(200);
      expect((await call('POST', '/api/mcp/oauth/revoke', { form: { client_id: app.clientId, token: revoked.refreshToken } })).status).toBe(200);
      expect((await call('GET', '/api/add-ons/connected', { key: person.session })).body.connected.map((entry) => entry.name)).toEqual([app.name]);
      expect((await call('DELETE', `/api/add-ons/connected/${app.clientId}`, { key: person.session })).status).toBe(200);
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
    expect([shown.status, shown.body.addOn.name, shown.body.rights]).toEqual([200, OURS.name, RIGHTS]);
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

    // The answer to a renewal can be lost: the app sends the same one once more.
    expect((await refresh(first.refreshToken)).status).toBe(200);
    const renewed = await refresh(first.refreshToken);
    expect(renewed.status).toBe(200);
    expect((await whoami(renewed.body.access_token)).status).toBe(200);
    // Its own code and an ended key are his still: the app is told to connect again, not that there is nothing.
    expect(answer(await exchange(first.code))[1].error).toBe('invalid_grant');
    expect((await call('DELETE', `/api/add-ons/connected/${OURS.clientId}`, { key: people.superAdmin.session })).status).toBe(200);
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

  // ── What it leaves with others ────────────────────────────────────────────

  const his = (method, path, json) => call(method, path, { key: people.superAdmin.session, json });
  const exportOf = async (person) => (await call('GET', '/api/users/me/export', { key: person.session })).body;

  test('nobody is invited to a tasting or a group, so no tasting is in another member\'s data', async () => {
    const tasting = (await his('POST', '/api/tastings', { name: 'Behind the wall', mode: 'open', wines: [{ name: 'Mystery Rioja', producer: 'Unknown bodega' }] })).body.tasting;
    const group = (await his('POST', '/api/tasting-groups', { name: 'Wall club' })).body.group;
    const userIds = [String(people.member._id)];
    const REFUSED = [400, { error: expect.stringMatching(/^Tastings are on for you alone/) }];
    expect(answer(await his('POST', `/api/tastings/${tasting.id}/invitations`, { userIds }))).toEqual(REFUSED);
    expect(answer(await his('POST', `/api/tasting-groups/${group.id}/invitations`, { userIds }))).toEqual(REFUSED);
    const { tastings, tastingGroups } = await exportOf(people.member);
    expect([tastings ?? [], tastingGroups ?? []]).toEqual([[], []]);

    // Members who were with him while tastings were open are not asked again by the next evening, nor by a group made of the last.
    await inState('beta', async () => {
      for (const [path, id] of [['/api/tastings', tasting.id], ['/api/tasting-groups', group.id]]) {
        expect((await his('POST', `${path}/${id}/invitations`, { userIds })).body.invited).toBe(1);
        expect((await call('POST', `${path}/${id}/respond`, { key: people.member.session, json: { accept: true } })).status).toBe(200);
      }
    });
    const evening = await his('POST', '/api/tastings', { group: group.id });
    const club = await his('POST', '/api/tasting-groups', { name: 'Second club', fromTasting: tasting.id });
    expect([evening.status, evening.body.invited, club.status, club.body.invited]).toEqual([201, 0, 201, 0]);
    const withMember = { $elemMatch: { user: people.member._id } };
    expect([await models.Tasting.countDocuments({ tasters: withMember }), await models.TastingGroup.countDocuments({ members: withMember })]).toEqual([1, 1]);
  });

  test('somebody who was in a tasting before is not told of it while its page is not there for them', async () => {
    const { notifyResults } = require('../services/tastingNotify');
    const tasting = { _id: new mongoose.Types.ObjectId(), host: people.superAdmin._id, name: 'Last week', tasters: [{ user: people.member._id, state: 'joined', role: 'taster' }] };
    const told = () => models.Notification.countDocuments({ type: 'tasting_results', user: people.member._id });
    await notifyResults(tasting);
    expect(await told()).toBe(0);
    await inState('beta', () => notifyResults(tasting));
    expect(await told()).toBe(1);
  });

  test('our own app reaches the cellars he owns and none that is shared with him: it adds nothing there and tells nothing of it', async () => {
    const neighbour = await newPerson('neighbour');
    const shared = await models.Cellar.create({ name: 'Theirs', user: neighbour._id, members: [{ user: people.superAdmin._id, role: 'editor' }] });
    const own = await models.Cellar.create({ name: 'His', user: people.superAdmin._id });
    const wine = new mongoose.Types.ObjectId();
    await models.WineDefinition.collection.insertOne({ _id: wine, name: 'Barolo', producer: 'Somebody', type: 'red', normalizedKey: 'somebody:barolo', createdAt: new Date() });
    await models.Bottle.collection.insertMany([
      { user: neighbour._id, cellar: shared._id, wineDefinition: wine, vintage: '2015', status: 'active', rating: 4, ratingScale: '5' },
      { user: people.superAdmin._id, cellar: own._id, wineDefinition: wine, vintage: '2019', status: 'active' },
    ]);
    const { key } = await newKey(people.superAdmin);
    const add = (cellar) => call('POST', '/api/bottles', { key, json: { cellar: String(cellar._id), wineDefinition: String(wine), vintage: '2020' } });
    const seen = async () => {
      const [cellars, checked] = [await call('GET', '/api/add-ons/cellars', { key }), await call('POST', '/api/wines/check', { key, json: { wineDefinition: String(wine) } })];
      return { cellars: cellars.body.cellars.map(({ name }) => name).sort(), owned: checked.body.owned.vintages.map(({ vintage }) => vintage), rated: checked.body.rated.vintages.length };
    };

    expect(await seen()).toEqual({ cellars: ['His'], owned: ['2019'], rated: 0 });
    // An assistant of his is no add-on: it goes on counting what he may edit.
    const { checkWine } = require('../services/wineCheck');
    const asked = await checkWine({ req: { user: { id: String(people.superAdmin._id) } }, userId: String(people.superAdmin._id) }, { wineDefinition: String(wine) });
    expect(asked.data.owned.bottles).toBe(2);
    expect(await inState('beta', seen)).toEqual({ cellars: ['His', 'Theirs'], owned: ['2015', '2019'], rated: 1 });

    expect(answer(await add(shared))).toEqual([404, expect.objectContaining({ code: 'cellar_not_found' })]);
    expect((await add(own)).status).toBe(201);
    const [log, theirs] = [await call('GET', `/api/cellars/${shared._id}/audit`, { key: neighbour.session }), await exportOf(neighbour)];
    expect([log.status, theirs.bottles.length]).toEqual([200, 1]);
    expect(JSON.stringify([log.body, theirs])).not.toContain(OURS.clientId);
  });

  // ── An assistant's tools ──────────────────────────────────────────────────

  test('an assistant has the tools and the words of the feature for the super admin only, and a tool it lists already runs for nobody else', async () => {
    require('../mcp/tools');
    const { allTools } = require('../mcp/registry');
    const server_ = require('../mcp/server');
    const SCOPES = ['read', 'consume', 'write'];
    // What the client of a member with these roles is told; nobody signed in has the anonymous surface.
    const toldTo = async (id, roles) => {
      const { instructions, tools } = await server_.toldTo(id ? { user: { id, roles }, scopes: SCOPES } : { anonymous: true, scopes: ['public'] });
      return { instructions, tools: tools.map(({ tool, description }) => [tool.name, description]) };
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
