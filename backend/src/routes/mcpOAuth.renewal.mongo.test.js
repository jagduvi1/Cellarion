/**
 * How a connection is renewed and how it ends, for an AI assistant and for an add-on, on
 * the REAL app against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A refresh token is the longest-lived key a member hands out. Whoever copies one must be
 * found out when the owner comes back, however often the thief has renewed it by then.
 * And an honest phone that loses an answer must not lose its connection. Which of the two
 * it is rests on what is stored of the tokens that went before, so mocked rows prove
 * nothing. The same for what happens at one moment: codes that are exchanged together
 * for the last place, and a password change beside an approval.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_oauth_renewal`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'oauth-renewal-'.repeat(5);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'oauth-renewal-meili-key-0123456789';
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
const rateLimitsConfig = require('../config/rateLimits');
const { ADDON_LIMITS } = require('../config/addOnRights');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_oauth_renewal'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/mcpOAuth.renewal.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

// RFC 7636 Appendix B.
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const REDIRECT = 'https://app.example/callback';
const DAY = 24 * 60 * 60 * 1000;

describeWithMongo('a connection, from its first key to its last (real MongoDB)', () => {
  let server; let base; let ApiToken; let OAuthClient; let OAuthAuthCode; let User; let AddOn;
  const oid = () => new mongoose.Types.ObjectId();
  let ip = 0;
  const call = async (path, { session, json, form } = {}) => {
    ip += 1;
    const res = await fetch(base + path, {
      method: 'POST', redirect: 'manual',
      headers: {
        'X-Forwarded-For': `10.9.${(ip >> 8) & 255}.${ip & 255}`, ...(session ? { Authorization: `Bearer ${session}` } : {}),
        'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded',
      },
      body: json ? JSON.stringify(json) : new URLSearchParams(form).toString(),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const refresh = (client, token) => call('/api/mcp/oauth/token', { form: { grant_type: 'refresh_token', client_id: client, refresh_token: token } });
  const exchange = (client, code) => call('/api/mcp/oauth/token', { form: { grant_type: 'authorization_code', client_id: client, code, code_verifier: VERIFIER } });
  const sessionOf = (user, secondsAgo = 0) => jwt.sign({ id: String(user), roles: ['user'], iat: Math.floor(Date.now() / 1000) - secondsAgo }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });

  const newMember = async () => {
    const _id = oid();
    await User.collection.insertOne({ _id, username: `m${_id}`, email: `${_id}@example.org`, roles: ['user'], emailVerified: true });
    return _id;
  };
  /** A client as it is registered: an assistant, or an add-on with its two rows. */
  const newClient = async (kind) => {
    const clientId = `${kind === 'addOn' ? 'addon' : 'mcpc'}_${crypto.randomBytes(24).toString('hex')}`;
    await OAuthClient.collection.insertOne({
      clientId, clientName: 'Shelf Planner', redirectUris: [REDIRECT], tokenEndpointAuthMethod: 'none', grantTypes: ['authorization_code', 'refresh_token'], responseTypes: ['code'],
      ...(kind === 'addOn' ? { audience: 'api', scopes: ['wine_match'], memberIdSalt: 'salt' } : {}),
    });
    if (kind === 'addOn') await AddOn.collection.insertOne({ clientId, name: 'Shelf Planner', nameKey: clientId, owner: oid(), operator: 'A', website: 'https://app.example/', privacyUrl: 'https://app.example/p', updatedAt: new Date() });
    return clientId;
  };
  const newCode = async (clientId, user, scopes) => {
    const code = OAuthAuthCode.generateCode();
    await OAuthAuthCode.create({ codeHash: OAuthAuthCode.hashCode(code), clientId, user, redirectUri: REDIRECT, codeChallenge: CHALLENGE, codeChallengeMethod: 'S256', scopes, expiresAt: new Date(Date.now() + 60000) });
    return code;
  };
  /** A connected member: { client, user, first }, `first` the first answer of /token. */
  const connect = async (kind) => {
    const [client, user] = [await newClient(kind), await newMember()];
    const { status, body } = await exchange(client, await newCode(client, user, kind === 'addOn' ? ['identity', 'wine_match'] : ['read']));
    expect(status).toBe(200);
    return { client, user, first: body };
  };
  const rowOf = (user) => ApiToken.collection.findOne({ user });
  const isAlive = async (user) => (await rowOf(user)).revokedAt == null;
  /** The last renewal was so long ago, and with it the last use of the key when it was used. */
  const longAgo = async (user, ms, { used } = {}) => ApiToken.collection.updateOne({ user }, { $set: { refreshRotatedAt: new Date(Date.now() - ms), lastUsedAt: used ? new Date(Date.now() - ms + 60000) : null } });
  const GONE = [400, 'invalid_grant'];
  const answer = ({ status, body }) => [status, body.error];

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    [ApiToken, OAuthClient, OAuthAuthCode, User, AddOn] = ['ApiToken', 'OAuthClient', 'OAuthAuthCode', 'User', 'AddOn'].map((name) => require(`../models/${name}`));
    await Promise.all([ApiToken, OAuthAuthCode].map((model) => model.syncIndexes()));
    rateLimitsConfig.set({ ...rateLimitsConfig.defaults, api: { max: 100000 }, write: { max: 100000 } });
    featureFlags.set({ addOns: { state: 'beta' } });
    server = http.createServer(require('../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    featureFlags.set({});
    rateLimitsConfig.set(rateLimitsConfig.defaults);
    if (server) await new Promise((r) => server.close(r));
    if (mongoose.connection.readyState !== 1) return;
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  // ── A copied refresh token ────────────────────────────────────────────────

  test.each(['assistant', 'addOn'])('whoever copied the refresh token of an %s and renewed it many times loses it when the owner comes back', async (kind) => {
    const { client, user, first } = await connect(kind);
    let thief = first;
    for (let i = 0; i < 4; i += 1) {
      const next = await refresh(client, thief.refresh_token);
      expect(next.status).toBe(200);
      thief = next.body;
    }
    await longAgo(user, 3 * 60 * 1000, { used: true });
    expect(answer(await refresh(client, first.refresh_token))).toEqual(GONE);
    expect(await isAlive(user)).toBe(false);
    expect(answer(await refresh(client, thief.refresh_token))).toEqual(GONE);
  });

  test('a token that only looks like one of a connection ends nothing, nor does one sent by another client', async () => {
    const { client, user, first } = await connect('assistant');
    const { _id } = await rowOf(user);
    const other = await newClient('assistant');
    const made = `${_id}.${crypto.randomBytes(32).toString('hex')}`;
    for (const token of [made, `${made}.${crypto.randomBytes(32).toString('base64url')}`, `${_id}.x.y`]) expect(answer(await refresh(client, token))).toEqual(GONE);
    const renewed = await refresh(client, first.refresh_token);
    await refresh(client, renewed.body.refresh_token);
    expect(answer(await refresh(other, first.refresh_token))).toEqual(GONE);
    expect(await isAlive(user)).toBe(true);
  });

  test('a connection from before the tokens named it goes on, and has a token that does from its next renewal on', async () => {
    const { client, user } = await connect('assistant');
    const [older, spent, current] = [1, 2, 3].map(() => crypto.randomBytes(32).toString('hex'));
    const { hashToken } = ApiToken;
    await ApiToken.collection.updateOne({ user }, { $set: { refreshTokenHash: hashToken(current), prevRefreshTokenHash: hashToken(spent), refreshRotatedAt: new Date(Date.now() - DAY) } });
    expect(answer(await refresh(client, older))).toEqual(GONE); // nobody can tell whose it was
    expect(await isAlive(user)).toBe(true);
    const renewed = await refresh(client, current);
    expect([renewed.status, renewed.body.refresh_token.split('.')[0]]).toEqual([200, String((await rowOf(user))._id)]);
    expect((await refresh(client, renewed.body.refresh_token)).status).toBe(200);
    expect(await isAlive(user)).toBe(true);
  });

  // ── A lost answer ─────────────────────────────────────────────────────────

  test('an add-on whose answers were lost tries again days later, twice, and is still connected; once a pair was used the old token is a stolen one', async () => {
    const { client, user, first } = await connect('addOn');
    expect((await refresh(client, first.refresh_token)).status).toBe(200); // the answer never arrives
    await longAgo(user, 2 * DAY);
    expect((await refresh(client, first.refresh_token)).status).toBe(200); // nor does this one
    await longAgo(user, 2 * DAY);
    const last = await refresh(client, first.refresh_token);
    expect(last.status).toBe(200);
    expect((await fetch(`${base}/api/add-ons/me`, { headers: { Authorization: `Bearer ${last.body.access_token}` } })).status).toBe(200);
    await longAgo(user, 60 * 60 * 1000, { used: true });
    expect(answer(await refresh(client, first.refresh_token))).toEqual(GONE);
    expect(await isAlive(user)).toBe(false);
  });

  // When a key was last used is written once an hour, and a key lives an hour.
  test('the first use of a renewed key counts at once, also when the one before was used a moment ago', async () => {
    const { client, user, first } = await connect('addOn');
    const me = (key) => fetch(`${base}/api/add-ons/me`, { headers: { Authorization: `Bearer ${key}` } }).then((r) => r.status);
    const written = async (since) => { for (let i = 0; i < 50 && !((await rowOf(user)).lastUsedAt > since); i += 1) await new Promise((r) => setTimeout(r, 50)); };
    expect(await me(first.access_token)).toBe(200);
    await written(new Date(0));
    const second = (await refresh(client, first.refresh_token)).body;
    const { refreshRotatedAt } = await rowOf(user);
    expect(await me(second.access_token)).toBe(200);
    await written(refreshRotatedAt);
    const row = await rowOf(user);
    expect(row.lastUsedAt.getTime()).toBeGreaterThan(refreshRotatedAt.getTime());
    // Past the minute, by moving both back.
    const back = (at) => new Date(at.getTime() - 2 * 60 * 1000);
    await ApiToken.collection.updateOne({ user }, { $set: { lastUsedAt: back(row.lastUsedAt), refreshRotatedAt: back(refreshRotatedAt) } });
    expect(answer(await refresh(client, first.refresh_token))).toEqual(GONE);
    expect(await isAlive(user)).toBe(false);
  });

  test('for an assistant nothing changes: past the minute a spent token ends the connection, used or not', async () => {
    const { client, user, first } = await connect('assistant');
    await refresh(client, first.refresh_token);
    expect((await refresh(client, first.refresh_token)).status).toBe(200); // within the minute
    await longAgo(user, 5 * 60 * 1000);
    expect(answer(await refresh(client, first.refresh_token))).toEqual(GONE);
    expect(await isAlive(user)).toBe(false);
  });

  // ── The places of an add-on nobody has checked ────────────────────────────

  test('codes that are exchanged together for the last place do not all get it, and one that did not leaves nothing behind', async () => {
    const { membersUnchecked } = ADDON_LIMITS;
    const client = await newClient('addOn');
    const keyOf = (user) => ({ user, name: 'x', scopes: ['identity'], origin: 'oauth', audience: 'api', oauthClientId: client, tokenHash: crypto.randomUUID(), expiresAt: new Date(Date.now() + 3600000), revokedAt: null, createdAt: new Date() });
    await ApiToken.collection.insertMany(Array.from({ length: membersUnchecked - 1 }, () => keyOf(oid())));
    const people = await Promise.all(Array.from({ length: 6 }, newMember));
    const codes = await Promise.all(people.map((user) => newCode(client, user, ['identity', 'wine_match'])));
    const answers = await Promise.all(codes.map((code) => exchange(client, code)));
    const got = answers.filter(({ status }) => status === 200).length;
    expect(got).toBeLessThanOrEqual(1);
    expect((await ApiToken.distinct('user', { oauthClientId: client })).length).toBe(membersUnchecked - 1 + got);
  });

  test('two codes of one member, exchanged at once, do not vouch for each other', async () => {
    const client = await newClient('addOn');
    await ApiToken.collection.insertMany(Array.from({ length: ADDON_LIMITS.membersUnchecked - 1 }, () => ({ user: oid(), name: 'x', scopes: ['identity'], origin: 'oauth', audience: 'api', oauthClientId: client, tokenHash: crypto.randomUUID(), expiresAt: new Date(Date.now() + 3600000), revokedAt: null, createdAt: new Date() })));
    const people = await Promise.all(Array.from({ length: 4 }, newMember));
    const codes = await Promise.all([...people, ...people].map((user) => newCode(client, user, ['identity', 'wine_match'])));
    await Promise.all(codes.map((code) => exchange(client, code)));
    expect((await ApiToken.distinct('user', { oauthClientId: client })).length).toBeLessThanOrEqual(ADDON_LIMITS.membersUnchecked);
  });

  test('whoever uses it keeps it, also when it has lost its mark with more members than fit: a second device is no new member', async () => {
    const { client, user } = await connect('addOn');
    await ApiToken.collection.insertMany(Array.from({ length: ADDON_LIMITS.membersUnchecked + 5 }, () => ({ user: oid(), name: 'x', scopes: ['identity'], origin: 'oauth', audience: 'api', oauthClientId: client, tokenHash: crypto.randomUUID(), expiresAt: new Date(Date.now() + 3600000), revokedAt: null })));
    expect((await exchange(client, await newCode(client, user, ['identity', 'wine_match']))).status).toBe(200);
    const stranger = await newMember();
    expect(answer(await exchange(client, await newCode(client, stranger, ['identity', 'wine_match'])))[0]).toBe(400);
  });

  test('a member who was away for weeks comes back while there is room, and not when somebody else has the place', async () => {
    const { client, user, first } = await connect('addOn');
    await ApiToken.collection.updateOne({ user }, { $set: { expiresAt: new Date(Date.now() - (ADDON_LIMITS.memberIdleDays + 1) * DAY) } });
    const others = Array.from({ length: ADDON_LIMITS.membersUnchecked }, () => ({ user: oid(), name: 'x', scopes: ['identity'], origin: 'oauth', audience: 'api', oauthClientId: client, tokenHash: crypto.randomUUID(), expiresAt: new Date(Date.now() + 3600000), revokedAt: null }));
    await ApiToken.collection.insertMany(others);
    expect(answer(await refresh(client, first.refresh_token))).toEqual(GONE);
    await ApiToken.collection.deleteMany({ user: others[0].user });
    expect((await refresh(client, first.refresh_token)).status).toBe(200);
  });

  // ── A password change ─────────────────────────────────────────────────────

  test('a session from before a password change approves nothing any more, one from after it does; a code that was on its way becomes no key', async () => {
    const { revokeOAuthConnectionsForUser } = require('../services/mcpOAuth');
    const [client, user] = [await newClient('assistant'), await newMember()];
    const approve = (session) => call('/api/mcp/oauth/approve', { session, json: { client_id: client, redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: 'read', approved: true, scopes: ['read'] } });
    const before = sessionOf(user, 60);
    const yes = await approve(before);
    expect([yes.status, new URL(yes.body.redirect).searchParams.has('iss')]).toEqual([200, false]);
    const code = new URL(yes.body.redirect).searchParams.get('code');

    await revokeOAuthConnectionsForUser(user);
    expect(await approve(before)).toEqual({ status: 401, body: { error: 'Token expired' } });
    // Issued in the same second, it can be from before.
    const { connectionsEndedAt } = await User.collection.findOne({ _id: user });
    const secondsAgo = (at) => Math.floor(Date.now() / 1000) - at;
    const second = Math.floor(connectionsEndedAt.getTime() / 1000);
    expect((await approve(sessionOf(user, secondsAgo(second)))).status).toBe(401);
    expect((await approve(sessionOf(user, secondsAgo(second + 1)))).status).toBe(200);
    expect(answer(await exchange(client, code))).toEqual(GONE);
  });

  test('a password change that comes while an approval runs leaves no code behind', async () => {
    const { revokeOAuthConnectionsForUser } = require('../services/mcpOAuth');
    const [client, user] = [await newClient('assistant'), await newMember()];
    const create = jest.spyOn(OAuthAuthCode, 'create').mockImplementationOnce(async (doc) => {
      await revokeOAuthConnectionsForUser(user);
      create.mockRestore();
      return OAuthAuthCode.create(doc);
    });
    const { status } = await call('/api/mcp/oauth/approve', { session: sessionOf(user, 5), json: { client_id: client, redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: 'read', approved: true, scopes: ['read'] } });
    expect([status, await OAuthAuthCode.countDocuments({ user })]).toEqual([401, 0]);
  });

  test('an add-on is told which server answers', async () => {
    const [client, user] = [await newClient('addOn'), await newMember()];
    const session = sessionOf(user);
    const page = await (await fetch(`${base}/api/add-ons/consent?${new URLSearchParams({ client_id: client, redirect_uri: REDIRECT, scope: 'identity wine_match' })}`, { headers: { Authorization: `Bearer ${session}` } })).json();
    const yes = await call('/api/mcp/oauth/approve', { session, json: { client_id: client, redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: 'identity wine_match', approved: true, scopes: ['identity', 'wine_match'], version: page.version } });
    expect([yes.status, new URL(yes.body.redirect).searchParams.get('iss')]).toEqual([200, 'https://cellar.example.org']);
  });
});
