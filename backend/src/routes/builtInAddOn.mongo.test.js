/**
 * Our own app as an add-on every server has (config/builtInAddOn), on the REAL
 * app against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * Nobody registers it, so nothing that holds for a registered add-on may be
 * taken for granted: its row is written at a start, again and again, on a server
 * whose address may have changed; what it says comes from the code; it has no
 * owner, and no member may find it among their own, change it or take its name.
 * And on the server where somebody had registered the same app by hand, both have
 * to go on working.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_built_in_add_on`, dropped before and after. Skipped
 * without it, except in CI, where a missing address is an error.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'built-in-add-on-suite-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'built-in-add-on-meili-key-0123456789';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'https://cellarion.app';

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
const { DEJA_BU, DEJA_BU_PAGE } = require('../config/builtInAddOn');
const { ensureBuiltInAddOn } = require('../services/builtInAddOn');
const { nameKey } = require('../utils/addOnName');
const { assertContractDb, PASSWORD } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_built_in_add_on'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the built-in add-on test needs a MongoDB');
  console.warn('routes/builtInAddOn.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
}
jest.setTimeout(60000);

const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
// RFC 7636 Appendix B.
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const HOSTED = { site: 'https://cellarion.app', returnTo: 'https://scan.cellarion.app/connected' };
const OWN = { site: 'https://wine.example.com', returnTo: 'https://scan.cellarion.app/connected/own' };
// An app from before wine_similar: what it does not ask for is not required of the member either.
const ASKED = ['wishlist_add', 'bottles_add', 'wine_match', 'wine_tell'];
const RIGHTS = ['identity', ...ASKED];
const SUPER_ADMIN = 'root@contract.test';

describeWithMongo('the add-on every server has (real app, real MongoDB)', () => {
  let server; let base; const models = {};
  const savedAddress = process.env.SUPER_ADMIN_EMAIL;
  const setAddOns = (state) => featureFlags.set({ addOns: { state } });
  /** This server starts, at this address. */
  const startAt = (site) => { process.env.FRONTEND_URL = site; return ensureBuiltInAddOn(); };
  const storedRow = () => models.OAuthClient.collection.findOne({ clientId: DEJA_BU.clientId });

  let ip = 0;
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
    const text = await res.text();
    let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, location: res.headers.get('location'), body };
  };
  const answer = (res) => [res.status, res.body ?? res.location];

  const newMember = async (username, fields = {}) => {
    const [user] = await models.User.insertMany([{ username, email: `${username}@contract.test`, password: PASSWORD_HASH, ...fields }]);
    return { _id: user._id, session: jwt.sign({ id: String(user._id), roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' }) };
  };
  const build = (member, method, path, json) => call(method, `/api/add-ons${path}`, { key: member.session, json: { password: PASSWORD, ...json } });
  const FORM = {
    name: 'Cork Keeper', purpose: 'Counts the corks of the evening.', operator: 'Example AB', website: 'https://planner.example/', privacyUrl: 'https://planner.example/privacy',
    contactEmail: 'builder@planner.example', cost: 'Free', rights: [], redirectUris: ['https://planner.example/callback'], runsOn: 'device', acceptRules: true,
  };

  const authorize = ({ returnTo }, clientId = DEJA_BU.clientId) => call('GET', `/api/mcp/oauth/authorize?${new URLSearchParams({
    client_id: clientId, redirect_uri: returnTo, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: RIGHTS.join(' '), state: 's1',
  })}`);
  const consentPage = (member, { returnTo }, clientId = DEJA_BU.clientId) => call('GET', `/api/add-ons/consent?${new URLSearchParams({
    client_id: clientId, redirect_uri: returnTo, scope: RIGHTS.join(' '),
  })}`, { key: member.session });
  const approve = (member, { returnTo }, version, over = {}) => call('POST', '/api/mcp/oauth/approve', {
    key: member.session,
    json: {
      client_id: DEJA_BU.clientId, redirect_uri: returnTo, code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: RIGHTS.join(' '), scopes: RIGHTS, approved: true, version, ...over,
    },
  });
  const atToken = (form) => call('POST', '/api/mcp/oauth/token', { form: { client_id: DEJA_BU.clientId, ...form } });
  /** From the button in the app to its key. */
  const connect = async (member, server_) => {
    const page = await consentPage(member, server_);
    const allowed = await approve(member, server_, page.body.version);
    expect([page.status, allowed.status]).toEqual([200, 200]);
    const res = await atToken({ grant_type: 'authorization_code', code: new URL(allowed.body.redirect).searchParams.get('code'), code_verifier: VERIFIER });
    expect(res.status).toBe(200);
    return { key: res.body.access_token, refreshToken: res.body.refresh_token };
  };
  const connected = async (member) => (await call('GET', '/api/add-ons/connected', { key: member.session })).body.connected;

  beforeAll(async () => {
    process.env.SUPER_ADMIN_EMAIL = SUPER_ADMIN;
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    for (const name of ['User', 'AddOn', 'OAuthClient', 'OAuthAuthCode', 'ApiToken']) models[name] = require(`../models/${name}`);
    await Promise.all(Object.values(models).map((model) => model.syncIndexes()));
    server = http.createServer(require('../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  }, 180000);
  beforeEach(async () => {
    setAddOns('everyone');
    await startAt(HOSTED.site);
  });

  afterAll(async () => {
    featureFlags.set({});
    if (savedAddress === undefined) delete process.env.SUPER_ADMIN_EMAIL;
    else process.env.SUPER_ADMIN_EMAIL = savedAddress;
    if (server) await new Promise((r) => server.close(r));
    if (mongoose.connection.readyState === 1) {
      assertContractDb();
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  test('every start leaves one row: the salt of the first, the address and the rights of the last', async () => {
    await models.OAuthClient.collection.deleteOne({ clientId: DEJA_BU.clientId });
    // Two servers of one install that start at the same moment: one of them may be refused, and the row is there.
    await Promise.allSettled([startAt(HOSTED.site), startAt(HOSTED.site)]);
    const first = await storedRow();
    expect(first).toMatchObject({
      clientName: 'Déjà Bu', audience: 'api', redirectUris: [HOSTED.returnTo], scopes: DEJA_BU.rights, tokenEndpointAuthMethod: 'none', clientSecretHash: null, expiresAt: null,
    });
    expect(first.memberIdSalt).toMatch(/^[0-9a-f]{64}$/);

    // As an earlier version, or another address, left it.
    await models.OAuthClient.collection.updateOne({ _id: first._id }, { $set: { scopes: ['cellar_read'], clientName: 'Old name', redirectUris: ['https://old.example/cb'], lastUsedAt: new Date(0) } });
    await startAt(OWN.site);
    expect(await storedRow()).toEqual({ ...first, redirectUris: [OWN.returnTo], lastUsedAt: new Date(0) });
    expect(await models.OAuthClient.countDocuments({ clientId: DEJA_BU.clientId })).toBe(1);
    expect(await models.AddOn.countDocuments({})).toBe(0);
  });

  test.each([['cellarion.app', HOSTED, OWN], ["a member's own server", OWN, HOSTED]])('on %s the whole way works, and the address for the other kind of server is refused', async (_name, here, elsewhere) => {
    await startAt(here.site);
    const member = await newMember(`drinker-${ip}`);
    const sent = await authorize(here);
    expect([sent.status, sent.location.startsWith(`${here.site}/add-ons/connect?client_id=addon_deja_bu&`)]).toEqual([302, true]);

    const page = await consentPage(member, here);
    const { clientId, rights, needs, ...told } = DEJA_BU;
    expect(answer(page)).toEqual([200, {
      addOn: { ...told, texts: DEJA_BU_PAGE.texts.map(({ language, purpose }) => ({ language, purpose })), checked: true, checkedAt: DEJA_BU_PAGE.checkedAt, builtIn: true },
      version: expect.any(String), rights: RIGHTS, needs: ASKED, held: [], returnTo: { host: 'scan.cellarion.app', thisDevice: false }, blocked: null,
    }]);
    expect(answer(await approve(member, here, 'another version'))).toEqual([409, { error: expect.any(String), code: 'addon_changed' }]);
    // All of it or nothing: an answer that leaves one right out stores no code.
    for (const left of ASKED) {
      const fewer = await approve(member, here, page.body.version, { scopes: RIGHTS.filter((right) => right !== left) });
      expect([left, ...answer(fewer)]).toEqual([left, 400, { error: expect.any(String), code: 'addon_rights_required' }]);
    }
    expect(await models.OAuthAuthCode.countDocuments({ user: member._id })).toBe(0);

    const { key, refreshToken } = await connect(member, here);
    const me = await call('GET', '/api/add-ons/me', { key });
    expect([me.status, me.body.rights]).toEqual([200, RIGHTS]);
    // The same member is the same to the app after the next start.
    await startAt(here.site);
    expect((await call('GET', '/api/add-ons/me', { key })).body.id).toBe(me.body.id);
    expect((await atToken({ grant_type: 'refresh_token', refresh_token: refreshToken })).status).toBe(200);
    expect(await connected(member)).toEqual([expect.objectContaining({ clientId, name: 'Déjà Bu', operator: 'Cellarion', website: DEJA_BU.website, rights: RIGHTS, gone: false })]);
    const { consent } = await models.ApiToken.findOne({ user: member._id }).lean();
    expect(consent).toMatchObject({ name: 'Déjà Bu', operator: 'Cellarion', cost: 'Free', checked: true, rights: RIGHTS });

    expect(answer(await authorize(elsewhere))).toEqual([302, `${here.site}/add-ons/connect?error=redirect_uri`]);
    expect(answer(await consentPage(member, elsewhere))).toEqual([400, expect.objectContaining({ code: 'addon_link_invalid' })]);
    expect((await approve(member, elsewhere, page.body.version)).status).toBe(400);

    expect((await call('DELETE', `/api/add-ons/connected/${clientId}`, { key: member.session })).status).toBe(200);
    expect((await call('GET', '/api/add-ons/me', { key })).status).toBe(401);
  });

  test('it is behind the flag like any other: with add-ons off nobody connects it, and with "Only me" the super admin alone', async () => {
    const [member, superAdmin] = [await newMember('waiting'), await newMember('root', { email: SUPER_ADMIN })];
    const { version } = (await consentPage(member, HOSTED)).body;
    const { key, refreshToken } = await connect(member, HOSTED);
    const nobody = `addon_${'0'.repeat(48)}`;
    const asMember = async (clientId) => [
      answer(await authorize(HOSTED, clientId)).map((part) => (typeof part === 'string' ? part.replace(clientId, 'ID') : part)), answer(await consentPage(member, HOSTED, clientId)),
      answer(await approve(member, HOSTED, version, { client_id: clientId })), answer(await atToken({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId })),
    ];
    for (const state of ['off', 'superadmin']) {
      setAddOns(state);
      const told = await asMember(DEJA_BU.clientId);
      expect([state, told]).toEqual([state, await asMember(nobody)]);
      expect(told.map(([status]) => status)).toEqual([302, 404, 400, 401]);
      expect((await call('GET', '/api/add-ons/me', { key })).status).toBe(404);
      expect((await consentPage(superAdmin, HOSTED)).status).toBe(state === 'off' ? 404 : 200);
    }
    const his = await connect(superAdmin, HOSTED);
    expect((await call('GET', '/api/add-ons/me', { key: his.key })).body.username).toBe('root');
    // It is no add-on of his: there is nothing for him to change or remove.
    expect((await call('GET', '/api/add-ons', { key: superAdmin.session })).body.addOns).toEqual([]);
  });

  test('it takes more members than an add-on that nobody has checked; the 20 add-ons of one member still hold', async () => {
    const key = (user, clientId = DEJA_BU.clientId) => ({
      user, name: 'x', origin: 'oauth', audience: 'api', oauthClientId: clientId, scopes: ['identity'], tokenHash: crypto.randomUUID(), expiresAt: new Date(Date.now() + 3600000), revokedAt: null,
    });
    await models.ApiToken.collection.insertMany(Array.from({ length: 30 }, () => key(new mongoose.Types.ObjectId())));
    const [next, busy] = [await newMember('number-31'), await newMember('collector')];
    await connect(next, HOSTED);
    await models.ApiToken.collection.insertMany(Array.from({ length: 20 }, (_, i) => key(busy._id, `addon_other_${i}`)));
    expect((await consentPage(busy, HOSTED)).body.blocked).toMatchObject({ code: 'addon_connections_full', max: 20 });
  });

  test('nobody can take its name, or give out its pages and addresses as theirs; one who had registered the app by hand keeps theirs, can change it, and it stays theirs to answer for', async () => {
    const [builder, earlier] = [await newMember('namer'), await newMember('earlier')];
    const refused = (code) => [400, expect.objectContaining({ code })];
    const NAMES = [
      'Déjà Bu', 'deja bu', 'DEJA-BU', 'D\u00e9j\u00e0  B\u00fa', 'Déjà Bu\u2122', 'Dé\u0237à Bu', 'Déjà Bu App', 'Déjà Bu for Android', 'Déjà Bu (official)', 'My DejaBu',
    ];
    for (const site of [HOSTED.site, OWN.site]) {
      await startAt(site);
      for (const name of NAMES) {
        expect([name, ...answer(await build(builder, 'POST', '', { ...FORM, name }))]).toEqual([name, ...refused('addon_name_reserved')]);
        expect([name, ...answer(await build(builder, 'POST', '', { ...FORM, operator: name }))]).toEqual([name, ...refused('addon_name_reserved')]);
      }
      for (const field of ['website', 'privacyUrl']) {
        expect([field, ...answer(await build(builder, 'POST', '', { ...FORM, [field]: DEJA_BU[field] }))]).toEqual([field, ...refused('addon_https_required')]);
      }
      for (const { returnTo } of [HOSTED, OWN]) {
        expect([returnTo, ...answer(await build(builder, 'POST', '', { ...FORM, redirectUris: [...FORM.redirectUris, returnTo] }))]).toEqual([returnTo, ...refused('addon_return_addresses_invalid')]);
      }
    }
    const other = (await build(builder, 'POST', '', FORM)).body.addOn;
    expect(answer(await build(builder, 'PATCH', `/${other.id}`, { name: 'Deja Bu' }))).toEqual(refused('addon_name_reserved'));

    // On their own server, from before it knew the app.
    await startAt(OWN.site);
    const byHand = (await build(earlier, 'POST', '', { ...FORM, name: 'Placeholder' })).body.addOn;
    const first = { name: 'Déjà Bu', operator: 'Déjà Bu at home', website: 'https://scan.cellarion.app/' };
    await models.AddOn.collection.updateOne({ clientId: byHand.clientId }, { $set: { ...first, nameKey: nameKey('Déjà Bu') } });
    await models.OAuthClient.collection.updateOne({ clientId: byHand.clientId }, { $set: { clientName: 'Déjà Bu', redirectUris: [OWN.returnTo] } });
    await startAt(OWN.site);
    expect((await storedRow()).redirectUris).toEqual([OWN.returnTo]);

    // The form sends every field along. What they had they keep; it does not become something else that is ours.
    const form = { ...FORM, ...first, redirectUris: [OWN.returnTo] };
    const changed = await build(earlier, 'PATCH', `/${byHand.id}`, { ...form, cost: 'Still free' });
    expect(answer(changed)).toEqual([200, { addOn: expect.objectContaining({ ...first, redirectUris: [OWN.returnTo], cost: 'Still free' }) }]);
    expect(answer(await build(earlier, 'PATCH', `/${byHand.id}`, { ...form, redirectUris: [HOSTED.returnTo] }))).toEqual(refused('addon_return_addresses_invalid'));
    expect(answer(await build(earlier, 'PATCH', `/${byHand.id}`, { ...form, name: 'Déjà Bu App' }))).toEqual(refused('addon_name_reserved'));
    const [theirs, ours] = [await consentPage(earlier, OWN, byHand.clientId), await consentPage(earlier, OWN)];
    expect([theirs.status, theirs.body.addOn.operator, theirs.body.addOn.checked]).toEqual([200, 'Déjà Bu at home', false]);
    expect(theirs.body.addOn).not.toHaveProperty('builtIn');
    expect(ours.body.addOn).toMatchObject({ operator: 'Cellarion', checked: true, builtIn: true });
    expect((await build(earlier, 'DELETE', `/${byHand.id}`)).status).toBe(200);
    expect(await storedRow()).not.toBeNull();
  });

  test('an AI client that calls itself like it has no name on the approve page; one with the name of a server in its own keeps it', async () => {
    const member = await newMember('namereader');
    const pageFor = async (name) => {
      const client = (await call('POST', '/api/mcp/oauth/register', { json: { client_name: name, redirect_uris: ['https://scan-cellarion.example/connected'] } })).body;
      const page = new URL((await authorize({ returnTo: client.redirect_uris[0] }, client.client_id)).location);
      expect(page.searchParams.has('client_name')).toBe(false);
      return (await call('GET', `/api/mcp/oauth/consent?client_id=${client.client_id}`, { key: member.session })).body.name;
    };
    for (const name of ['Déjà Bu', 'DEJA BU', 'Déjà Bu App', 'The Déjà\u200b Bu']) expect([name, await pageFor(name)]).toEqual([name, null]);
    for (const name of ['Claude', 'Claude Code (cellarion)']) expect(await pageFor(name)).toBe(name);
  });

  test("a member's export holds what they allowed the app, and nobody's holds the app", async () => {
    const member = await newMember('exporter');
    await connect(member, HOSTED);
    const { body } = await call('GET', '/api/users/me/export', { key: member.session });
    expect(body.apiTokens.map((token) => [token.name, token.consent.operator, token.consent.checked])).toEqual([['Déjà Bu', 'Cellarion', true]]);
    expect(body.addOns ?? []).toEqual([]);
    expect(JSON.stringify(body)).not.toContain((await storedRow()).memberIdSalt);
  });
});
