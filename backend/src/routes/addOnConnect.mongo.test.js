/**
 * A member and the add-ons they connect, on the REAL app against a REAL
 * MongoDB: what the approve screen tells them, what is kept of their yes, how
 * many may connect, the list in Settings, and taking it all back.
 *
 * WHY THIS TEST EXISTS:
 * What a member allows passes through four requests: the add-on opens
 * /authorize, the page asks GET /api/add-ons/consent and answers at /approve,
 * and the add-on trades the code at /token. The promise is that the key at the
 * end carries what the member read and ticked, whatever the builder, another
 * device or 25 other members did in between. Each request is tested by itself
 * on stand-ins; only the whole way on a database shows that the promise holds
 * from one to the next.
 *
 * What a person or an add-on does goes through its real HTTP route. The stored
 * rows are read through the driver, for what none of them can see, and written
 * only where time would have to pass. Registering an add-on and changing it has
 * its suite in addOns.mongo.test.js; the keys by themselves, and AI connections,
 * in mcpOAuth.apiAudience.mongo.test.js.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_add_on_connect`, dropped before and after. Skipped
 * without it, except in CI, where a missing address is an error.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'add-on-connect-suite-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'add-on-connect-meili-key-0123456789';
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
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_add_on_connect'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the add-on connection test needs a MongoDB');
  console.warn('routes/addOnConnect.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
}
jest.setTimeout(60000);

// At bcrypt's lowest cost: a password is checked for every registration here.
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);
const DAY = 24 * 60 * 60 * 1000;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
// RFC 7636 Appendix B.
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const SITE = process.env.FRONTEND_URL;
const REDIRECT = 'https://planner.example/callback';
const AI_REDIRECT = 'https://assistant.example/callback';
const EVIL = 'https://evil.example/steal';

// What the approve screen shows of an add-on beside its name and purpose, and
// what the record of the consent keeps.
const FACTS = { operator: 'Example AB', website: 'https://planner.example/', privacyUrl: 'https://planner.example/privacy', cost: '3 EUR a month' };
const PURPOSE = 'Plans where new bottles go before you buy them.';
const CONTACT = 'builder@planner.example';
const RIGHTS = ['identity', 'wishlist_add', 'wine_match'];

describeWithMongo('connecting an add-on on the real app (real MongoDB)', () => {
  let server; let base; let User; let AddOn; let OAuthClient; let OAuthAuthCode; let ApiToken; let AuditLog; let SCOPE_ALLOWLIST;
  const setAddOns = (state) => featureFlags.set({ addOns: { state } });

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    [User, AddOn, OAuthClient, OAuthAuthCode, ApiToken, AuditLog] = ['User', 'AddOn', 'OAuthClient', 'OAuthAuthCode', 'ApiToken', 'AuditLog']
      .map((name) => require(`../models/${name}`));
    ({ SCOPE_ALLOWLIST } = require('../middleware/apiTokenAuth'));
    await Promise.all([User, AddOn, OAuthClient, OAuthAuthCode, ApiToken].map((model) => model.syncIndexes()));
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
        'X-Forwarded-For': `10.7.${(ip >> 8) & 255}.${ip & 255}`,
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(basic ? { Authorization: `Basic ${Buffer.from(basic).toString('base64')}` } : {}),
        ...(json ? { 'Content-Type': 'application/json' } : {}),
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: json ? JSON.stringify(json) : (form ? new URLSearchParams(form).toString() : undefined),
    });
    const text = await res.text();
    let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, location: res.headers.get('location'), body, text };
  };
  const answer = (res) => [res.status, res.body ?? res.location];
  const refusal = (res) => [res.status, res.body.code];
  const oauthRefusal = (res) => [res.status, res.body.error];

  // ── People and add-ons ────────────────────────────────────────────────────

  const newMember = async (username, { claims, ...fields } = {}) => {
    // insertMany leaves the hash alone; a save would hash it once more.
    const [user] = await User.insertMany([{ username, email: `${username}@contract.test`, password: PASSWORD_HASH, ...fields }]);
    const session = jwt.sign({ id: String(user._id), roles: ['user'], ...claims }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    return { _id: user._id, session };
  };
  const newMembers = (count, prefix) => Promise.all(Array.from({ length: count }, (_, i) => newMember(`${prefix}-${i}`)));

  /** The builder's side of /api/add-ons, with the password. */
  const build = (builder, method, path, json) => call(method, `/api/add-ons${path}`, { key: builder.session, json: { password: PASSWORD, ...json } });
  /** An add-on this member registered, as the answer shows it, with its secret. */
  const registered = async (builder, name, over = {}) => {
    const res = await build(builder, 'POST', '', {
      ...FACTS, name, purpose: PURPOSE, contactEmail: CONTACT, rights: RIGHTS, redirectUris: [REDIRECT], runsOn: 'server', acceptRules: true, ...over,
    });
    expect([name, res.status]).toEqual([name, 201]);
    return { ...res.body.addOn, secret: res.body.clientSecret };
  };
  const edit = async (builder, addOn, change) => {
    const res = await build(builder, 'PATCH', `/${addOn.id}`, change);
    expect([change, res.status]).toEqual([change, 200]);
  };

  /** An assistant that registers itself. */
  const newAssistant = async () => {
    const res = await call('POST', '/api/mcp/oauth/register', { json: { redirect_uris: [AI_REDIRECT], client_name: 'Test Assistant' } });
    expect(res.status).toBe(201);
    return { clientId: res.body.client_id };
  };

  // ── The way from the add-on to its key ────────────────────────────────────

  /** The add-on sends the browser to Cellarion. A list as a value repeats the parameter, an empty one leaves it out. */
  const authorize = (client, over = {}) => call('GET', `/api/mcp/oauth/authorize?${new URLSearchParams(Object.entries({
    client_id: client.clientId, redirect_uri: REDIRECT, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: RIGHTS.join(' '), ...over,
  }).flatMap(([name, value]) => [value].flat().map((one) => [name, one])))}`);

  /** What the page of an add-on asks the server, and shows. */
  const consentPage = (member, addOn, { asked = RIGHTS, redirectUri = REDIRECT } = {}) => call('GET', `/api/add-ons/consent?${new URLSearchParams({
    client_id: addOn.clientId, redirect_uri: redirectUri, scope: asked.join(' '),
  })}`, { key: member.session });

  /** The member's answer, with exactly these fields: yes to everything asked for unless `fields` say otherwise. */
  const approve = (member, client, { asked = RIGHTS, redirectUri = REDIRECT, ...fields } = {}) => call('POST', '/api/mcp/oauth/approve', {
    key: member.session,
    json: {
      client_id: client.clientId, redirect_uri: redirectUri, code_challenge: CHALLENGE, code_challenge_method: 'S256',
      scope: asked.join(' '), scopes: asked, approved: true, ...fields,
    },
  });
  /** The member opens the page, reads it and answers. */
  const allow = async (member, addOn, fields) => approve(member, addOn, { version: (await consentPage(member, addOn, fields)).body.version, ...fields });

  const codeIn = (res) => {
    expect(res.status).toBe(200);
    return new URL(res.body.redirect).searchParams.get('code');
  };
  const codeFrom = async (member, addOn, fields) => codeIn(await allow(member, addOn, fields));

  /** /token as the client calls it: with its id and secret, or with its id alone when it has none. */
  const atToken = (client, form) => call('POST', '/api/mcp/oauth/token', client.secret
    ? { basic: `${client.clientId}:${client.secret}`, form }
    : { form: { client_id: client.clientId, ...form } });
  const exchange = (client, code) => atToken(client, { grant_type: 'authorization_code', code, code_verifier: VERIFIER });
  const refresh = (client, { refreshToken }) => atToken(client, { grant_type: 'refresh_token', refresh_token: refreshToken });
  const keyIn = (res) => {
    expect(res.status).toBe(200);
    return { key: res.body.access_token, refreshToken: res.body.refresh_token, scope: res.body.scope };
  };

  const connect = async (member, addOn, fields) => keyIn(await exchange(addOn, await codeFrom(member, addOn, fields)));
  const connectAi = async (member, assistant) => keyIn(await exchange(assistant, codeIn(await approve(member, assistant, { asked: ['read', 'write'], redirectUri: AI_REDIRECT }))));

  /** A request that needs `right`: GET /api/cellars is lent to it meanwhile, so one route that changes nothing serves for all of them. */
  const use = async ({ key }, right = 'identity') => {
    const ownRules = SCOPE_ALLOWLIST[right];
    SCOPE_ALLOWLIST[right] = [{ method: 'GET', pattern: /^\/api\/cellars$/ }];
    try {
      return (await call('GET', '/api/cellars', { key })).status;
    } finally {
      if (ownRules) SCOPE_ALLOWLIST[right] = ownRules;
      else delete SCOPE_ALLOWLIST[right];
    }
  };

  // ── In Settings ───────────────────────────────────────────────────────────

  const connected = async (member) => {
    const res = await call('GET', '/api/add-ons/connected', { key: member.session });
    expect(res.status).toBe(200);
    return res.body.connected;
  };
  const remove = (member, addOn) => call('DELETE', `/api/add-ons/connected/${addOn.clientId}`, { key: member.session });

  // ── What is stored ────────────────────────────────────────────────────────

  const storedKey = ({ key }) => ApiToken.collection.findOne({ tokenHash: sha256(key) });
  const storedKeys = (member, addOn) => ApiToken.collection.find({ user: member._id, oauthClientId: addOn.clientId }).sort({ createdAt: 1 }).toArray();
  const storedCodes = (member, addOn) => OAuthAuthCode.collection.find({ user: member._id, clientId: addOn.clientId }).toArray();

  /** Ask until the answer is one: some things are written after the response has gone. */
  const eventually = async (ask) => {
    for (let tries = 0; tries < 100; tries += 1) {
      const found = await ask();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('never written');
  };
  const auditRow = (member, action) => eventually(() => AuditLog.findOne({ action, 'actor.userId': member._id }).sort({ timestamp: -1 }).lean());

  /** The account asks to be deleted, its days pass, and the job runs. */
  const erase = async (member) => {
    expect((await call('DELETE', '/api/users/me', { key: member.session })).status).toBe(200);
    await User.collection.updateOne({ _id: member._id }, { $set: { deletionScheduledFor: new Date(Date.now() - 1000) } });
    await require('../services/userDeletionJob').runUserDeletionJob();
    expect(await User.collection.findOne({ _id: member._id })).toBeNull();
  };

  // ── The way there ─────────────────────────────────────────────────────────

  test('from the add-on to its key: the member reads who asks, allows a part of it, and the key keeps what they read', async () => {
    const [builder, member] = [await newMember('builder'), await newMember('member')];
    const addOn = await registered(builder, 'Cork Keeper');
    const asked = 'identity wishlist_add bottles_add wine_match read';
    const request = { scope: asked, state: 'a b&c=1', resource: `${SITE}/api` };

    // The page gets the request and no name: that it has to ask the server for.
    const sent = await authorize(addOn, request);
    expect(sent.status).toBe(302);
    const page = new URL(sent.location);
    expect(`${page.origin}${page.pathname}`).toBe(`${SITE}/add-ons/connect`);
    const given = Object.fromEntries(page.searchParams);
    expect(given).toEqual({ client_id: addOn.clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: 'S256', ...request });

    const shown = await call('GET', `/api/add-ons/consent?${new URLSearchParams({ client_id: given.client_id, redirect_uri: given.redirect_uri, scope: given.scope })}`, { key: member.session });
    const row = await AddOn.collection.findOne({ clientId: addOn.clientId });
    expect(answer(shown)).toEqual([200, {
      addOn: { ...FACTS, name: 'Cork Keeper', purpose: PURPOSE, texts: [], checked: false, checkedAt: null },
      version: row.updatedAt.toISOString(),
      rights: RIGHTS, // `bottles_add` is not this add-on's, and `read` no add-on's
      needs: [],
      held: [],
      returnTo: { host: 'planner.example', thisDevice: false },
      blocked: null,
    }]);
    for (const hidden of [CONTACT, String(builder._id)]) expect(shown.text).not.toContain(hidden);

    const allowed = await call('POST', '/api/mcp/oauth/approve', {
      key: member.session, json: { ...given, approved: true, scopes: ['identity', 'wine_match'], version: shown.body.version },
    });
    expect(allowed.status).toBe(200);
    const back = new URL(allowed.body.redirect);
    expect([`${back.origin}${back.pathname}`, back.searchParams.get('state')]).toEqual([REDIRECT, request.state]);

    const { name, operator, website, privacyUrl, cost, checked } = shown.body.addOn;
    const receipt = { name, operator, website, privacyUrl, cost, checked, rights: ['identity', 'wine_match'], at: expect.any(Date) };
    const [code] = await storedCodes(member, addOn);
    expect(code.consent).toEqual(receipt);
    const connection = keyIn(await exchange(addOn, back.searchParams.get('code')));
    expect(connection.scope).toBe('identity wine_match');
    const key = await storedKey(connection);
    expect(key).toMatchObject({ user: member._id, audience: 'api', oauthClientId: addOn.clientId, name: 'Cork Keeper', scopes: ['identity', 'wine_match'], revokedAt: null });
    expect(key.consent).toEqual(receipt);
    expect(key.consent.at).toEqual(code.consent.at);
    expect([await use(connection, 'wine_match'), await use(connection, 'wishlist_add')]).toEqual([200, 403]);

    expect((await auditRow(member, 'oauth.consent_granted')).detail)
      .toEqual({ clientId: addOn.clientId, name: 'Cork Keeper', scopes: ['identity', 'wine_match'], declined: ['wishlist_add'] });
    // The next time the page knows what it may do already.
    expect((await consentPage(member, addOn)).body.held).toEqual(['identity', 'wine_match']);
  });

  test('an assistant is sent to its own page whether add-ons are on or off, and the page can ask for its name', async () => {
    const assistant = await newAssistant();
    const expected = `${SITE}/connect-ai/authorize?client_id=${assistant.clientId}&redirect_uri=https%3A%2F%2Fassistant.example%2Fcallback`
      + `&code_challenge=${CHALLENGE}&code_challenge_method=S256&scope=read+write+offline_access&state=a+b%26c%3D1`
      + '&resource=http%3A%2F%2F127.0.0.1%3A9%2Fapi%2Fmcp';
    const { session } = await newMember('name-asker');
    const addOn = await registered(await newMember('name-builder'), 'Named Elsewhere');
    const asked = (clientId, key) => call('GET', `/api/mcp/oauth/consent?client_id=${clientId}`, { key }).then(({ status, body }) => [status, body]);
    expect(await asked(assistant.clientId, session)).toEqual([200, { name: 'Test Assistant' }]);
    expect(await asked(addOn.clientId, session)).toEqual([404, { error: 'unknown client' }]);
    expect((await asked(assistant.clientId))[0]).toBe(401);
    for (const state of ['beta', 'off']) {
      setAddOns(state);
      try {
        const sent = await authorize(assistant, { redirect_uri: AI_REDIRECT, scope: 'read write offline_access', state: 'a b&c=1', resource: `${SITE}/api/mcp` });
        expect([state, sent.status, sent.location]).toEqual([state, 302, expected]);
      } finally {
        setAddOns('beta');
      }
    }
    // And it has no page of the other kind.
    expect(refusal(await consentPage(await newMember('talker'), assistant, { redirectUri: AI_REDIRECT }))).toEqual([404, 'addon_not_found']);
  });

  test('an add-on that cannot be shown ends on our own page, never at the address in the request', async () => {
    const builder = await newMember('gone-builder');
    const [addOn, removed] = [await registered(builder, 'Still Here'), await registered(builder, 'Long Gone')];
    expect((await build(builder, 'DELETE', `/${removed.id}`)).status).toBe(200);
    const unknown = { clientId: OAuthClient.generateAddOnClientId() };
    const addresses = [REDIRECT, EVIL, 'javascript:alert(1)', [REDIRECT, EVIL], []];
    const ownPage = (reason) => [302, `${SITE}/add-ons/connect?error=${reason}`];
    const sentTo = async (client, redirectUri) => {
      const { status, location } = await authorize(client, { redirect_uri: redirectUri, state: 'xyz' });
      return [status, location];
    };

    for (const client of [unknown, removed]) {
      for (const address of addresses) expect([address, ...await sentTo(client, address)]).toEqual([address, ...ownPage('invalid_client')]);
    }
    for (const address of [...addresses.slice(1), `${REDIRECT}/`, `${REDIRECT}?next=${EVIL}`, REDIRECT.toUpperCase()]) {
      expect([address, ...await sentTo(addOn, address)]).toEqual([address, ...ownPage('redirect_uri')]);
    }
    // Switched off it is our page as well, with the request in its address: it
    // asks the server, and shows nobody an add-on (featureWall.mongo.test.js).
    setAddOns('off');
    try {
      for (const address of addresses) {
        const [status, location] = await sentTo(addOn, address);
        expect([address, status, location.startsWith(`${SITE}/add-ons/connect?client_id=${addOn.clientId}&`)]).toEqual([address, 302, true]);
      }
    } finally {
      setAddOns('beta');
    }

    // An assistant is answered in JSON.
    const assistant = await newAssistant();
    expect(answer(await authorize({ clientId: OAuthClient.generateClientId() }, { redirect_uri: EVIL })))
      .toEqual([400, { error: 'invalid_client', error_description: 'unknown client_id' }]);
    expect(answer(await authorize(assistant, { redirect_uri: EVIL })))
      .toEqual([400, { error: 'invalid_request', error_description: 'redirect_uri does not match a registered URI' }]);
  });

  // ── What the member agreed to ─────────────────────────────────────────────

  test('an Allow counts only for what the member read: after an edit, or without the version of the page, nothing is stored', async () => {
    const [builder, member] = [await newMember('editor'), await newMember('reader')];
    const addOn = await registered(builder, 'Moving Target');
    const connection = await connect(member, addOn);
    const before = await storedKey(connection);
    await OAuthAuthCode.deleteMany({ user: member._id });

    // Leaves a right out as well: a refused Allow must not take it back.
    const fewer = { scopes: ['identity', 'wishlist_add'] };
    const isRefused = async (fields) => {
      const refused = await approve(member, addOn, { ...fewer, ...fields });
      expect([fields, ...answer(refused)]).toEqual([fields, 409, { error: expect.any(String), code: 'addon_changed' }]);
    };
    // The last change makes `wishlist_add` a right the add-on no longer has.
    for (const change of [{ operator: 'Somebody Else AB' }, { privacyUrl: 'https://planner.example/new-privacy' }, { rights: ['wine_match'] }]) {
      const { version } = (await consentPage(member, addOn)).body;
      await edit(builder, addOn, change);
      await isRefused({ version });
    }
    for (const version of [undefined, null, '', new Date().toISOString(), true, { $ne: null }, [(await consentPage(member, addOn)).body.version]]) await isRefused({ version });

    expect(await storedCodes(member, addOn)).toEqual([]);
    // The edit narrowed the key; the refusals did nothing to it.
    expect(await storedKeys(member, addOn)).toEqual([{ ...before, scopes: ['identity', 'wine_match'] }]);

    // Read again, it can be allowed, and the record is the server's own, whatever the browser sends beside it.
    const invented = { name: 'Bank of Wine', operator: 'Cellarion', website: EVIL, cost: 'Free', checked: true };
    await codeFrom(member, addOn, { ...invented, asked: ['identity', 'wine_match'], consent: { ...invented, at: new Date(0), rights: RIGHTS } });
    const [code] = await storedCodes(member, addOn);
    expect(code.consent).toEqual({
      ...FACTS, name: 'Moving Target', operator: 'Somebody Else AB', privacyUrl: 'https://planner.example/new-privacy',
      rights: ['identity', 'wine_match'], at: expect.any(Date), checked: false,
    });
    expect(code.consent.at.getTime()).toBeGreaterThan(Date.now() - 60000);
  });

  test('a right that is unticked is gone from every device; one that was not asked for stays, and so does every record', async () => {
    const [builder, member, neighbour] = [await newMember('asker'), await newMember('regretful'), await newMember('content')];
    const addOn = await registered(builder, 'Second Glass');
    const [phone, tablet, others] = [await connect(member, addOn), await connect(member, addOn), await connect(neighbour, addOn)];
    const mine = { asked: ['identity', 'wine_match'], scopes: ['identity'] };

    // Cancel takes nothing back.
    expect((await approve(member, addOn, { ...mine, approved: false })).status).toBe(200);
    expect(await use(phone, 'wine_match')).toBe(200);

    const third = await connect(member, addOn, mine);
    expect(third.scope).toBe('identity');
    for (const device of [phone, tablet]) {
      expect([await use(device, 'wine_match'), await use(device, 'wishlist_add')]).toEqual([403, 200]);
      expect(await storedKey(device)).toMatchObject({ scopes: ['identity', 'wishlist_add'], consent: { rights: RIGHTS } });
    }
    expect((await storedKey(third)).consent.rights).toEqual(['identity']);
    expect((await refresh(addOn, tablet)).body.scope).toBe('identity wishlist_add');
    expect((await consentPage(member, addOn)).body.held).toEqual(['identity', 'wishlist_add']);
    expect((await connected(member)).map((entry) => entry.rights)).toEqual([['identity', 'wishlist_add']]);
    expect((await auditRow(member, 'oauth.consent_granted')).detail).toMatchObject({ scopes: ['identity'], declined: ['wine_match'] });

    expect(await use(others, 'wine_match')).toBe(200);
  });

  // ── How many ──────────────────────────────────────────────────────────────

  test('25 members fill an add-on: the next is told on the page, nobody who uses it is stopped, and an unused place comes free', async () => {
    const addOn = await registered(await newMember('popular'), 'Full House');
    const members = await newMembers(24, 'guest');
    const keys = await Promise.all(members.map((member) => connect(member, addOn)));
    // A second device takes no second place.
    await connect(members[0], addOn);
    const [last, late, next] = await newMembers(3, 'latecomer');
    const lateCode = await codeFrom(late, addOn);
    await connect(last, addOn);

    const isFull = { error: expect.any(String), code: 'addon_full', max: 25 };
    const blocked = async (member) => (await consentPage(member, addOn)).body.blocked;
    const { status, body: page } = await consentPage(next, addOn);
    expect([status, page.addOn.name, page.blocked]).toEqual([200, 'Full House', isFull]);
    expect(answer(await allow(next, addOn))).toEqual([409, page.blocked]);
    expect(answer(await approve(next, addOn, { approved: false, state: 'xyz' }))).toEqual([200, { redirect: `${REDIRECT}?error=access_denied&state=xyz&iss=${encodeURIComponent(SITE)}` }]);
    // Allowed while there was a place, and too late for it.
    expect(answer(await exchange(addOn, lateCode))).toEqual([400, { error: 'invalid_grant', error_description: page.blocked.error }]);
    expect([await storedKeys(late, addOn), await storedKeys(next, addOn), await storedCodes(next, addOn)]).toEqual([[], [], []]);
    expect(await blocked(last)).toBeNull();
    await connect(last, addOn);

    // Who ends a connection does not matter, the member or the add-on: it frees no place, and the place is still theirs.
    const [removed, signedOut] = [members[2], members[3]];
    expect((await remove(removed, addOn)).status).toBe(200);
    expect((await call('POST', '/api/mcp/oauth/revoke', { basic: `${addOn.clientId}:${addOn.secret}`, form: { token: keys[3].refreshToken } })).status).toBe(200);
    expect([await connected(removed), await connected(signedOut)]).toEqual([[], []]);
    expect([await blocked(next), await blocked(removed), await blocked(signedOut)]).toEqual([isFull, null, null]);

    // One of them no longer opens the add-on. A refresh is what writes `expiresAt`, so the days are counted from it.
    const [idle, idleKey] = [members[1], keys[1]];
    const lastRefreshed = (member, days) => ApiToken.collection.updateMany({ user: member._id }, { $set: { expiresAt: new Date(Date.now() - days * DAY) } });
    await lastRefreshed(idle, 29);
    expect(await blocked(next)).toEqual(isFull);
    await lastRefreshed(idle, 31);
    expect(await blocked(next)).toBeNull();
    await connect(next, addOn);

    // Whoever was away so long still sees it among their add-ons, and can come back when a place is free.
    expect((await connected(idle)).map((entry) => entry.name)).toEqual(['Full House']);
    expect([await blocked(idle), oauthRefusal(await refresh(addOn, idleKey))]).toEqual([isFull, [400, 'invalid_grant']]);
    await lastRefreshed(removed, 31);
    expect(await blocked(idle)).toBeNull();
    expect((await refresh(addOn, idleKey)).status).toBe(200);
    expect(await blocked(late)).toEqual(isFull);
    await lastRefreshed(signedOut, 31);
    expect(await blocked(late)).toBeNull();
    await connect(late, addOn);
  });

  // ── As a login ────────────────────────────────────────────────────────────

  test('an app without a right can sign a member in: the same id each time, and another one for each add-on and each member', async () => {
    const [builder, member, neighbour] = [await newMember('app-builder'), await newMember('signs-in'), await newMember('signs-in-too')];
    const [app, other] = [await registered(builder, 'Tasting Club', { rights: [] }), await registered(builder, 'Wine Quiz', { rights: [] })];
    expect(app.rights).toEqual(['identity']);

    /** Allow, the exchange, and what the user info address says. A library asks for `openid` too, and gets an ID token (routes/addOnSignIn.mongo.test.js). */
    const signIn = async (who, addOn) => {
      const asked = ['openid', 'email', 'identity'];
      expect((await authorize(addOn, { scope: asked.join(' ') })).location).toContain('/add-ons/connect?');
      const keys = await exchange(addOn, await codeFrom(who, addOn, { asked, scopes: ['identity'] }));
      expect(Object.keys(keys.body).sort()).toEqual(['access_token', 'expires_in', 'id_token', 'refresh_token', 'scope', 'token_type']);
      expect(keys.body.scope).toBe('identity');
      const me = await call('GET', '/api/add-ons/me', { key: keys.body.access_token });
      expect([me.status, me.body.rights, me.text.includes('@')]).toEqual([200, ['identity'], false]);
      return me.body;
    };

    const first = await signIn(member, app);
    expect(first.username).toBe('signs-in');
    expect(await signIn(member, app)).toEqual(first);
    // Also after the member removed it, and came back.
    expect((await remove(member, app)).status).toBe(200);
    expect(await signIn(member, app)).toEqual(first);
    expect(new Set([first.id, (await signIn(member, other)).id, (await signIn(neighbour, app)).id]).size).toBe(3);
  });

  test('seven connections of one add-on by one member leave the five newest keys, and nobody else notices', async () => {
    const [builder, member, neighbour] = [await newMember('syncer'), await newMember('reinstaller'), await newMember('one-device')];
    const [addOn, other] = [await registered(builder, 'Often Again'), await registered(builder, 'Only Once')];
    const assistant = await newAssistant();
    const talks = [];
    while (talks.length < 6) talks.push(await connectAi(member, assistant));
    const beside = [await connect(neighbour, addOn), await connect(member, other)];

    const devices = [];
    while (devices.length < 7) devices.push(await connect(member, addOn));

    const works = [];
    for (const device of devices) works.push(await use(device));
    expect(works).toEqual([401, 401, 200, 200, 200, 200, 200]);
    const rows = await storedKeys(member, addOn);
    expect(rows.map((row) => row.revokedAt instanceof Date)).toEqual([true, true, false, false, false, false, false]);
    expect(oauthRefusal(await refresh(addOn, devices[1]))).toEqual([400, 'invalid_grant']);
    expect((await refresh(addOn, devices[2])).status).toBe(200);
    expect((await connected(member)).map((entry) => [entry.name, entry.connectedAt])).toEqual([
      ['Often Again', rows[2].createdAt.toISOString()], ['Only Once', expect.any(String)],
    ]);

    for (const connection of beside) expect(await use(connection)).toBe(200);
    for (const talk of talks) expect((await storedKey(talk)).revokedAt).toBeNull();
  });

  test('20 add-ons fill a member, not their keys and not their assistants: the next is refused with the reason', async () => {
    const [member, ...builders] = [await newMember('collector'), ...await newMembers(5, 'supplier')];
    const addOns = (await Promise.all(builders.map((builder, b) => Promise.all([1, 2, 3, 4, 5].map((n) => registered(builder, `Shelf ${b} of ${n}`)))))).flat();
    const [next, twentieth, ...first] = addOns;
    const assistant = await newAssistant();
    for (let i = 0; i < 3; i += 1) await connectAi(member, assistant);
    await Promise.all(first.slice(0, 19).map((addOn) => connect(member, addOn)));
    await connect(member, first[0]);

    const early = await codeFrom(member, next);
    await connect(member, twentieth);

    const { blocked } = (await consentPage(member, next)).body;
    expect(blocked).toEqual({ error: expect.any(String), code: 'addon_connections_full', max: 20 });
    expect(answer(await allow(member, next))).toEqual([409, blocked]);
    expect(answer(await exchange(next, early))).toEqual([400, { error: 'invalid_grant', error_description: blocked.error }]);
    expect(await storedKeys(member, next)).toEqual([]);

    // One of the 20 can have another device, and an assistant is not an add-on.
    expect((await consentPage(member, twentieth)).body.blocked).toBeNull();
    await connect(member, twentieth);
    await connectAi(member, assistant);

    expect((await remove(member, first[0])).status).toBe(200);
    await connect(member, next);
    expect(await connected(member)).toHaveLength(20);
  });

  // ── In Settings ───────────────────────────────────────────────────────────

  test('Settings show an add-on once, however many devices, as it is now; and one that is gone as the member allowed it', async () => {
    const [builder, member] = [await newMember('rebrander'), await newMember('settler')];
    const [addOn, other] = [await registered(builder, 'Vine Journal'), await registered(builder, 'Cork Count')];
    const phone = await connect(member, addOn, { scopes: ['identity', 'wishlist_add'] });
    const tablet = await connect(member, addOn, { asked: ['identity', 'wine_match'] });
    await connect(member, other);
    const [first, second] = await storedKeys(member, addOn);

    const { operator, website, privacyUrl } = FACTS;
    const entry = {
      clientId: addOn.clientId, name: 'Vine Journal', operator, website, privacyUrl, rights: RIGHTS,
      connectedAt: first.createdAt.toISOString(), lastUsedAt: null, gone: false, stopped: null,
    };
    const list = await call('GET', '/api/add-ons/connected', { key: member.session });
    expect(answer(list)).toEqual([200, { connected: [{ ...entry, clientId: other.clientId, name: 'Cork Count', connectedAt: expect.any(String) }, entry] }]);
    for (const hidden of [CONTACT, String(builder._id)]) expect(list.text).not.toContain(hidden);
    const inTheList = async () => (await connected(member)).find((one) => one.clientId === addOn.clientId);

    expect(await use(tablet)).toBe(200);
    const { lastUsedAt } = await eventually(async () => { const now = await inTheList(); return now.lastUsedAt && now; });
    expect(lastUsedAt).toBe((await storedKey(tablet)).lastUsedAt.toISOString());

    await edit(builder, addOn, { name: 'Vine Diary', operator: 'New Owner AB', rights: ['wine_match'] });
    const renamed = { ...entry, name: 'Vine Diary', operator: 'New Owner AB', rights: ['identity', 'wine_match'], lastUsedAt };
    expect(await inTheList()).toEqual(renamed);
    // What the member agreed to is still on record.
    expect((await storedKeys(member, addOn)).map((row) => row.consent)).toEqual([first.consent, second.consent]);
    expect(first.consent).toMatchObject({ name: 'Vine Journal', operator: 'Example AB', rights: ['identity', 'wishlist_add'] });

    // Signed out on the phone, by the add-on itself.
    expect((await call('POST', '/api/mcp/oauth/revoke', { basic: `${addOn.clientId}:${addOn.secret}`, form: { token: phone.refreshToken } })).status).toBe(200);
    expect(await inTheList()).toEqual({ ...renamed, connectedAt: second.createdAt.toISOString() });

    // A key that is stored while its add-on is being removed can outlive both rows.
    await Promise.all([AddOn, OAuthClient].map((model) => model.collection.deleteOne({ clientId: addOn.clientId })));
    expect(await inTheList()).toEqual({ ...entry, rights: ['identity'], connectedAt: second.createdAt.toISOString(), lastUsedAt, gone: true });
    expect((await remove(member, addOn)).status).toBe(200);
    expect((await connected(member)).map((one) => one.clientId)).toEqual([other.clientId]);
  });

  test('Remove ends every key and the code that was not used, also while add-ons are switched off, and nothing of anybody else', async () => {
    const [builder, member, neighbour] = [await newMember('provider'), await newMember('leaver'), await newMember('stayer')];
    const [addOn, other] = [await registered(builder, 'Short Stay'), await registered(builder, 'Long Stay')];
    const script = ApiToken.generateToken();
    await ApiToken.create({ user: member._id, name: 'My script', tokenHash: sha256(script), scopes: ['read'] });
    const assistant = await connectAi(member, await newAssistant());
    const devices = [await connect(member, addOn), await connect(member, addOn)];
    const beside = [await connect(member, other), await connect(neighbour, addOn)];
    const [unused, othersCode, theirCode] = [await codeFrom(member, addOn), await codeFrom(member, other), await codeFrom(neighbour, addOn)];

    setAddOns('off');
    try {
      expect((await connected(member)).map((entry) => entry.name)).toEqual(['Long Stay', 'Short Stay']);
      // No password is asked for.
      expect(answer(await remove(member, addOn))).toEqual([200, { message: 'Add-on removed from your account' }]);
      expect(refusal(await remove(member, addOn))).toEqual([404, 'addon_not_connected']);
      expect((await connected(member)).map((entry) => entry.name)).toEqual(['Long Stay']);
    } finally {
      setAddOns('beta');
    }

    for (const device of devices) {
      expect(await use(device)).toBe(401);
      expect(oauthRefusal(await refresh(addOn, device))).toEqual([400, 'invalid_grant']);
      expect(await storedKey(device)).toMatchObject({ revokedAt: expect.any(Date), consent: { name: 'Short Stay', rights: RIGHTS } });
    }
    expect(oauthRefusal(await exchange(addOn, unused))).toEqual([400, 'invalid_grant']);
    expect(await ApiToken.countDocuments({ user: member._id, oauthClientId: addOn.clientId, revokedAt: null })).toBe(0);
    expect(await auditRow(member, 'addon.disconnected'))
      .toMatchObject({ resource: { type: 'user', id: member._id }, detail: { clientId: addOn.clientId, name: 'Short Stay', keysEnded: 2 } });

    for (const connection of beside) expect(await use(connection)).toBe(200);
    expect([(await exchange(other, othersCode)).status, (await exchange(addOn, theirCode)).status]).toEqual([200, 200]);
    expect((await storedKey(assistant)).revokedAt).toBeNull();
    // The tokens a member made or gave to an assistant are another list.
    expect((await call('GET', '/api/tokens', { key: member.session })).body.map((token) => token.name).sort()).toEqual(['My script', 'Test Assistant (AI)']);

    // A new yes starts from nothing.
    expect((await consentPage(member, addOn)).body.held).toEqual([]);
    expect(await use(await connect(member, addOn))).toBe(200);
  });

  // The exchange has used the code but not stored its key when the removal looks
  // for both: whichever comes last has to end it.
  test('Remove at the same moment as an exchange leaves no key that works, whoever is first', async () => {
    const [builder, member] = [await newMember('racing-builder'), await newMember('racing-member')];
    const addOn = await registered(builder, 'Photo Finish');
    for (let round = 0; round < 20; round += 1) {
      const code = await codeFrom(member, addOn);
      await Promise.all([
        exchange(addOn, code),
        new Promise((resolve) => { setTimeout(resolve, round % 7); }).then(() => remove(member, addOn)),
      ]);
      const live = (await storedKeys(member, addOn)).filter((key) => !key.revokedAt);
      expect([round, live.length, (await connected(member)).length]).toEqual([round, 0, 0]);
    }
  });

  // The older code is used and its key not stored when the member's new answer
  // takes the right off everything there is.
  test('a right that is unticked at the same moment as an older code is exchanged is on no key that works', async () => {
    const [builder, member] = [await newMember('unticked-builder'), await newMember('unticked-member')];
    const addOn = await registered(builder, 'Second Thoughts');
    for (let round = 0; round < 20; round += 1) {
      const older = await codeFrom(member, addOn);
      const { version } = (await consentPage(member, addOn)).body;
      const [, second] = await Promise.all([
        exchange(addOn, older),
        new Promise((resolve) => { setTimeout(resolve, round % 7); }).then(() => approve(member, addOn, { version, scopes: ['identity'] })),
      ]);
      expect(second.status).toBe(200);
      const live = (await storedKeys(member, addOn)).filter((key) => !key.revokedAt);
      expect([round, live.flatMap((key) => key.scopes).filter((scope) => scope !== 'identity')]).toEqual([round, []]);
      await remove(member, addOn);
    }
  });

  test('a new password ends the connections, and an approval that is not used yet', async () => {
    const [builder, member] = [await newMember('password-builder'), await newMember('password-member')];
    const addOn = await registered(builder, 'Spare Code');
    const [first, spare] = [await connect(member, addOn), await codeFrom(member, addOn)];
    const changed = await call('POST', '/api/auth/change-password', { key: member.session, json: { currentPassword: PASSWORD, newPassword: 'Another-Passw0rd!23' } });
    expect(changed.status).toBe(200);
    expect(await use(first)).toBe(401);
    expect(oauthRefusal(await exchange(addOn, spare))).toEqual([400, 'invalid_grant']);
    expect((await storedKeys(member, addOn)).filter((key) => !key.revokedAt)).toEqual([]);
  });

  test('only a signed-in member can see, allow or remove: no token can, and the demo cannot allow', async () => {
    const [member, stranger] = [await newMember('rightful'), await newMember('stranger')];
    const addOn = await registered(member, 'Private Matter');
    const connection = await connect(member, addOn);
    await OAuthAuthCode.deleteMany({ clientId: addOn.clientId });
    const { version } = (await consentPage(member, addOn)).body;
    const script = ApiToken.generateToken();
    await ApiToken.create({ user: member._id, name: 'Script', tokenHash: sha256(script), scopes: ['read', 'consume', 'write'] });
    const assistant = await connectAi(member, await newAssistant());

    const settings = async (who) => [await call('GET', '/api/add-ons/connected', { key: who.session }), await remove(who, addOn)].map((res) => res.status);
    const tokens = { personal: script, 'its own key': connection.key, assistant: assistant.key, none: undefined };
    for (const [name, session] of Object.entries(tokens)) {
      const status = name === 'none' ? 401 : 403;
      const tried = [(await consentPage({ session }, addOn)).status, (await approve({ session }, addOn, { version })).status, ...await settings({ session })];
      expect([name, ...tried]).toEqual([name, ...Array(4).fill(status)]);
      setAddOns('off');
      try {
        expect([name, ...await settings({ session })]).toEqual([name, status, status]);
      } finally {
        setAddOns('beta');
      }
    }

    const demo = await newMember('demo-visitor', { isDemo: true, demoExpiresAt: new Date(Date.now() + 3600000), claims: { isDemo: true } });
    expect([(await consentPage(demo, addOn)).status, (await approve(demo, addOn, { version })).status]).toEqual([403, 403]);
    // Neither of them has it, and neither ends it for the one who has.
    for (const someone of [demo, stranger]) expect(await settings(someone)).toEqual([200, 404]);

    expect(await OAuthAuthCode.countDocuments({ clientId: addOn.clientId })).toBe(0);
    expect(await use(connection)).toBe(200);
  });

  // ── The end of an account ─────────────────────────────────────────────────

  test("the member's export says whom they allowed what, also after the builder is gone; an erased account leaves nothing that works", async () => {
    const [builder, member, neighbour] = [await newMember('erased-builder'), await newMember('erased-member'), await newMember('remains')];
    const [addOn, kept] = [await registered(builder, 'Last Orders'), await registered(neighbour, 'Next Round')];
    const connection = await connect(member, addOn, { scopes: ['identity', 'wine_match'] });
    const [keptByMember, keptByNeighbour] = [await connect(member, kept), await connect(neighbour, kept)];
    const [code, keptCode] = [await codeFrom(member, addOn), await codeFrom(member, kept)];

    const exportedConsents = async () => {
      const res = await call('GET', '/api/users/me/export', { key: member.session });
      expect(res.status).toBe(200);
      return Object.fromEntries(res.body.apiTokens.map((token) => [token.name, token.consent]));
    };
    const receipt = (name, rights) => ({ ...FACTS, name, rights, checked: false, at: expect.any(String) });
    const allowed = { 'Last Orders': receipt('Last Orders', ['identity', 'wine_match']), 'Next Round': receipt('Next Round', RIGHTS) };
    expect(await exportedConsents()).toEqual(allowed);

    await erase(builder);
    expect(await use(connection)).toBe(401);
    for (const res of [await refresh(addOn, connection), await exchange(addOn, code)]) expect(oauthRefusal(res)).toEqual([401, 'invalid_client']);
    expect(refusal(await consentPage(member, addOn))).toEqual([404, 'addon_not_found']);
    expect((await authorize(addOn)).location).toBe(`${SITE}/add-ons/connect?error=invalid_client`);
    expect((await connected(member)).map((entry) => entry.name)).toEqual(['Next Round']);
    // Who ran it may be a person's name, and went with them.
    const { operator, website, privacyUrl, ...left } = allowed['Last Orders'];
    expect(await exportedConsents()).toEqual({ ...allowed, 'Last Orders': left });

    await erase(member);
    for (const res of [await refresh(kept, keptByMember), await exchange(kept, keptCode)]) expect(oauthRefusal(res)).toEqual([400, 'invalid_grant']);
    expect(await use(keptByMember)).toBe(401);
    for (const model of [ApiToken, OAuthAuthCode]) expect(await model.countDocuments({ user: member._id })).toBe(0);

    expect(await use(keptByNeighbour)).toBe(200);
  });
});
