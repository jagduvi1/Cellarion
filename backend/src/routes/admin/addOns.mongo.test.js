/**
 * An admin stops an add-on, starts it again and removes it, on the REAL app against a
 * REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * This is the one way to protect members from an add-on that turns bad, and the switch
 * is read in five places: every request of the add-on, the approve screen, the code and
 * the refresh token at /token, and what its builder can do. One that forgets it leaves
 * the add-on at work. And it has to be a switch: started again, everybody who had
 * connected the add-on is still connected.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_stop_add_on`, dropped before and after. Skipped without it,
 * except in CI, where a missing address is an error.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'stop-add-on-suite-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'stop-add-on-meili-key-0123456789abcd';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'http://127.0.0.1:9';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const http = require('http');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { DEJA_BU } = require('../../config/builtInAddOn');
const featureFlags = require('../../config/featureFlags');
const { assertContractDb, PASSWORD } = require('../../openapi/contract.fixtures');
const { utcDayKey } = require('../../utils/utcDay');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_stop_add_on'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the test of stopping an add-on needs a MongoDB');
  console.warn('routes/admin/addOns.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
}
jest.setTimeout(60000);

// At bcrypt's lowest cost: a password is checked for every registration here.
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);
// RFC 7636 Appendix B.
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const REDIRECT = 'https://planner.example/callback';
const RIGHTS = ['identity', 'wine_match'];
const REASON = 'It keeps what members remove, against rule 4.';

describeWithMongo('stopping an add-on (real MongoDB)', () => {
  let server; let base; let models; let admin;

  // ── Requests ──────────────────────────────────────────────────────────────

  let ip = 0;
  /** One request, from an address of its own so that no limiter counts them together. */
  const call = async (method, address, { key, json, form } = {}) => {
    ip += 1;
    const res = await fetch(base + address, {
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
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const refusal = (res) => [res.status, res.body.code];
  const asAdmin = (method, address, json) => call(method, `/api/admin/add-ons${address}`, { key: admin.session, json });
  const stop = (addOn, reason = REASON) => asAdmin('POST', `/${addOn.clientId}/stop`, { reason });
  const start = (addOn) => asAdmin('POST', `/${addOn.clientId}/start`, {});
  const listed = async (addOn, days = 30) => (await asAdmin('GET', `?days=${days}`)).body.addOns.find((a) => a.clientId === addOn.clientId);

  // ── People and add-ons ────────────────────────────────────────────────────

  const newMember = async (username, roles = ['user']) => {
    // insertMany leaves the hash alone; a save would hash it once more.
    const [user] = await models.User.insertMany([{ username, email: `${username}@contract.test`, password: PASSWORD_HASH, roles }]);
    return { _id: user._id, session: jwt.sign({ id: String(user._id), roles }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' }) };
  };
  const register = (builder, name) => call('POST', '/api/add-ons', {
    key: builder.session,
    json: {
      name, purpose: 'Plans where new bottles go before you buy them.', operator: 'Example AB', website: 'https://planner.example/',
      privacyUrl: 'https://planner.example/privacy', contactEmail: 'builder@planner.example', cost: 'Free', rights: RIGHTS,
      redirectUris: [REDIRECT], runsOn: 'device', acceptRules: true, password: PASSWORD,
    },
  });
  const consentPage = (member, addOn) => call('GET', `/api/add-ons/consent?${new URLSearchParams({ client_id: addOn.clientId, redirect_uri: REDIRECT, scope: RIGHTS.join(' ') })}`, { key: member.session });
  const approve = async (member, addOn, version) => call('POST', '/api/mcp/oauth/approve', {
    key: member.session,
    json: { client_id: addOn.clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE, code_challenge_method: 'S256', scope: RIGHTS.join(' '), scopes: RIGHTS, version, approved: true },
  });
  const token = (addOn, form) => call('POST', '/api/mcp/oauth/token', { form: { client_id: addOn.clientId, ...form } });
  const trade = (addOn, code) => token(addOn, { grant_type: 'authorization_code', code, code_verifier: VERIFIER, redirect_uri: REDIRECT });
  const refresh = (addOn, keys) => token(addOn, { grant_type: 'refresh_token', refresh_token: keys.refresh_token });
  const codeFor = async (member, addOn) => {
    const { body } = await approve(member, addOn, (await consentPage(member, addOn)).body.version);
    return new URL(body.redirect).searchParams.get('code');
  };
  const connect = async (member, addOn) => (await trade(addOn, await codeFor(member, addOn))).body;
  const me = (keys) => call('GET', '/api/add-ons/me', { key: keys.access_token });
  const connected = async (member) => (await call('GET', '/api/add-ons/connected', { key: member.session })).body.connected;

  /** What is told in the background: ask until as many have been told. */
  const news = async (type, count) => {
    for (let tries = 0; tries < 100; tries += 1) {
      const rows = await models.Notification.find({ type }).lean();
      if (rows.length >= count) return rows;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`nobody was told: ${type}`);
  };
  const toldTo = (rows, member) => rows.filter((row) => String(row.user) === String(member._id)).map(({ title, message, link }) => [title, message, link]);

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    models = Object.fromEntries(['User', 'AddOn', 'AddOnUsageDay', 'ApiToken', 'AuditLog', 'Notification', 'OAuthAuthCode', 'OAuthClient', 'RegistryReadDay']
      .map((name) => [name, require(`../../models/${name}`)]));
    await Promise.all(Object.values(models).map((model) => model.syncIndexes()));
    featureFlags.set({ addOns: { state: 'everyone' } });
    admin = await newMember('admin', ['user', 'admin']);
    server = http.createServer(require('../../app')).listen(0);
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

  let people = 0;
  /** An add-on with a builder and a member who has connected it. */
  const scene = async (name) => {
    people += 1;
    const [builder, member] = await Promise.all([newMember(`builder-${people}`), newMember(`member-${people}`)]);
    const { status, body } = await register(builder, name);
    expect([name, status]).toEqual([name, 201]);
    return { builder, member, addOn: body.addOn, keys: await connect(member, body.addOn) };
  };

  test('stopped, it reaches nobody\'s account and nobody can connect it; started, everybody who had it still has', async () => {
    const { member, addOn, keys } = await scene('Shelf Planner');
    const newcomer = await newMember('newcomer');
    const waiting = await codeFor(newcomer, addOn);
    expect((await me(keys)).status).toBe(200);

    const { status, body } = await stop(addOn);
    expect([status, body]).toEqual([200, { stopped: { at: expect.any(String), reason: REASON } }]);

    // Its calls, whatever they ask for: refused with the reason an app can act on.
    expect(refusal(await me(keys))).toEqual([403, 'addon_stopped']);
    expect(refusal(await call('POST', '/api/wines/check', { key: keys.access_token, json: {} }))).toEqual([403, 'addon_stopped']);
    // Its sign-in: the answer on which an app keeps its keys, never the one on which it forgets them.
    for (const res of [await refresh(addOn, keys), await trade(addOn, waiting)]) expect([res.status, res.body.error]).toEqual([401, 'invalid_client']);
    // A member who comes to connect it is told, and so is one who had the page open.
    const page = await consentPage(newcomer, addOn);
    expect([page.status, page.body.blocked.code]).toEqual([200, 'addon_stopped']);
    expect(refusal(await approve(newcomer, addOn, page.body.version))).toEqual([409, 'addon_stopped']);
    // Whoever has it connected reads why, and can still remove it.
    expect(await connected(member)).toEqual([expect.objectContaining({ clientId: addOn.clientId, stopped: REASON })]);

    expect((await start(addOn)).body).toEqual({ stopped: null });
    expect((await me(keys)).status).toBe(200);
    const renewed = await refresh(addOn, keys);
    expect([renewed.status, (await me(renewed.body)).status]).toEqual([200, 200]);
    expect(await connected(member)).toEqual([expect.objectContaining({ stopped: null })]);
    expect((await connect(newcomer, addOn)).access_token).toBeTruthy();
  });

  test('its builder and the members who have it are told, with the reason, and so when it works again', async () => {
    await models.Notification.deleteMany({});
    const { builder, member, addOn } = await scene('Cork Counter');
    await newMember('bystander');
    await stop(addOn);
    const stopped = await news('addon_stopped', 2);
    expect(stopped).toHaveLength(2);
    expect(toldTo(stopped, builder)).toEqual([['Cellarion has stopped an add-on', `Your add-on "Cork Counter" does not work now. The reason: ${REASON}`, '/add-ons/build']]);
    expect(toldTo(stopped, member)).toEqual([['Cellarion has stopped an add-on', `"Cork Counter" cannot reach your account now. The reason: ${REASON}`, '/settings#add-ons']]);
    await start(addOn);
    expect((await news('addon_started', 2)).map((row) => row.title)).toEqual(['An add-on works again', 'An add-on works again']);
  });

  test('its builder sees why and can change it, but neither remove it nor register another', async () => {
    const { builder, addOn } = await scene('Glass Finder');
    await stop(addOn);
    const mine = async () => (await call('GET', '/api/add-ons', { key: builder.session })).body.addOns;
    expect(await mine()).toEqual([expect.objectContaining({ name: 'Glass Finder', stopped: { at: expect.any(String), reason: REASON } })]);

    const change = await call('PATCH', `/api/add-ons/${addOn.id}`, { key: builder.session, json: { cost: '1 EUR', password: PASSWORD } });
    expect([change.status, change.body.addOn.cost, change.body.addOn.stopped.reason]).toEqual([200, '1 EUR', REASON]);
    expect(refusal(await register(builder, 'Glass Finder Two'))).toEqual([409, 'addon_owner_stopped']);
    expect(refusal(await call('DELETE', `/api/add-ons/${addOn.id}`, { key: builder.session, json: { password: PASSWORD } }))).toEqual([409, 'addon_owner_stopped']);

    await start(addOn);
    expect((await mine())[0].stopped).toBeNull();
    const second = (await register(builder, 'Glass Finder Two')).body.addOn;
    expect(second.name).toBe('Glass Finder Two');

    // Nor can its name come back on another one, or the stopped one take a new name.
    await stop(addOn);
    const rename = (id, name) => call('PATCH', `/api/add-ons/${id}`, { key: builder.session, json: { name, password: PASSWORD } });
    for (const id of [addOn.id, second.id]) expect(refusal(await rename(id, 'Glass Finder Three'))).toEqual([409, 'addon_name_while_stopped']);
    await start(addOn);
    expect((await rename(second.id, 'Glass Finder Three')).status).toBe(200);
  });

  test('an admin removes one for good only when it is stopped, and its name is free again', async () => {
    const { member, addOn, keys } = await scene('Label Cat');
    expect(refusal(await asAdmin('DELETE', `/${addOn.clientId}`))).toEqual([409, 'addon_not_stopped']);
    await stop(addOn);
    expect((await asAdmin('DELETE', `/${addOn.clientId}`)).status).toBe(200);
    expect((await me(keys)).status).toBe(401);
    expect(await connected(member)).toEqual([]);
    expect(await listed(addOn)).toBeUndefined();
    // The member's record of what they allowed stays, without who ran it.
    const [{ consent }] = await models.ApiToken.find({ oauthClientId: addOn.clientId }).lean();
    expect(consent).toMatchObject({ name: 'Label Cat', rights: RIGHTS });
    expect(Object.keys(consent)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^(operator|website|privacyUrl)$/)]));
    expect((await register(await newMember('second-builder'), 'Label Cat')).status).toBe(201);
  });

  test('our own app can be stopped and started too, never removed; a new start of the server leaves it stopped', async () => {
    const { ensureBuiltInAddOn } = require('../../services/builtInAddOn');
    await ensureBuiltInAddOn();
    expect(await listed(DEJA_BU)).toMatchObject({ name: DEJA_BU.name, builtIn: true, owner: null, stopped: null });
    expect((await stop(DEJA_BU)).status).toBe(200);
    await ensureBuiltInAddOn();
    expect((await listed(DEJA_BU)).stopped.reason).toBe(REASON);
    expect(refusal(await asAdmin('DELETE', `/${DEJA_BU.clientId}`))).toEqual([404, 'addon_not_found']);
    expect((await start(DEJA_BU)).status).toBe(200);
  });

  test('the list says whose each one is and how much it is used', async () => {
    const { builder, member, addOn } = await scene('Pairing Pal');
    await connect(builder, addOn);
    await connect(member, addOn); // a second phone is no second member
    const today = utcDayKey();
    const longAgo = utcDayKey(new Date(Date.now() - 40 * 86400000));
    const used = (day, checks) => ({ user: member._id, clientId: addOn.clientId, day, checks, adds: 2, newWines: 1, drinks: 1, expiresAt: new Date(Date.now() + 86400000) });
    await models.AddOnUsageDay.insertMany([used(today, 5), used(longAgo, 100)]);
    const shown = (day, count) => ({ readerKey: `addon:${addOn.clientId}`, day, kind: 'addon', wines: Array.from({ length: count }, () => new mongoose.Types.ObjectId()), expiresAt: new Date(Date.now() + 86400000) });
    await models.RegistryReadDay.insertMany([shown(today, 3), shown(utcDayKey(new Date(Date.now() - 86400000)), 7)]);

    const { username, email } = await models.User.findById(builder._id).lean();
    expect(await listed(addOn)).toMatchObject({
      name: 'Pairing Pal', owner: { username, email }, contactEmail: 'builder@planner.example', rights: RIGHTS, members: 2,
      usage: { checks: 5, adds: 2, newWines: 1, drinks: 1, changes: 0 }, mostWinesInADay: 7, builtIn: false, incomplete: false,
    });
    expect((await listed(addOn, 90)).usage.checks).toBe(105);
  });

  test('what cannot be done: without a reason, twice, to one that is not there, or by anybody but an admin', async () => {
    const { builder, addOn } = await scene('Bottle Bell');
    for (const reason of [undefined, 'too short', 'x'.repeat(301), { $ne: null }]) {
      expect([reason, refusal(await asAdmin('POST', `/${addOn.clientId}/stop`, { reason }))]).toEqual([reason, [400, 'addon_stop_reason']]);
    }
    expect(refusal(await start(addOn))).toEqual([409, 'addon_not_stopped']);
    await stop(addOn);
    expect(refusal(await stop(addOn))).toEqual([409, 'addon_stopped']);
    expect(refusal(await stop({ clientId: 'addon_nobody' }))).toEqual([404, 'addon_not_found']);
    for (const [method, address] of [['GET', ''], ['POST', `/${addOn.clientId}/stop`], ['POST', `/${addOn.clientId}/start`], ['DELETE', `/${addOn.clientId}`]]) {
      expect((await call(method, `/api/admin/add-ons${address}`, { key: builder.session, json: method === 'GET' ? undefined : {} })).status).toBe(403);
    }
    const trail = await models.AuditLog.find({ action: { $in: ['addon.stopped', 'addon.started'] }, 'detail.clientId': addOn.clientId }).lean();
    expect(trail.map((row) => [row.action, row.detail.reason])).toEqual([['addon.stopped', REASON]]);
  });
});
