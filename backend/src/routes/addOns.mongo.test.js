/**
 * An add-on from its registration to its end, on the REAL app against a REAL
 * MongoDB: a builder registers it at /api/add-ons and changes it, members
 * approve it on the consent screen, and the add-on trades codes and refresh
 * tokens for keys with the id and the secret it was given.
 *
 * WHY THIS TEST EXISTS:
 * An add-on is two rows, and each member who connected it holds a third. The
 * builder's side is written by services/addOnOps, the member's by
 * routes/mcpOAuth, and middleware/apiTokenAuth judges every request by both.
 * Each has a suite of its own, on stand-ins or on rows written by hand; this
 * one shows that what the one side writes is what the other side reads. And
 * only a database shows whether the unique index refuses a look-alike name with
 * the error the service reads, also when two arrive at once, and what an update
 * leaves on a stored key.
 *
 * What a person or an add-on does goes through its real HTTP route. The stored
 * rows are read through the driver, for what none of them can see. The keys by
 * themselves, the AI connections and how the two kinds are counted have their
 * suite in mcpOAuth.apiAudience.mongo.test.js; what a member reads before they
 * allow an add-on, the limits and the list in Settings theirs in
 * addOnConnect.mongo.test.js.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_add_ons`, dropped before and after. Skipped without it,
 * except in CI, where a missing address is an error.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'add-ons-suite-'.repeat(5);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'add-ons-meili-key-0123456789abcdef';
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
const { CURRENT_ADDON_RULES_VERSION } = require('../config/legal');
const { assertContractDb, PASSWORD } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_add_ons'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the add-on test needs a MongoDB');
  console.warn('routes/addOns.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
}
jest.setTimeout(60000);

// At bcrypt's lowest cost: a password is checked for nearly every change here,
// and at the cost the app hashes with, that would be most of the suite's time.
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
// RFC 7636 Appendix B.
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const REDIRECT = 'https://planner.example/callback';
const AI_REDIRECT = 'https://assistant.example/callback';
const NO_SUCH_CLIENT = `addon_${'0'.repeat(48)}`;
const CONNECT_PAGE = `${process.env.FRONTEND_URL}/add-ons/connect`;

const OWN_FIELDS = {
  purpose: 'Plans where new bottles go before you buy them.', operator: 'Example AB', website: 'https://planner.example/',
  privacyUrl: 'https://planner.example/privacy', contactEmail: 'hello@planner.example', cost: 'Free',
};
const RIGHTS = ['identity', 'wishlist_add', 'wine_match'];

describeWithMongo('add-ons on the real app (real MongoDB)', () => {
  let server; let base; let User; let AddOn; let OAuthClient; let ApiToken; let AuditLog; let SCOPE_ALLOWLIST;
  const setAddOns = (state) => featureFlags.set({ addOns: { state } });

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    [User, AddOn, OAuthClient, ApiToken, AuditLog] = ['User', 'AddOn', 'OAuthClient', 'ApiToken', 'AuditLog'].map((name) => require(`../models/${name}`));
    ({ SCOPE_ALLOWLIST } = require('../middleware/apiTokenAuth'));
    await Promise.all([User, AddOn, OAuthClient, ApiToken, require('../models/OAuthAuthCode')].map((model) => model.syncIndexes()));
    setAddOns('beta');
    server = http.createServer(require('../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  }, 180000);

  afterAll(async () => {
    featureFlags.set({});
    if (server) await new Promise((r) => server.close(r));
    if (mongoose.connection.readyState === 1) {
      assertContractDb();
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  // ── Requests ──────────────────────────────────────────────────────────────

  let ip = 0;
  /** One request, each from an address of its own so no limiter counts them together. */
  const call = async (method, path, { key, basic, json, form } = {}) => {
    ip += 1;
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {
        'X-Forwarded-For': `10.8.${(ip >> 8) & 255}.${ip & 255}`,
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(basic ? { Authorization: `Basic ${Buffer.from(basic).toString('base64')}` } : {}),
        ...(json ? { 'Content-Type': 'application/json' } : {}),
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: json ? JSON.stringify(json) : (form ? new URLSearchParams(form).toString() : undefined),
    });
    const text = await res.text();
    let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, body, text };
  };
  const answer = (res) => [res.status, res.body ?? res.headers.get('location')];
  const refusal = (res) => [res.status, res.body.code];

  // ── The builder ───────────────────────────────────────────────────────────

  /** A member of their own for each test: the caps count per member. `send` calls /api/add-ons and confirms the password. */
  const newMember = async (username, { claims, ...fields } = {}) => {
    // insertMany leaves the hash alone; a save would hash it once more.
    const [user] = await User.insertMany([{ username, email: `${username}@contract.test`, password: PASSWORD_HASH, ...fields }]);
    const session = jwt.sign({ id: String(user._id), roles: ['user'], ...claims }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const send = (method, path = '', json = {}) => call(method, `/api/add-ons${path}`, {
      key: session, ...(method === 'GET' ? {} : { json: { password: PASSWORD, ...json } }),
    });
    const register = (name, over = {}) => send('POST', '', {
      ...OWN_FIELDS, name, rights: RIGHTS, redirectUris: [REDIRECT], runsOn: 'server', acceptRules: true, ...over,
    });
    return { _id: user._id, email: user.email, session, send, register };
  };

  /** An add-on this member registered, as the answer shows it, with the secret it was given (none for a device). */
  const registered = async (builder, name, over) => {
    const res = await builder.register(name, over);
    expect([name, res.status]).toEqual([name, 201]);
    return { ...res.body.addOn, secret: res.body.clientSecret };
  };

  // ── The member and the add-on ─────────────────────────────────────────────

  /** The add-on sends the member to the consent page. */
  const authorize = (addOn, { redirectUri = REDIRECT, rights = RIGHTS } = {}) => call('GET', `/api/mcp/oauth/authorize?${new URLSearchParams({
    client_id: addOn.clientId, redirect_uri: redirectUri, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: rights.join(' '),
  })}`);

  /** What that page asks the server for: who the add-on is, and the version of what it says. */
  const consentPage = (member, addOn, { asked = RIGHTS, redirectUri = REDIRECT } = {}) => call('GET', `/api/add-ons/consent?${new URLSearchParams({
    client_id: addOn.clientId, redirect_uri: redirectUri, scope: asked.join(' '),
  })}`, { key: member.session });
  /** The member's answer there: yes to `chosen` of what was asked for, or no. */
  const approve = (member, client, { asked = RIGHTS, chosen = asked, approved = true, redirectUri = REDIRECT, version } = {}) => call('POST', '/api/mcp/oauth/approve', {
    key: member.session,
    json: {
      client_id: client.clientId, redirect_uri: redirectUri, code_challenge: CHALLENGE, code_challenge_method: 'S256', approved,
      scope: asked.join(' '), scopes: chosen, version,
    },
  });
  const answerConsent = async (member, addOn, consent) => approve(member, addOn, { ...consent, version: (await consentPage(member, addOn, consent)).body.version });
  const codeIn = (res) => {
    expect(res.status).toBe(200);
    return new URL(res.body.redirect).searchParams.get('code');
  };
  const codeFrom = async (member, addOn, consent) => codeIn(await answerConsent(member, addOn, consent));

  /** /token or /revoke as the add-on calls it: with its id and secret in the header, or with its id alone when it runs on a device. */
  const asAddOn = (addOn, endpoint, form) => call('POST', `/api/mcp/oauth/${endpoint}`, addOn.secret
    ? { basic: `${addOn.clientId}:${addOn.secret}`, form }
    : { form: { client_id: addOn.clientId, ...form } });
  const exchange = (addOn, code) => asAddOn(addOn, 'token', { grant_type: 'authorization_code', code, code_verifier: VERIFIER });
  const refresh = (addOn, refreshToken) => asAddOn(addOn, 'token', { grant_type: 'refresh_token', refresh_token: refreshToken });

  const keyIn = (res) => {
    expect(res.status).toBe(200);
    return { key: res.body.access_token, refreshToken: res.body.refresh_token, scope: res.body.scope };
  };
  /** The member connects the add-on; returns its key, refresh token and scope. */
  const connect = async (member, addOn, consent) => keyIn(await exchange(addOn, await codeFrom(member, addOn, consent)));

  /** The member connects an assistant that registered itself. */
  const connectAi = async (member) => {
    const client = await call('POST', '/api/mcp/oauth/register', { json: { redirect_uris: [AI_REDIRECT], client_name: 'Test Assistant' } });
    expect(client.status).toBe(201);
    const ai = { clientId: client.body.client_id };
    return { ...ai, ...keyIn(await exchange(ai, codeIn(await approve(member, ai, { asked: ['read', 'write'], redirectUri: AI_REDIRECT })))) };
  };

  /** A request that needs `right`: GET /api/cellars is lent to it meanwhile, so one route that changes nothing serves for all of them. */
  const use = async (key, right) => {
    const ownRules = SCOPE_ALLOWLIST[right];
    SCOPE_ALLOWLIST[right] = [{ method: 'GET', pattern: /^\/api\/cellars$/ }];
    try {
      return await call('GET', '/api/cellars', { key });
    } finally {
      if (ownRules) SCOPE_ALLOWLIST[right] = ownRules;
      else delete SCOPE_ALLOWLIST[right];
    }
  };

  // ── What is stored ────────────────────────────────────────────────────────

  const storedAddOn = (id) => AddOn.collection.findOne({ _id: new mongoose.Types.ObjectId(String(id)) });
  const storedClient = (clientId) => OAuthClient.collection.findOne({ clientId });
  const storedKey = (key) => ApiToken.collection.findOne({ tokenHash: sha256(key) });
  const bothRows = async (addOn) => [await storedAddOn(addOn.id), await storedClient(addOn.clientId)];
  /** Everything the builder decides, from both rows. An exchange stamps the client row on the side, so that is left out. */
  const settingsOf = async (addOn) => {
    const [own, client] = await bothRows(addOn);
    const { clientName, scopes, redirectUris, clientSecretHash, tokenEndpointAuthMethod } = client;
    return { own, client: { clientName, scopes, redirectUris, clientSecretHash, tokenEndpointAuthMethod } };
  };
  const clientsAt = (redirectUri) => OAuthClient.collection.countDocuments({ redirectUris: redirectUri });

  /** The audit rows of an add-on, once there are `count` of them: they are written after the answer has gone. */
  const auditOf = async (addOnId, count) => {
    let rows = [];
    for (let tries = 0; tries < 100 && rows.length < count; tries += 1) {
      if (tries) await new Promise((r) => setTimeout(r, 50));
      rows = await AuditLog.find({ 'resource.type': 'addOn', 'resource.id': addOnId }).sort({ timestamp: 1 }).lean();
    }
    return rows;
  };

  // The builder's routes under /api/add-ons, as [method, path]. With the approve
  // screen's they are all that is closed while add-ons are switched off.
  const routesFor = (id) => [['GET', ''], ['POST', ''], ['PATCH', `/${id}`], ['POST', `/${id}/secret`], ['DELETE', `/${id}`]];
  const closableRoutesFor = (id) => [...routesFor(id), ['GET', '/consent']];

  // ── The cases ─────────────────────────────────────────────────────────────

  test('registering makes two rows, and the secret is in that one answer and nowhere else', async () => {
    const builder = await newMember('builder');
    const forServer = await builder.register('Cellar Planner', { rights: ['wine_match', 'identity', 'wishlist_add'] });
    const deviceRedirect = 'http://127.0.0.1:8123/callback';
    const forDevice = await builder.register('Pocket Planner', { runsOn: 'device', rights: ['bottles_add'], redirectUris: [deviceRedirect] });
    expect([forServer.status, forDevice.status]).toEqual([201, 201]);
    expect(forServer.headers.get('cache-control')).toBe('no-store');

    const { addOn, clientSecret } = forServer.body;
    expect(clientSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(addOn).toMatchObject({ ...OWN_FIELDS, name: 'Cellar Planner', runsOn: 'server', rights: RIGHTS, redirectUris: [REDIRECT], incomplete: false });
    expect(Object.keys(forDevice.body)).toEqual(['addOn']);
    const device = forDevice.body.addOn;
    expect(device).toMatchObject({ name: 'Pocket Planner', runsOn: 'device', rights: ['identity', 'bottles_add'], redirectUris: [deviceRedirect] });

    const [own, client] = await bothRows(addOn);
    expect(own).toMatchObject({ owner: builder._id, name: 'Cellar Planner', clientId: addOn.clientId, ...OWN_FIELDS, rulesVersion: CURRENT_ADDON_RULES_VERSION });
    expect(own.rulesAcceptedAt).toBeInstanceOf(Date);
    // A right or an address in two places could differ.
    for (const field of ['rights', 'scopes', 'redirectUris', 'runsOn']) expect(own).not.toHaveProperty(field);
    expect(client).toMatchObject({
      audience: 'api', scopes: ['wishlist_add', 'wine_match'], clientName: 'Cellar Planner', redirectUris: [REDIRECT],
      tokenEndpointAuthMethod: 'client_secret_basic', clientSecretHash: sha256(clientSecret),
      // A date here is the day MongoDB deletes the row.
      expiresAt: null,
    });
    expect(JSON.stringify(client)).not.toContain(String(builder._id));
    expect((await bothRows(device))[1]).toMatchObject({
      audience: 'api', scopes: ['bottles_add'], clientName: 'Pocket Planner', redirectUris: [deviceRedirect],
      tokenEndpointAuthMethod: 'none', clientSecretHash: null, expiresAt: null,
    });

    const list = await builder.send('GET');
    const members = { taken: 0, max: 25 };
    expect(list.body).toEqual({ addOns: [{ ...device, members }, { ...addOn, members }], max: 5, rules: { version: CURRENT_ADDON_RULES_VERSION } });

    // The whole database, the audit rows with it.
    await auditOf(addOn.id, 1);
    const collections = (await mongoose.connection.db.collections()).filter((c) => !c.collectionName.startsWith('system.'));
    const stored = JSON.stringify(await Promise.all(collections.map((c) => c.find().toArray())));
    expect(stored).toContain(addOn.clientId);
    expect(stored).not.toContain(clientSecret);
    expect(stored.split(sha256(clientSecret))).toHaveLength(2);
    expect(list.text).not.toContain(sha256(clientSecret));
  });

  test.each(['server', 'device'])('a member connects an add-on that runs on a %s, with what it was given at its registration', async (runsOn) => {
    const [builder, member] = [await newMember(`builds-${runsOn}`), await newMember(`joins-${runsOn}`)];
    const name = `Shelf ${runsOn}`;
    const addOn = await registered(builder, name, { runsOn, rights: ['wishlist_add', 'bottles_add', 'wine_match'] });
    const asked = ['identity', 'wishlist_add', 'bottles_add', 'wine_match'];

    const sent = await authorize(addOn, { rights: asked });
    expect(sent.status).toBe(302);
    const page = new URL(sent.headers.get('location'));
    expect([`${page.origin}${page.pathname}`, page.searchParams.get('client_id')]).toEqual([CONNECT_PAGE, addOn.clientId]);
    expect((await consentPage(member, addOn, { asked })).body).toMatchObject({ addOn: { name, operator: OWN_FIELDS.operator }, rights: asked, held: [] });

    // The member leaves two of the rights out.
    const code = await codeFrom(member, addOn, { asked, chosen: ['identity', 'wine_match'] });
    if (runsOn === 'server') {
      // Its id is public: without the right secret it gets nothing, and the code is not spent.
      for (const secret of [undefined, 'f'.repeat(64)]) {
        const refused = await exchange({ ...addOn, secret }, code);
        expect([refused.status, refused.body.error]).toEqual([401, 'invalid_client']);
      }
    }
    const { key, refreshToken, scope } = keyIn(await exchange(addOn, code));
    expect(scope).toBe('identity wine_match');
    const row = await storedKey(key);
    const granted = { user: member._id, origin: 'oauth', audience: 'api', oauthClientId: addOn.clientId, name, scopes: ['identity', 'wine_match'], revokedAt: null };
    expect(row).toMatchObject(granted);
    expect((await use(key, 'wine_match')).status).toBe(200);
    expect((await use(key, 'wishlist_add')).status).toBe(403);

    const next = keyIn(await refresh(addOn, refreshToken));
    expect(next.scope).toBe('identity wine_match');
    expect(await ApiToken.collection.findOne({ _id: row._id })).toMatchObject({ ...granted, tokenHash: sha256(next.key) });
    expect((await use(next.key, 'wine_match')).status).toBe(200);
    expect((await use(key, 'wine_match')).status).toBe(401);
  });

  test('a right the builder takes away is gone from the stored keys, from a refresh and from a code approved before', async () => {
    const [builder, member, late] = [await newMember('narrower'), await newMember('narrowed'), await newMember('narrowed-late')];
    const [addOn, other] = [await registered(builder, 'Vine Notes'), await registered(builder, 'Vine Notes Two')];
    const connection = await connect(member, addOn);
    const [otherKey, ai] = [(await connect(member, other)).key, await connectAi(member)];
    const earlyCode = await codeFrom(late, addOn);
    const aiRow = await storedKey(ai.key);
    expect((await use(connection.key, 'wine_match')).status).toBe(200);

    const edited = await builder.send('PATCH', `/${addOn.id}`, { rights: ['wishlist_add'] });
    expect([edited.status, edited.body.addOn.rights]).toEqual([200, ['identity', 'wishlist_add']]);
    expect((await storedClient(addOn.clientId)).scopes).toEqual(['wishlist_add']);

    expect((await storedKey(connection.key)).scopes).toEqual(['identity', 'wishlist_add']);
    expect((await use(connection.key, 'wine_match')).status).toBe(403);
    expect((await use(connection.key, 'wishlist_add')).status).toBe(200);
    const refreshed = keyIn(await refresh(addOn, connection.refreshToken));
    expect(refreshed.scope).toBe('identity wishlist_add');
    const early = keyIn(await exchange(addOn, earlyCode));
    expect([early.scope, (await storedKey(early.key)).scopes]).toEqual(['identity wishlist_add', ['identity', 'wishlist_add']]);

    // The member's other connections are none of this add-on's.
    expect((await storedKey(otherKey)).scopes).toEqual(RIGHTS);
    expect(await storedKey(ai.key)).toEqual(aiRow);

    // A key the save did not reach opens nothing, and saving the same rights again reaches it.
    await ApiToken.collection.updateOne({ tokenHash: sha256(refreshed.key) }, { $set: { scopes: RIGHTS } });
    expect((await use(refreshed.key, 'wine_match')).status).toBe(403);
    expect((await builder.send('PATCH', `/${addOn.id}`, { rights: ['wishlist_add'] })).status).toBe(200);
    expect((await storedKey(refreshed.key)).scopes).toEqual(['identity', 'wishlist_add']);

    // A right that comes back to the add-on does not come back to a key: that takes a new consent.
    expect((await builder.send('PATCH', `/${addOn.id}`, { rights: RIGHTS })).body.addOn.rights).toEqual(RIGHTS);
    expect((await use(refreshed.key, 'wine_match')).status).toBe(403);
    expect(keyIn(await refresh(addOn, refreshed.refreshToken)).scope).toBe('identity wishlist_add');

    // With every right gone a key still knows its member, and can still be ended.
    expect((await builder.send('PATCH', `/${addOn.id}`, { rights: [] })).status).toBe(200);
    expect((await storedKey(early.key)).scopes).toEqual(['identity']);
    expect((await call('DELETE', '/api/tokens/self', { key: early.key })).status).toBe(200);
  });

  test('a new name and new return addresses count from the next consent on', async () => {
    const [builder, member] = [await newMember('renamer'), await newMember('renamed')];
    const addOn = await registered(builder, 'Cork Diary');
    const { key } = await connect(member, addOn);
    const earlyCode = await codeFrom(member, addOn);
    const moved = 'https://planner.example/moved';

    const edited = await builder.send('PATCH', `/${addOn.id}`, { name: 'Cork Journal', redirectUris: [moved] });
    expect([edited.status, edited.body.addOn.name, edited.body.addOn.redirectUris]).toEqual([200, 'Cork Journal', [moved]]);

    expect(answer(await authorize(addOn))).toEqual([302, `${CONNECT_PAGE}?error=redirect_uri`]);
    expect(refusal(await consentPage(member, addOn))).toEqual([400, 'addon_link_invalid']);
    expect(new URL((await authorize(addOn, { redirectUri: moved })).headers.get('location')).searchParams.get('redirect_uri')).toBe(moved);
    expect((await consentPage(member, addOn, { redirectUri: moved })).body.addOn.name).toBe('Cork Journal');
    const refused = await exchange(addOn, earlyCode);
    expect([refused.status, refused.body.error]).toEqual([400, 'invalid_grant']);
    // The key goes on under the name its member approved.
    expect((await storedKey(key)).name).toBe('Cork Diary');
    expect((await use(key, 'wine_match')).status).toBe(200);
    // The old name is anyone's again.
    await registered(member, 'Cork Diary');
  });

  test('a new secret works at once and the old one no longer does', async () => {
    const [builder, member] = [await newMember('keysmith'), await newMember('keyholder')];
    const addOn = await registered(builder, 'Bottle Bell');
    const { key, refreshToken } = await connect(member, addOn);
    const code = await codeFrom(member, addOn);

    const res = await builder.send('POST', `/${addOn.id}/secret`);
    expect([res.status, res.headers.get('cache-control')]).toEqual([200, 'no-store']);
    expect(res.body.clientSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.clientSecret).not.toBe(addOn.secret);
    expect((await storedClient(addOn.clientId)).clientSecretHash).toBe(sha256(res.body.clientSecret));

    for (const refused of [await refresh(addOn, refreshToken), await exchange(addOn, code)]) {
      expect([refused.status, refused.body.error]).toEqual([401, 'invalid_client']);
    }
    // A key it holds goes on, and neither refusal spent anything.
    expect((await use(key, 'wine_match')).status).toBe(200);
    const renewed = { ...addOn, secret: res.body.clientSecret };
    expect([(await refresh(renewed, refreshToken)).status, (await exchange(renewed, code)).status]).toEqual([200, 200]);

    const onDevice = await registered(builder, 'Pocket Bell', { runsOn: 'device' });
    expect(refusal(await builder.send('POST', `/${onDevice.id}/secret`))).toEqual([400, 'addon_no_secret']);
    expect((await storedClient(onDevice.clientId)).clientSecretHash).toBeNull();
  });

  test('a removed add-on is unknown everywhere, every key for it is dead, and its name is free', async () => {
    const [builder, first, second] = [await newMember('remover'), await newMember('left-one'), await newMember('left-two')];
    const addOn = await registered(builder, 'Rack Radar');
    const [one, two] = [await connect(first, addOn), await connect(second, addOn)];
    const [code, ai] = [await codeFrom(second, addOn), await connectAi(first)];
    expect((await use(one.key, 'wine_match')).status).toBe(200);

    const removed = await builder.send('DELETE', `/${addOn.id}`);
    expect(answer(removed)).toEqual([200, { message: 'Add-on removed' }]);

    expect(await bothRows(addOn)).toEqual([null, null]);
    expect((await builder.send('GET')).body.addOns).toEqual([]);
    for (const { key } of [one, two]) {
      expect(answer(await use(key, 'wine_match'))).toEqual([401, { error: 'Invalid token' }]);
      expect((await storedKey(key)).revokedAt).toBeInstanceOf(Date);
    }
    // An exchange that had read the client row in time stores its key after the
    // others were ended, so that one has no date: it is just as dead.
    await ApiToken.collection.updateOne({ tokenHash: sha256(two.key) }, { $set: { revokedAt: null } });
    expect(answer(await use(two.key, 'wine_match'))).toEqual([401, { error: 'Invalid token' }]);

    // Told what an id that never existed is told.
    const nobody = { ...addOn, clientId: NO_SUCH_CLIENT };
    const ask = async (who) => [await refresh(who, one.refreshToken), await exchange(who, code), await authorize(who), await answerConsent(first, who)].map(answer);
    const told = await ask(addOn);
    expect(told.map(([status]) => status)).toEqual([401, 401, 302, 400]);
    expect(told).toEqual(await ask(nobody));

    // The member sees the connection go from Settings; the assistant beside it stays and works.
    expect(answer(await call('GET', '/api/add-ons/connected', { key: first.session }))).toEqual([200, { connected: [] }]);
    const listed = await call('GET', '/api/tokens', { key: first.session });
    expect(listed.body.map((t) => t.name)).toEqual(['Test Assistant (AI)']);
    expect(keyIn(await refresh(ai, ai.refreshToken)).scope).toBe('read write');

    expect(refusal(await builder.send('DELETE', `/${addOn.id}`))).toEqual([404, 'addon_not_found']);
    await registered(second, 'Rack Radar');
  });

  // The builder's request goes through the keys there are, and an exchange that
  // runs beside it can store one after that.
  test.each([
    ['the add-on is removed', 'DELETE', {}, 401],
    ['a right is taken away', 'PATCH', { rights: ['wishlist_add'] }, 403],
  ])('a key issued at the moment %s is no better than the others', async (_moment, method, change, status) => {
    const builder = await newMember(`hurried-${status}`);
    const addOn = await registered(builder, `Grape Rush ${status}`);
    // Four codes each: with the one key the first of them has, that is as many
    // keys as a member can hold, so none is ended to make room for another.
    const members = await Promise.all([1, 2, 3].map((i) => newMember(`eager-${status}-${i}`)));
    const keys = [(await connect(members[0], addOn)).key];
    const codes = await Promise.all(members.flatMap((member) => Array.from({ length: 4 }, () => codeFrom(member, addOn))));

    const [changed, ...issued] = await Promise.all([builder.send(method, `/${addOn.id}`, change), ...codes.map((code) => exchange(addOn, code))]);
    expect(changed.status).toBe(200);
    for (const res of issued) if (res.status === 200) keys.push(res.body.access_token);
    for (const key of keys) expect((await use(key, 'wine_match')).status).toBe(status);
    // None is left in the member's list as a live connection to nothing.
    const live = await ApiToken.collection.countDocuments({ oauthClientId: addOn.clientId, revokedAt: null });
    expect(live).toBe(method === 'DELETE' ? 0 : keys.length);
  });

  test('switched off: nobody can register or connect, a key can only end, and switched on again it all works', async () => {
    const [builder, member] = [await newMember('patient'), await newMember('waiting')];
    const addOn = await registered(builder, 'Decant Timer');
    const [waiting, selfEnding, revoked] = [await connect(member, addOn), await connect(member, addOn), await connect(member, addOn)];
    const code = await codeFrom(member, addOn);
    const before = await settingsOf(addOn);
    expect((await use(waiting.key, 'identity')).status).toBe(200);

    setAddOns('off');
    try {
      for (const [method, path] of closableRoutesFor(addOn.id)) {
        expect([method, path, ...answer(await builder.send(method, path))]).toEqual([method, path, 404, { error: 'Route not found' }]);
      }
      const nobody = { ...addOn, clientId: NO_SUCH_CLIENT };
      const ask = async (who) => [
        await authorize(who), await answerConsent(member, who), await answerConsent(member, who, { approved: false }),
        await exchange(who, code), await refresh(who, waiting.refreshToken),
        // The id itself is in the address the browser is sent to, whoever's it is.
      ].map(answer).map(([status, told]) => [status, typeof told === 'string' ? told.replace(who.clientId, 'ID') : told]);
      const told = await ask(addOn);
      expect(told.map(([status]) => status)).toEqual([302, 400, 400, 401, 401]);
      expect(told).toEqual(await ask(nobody));

      expect(answer(await use(waiting.key, 'identity'))).toEqual([403, { error: 'API token scope insufficient for this request' }]);
      expect((await call('DELETE', '/api/tokens/self', { key: selfEnding.key })).status).toBe(200);
      expect((await asAddOn(addOn, 'revoke', { token: revoked.refreshToken })).status).toBe(200);
      for (const { key } of [selfEnding, revoked]) expect((await storedKey(key)).revokedAt).toBeInstanceOf(Date);
    } finally {
      setAddOns('beta');
    }

    expect(await settingsOf(addOn)).toEqual(before);
    expect((await use(waiting.key, 'identity')).status).toBe(200);
    expect(keyIn(await refresh(addOn, waiting.refreshToken)).scope).toBe(RIGHTS.join(' '));
    expect((await exchange(addOn, code)).status).toBe(200);
    for (const { key } of [selfEnding, revoked]) expect((await use(key, 'identity')).status).toBe(401);
  });

  test('of four names that look the same and arrive at once exactly one is registered, and no client row is left over', async () => {
    const names = ['Vino Pilot', 'vino  pilot', 'V1N0-PIL0T', 'V\u00edno Pilot'];
    const members = await Promise.all(names.map((_, i) => newMember(`namesake-${i}`)));
    const redirectUris = ['https://namesake.example/cb'];

    const answers = await Promise.all(names.map((name, i) => members[i].register(name, { redirectUris })));
    const winner = answers.findIndex((res) => res.status === 201);
    expect(winner).not.toBe(-1);
    expect(answers.filter((_, i) => i !== winner).map(refusal)).toEqual(Array(3).fill([409, 'addon_name_taken']));

    const rows = await AddOn.find({ owner: { $in: members.map((m) => m._id) } }).lean();
    expect(rows.map((row) => [row.name, row.clientId])).toEqual([[names[winner], answers[winner].body.addOn.clientId]]);
    expect(await clientsAt(redirectUris[0])).toBe(1);

    // And one after the other, in the very same letters and in others.
    const loser = members[winner === 0 ? 1 : 0];
    for (const name of [names[winner], 'VINO.PILOT']) {
      expect([name, ...refusal(await loser.register(name, { redirectUris }))]).toEqual([name, 409, 'addon_name_taken']);
    }
    expect(await clientsAt(redirectUris[0])).toBe(1);
  });

  test('a rename that is refused changes nothing that was sent with it, on either row or on a key', async () => {
    const [owner, member] = [await newMember('name-owner'), await newMember('name-wisher')];
    await registered(owner, 'Terroir Atlas');
    const addOn = await registered(member, 'Terroir Map');
    const { key } = await connect(owner, addOn);
    const before = await settingsOf(addOn);

    const refused = await member.send('PATCH', `/${addOn.id}`, { name: 'terr0ir-at1as', rights: [], redirectUris: ['https://planner.example/other'], cost: 'More' });
    expect(refusal(refused)).toEqual([409, 'addon_name_taken']);
    expect(await settingsOf(addOn)).toEqual(before);
    expect((await storedKey(key)).scopes).toEqual(RIGHTS);

    // Its own name written another way is not taken.
    expect((await member.send('PATCH', `/${addOn.id}`, { name: 'TERROIR Map' })).body.addOn.name).toBe('TERROIR Map');
  });

  test('renames sent at once leave one name, on the row that owns it and on the one the consent screen reads', async () => {
    const builder = await newMember('hasty-renamer');
    const addOn = await registered(builder, 'Barrel Zero');
    for (let round = 1; round <= 8; round += 1) {
      const names = ['Alpha', 'Bravo', 'Charlie'].map((word) => `Barrel ${word} ${round}`);
      const answers = await Promise.all(names.map((name) => builder.send('PATCH', `/${addOn.id}`, { name })));
      expect(answers.map((res) => res.status)).toEqual([200, 200, 200]);
      const [own, client] = await bothRows(addOn);
      expect(names).toContain(own.name);
      expect([round, client.clientName]).toEqual([round, own.name]);
    }
  });

  test('only its owner, signed in and with the password, can see or change an add-on', async () => {
    const [owner, other, admin, visitor] = [
      await newMember('rightful'), await newMember('stranger'),
      await newMember('caretaker', { roles: ['admin'], claims: { roles: ['admin'] } }),
      await newMember('demo-visitor', { isDemo: true, demoExpiresAt: new Date(Date.now() + 3600000), claims: { isDemo: true } }),
    ];
    const addOn = await registered(owner, 'Private Label');
    const before = await settingsOf(addOn);
    const change = { ...OWN_FIELDS, name: 'Taken Over', rights: [], redirectUris: [REDIRECT], runsOn: 'server', acceptRules: true };
    const routes = routesFor(addOn.id);

    for (const someone of [other, admin]) {
      expect((await someone.send('GET')).body.addOns).toEqual([]);
      for (const [method, path] of routes.filter(([, at]) => at)) {
        expect([method, path, ...refusal(await someone.send(method, path, change))]).toEqual([method, path, 404, 'addon_not_found']);
      }
    }

    const personal = ApiToken.generateToken();
    await ApiToken.create({ user: owner._id, name: 'Script', tokenHash: ApiToken.hashToken(personal), scopes: ['read', 'consume', 'write'] });
    const keys = { personal, 'its own key': (await connect(owner, addOn)).key, assistant: (await connectAi(owner)).key, demo: visitor.session, none: undefined };
    for (const [name, key] of Object.entries(keys)) {
      for (const [method, path] of closableRoutesFor(addOn.id)) {
        const res = await call(method, `/api/add-ons${path}`, { key, ...(method === 'GET' ? {} : { json: { password: PASSWORD, ...change } }) });
        expect([name, method, path, res.status]).toEqual([name, method, path, name === 'none' ? 401 : 403]);
      }
    }

    // The owner's session with another password than the owner's.
    for (const [method, path] of routes.slice(1)) {
      expect([method, path, ...refusal(await owner.send(method, path, { ...change, password: `${PASSWORD}?` }))]).toEqual([method, path, 403, 'password_incorrect']);
    }
    expect(await settingsOf(addOn)).toEqual(before);
    expect(await AddOn.countDocuments({ owner: { $in: [owner, other, admin, visitor].map((m) => m._id) } })).toBe(1);
  });

  test('an account can have five add-ons, and ten that arrive together for the last place leave no sixth', async () => {
    const member = await newMember('collector');
    const five = await Promise.all(['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm'].map((name) => member.register(name)));
    expect(five.map((res) => res.status)).toEqual(Array(5).fill(201));
    expect(answer(await member.register('Fir'))).toEqual([400, { error: expect.any(String), code: 'addon_limit', max: 5 }]);
    expect((await member.send('DELETE', `/${five[0].body.addOn.id}`)).status).toBe(200);

    const redirectUris = ['https://last-place.example/cb'];
    const names = ['Ash', 'Beech', 'Chestnut', 'Damson', 'Elder', 'Ficus', 'Ginkgo', 'Hazel', 'Ivy', 'Juniper'];
    const answers = await Promise.all(names.map((name) => member.register(name, { redirectUris })));
    const refused = answers.filter((res) => res.status !== 201);
    expect(refused.map(refusal)).toEqual(refused.map(() => [400, 'addon_limit']));
    // Two that race exactly may both go, so the last place can still be free.
    const kept = names.length - refused.length;
    expect(kept).toBeLessThanOrEqual(1);

    // A refused one is gone from both collections, and its name is free.
    const have = async () => [await AddOn.countDocuments({ owner: member._id }), await clientsAt(redirectUris[0])];
    expect(await have()).toEqual([4 + kept, kept]);
    if (!kept) await registered(member, names[0], { redirectUris });
    expect(refusal(await member.register('Fir', { redirectUris }))).toEqual([400, 'addon_limit']);
    expect(await have()).toEqual([5, 1]);
  });

  test('the export holds the add-on for its builder and the key for a member; the deletion job ends both for everyone', async () => {
    const { runUserDeletionJob } = require('../services/userDeletionJob');
    const [builder, member, neighbour] = [await newMember('leaver'), await newMember('stayer'), await newMember('neighbour')];
    const [addOn, onDevice, kept] = [
      await registered(builder, 'Cellar Farewell'), await registered(builder, 'Pocket Farewell', { runsOn: 'device' }), await registered(neighbour, 'Cellar Welcome'),
    ];
    const ended = [await connect(member, addOn), await connect(member, onDevice)];
    const [staying, own] = [await connect(member, kept), await connect(builder, addOn)];

    const exported = await call('GET', '/api/users/me/export', { key: builder.session });
    expect(exported.status).toBe(200);
    expect(exported.body.addOns.map((a) => a.name).sort()).toEqual(['Cellar Farewell', 'Pocket Farewell']);
    expect(exported.body.addOns).toContainEqual(expect.objectContaining({ ...OWN_FIELDS, name: 'Cellar Farewell', runsOn: 'server', rights: RIGHTS, redirectUris: [REDIRECT] }));
    // Neither the credential nor who connected it.
    for (const secret of [addOn.secret, sha256(addOn.secret), String(member._id), member.email]) expect(exported.text).not.toContain(secret);

    const membersOwn = await call('GET', '/api/users/me/export', { key: member.session });
    expect(membersOwn.body.addOns).toEqual([]);
    expect(membersOwn.body.apiTokens).toContainEqual(expect.objectContaining({ name: 'Cellar Farewell', audience: 'api', scopes: RIGHTS, revokedAt: null }));
    expect(membersOwn.text).not.toContain(sha256(ended[0].key));

    // The builder asks for the deletion, and its days pass. An account can also go while add-ons are switched off.
    expect((await call('DELETE', '/api/users/me', { key: builder.session })).status).toBe(200);
    await User.collection.updateOne({ _id: builder._id }, { $set: { deletionScheduledFor: new Date(Date.now() - 1000) } });
    setAddOns('off');
    try {
      await runUserDeletionJob();
    } finally {
      setAddOns('beta');
    }

    expect(await User.collection.findOne({ _id: builder._id })).toBeNull();
    expect([...await bothRows(addOn), ...await bothRows(onDevice)]).toEqual([null, null, null, null]);
    for (const { key } of ended) {
      expect((await storedKey(key)).revokedAt).toBeInstanceOf(Date);
      expect((await use(key, 'identity')).status).toBe(401);
    }
    expect(await storedKey(own.key)).toBeNull();
    expect((await use(staying.key, 'identity')).status).toBe(200);
  });

  test('updatedAt moves when only the rights or only the return addresses change', async () => {
    const member = await newMember('mover');
    let addOn = await registered(member, 'Cellar Clock');
    const { createdAt } = addOn;
    for (const change of [{ rights: ['identity'] }, { redirectUris: ['https://planner.example/other'] }]) {
      const before = addOn.updatedAt;
      await new Promise((r) => setTimeout(r, 5));
      ({ body: { addOn } } = await member.send('PATCH', `/${addOn.id}`, change));
      expect(addOn).toMatchObject({ ...change, createdAt });
      expect(new Date(addOn.updatedAt).getTime()).toBeGreaterThan(new Date(before).getTime());
      expect((await storedAddOn(addOn.id)).updatedAt.toISOString()).toBe(addOn.updatedAt);
    }
  });

  test('an add-on that lost its client row is listed, cannot be changed, and can be removed', async () => {
    const member = await newMember('unlucky');
    const addOn = await registered(member, 'Cellar Ghost');
    await OAuthClient.collection.deleteOne({ clientId: addOn.clientId });
    expect((await member.send('GET')).body.addOns).toEqual([expect.objectContaining({ id: addOn.id, runsOn: null, rights: ['identity'], redirectUris: [], incomplete: true })]);
    for (const [method, path] of [['PATCH', `/${addOn.id}`], ['POST', `/${addOn.id}/secret`]]) {
      expect(refusal(await member.send(method, path, { cost: 'More' }))).toEqual([409, 'addon_incomplete']);
    }
    expect((await member.send('DELETE', `/${addOn.id}`)).status).toBe(200);
    expect(await storedAddOn(addOn.id)).toBeNull();
  });

  test('the audit log says who did what to an add-on, and none of what is secret or for Cellarion only', async () => {
    const [builder, member] = [await newMember('audited'), await newMember('audited-too')];
    const addOn = await registered(builder, 'Ledger Lite');
    await connect(member, addOn);
    await builder.send('PATCH', `/${addOn.id}`, { name: 'Ledger Light', rights: ['wishlist_add'], contactEmail: 'new@planner.example' });
    const { body: { clientSecret } } = await builder.send('POST', `/${addOn.id}/secret`);
    await builder.send('DELETE', `/${addOn.id}`);

    const rows = await auditOf(addOn.id, 4);
    expect(rows.map((row) => [row.action, row.detail || {}])).toEqual([
      ['addon.registered', { name: 'Ledger Lite', clientId: addOn.clientId, rights: RIGHTS }],
      ['addon.updated', { fields: ['name', 'contactEmail', 'rights'] }],
      ['addon.secret_replaced', {}],
      ['addon.removed', { name: 'Ledger Light', clientId: addOn.clientId, keysEnded: 1 }],
    ]);
    expect(rows.map((row) => String(row.actor.userId))).toEqual(Array(4).fill(String(builder._id)));
    const text = JSON.stringify(rows);
    for (const hidden of [addOn.secret, clientSecret, sha256(addOn.secret), sha256(clientSecret), 'planner.example', OWN_FIELDS.operator]) expect(text).not.toContain(hidden);
  });

  test('the live keys of an add-on are found by their index', async () => {
    const { connectionFilter } = require('../services/mcpOAuth');
    const plan = JSON.stringify(await ApiToken.find({ oauthClientId: NO_SUCH_CLIENT, ...connectionFilter('api'), revokedAt: null }).explain('queryPlanner'));
    expect(plan).toContain('oauthClientId_1_revokedAt_1');
    expect(plan).not.toContain('COLLSCAN');
  });
});
