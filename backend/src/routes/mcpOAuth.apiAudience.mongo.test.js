/**
 * The two kinds of consent-screen keys, an add-on's and an AI connection's, on
 * the REAL app against a REAL MongoDB, from consent to their end.
 *
 * WHY THIS TEST EXISTS:
 * What a key is for is decided once, by the client's own row, and read back on
 * every later request from the key's row. That takes five places which have to
 * agree on what is stored: the client row, the consent, the exchange, the
 * refresh and the check in front of every route. The suites with mocked models
 * hand each of them the row it expects; only a database shows what is really
 * stored, what a query matches on a row that lacks a field, and what a
 * validator says when a row is saved again to end it. An AI connection and a
 * personal token carry no `audience` at all, so their rows are read, and
 * altered, through the driver.
 *
 * An add-on's rights are judged by its client row as it is now, so the suite
 * also edits and removes that row under a live key. It writes the two rows of an
 * add-on itself and does not register one (/api/add-ons): these are the tests of
 * the keys. A member allows an add-on as the page does: it asks for what to show
 * (GET /api/add-ons/consent) and sends the version it got with the Allow.
 * Add-ons are switched on, except where a case switches them off.
 *
 * Every request stays on the test stack: FRONTEND_URL is a dead local address
 * (a route that redirects points there) and fetch follows no redirect. An
 * authenticated GET /api/mcp without a session is answered 405 by the handler
 * itself, which is how a key shows it got past the authentication: the MCP
 * protocol calls need a package Jest cannot load.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_api_audience`, dropped before and after. Skipped without
 * it, except in CI, where a missing address is an error.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'api-audience-'.repeat(5);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'api-audience-meili-key-0123456789';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'http://127.0.0.1:9';
// Wide enough that a slow machine cannot leave the window between a rotation
// and the retry that follows it.
process.env.OAUTH_REFRESH_GRACE_S = '600';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here
// searches through it.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const crypto = require('crypto');
const http = require('http');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { assertContractDb, PASSWORD } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_api_audience'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the add-on key test needs a MongoDB');
  console.warn('routes/mcpOAuth.apiAudience.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
}
jest.setTimeout(60000);

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
// RFC 7636 Appendix B.
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const API_URL = 'http://127.0.0.1:9/api';
const MCP_URL = 'http://127.0.0.1:9/api/mcp';
const ADDON_REDIRECT = 'https://planner.example/callback';
const AI_REDIRECT = 'https://assistant.example/callback';

const NOT_FOR_MCP = { error: 'This token is not valid for the MCP endpoint' };
const ONLY_FOR_MCP = { error: 'This token is only valid for the MCP endpoint' };
const NO_RIGHT_TO_THIS = { error: 'API token scope insufficient for this request' };

describeWithMongo('add-on keys and AI connections on the real app (real MongoDB)', () => {
  let server; let base; let User; let AddOn; let OAuthClient; let OAuthAuthCode; let ApiToken; let SCOPE_ALLOWLIST;
  const setAddOns = (state) => require('../config/featureFlags').set({ addOns: { state } });

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    User = require('../models/User');
    AddOn = require('../models/AddOn');
    OAuthClient = require('../models/OAuthClient');
    OAuthAuthCode = require('../models/OAuthAuthCode');
    ApiToken = require('../models/ApiToken');
    ({ SCOPE_ALLOWLIST } = require('../middleware/apiTokenAuth'));
    await Promise.all([User, AddOn, OAuthClient, OAuthAuthCode, ApiToken].map((model) => model.syncIndexes()));
    setAddOns('beta');
    server = http.createServer(require('../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  }, 180000);

  afterAll(async () => {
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
  const call = async (method, path, { key, json, form } = {}) => {
    ip += 1;
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {
        'X-Forwarded-For': `10.9.${(ip >> 8) & 255}.${ip & 255}`,
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(json ? { 'Content-Type': 'application/json' } : {}),
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: json ? JSON.stringify(json) : (form ? new URLSearchParams(form).toString() : undefined),
    });
    // An event stream that was let through never ends: its body is not read,
    // so a wrong 200 is reported as one and not as a timeout.
    if (/event-stream/.test(res.headers.get('content-type') || '')) {
      await res.body.cancel();
      return { status: res.status, headers: res.headers, body: null };
    }
    const text = await res.text();
    let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, body };
  };

  // ── People, clients and keys ──────────────────────────────────────────────

  /** A member of their own for each test: the caps count per member. */
  const newMember = async (username) => {
    const user = await User.create({ username, email: `${username}@contract.test`, password: PASSWORD });
    const session = jwt.sign({ id: String(user._id), roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    return { _id: user._id, session };
  };

  // What an add-on says about itself, as far as a consent records it.
  const FACTS = { operator: 'Vine Ltd', website: 'https://planner.example/', privacyUrl: 'https://planner.example/privacy', cost: 'Free' };

  /** The two rows of an add-on; returns its client id. */
  const addOnClient = async (clientName, scopes) => {
    const clientId = OAuthClient.generateAddOnClientId();
    await AddOn.create({
      ...FACTS, owner: new mongoose.Types.ObjectId(), name: clientName, nameKey: clientId, clientId,
      purpose: 'Plans what to drink next', contactEmail: 'builder@planner.example', rulesVersion: '1', rulesAcceptedAt: new Date(),
    });
    await OAuthClient.create({ clientId, clientName, redirectUris: [ADDON_REDIRECT], audience: 'api', scopes, memberIdSalt: OAuthClient.generateMemberIdSalt() });
    return clientId;
  };

  /** An assistant that registers itself, as every one does; returns its client id. */
  const aiClient = async (clientName, extra = {}) => {
    const res = await call('POST', '/api/mcp/oauth/register', { json: { redirect_uris: [AI_REDIRECT], client_name: clientName, ...extra } });
    expect(res.status).toBe(201);
    return res.body.client_id;
  };

  const approve = (member, clientId, redirectUri, fields) => call('POST', '/api/mcp/oauth/approve', {
    key: member.session,
    json: { client_id: clientId, redirect_uri: redirectUri, code_challenge: CHALLENGE, code_challenge_method: 'S256', approved: true, ...fields },
  });

  /** What the page of an add-on asks for before it shows anything. */
  const consentPage = (member, clientId, scope) => call('GET', `/api/add-ons/consent?${new URLSearchParams({
    client_id: clientId, redirect_uri: ADDON_REDIRECT, scope,
  })}`, { key: member.session });

  /** The member opens the page of an add-on and allows `scopes` of what it asks for. */
  const allow = async (member, clientId, fields) => {
    const page = await consentPage(member, clientId, fields.scope);
    expect(page.status).toBe(200);
    return approve(member, clientId, ADDON_REDIRECT, { version: page.body.version, ...fields });
  };

  const exchange = (clientId, approved, extra = {}) => call('POST', '/api/mcp/oauth/token', {
    form: {
      grant_type: 'authorization_code', client_id: clientId, code_verifier: VERIFIER,
      code: new URL(approved.body.redirect).searchParams.get('code'), ...extra,
    },
  });

  const refresh = (clientId, refreshToken, extra = {}) => call('POST', '/api/mcp/oauth/token', {
    form: { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken, ...extra },
  });

  const BOTH = { scope: 'identity wishlist_add', scopes: ['identity', 'wishlist_add'] };

  /** The member connects an add-on they may have connected before; returns the answer of the exchange, with the client id. */
  const connectTo = async (member, clientId) => {
    const approved = await allow(member, clientId, { ...BOTH, resource: API_URL });
    expect(approved.status).toBe(200);
    // A client that follows RFC 8707 names the resource again here.
    return { clientId, ...(await exchange(clientId, approved, { resource: API_URL })) };
  };

  /** The same for a new add-on. */
  const connectAddOn = async (member, clientName = 'Cellar Planner') => connectTo(member, await addOnClient(clientName, ['wishlist_add']));

  /** The member connects an assistant; returns the answer of the exchange, with the client id. */
  const connectAi = async (member, clientName = 'Test Assistant') => {
    const clientId = await aiClient(clientName);
    const approved = await approve(member, clientId, AI_REDIRECT, { scope: 'read write offline_access', resource: MCP_URL });
    expect(approved.status).toBe(200);
    return { clientId, ...(await exchange(clientId, approved)) };
  };

  /** Rows as they are stored, without what a model would fill in. */
  const storedKey = (accessToken) => ApiToken.collection.findOne({ tokenHash: sha256(accessToken) });
  const storedClient = (clientId) => OAuthClient.collection.findOne({ clientId });

  // A dead key is refused before anything else is asked (401). A live add-on
  // key is known, and has no right to the cellars (403).
  const useKey = (accessToken) => call('GET', '/api/cellars', { key: accessToken });

  /** Run `work` while `right` opens GET /api/cellars, so that useKey answers 200 for a key that has it. */
  const openCellarsTo = async (right, work) => {
    const ownRules = SCOPE_ALLOWLIST[right];
    SCOPE_ALLOWLIST[right] = [{ method: 'GET', pattern: /^\/api\/cellars$/ }];
    try {
      await work();
    } finally {
      if (ownRules) SCOPE_ALLOWLIST[right] = ownRules;
      else delete SCOPE_ALLOWLIST[right];
    }
  };

  // ── The cases ─────────────────────────────────────────────────────────────

  test("an add-on's key from consent to its end", async () => {
    const member = await newMember('planner');
    const clientId = await addOnClient('Cellar Planner', ['wishlist_add', 'cellar_read']);
    const asked = 'identity wishlist_add cellar_read';

    // The request is accepted for the API and handed to the consent page.
    const query = new URLSearchParams({
      client_id: clientId, redirect_uri: ADDON_REDIRECT, response_type: 'code',
      code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: asked, resource: API_URL,
    });
    const authorize = await call('GET', `/api/mcp/oauth/authorize?${query}`);
    expect(authorize.status).toBe(302);
    const page = new URL(authorize.headers.get('location'));
    expect(`${page.origin}${page.pathname}`).toBe('http://127.0.0.1:9/add-ons/connect');
    expect(page.searchParams.get('resource')).toBe(API_URL);
    expect(page.searchParams.has('client_name')).toBe(false);

    // The member leaves one of the asked rights out.
    const approved = await allow(member, clientId, { scope: asked, resource: API_URL, scopes: ['identity', 'cellar_read'] });
    expect(approved.status).toBe(200);
    const consent = { ...FACTS, name: 'Cellar Planner', at: expect.any(Date), rights: ['identity', 'cellar_read'], checked: false };
    expect((await OAuthAuthCode.collection.findOne({ clientId })).consent).toEqual(consent);
    const issued = await exchange(clientId, approved);
    expect(issued.status).toBe(200);
    expect(issued.body.scope).toBe('identity cellar_read');

    const row = await storedKey(issued.body.access_token);
    const granted = {
      user: member._id, origin: 'oauth', oauthClientId: clientId, revokedAt: null,
      audience: 'api', resource: API_URL, name: 'Cellar Planner', scopes: ['identity', 'cellar_read'],
    };
    expect(row).toMatchObject(granted);
    expect(row.consent).toEqual(consent);

    // A refresh gives the same key another secret and nothing else, whatever it
    // asks for. So does the same spent refresh token sent again at once, by an
    // add-on that never got the answer.
    const other = { scope: 'read write bottles_add', resource: MCP_URL };
    let last = issued;
    for (const attempt of ['first', 'retry']) {
      last = await refresh(clientId, issued.body.refresh_token, other);
      expect({ attempt, status: last.status, scope: last.body.scope }).toEqual({ attempt, status: 200, scope: 'identity cellar_read' });
      expect(await ApiToken.collection.findOne({ _id: row._id }))
        .toMatchObject({ ...granted, tokenHash: sha256(last.body.access_token) });
    }
    expect(await ApiToken.countDocuments({ user: member._id })).toBe(1);

    // Not for the AI endpoint, and a refusal is no invitation to sign in there.
    const key = last.body.access_token;
    const mcp = await call('GET', '/api/mcp', { key });
    expect(mcp.status).toBe(403);
    expect(mcp.body).toEqual(NOT_FOR_MCP);
    expect(mcp.headers.get('www-authenticate')).toBeNull();

    // `cellar_read` is not `read`: the reads a personal token has stay shut.
    for (const path of ['/api/cellars', '/api/inventory', '/api/events/stream']) {
      const res = await call('GET', path, { key });
      expect({ path, status: res.status, body: res.body }).toEqual({ path, status: 403, body: NO_RIGHT_TO_THIS });
    }

    // It ends itself, and with it the refresh token.
    expect((await call('DELETE', '/api/tokens/self', { key })).status).toBe(200);
    const ended = await ApiToken.collection.findOne({ _id: row._id });
    expect(ended.revokedAt).toBeInstanceOf(Date);
    expect(ended.consent).toEqual(row.consent);
    const dead = await call('DELETE', '/api/tokens/self', { key });
    expect(dead.status).toBe(401);
    expect(dead.body).toEqual({ error: 'Invalid token' });
    const refused = await refresh(clientId, last.body.refresh_token);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('invalid_grant');
  });

  test('an AI connection beside it is as before', async () => {
    const member = await newMember('both');
    const addOn = await connectAddOn(member);
    const ai = await connectAi(member);
    expect([addOn.status, ai.status]).toEqual([200, 200]);
    const key = ai.body.access_token;

    const client = await storedClient(ai.clientId);
    expect(client).not.toHaveProperty('audience');
    expect(client).not.toHaveProperty('scopes');
    const row = await storedKey(key);
    expect(row).not.toHaveProperty('audience');
    expect(row).not.toHaveProperty('consent');
    expect(await OAuthAuthCode.collection.findOne({ clientId: ai.clientId })).not.toHaveProperty('consent');
    expect(row).toMatchObject({ origin: 'oauth', name: 'Test Assistant (AI)', resource: MCP_URL, scopes: ['read', 'write'] });

    // What it may reach follows from what kind of key it is, never from the
    // address its consent named: that string follows FRONTEND_URL.
    const reach = async (state) => {
      const mcp = await call('GET', '/api/mcp', { key });
      const cellars = await call('GET', '/api/cellars', { key });
      const self = await call('DELETE', '/api/tokens/self', { key });
      return { state, mcp: mcp.status, cellars: [cellars.status, cellars.body], self: [self.status, self.body] };
    };
    const mcpOnly = { mcp: 405, cellars: [403, ONLY_FOR_MCP], self: [403, ONLY_FOR_MCP] };
    expect(await reach('as issued')).toEqual({ state: 'as issued', ...mcpOnly });
    await ApiToken.collection.updateOne({ _id: row._id }, { $set: { resource: 'https://old-host.example/api/mcp' } });
    expect(await reach('naming another host')).toEqual({ state: 'naming another host', ...mcpOnly });
    await ApiToken.collection.updateOne({ _id: row._id }, { $unset: { resource: '' } });
    expect(await reach('naming no address')).toEqual({ state: 'naming no address', ...mcpOnly });

    // The add-on that ends its own key ends nothing else of the member's.
    expect((await call('DELETE', '/api/tokens/self', { key: addOn.body.access_token })).status).toBe(200);
    expect(await reach('after the add-on left')).toEqual({ state: 'after the add-on left', ...mcpOnly });
  });

  test('a personal token still works on both surfaces', async () => {
    const member = await newMember('scripter');
    const key = ApiToken.generateToken();
    // Only what every personal token has: no origin, no address, no audience.
    await ApiToken.collection.insertOne({
      user: member._id, name: 'My script', tokenHash: sha256(key), scopes: ['read'], createdAt: new Date(), revokedAt: null,
    });

    expect((await call('GET', '/api/cellars', { key })).status).toBe(200);
    expect((await call('GET', '/api/mcp', { key })).status).toBe(405);
  });

  test('registration cannot make an add-on client', async () => {
    const member = await newMember('hopeful');
    const scopes = ['identity', 'wishlist_add'];
    const clientId = await aiClient('Pretender', { audience: 'api', scope: scopes.join(' '), scopes });

    const client = await storedClient(clientId);
    expect(client.clientName).toBe('Pretender');
    expect(client).not.toHaveProperty('audience');
    expect(client).not.toHaveProperty('scopes');

    // A member's yes changes nothing about it, whether it names the API or not.
    const forTheApi = await approve(member, clientId, AI_REDIRECT, { scope: scopes.join(' '), scopes, resource: API_URL });
    expect(forTheApi.status).toBe(400);
    expect(forTheApi.body).toEqual({ error: 'invalid resource' });
    const unnamed = await approve(member, clientId, AI_REDIRECT, { scope: scopes.join(' '), scopes, audience: 'api' });
    expect(unnamed.status).toBe(400);
    expect(unnamed.body).toEqual({ error: 'scopes not requested by the client: identity, wishlist_add' });
    expect(await OAuthAuthCode.countDocuments({ clientId })).toBe(0);
  });

  test('add-ons and AI connections are counted apart', async () => {
    const twenty = (member, fields) => ApiToken.create(Array.from({ length: 20 }, (_, i) => ({
      user: member._id, name: `Connection ${i + 1}`, tokenHash: sha256(`${member._id}-${i}`), origin: 'oauth', oauthClientId: `client-${i}`, ...fields,
    })));

    // Full of add-ons: an assistant still gets in, another add-on does not.
    const collector = await newMember('collector');
    const clientId = await addOnClient('Cellar Planner', ['wishlist_add']);
    const early = await allow(collector, clientId, BOTH);
    expect(early.status).toBe(200);
    await twenty(collector, { audience: 'api', scopes: ['identity'] });
    expect((await connectAi(collector)).status).toBe(200);
    // The member reads it on the page. A code from before the last place was
    // taken is refused as well.
    const oneAddOnMore = await allow(collector, clientId, BOTH);
    expect([oneAddOnMore.status, oneAddOnMore.body]).toEqual([409, { error: expect.any(String), code: 'addon_connections_full', max: 20 }]);
    const tooLate = await exchange(clientId, early);
    expect([tooLate.status, tooLate.body]).toEqual([400, { error: 'invalid_grant', error_description: oneAddOnMore.body.error }]);
    expect(await ApiToken.countDocuments({ user: collector._id, oauthClientId: clientId })).toBe(0);

    // Full of assistants: the other way round.
    const talker = await newMember('talker');
    await twenty(talker, { scopes: ['read'] });
    expect((await connectAddOn(talker)).status).toBe(200);
    const oneAiMore = await connectAi(talker);
    expect(oneAiMore.status).toBe(400);
    expect(oneAiMore.body).toEqual({ error: 'invalid_grant', error_description: 'too many active AI connections (max 20); revoke one in Settings' });
  });

  test('an add-on with all its members lets no other in, and Cancel still goes back to it', async () => {
    const [last, late, refused] = [await newMember('last-in'), await newMember('late'), await newMember('refused')];
    const clientId = await addOnClient('Cellar Planner', ['wishlist_add']);
    const codes = [await allow(last, clientId, BOTH), await allow(late, clientId, BOTH)];
    expect(codes.map((code) => code.status)).toEqual([200, 200]);
    await ApiToken.create(Array.from({ length: 24 }, (_, i) => ({
      user: new mongoose.Types.ObjectId(), name: 'Cellar Planner', tokenHash: sha256(`${clientId}-${i}`), origin: 'oauth',
      audience: 'api', oauthClientId: clientId, scopes: ['identity'], expiresAt: new Date(),
    })));

    // Two were told yes while there was one place.
    expect((await exchange(clientId, codes[0])).status).toBe(200);
    const tooLate = await exchange(clientId, codes[1]);
    expect([tooLate.status, tooLate.body.error]).toEqual([400, 'invalid_grant']);
    const full = await allow(refused, clientId, BOTH);
    expect([full.status, full.body.code, full.body.max]).toEqual([409, 'addon_full', 25]);
    expect(await ApiToken.countDocuments({ user: { $in: [late._id, refused._id] } })).toBe(0);
    expect(await OAuthAuthCode.countDocuments({ user: refused._id })).toBe(0);

    const cancelled = await approve(refused, clientId, ADDON_REDIRECT, { approved: false, state: 'xyz' });
    expect([cancelled.status, cancelled.body]).toEqual([200, { redirect: `${ADDON_REDIRECT}?error=access_denied&state=xyz&iss=${encodeURIComponent(process.env.FRONTEND_URL)}` }]);
    // Whoever is in can connect another device.
    expect((await connectTo(last, clientId)).status).toBe(200);
  });

  test('the sixth key for one add-on ends the oldest, and nothing else', async () => {
    const member = await newMember('many-devices');
    const other = await connectAddOn(member, 'Shopping List');
    const devices = [await connectAddOn(member)];
    while (devices.length < 6) devices.push(await connectTo(member, devices[0].clientId));
    expect(devices.map((device) => device.status)).toEqual(Array(6).fill(200));

    const alive = await Promise.all([...devices, other].map(({ body }) => useKey(body.access_token)));
    expect(alive.map((r) => r.status)).toEqual([401, 403, 403, 403, 403, 403, 403]);
  });

  test('a right left out of a new consent is gone from every device and from a code not used yet; the records stay', async () => {
    const member = await newMember('second-thoughts');
    const phone = await connectAddOn(member);
    const { clientId } = phone;
    const tablet = await connectTo(member, clientId);
    const unused = await allow(member, clientId, BOTH);
    expect((await consentPage(member, clientId, BOTH.scope)).body.held).toEqual(['identity', 'wishlist_add']);

    await openCellarsTo('wishlist_add', async () => {
      expect((await useKey(phone.body.access_token)).status).toBe(200);
      const fewer = await allow(member, clientId, { ...BOTH, scopes: ['identity'] });
      expect(fewer.status).toBe(200);
      for (const { body } of [phone, tablet]) {
        expect((await useKey(body.access_token)).status).toBe(403);
        expect(await storedKey(body.access_token)).toMatchObject({ scopes: ['identity'], consent: { rights: ['identity', 'wishlist_add'] } });
      }
      const issued = await exchange(clientId, unused);
      expect([issued.status, issued.body.scope]).toEqual([200, 'identity']);
    });
  });

  test('an add-on edited while its page is open: the member has to read it again, and what they allowed stays on record', async () => {
    const member = await newMember('reader');
    const clientId = await addOnClient('Cellar Planner', ['wishlist_add']);
    const { version } = (await consentPage(member, clientId, BOTH.scope)).body;
    await AddOn.updateOne({ clientId }, { $set: { operator: 'New Owner Ltd' } });

    for (const stale of [{ version }, { version: undefined }, { version: { $ne: null } }]) {
      const refused = await approve(member, clientId, ADDON_REDIRECT, { ...BOTH, ...stale });
      expect([refused.status, refused.body.code]).toEqual([409, 'addon_changed']);
    }
    expect(await OAuthAuthCode.countDocuments({ clientId })).toBe(0);

    const { status, body } = await connectTo(member, clientId);
    expect(status).toBe(200);
    await AddOn.updateOne({ clientId }, { $set: { operator: 'Newer Owner Ltd' } });
    expect((await storedKey(body.access_token)).consent).toMatchObject({ operator: 'New Owner Ltd', website: FACTS.website });
  });

  test('a member who removes an add-on ends its keys and the code it kept back', async () => {
    const member = await newMember('remover');
    const { clientId, body } = await connectAddOn(member);
    const keptBack = await allow(member, clientId, BOTH);
    const other = await connectAddOn(member, 'Shopping List');

    expect((await call('DELETE', `/api/add-ons/connected/${clientId}`, { key: member.session })).status).toBe(200);
    expect((await useKey(body.access_token)).status).toBe(401);
    const refused = await exchange(clientId, keptBack);
    expect([refused.status, refused.body.error]).toEqual([400, 'invalid_grant']);
    expect(await ApiToken.countDocuments({ user: member._id, oauthClientId: clientId, revokedAt: null })).toBe(0);
    expect((await useKey(other.body.access_token)).status).toBe(403);
  });

  test('an add-on that cannot be shown is refused on our own page, an assistant with an answer of its own', async () => {
    const [addOnId, aiId] = [await addOnClient('Cellar Planner', []), await aiClient('Test Assistant')];
    const authorize = async (clientId) => {
      const query = new URLSearchParams({ client_id: clientId, redirect_uri: 'https://evil.example/cb', response_type: 'code', state: 'xyz' });
      const res = await call('GET', `/api/mcp/oauth/authorize?${query}`);
      return [res.status, res.headers.get('location') || res.body.error];
    };
    expect(await authorize(addOnId)).toEqual([302, 'http://127.0.0.1:9/add-ons/connect?error=redirect_uri']);
    expect(await authorize(OAuthClient.generateAddOnClientId())).toEqual([302, 'http://127.0.0.1:9/add-ons/connect?error=invalid_client']);
    expect(await authorize(aiId)).toEqual([400, 'invalid_request']);
    expect(await authorize(OAuthClient.generateClientId())).toEqual([400, 'invalid_client']);
  });

  test('Cellar Chat is told of a connected AI only when there is one, not for an add-on', async () => {
    const member = await newMember('chatter');
    const aiConnected = async () => {
      const res = await call('GET', '/api/chat/usage', { key: member.session });
      expect(res.status).toBe(200);
      return res.body.aiConnected;
    };

    expect((await connectAddOn(member)).status).toBe(200);
    expect(await aiConnected()).toBe(false);
    expect((await connectAi(member)).status).toBe(200);
    expect(await aiConnected()).toBe(true);
  });

  test("the member's data export names the audience, and who was allowed what, on the add-on key only", async () => {
    const member = await newMember('exporter');
    await ApiToken.create({ user: member._id, name: 'My script', tokenHash: sha256('exporter-script'), scopes: ['read'] });
    expect((await connectAi(member)).status).toBe(200);
    expect((await connectAddOn(member)).status).toBe(200);

    const exported = await call('GET', '/api/users/me/export', { key: member.session });
    expect(exported.status).toBe(200);
    const audiences = Object.fromEntries(exported.body.apiTokens.map((t) => [t.name, 'audience' in t ? t.audience : 'not in the row']));
    expect(audiences).toEqual({
      'My script': 'not in the row',
      'Test Assistant (AI)': 'not in the row',
      'Cellar Planner': 'api',
    });
    const consents = exported.body.apiTokens.filter((t) => 'consent' in t).map((t) => [t.name, t.consent]);
    expect(consents).toEqual([['Cellar Planner', {
      ...FACTS, name: 'Cellar Planner', at: expect.any(String), rights: ['identity', 'wishlist_add'], checked: false,
    }]]);
  });

  test('ending the key by its id and a password change both end an add-on key', async () => {
    const member = await newMember('careful');
    const script = ApiToken.generateToken();
    await ApiToken.create({ user: member._id, name: 'My script', tokenHash: sha256(script), scopes: ['read'] });
    const first = await connectAddOn(member, 'Cellar Planner');
    const second = await connectAddOn(member, 'Shopping List');
    expect([first.status, second.status]).toEqual([200, 200]);
    const isOver = async ({ clientId, body }) => {
      expect((await useKey(body.access_token)).status).toBe(401);
      const refused = await refresh(clientId, body.refresh_token);
      expect([refused.status, refused.body.error]).toEqual([400, 'invalid_grant']);
    };
    expect((await useKey(first.body.access_token)).status).toBe(403);

    // The tokens a member sees are not the add-ons' keys, but one can still be
    // ended there, and that one alone.
    const list = (await call('GET', '/api/tokens', { key: member.session })).body;
    expect(list.map((t) => t.name)).toEqual(['My script']);
    const { _id } = await storedKey(first.body.access_token);
    expect((await call('DELETE', `/api/tokens/${_id}`, { key: member.session })).status).toBe(200);
    await isOver(first);
    expect((await useKey(second.body.access_token)).status).toBe(403);

    // A password change ends what was granted to others, not the member's own token.
    const changed = await call('POST', '/api/auth/change-password', {
      key: member.session, json: { currentPassword: PASSWORD, newPassword: `${PASSWORD}-2` },
    });
    expect(changed.status).toBe(200);
    await isOver(second);
    expect((await useKey(script)).status).toBe(200);
  });

  test('a right taken off the add-on is gone at the next request, though the key still holds it', async () => {
    const member = await newMember('narrowed');
    const { clientId, body } = await connectAddOn(member);
    expect(body.scope).toBe('identity wishlist_add');

    await openCellarsTo('wishlist_add', async () => {
      expect((await useKey(body.access_token)).status).toBe(200);
      await OAuthClient.collection.updateOne({ clientId }, { $set: { scopes: [] } });
      const closed = await useKey(body.access_token);
      expect([closed.status, closed.body.code, closed.body.right]).toEqual([403, 'addon_right_missing', 'wishlist_add']);
      expect((await storedKey(body.access_token)).scopes).toEqual(['identity', 'wishlist_add']);

      const refreshed = await refresh(clientId, body.refresh_token);
      expect([refreshed.status, refreshed.body.scope]).toEqual([200, 'identity']);
      expect((await useKey(refreshed.body.access_token)).status).toBe(403);
    });
  });

  test('a code approved before the add-on was edited gives only what the add-on still has', async () => {
    const member = await newMember('early');
    const clientId = await addOnClient('Cellar Planner', ['wishlist_add', 'cellar_read']);
    const consent = () => allow(member, clientId, {
      scope: 'identity wishlist_add cellar_read', scopes: ['identity', 'wishlist_add', 'cellar_read'],
    });
    const [first, second] = [await consent(), await consent()];
    expect([first.status, second.status]).toEqual([200, 200]);

    await OAuthClient.collection.updateOne({ clientId }, { $set: { scopes: ['cellar_read'] } });
    const issued = await exchange(clientId, first);
    expect([issued.status, issued.body.scope]).toEqual([200, 'identity cellar_read']);
    expect((await storedKey(issued.body.access_token)).scopes).toEqual(['identity', 'cellar_read']);

    // The builder gives up the address the second code was sent to.
    await OAuthClient.collection.updateOne({ clientId }, { $set: { redirectUris: ['https://planner.example/new'] } });
    const refused = await exchange(clientId, second);
    expect([refused.status, refused.body.error]).toEqual([400, 'invalid_grant']);
    expect(await ApiToken.countDocuments({ user: member._id })).toBe(1);
  });

  test('a key whose add-on is removed is dead at the next request, without being revoked', async () => {
    const member = await newMember('left');
    const { clientId, body } = await connectAddOn(member);
    expect((await useKey(body.access_token)).status).toBe(403);

    await OAuthClient.collection.deleteOne({ clientId });
    for (const [method, path] of [['GET', '/api/cellars'], ['DELETE', '/api/tokens/self']]) {
      const dead = await call(method, path, { key: body.access_token });
      expect({ path, status: dead.status, body: dead.body }).toEqual({ path, status: 401, body: { error: 'Invalid token' } });
    }
    const refused = await refresh(clientId, body.refresh_token);
    expect([refused.status, refused.body.error]).toEqual([401, 'invalid_client']);
    expect((await storedKey(body.access_token)).revokedAt).toBeNull();
  });

  test('switched off: add-ons are unknown and their keys can only end, everything else goes on', async () => {
    const member = await newMember('switched');
    const [selfEnding, revoked, waiting] = [await connectAddOn(member, 'One'), await connectAddOn(member, 'Two'), await connectAddOn(member, 'Three')];
    const ai = await connectAi(member);
    const script = ApiToken.generateToken();
    await ApiToken.create({ user: member._id, name: 'My script', tokenHash: sha256(script), scopes: ['read'] });

    await openCellarsTo('identity', async () => {
      const cellars = async () => (await Promise.all([waiting.body.access_token, script].map(useKey))).map((r) => r.status);
      expect(await cellars()).toEqual([200, 200]);
      setAddOns('off');
      try {
        expect(await cellars()).toEqual([403, 200]);

        const refused = await refresh(waiting.clientId, waiting.body.refresh_token);
        expect([refused.status, refused.body]).toEqual([401, (await refresh('mcpc_nobody', 'x')).body]);
        const asked = await approve(member, waiting.clientId, ADDON_REDIRECT, { scope: 'identity', scopes: ['identity'] });
        expect([asked.status, asked.body.code]).toEqual([400, 'addon_link_invalid']);
        // The member can still see what they connected.
        const connected = (await call('GET', '/api/add-ons/connected', { key: member.session })).body.connected;
        expect(connected.map((addOn) => addOn.name)).toEqual(['Three', 'Two', 'One']);

        // Both ways to end a key.
        expect((await call('DELETE', '/api/tokens/self', { key: selfEnding.body.access_token })).status).toBe(200);
        expect((await call('POST', '/api/mcp/oauth/revoke', { form: { client_id: revoked.clientId, token: revoked.body.access_token } })).status).toBe(200);
        for (const { body } of [selfEnding, revoked]) expect((await storedKey(body.access_token)).revokedAt).toBeInstanceOf(Date);

        // The assistant: in use, refreshed, and a new one connected.
        expect((await call('GET', '/api/mcp', { key: ai.body.access_token })).status).toBe(405);
        const next = await refresh(ai.clientId, ai.body.refresh_token);
        expect([next.status, next.body.scope]).toEqual([200, 'read write']);
        expect((await connectAi(member, 'Another Assistant')).status).toBe(200);
      } finally {
        setAddOns('beta');
      }
      // Nothing was spent meanwhile: the refused refresh token still works.
      expect((await refresh(waiting.clientId, waiting.body.refresh_token)).status).toBe(200);
    });
  });
});
