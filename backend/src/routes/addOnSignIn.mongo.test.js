/**
 * Sign in with Cellarion (OpenID Connect), the way a sign-in library does it, on the
 * REAL app against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * An app lets somebody in because of one signed answer. A library checks it to the letter:
 * who signed it, for which app, for which request. If one word is not as the discovery
 * document says, nobody can sign in; and if a check here is too loose, somebody else can.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_add_on_sign_in`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'add-on-sign-in-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'add-on-sign-in-meili-key-012345678';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'https://cellar.example.org';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({ Meilisearch: class { index() { return {}; } health() { return Promise.reject(new Error('no search in this test')); } } }));

const crypto = require('crypto');
const http = require('http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { assertContractDb } = require('../openapi/contract.fixtures');
const featureFlags = require('../config/featureFlags');
const { ALGORITHM, SIGNS_FOR_MS, issueIdToken } = require('../services/idToken');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_add_on_sign_in'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/addOnSignIn.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

const SITE = 'https://cellar.example.org';
const REDIRECT = 'https://club.example/callback';
// RFC 7636 Appendix B.
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

describeWithMongo('signing in with Cellarion (real MongoDB)', () => {
  let server; let base; let models;
  const oid = () => new mongoose.Types.ObjectId();
  let ip = 0;
  /** `address` as the server names it itself: with the address of the site, or without. */
  const call = async (method, address, { key, json, form } = {}) => {
    ip += 1;
    const res = await fetch(base + address.replace(SITE, ''), {
      method, redirect: 'manual',
      headers: {
        'X-Forwarded-For': `10.12.${(ip >> 8) & 255}.${ip & 255}`, ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(json ? { 'Content-Type': 'application/json' } : {}), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: json ? JSON.stringify(json) : form && new URLSearchParams(form).toString(),
    });
    return { status: res.status, headers: res.headers, location: res.headers.get('location'), body: await res.json().catch(() => null) };
  };

  const newMember = async (username) => {
    const _id = oid();
    await models.User.collection.insertOne({ _id, username, email: `${username}@example.org`, roles: ['user'], emailVerified: true, preferences: { language: 'sv' } });
    return { _id, session: jwt.sign({ id: String(_id), roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' }) };
  };
  const newClient = async (kind, name = 'Tasting Club') => {
    const clientId = `${kind === 'addOn' ? 'addon' : 'mcpc'}_${crypto.randomBytes(24).toString('hex')}`;
    await models.OAuthClient.collection.insertOne({
      clientId, clientName: name, redirectUris: [REDIRECT], tokenEndpointAuthMethod: 'none', grantTypes: ['authorization_code', 'refresh_token'], responseTypes: ['code'],
      ...(kind === 'addOn' ? { audience: 'api', scopes: [], memberIdSalt: crypto.randomBytes(16).toString('hex') } : {}),
    });
    if (kind === 'addOn') await models.AddOn.collection.insertOne({ clientId, name, nameKey: clientId, owner: oid(), operator: 'A', website: 'https://club.example/', privacyUrl: 'https://club.example/p', updatedAt: new Date() });
    return clientId;
  };

  const discover = async () => (await call('GET', '/.well-known/openid-configuration')).body;
  const askFor = (server_, client, over) => `${server_.authorization_endpoint}?${new URLSearchParams({
    response_type: 'code', client_id: client, redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: 'S256', state: 'st', ...over,
  })}`;
  /** What the page of the app does with the address it was opened at (pages/ConnectAddOn). Returns the address the browser goes to. */
  const press = async (member, page, approved = true) => {
    const asked = Object.fromEntries(new URL(page).searchParams);
    const version = asked.client_id.startsWith('addon_')
      ? (await call('GET', `/api/add-ons/consent?${new URLSearchParams({ client_id: asked.client_id, redirect_uri: asked.redirect_uri, scope: asked.scope })}`, { key: member.session })).body.version : undefined;
    const { status, body } = await call('POST', '/api/mcp/oauth/approve', { key: member.session, json: { ...asked, approved, ...(version ? { scopes: ['identity'], version } : {}) } });
    expect([status, body]).toEqual([200, { redirect: expect.any(String) }]);
    return new URL(body.redirect).searchParams;
  };
  const trade = async (server_, client, back) => call('POST', server_.token_endpoint, { form: { grant_type: 'authorization_code', client_id: client, code: back.get('code'), code_verifier: VERIFIER, redirect_uri: REDIRECT } });
  /** All of it, checked like a library checks it. Returns { keys, claims }. */
  const signIn = async (member, client, { scope = 'openid', nonce = crypto.randomUUID() } = {}) => {
    const server_ = await discover();
    const { status, location } = await call('GET', askFor(server_, client, { scope, nonce }));
    expect([status, location.startsWith(`${SITE}/add-ons/connect?`)]).toEqual([302, true]);
    const back = await press(member, location);
    expect([back.get('state'), back.get('iss')]).toEqual(['st', server_.issuer]);
    const { status: traded, body: keys } = await trade(server_, client, back);
    expect(traded).toBe(200);
    const { kid, alg } = jwt.decode(keys.id_token, { complete: true }).header;
    expect(server_.id_token_signing_alg_values_supported).toEqual([alg]);
    const jwk = (await call('GET', server_.jwks_uri)).body.keys.find((key) => key.kid === kid);
    const claims = jwt.verify(keys.id_token, crypto.createPublicKey({ key: jwk, format: 'jwk' }), { algorithms: [ALGORITHM], issuer: server_.issuer, audience: client, nonce });
    return { keys, claims };
  };

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    models = Object.fromEntries(['AddOn', 'ApiToken', 'OAuthAuthCode', 'OAuthClient', 'OAuthSigningKey', 'User'].map((name) => [name, require(`../models/${name}`)]));
    await Promise.all(Object.values(models).map((model) => model.syncIndexes()));
    featureFlags.set({ addOns: { state: 'everyone' } });
    server = http.createServer(require('../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    featureFlags.set({});
    if (server) await new Promise((r) => server.close(r));
    if (mongoose.connection.readyState !== 1) return;
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  afterEach(() => jest.restoreAllMocks());

  test('the first two who sign in, at the same moment, get one key made and not two', async () => {
    const [client, member] = [await newClient('addOn'), await newMember('first')];
    await Promise.all([1, 2].map(() => issueIdToken(member._id, { clientId: client })));
    expect(await models.OAuthSigningKey.countDocuments()).toBe(1);
  });

  test('a library gets from the address of the site to a member it can trust, and the user info says the same', async () => {
    const [club, quiz, anna] = [await newClient('addOn'), await newClient('addOn', 'Wine Quiz'), await newMember('anna')];
    const { keys, claims } = await signIn(anna, club);
    expect(claims).toEqual({
      iss: SITE, sub: expect.stringMatching(/^[0-9a-f]{32}$/), aud: club, iat: expect.any(Number), exp: claims.iat + 3600,
      nonce: expect.any(String), preferred_username: 'anna', locale: 'sv',
    });
    const server_ = await discover();
    expect(server_.issuer).toBe(SITE);
    const me = (await call('GET', server_.userinfo_endpoint, { key: keys.access_token })).body;
    expect([me.sub, me.id, me.username]).toEqual([claims.sub, claims.sub, 'anna']);
    // The same the next time, and another one elsewhere.
    expect((await signIn(anna, club)).claims.sub).toBe(claims.sub);
    expect((await signIn(anna, quiz)).claims.sub).not.toBe(claims.sub);
    expect(JSON.stringify([claims, me])).not.toContain('@');
  });

  test('who does not ask for openid gets no such token, and an assistant gets none whatever it asks for', async () => {
    const server_ = await discover();
    const [club, assistant, ben] = [await newClient('addOn'), await newClient('assistant'), await newMember('ben')];
    for (const [client, scope] of [[club, 'identity'], [assistant, 'openid read']]) {
      const { location } = await call('GET', askFor(server_, client, { scope, nonce: 'n' }));
      const back = await press(ben, location);
      const { status, body } = await trade(server_, client, back);
      expect([client, status, Object.keys(body).sort()]).toEqual([client, 200, ['access_token', 'expires_in', 'refresh_token', 'scope', 'token_type']]);
      // Nothing is new for an assistant.
      expect([client, new URL(location).searchParams.has('nonce'), back.has('iss')]).toEqual([client, client === club, client === club]);
    }
  });

  test('a library is told what cannot be, in its own words and with the server that says so', async () => {
    const server_ = await discover();
    const [club, carl] = [await newClient('addOn'), await newMember('carl')];
    const { status, location } = await call('GET', askFor(server_, club, { scope: 'openid', prompt: 'none' }));
    const refused = new URL(location);
    expect([status, refused.origin + refused.pathname]).toEqual([302, REDIRECT]);
    expect(['error', 'state', 'iss'].map((name) => refused.searchParams.get(name))).toEqual(['interaction_required', 'st', SITE]);

    const cancelled = await press(carl, (await call('GET', askFor(server_, club, { scope: 'openid' }))).location, false);
    expect(['error', 'state', 'iss'].map((name) => cancelled.get(name))).toEqual(['access_denied', 'st', SITE]);
  });

  test('another key signs after three months, and the old one can be read for as long as its last token is good', async () => {
    const [client, member] = [{ clientId: await newClient('addOn') }, await newMember('dora')];
    const kidOf = async () => jwt.decode(await issueIdToken(member._id, client), { complete: true }).header.kid;
    const old = await kidOf();
    const now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now + SIGNS_FOR_MS);
    const next = await kidOf();
    expect(next).not.toBe(old);
    expect(await kidOf()).toBe(next);
    jest.restoreAllMocks();
    const { body, headers } = await call('GET', '/api/mcp/oauth/keys');
    expect(body.keys.map((key) => key.kid)).toEqual([next, old]);
    // One that has never been seen must be found at once, and only the public half is there.
    expect(headers.get('cache-control')).toBe('no-cache');
    for (const key of body.keys) expect(Object.keys(key).sort()).toEqual(['alg', 'e', 'kid', 'kty', 'n', 'use']);
    const row = await models.OAuthSigningKey.findOne({ kid: old }).lean();
    expect(row.expiresAt.getTime()).toBeGreaterThan(row.createdAt.getTime() + SIGNS_FOR_MS + 3600 * 1000);
  });

  test('a copy of the database cannot sign: the private key is sealed, and with another secret the server makes a new one', async () => {
    const rows = await models.OAuthSigningKey.find().sort({ createdAt: -1 }).lean();
    for (const { privateKey } of rows) {
      expect(() => crypto.createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' })).toThrow();
    }
    const secret = process.env.JWT_SECRET;
    const [client, member] = [{ clientId: await newClient('addOn') }, await newMember('emil')];
    const now = Date.now();
    try {
      process.env.JWT_SECRET = 'another secret, after the old one was lost';
      // Past the key in memory, while the newest row would still sign.
      await models.OAuthSigningKey.updateOne({ kid: rows[0].kid }, { $set: { createdAt: new Date(now + 2 * SIGNS_FOR_MS) } });
      jest.spyOn(Date, 'now').mockImplementation(() => now + 2 * SIGNS_FOR_MS + 1000);
      const { kid } = jwt.decode(await issueIdToken(member._id, client), { complete: true }).header;
      expect(rows.map((row) => row.kid)).not.toContain(kid);
      // And whoever knows the old secret can sign nothing that anybody would believe.
      jest.restoreAllMocks();
      expect((await call('GET', '/api/mcp/oauth/keys')).body.keys.map((key) => key.kid)).toEqual([kid]);
    } finally {
      process.env.JWT_SECRET = secret;
    }
  });

  test('while add-ons are closed there is nothing to discover', async () => {
    for (const state of ['off', 'superadmin']) {
      featureFlags.set({ addOns: { state } });
      try {
        for (const address of ['/.well-known/openid-configuration', '/api/mcp/oauth/keys']) {
          expect([state, address, (await call('GET', address)).status]).toEqual([state, address, 404]);
        }
      } finally {
        featureFlags.set({ addOns: { state: 'everyone' } });
      }
    }
  });
});
