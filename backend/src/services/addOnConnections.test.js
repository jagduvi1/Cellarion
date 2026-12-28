/**
 * services/addOnConnections — the add-ons a member connects to their account.
 *
 * WHY THIS TEST EXISTS:
 * On the approve screen a member decides whom to give what, and in Settings
 * they take it back. Both only hold when
 *  - the screen shows the add-on's own facts, the rights its row still allows
 *    and nothing that is for Cellarion only;
 *  - what is kept of the consent is what the member read, or nothing;
 *  - a right the member unticks leaves everything the add-on already has: each
 *    key, and a code it kept back;
 *  - removing ends the codes before the keys, or a code kept back would bring
 *    the add-on in again;
 *  - the limits count the right thing: members and add-ons, never keys, and
 *    nobody who has an add-on and uses it is shut out by one.
 *
 * The real models with their reads and writes replaced by small in-memory
 * collections that apply the filters and updates the service sends.
 * addOnConnections.mongo.test.js runs the same service on a database.
 */

jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('./eventBus', () => ({ dropToken: jest.fn() }));

const mongoose = require('mongoose');
const AddOn = require('../models/AddOn');
const ApiToken = require('../models/ApiToken');
const OAuthAuthCode = require('../models/OAuthAuthCode');
const OAuthClient = require('../models/OAuthClient');
const { ADDON_LIMITS } = require('../config/addOnRights');
const featureFlags = require('../config/featureFlags');
const { logAudit } = require('./audit');
const eventBus = require('./eventBus');
const {
  consentView, whyBlocked, consentRecord, takeBack, makeRoom, listConnected, disconnect,
} = require('./addOnConnections');

const REQ = { ip: '203.0.113.7' };
const ME = String(new mongoose.Types.ObjectId());
const OTHER = String(new mongoose.Types.ObjectId());
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(Date.now() - n * DAY);

// ── The in-memory collections ───────────────────────────────────────────────

let db; // { AddOn: [], OAuthClient: [], ApiToken: [], OAuthAuthCode: [] }
let writes; // in order: 'ApiToken.updateMany'

const same = (a, b) => String(a ?? null) === String(b ?? null);
const matches = (row, filter) => Object.entries(filter).every(([key, wanted]) => {
  if (wanted?.$in) return wanted.$in.some((v) => same(v, row[key]));
  if (wanted?.$gt) return row[key] > wanted.$gt;
  if (wanted?.$lt) return row[key] < wanted.$lt;
  if (wanted?.$ne !== undefined) return !same(wanted.$ne, row[key]);
  return same(wanted, row[key]);
});

function replaceModel(Model, name) {
  const found = (filter) => db[name].filter((row) => matches(row, filter));
  const write = (op) => writes.push(`${name}.${op}`);
  // A read answers copies, and only the fields that were asked for.
  const query = (run) => {
    let picked = null; let order = null; let skipped = 0;
    const copy = (row) => (row && picked ? Object.fromEntries(Object.entries(row).filter(([k]) => picked.includes(k))) : row && { ...row });
    const q = {
      select: (fields) => { picked = ['_id', ...fields.split(' ')]; return q; },
      sort: (by) => { [order] = Object.entries(by); return q; },
      skip: (n) => { skipped = n; return q; },
      lean: async () => {
        const rows = run();
        if (!Array.isArray(rows)) return copy(rows);
        if (order) rows.sort((a, b) => order[1] * (a[order[0]] - b[order[0]]));
        return rows.slice(skipped).map(copy);
      },
    };
    return q;
  };
  const on = (method, fn) => jest.spyOn(Model, method).mockImplementation(fn);
  on('find', (filter) => query(() => found(filter)));
  on('findOne', (filter) => query(() => found(filter)[0] || null));
  on('exists', async (filter) => (found(filter).length ? { _id: found(filter)[0]._id } : null));
  on('distinct', async (field, filter) => [...new Map(found(filter).map((row) => [String(row[field]), row[field]])).values()]);
  on('updateMany', async (filter, { $set = {}, $pull = {} }) => {
    write('updateMany');
    const rows = found(filter);
    for (const row of rows) {
      Object.assign(row, $set);
      for (const [key, { $in }] of Object.entries($pull)) row[key] = row[key].filter((v) => !$in.includes(v));
    }
    return { modifiedCount: rows.length };
  });
  on('deleteMany', async (filter) => {
    write('deleteMany');
    const rows = found(filter);
    db[name] = db[name].filter((row) => !rows.includes(row));
    return { deletedCount: rows.length };
  });
}

// Which add-ons are open to whom in the other states: services/featureAccess.test.js and routes/featureWall.mongo.test.js.
beforeAll(() => featureFlags.set({ addOns: { state: 'beta' } }));
afterAll(() => featureFlags.set({}));

beforeEach(() => {
  jest.clearAllMocks();
  db = { AddOn: [], OAuthClient: [], ApiToken: [], OAuthAuthCode: [] };
  writes = [];
  replaceModel(AddOn, 'AddOn');
  replaceModel(OAuthClient, 'OAuthClient');
  replaceModel(ApiToken, 'ApiToken');
  replaceModel(OAuthAuthCode, 'OAuthAuthCode');
});
afterEach(() => jest.restoreAllMocks());

// ── The world of a test ─────────────────────────────────────────────────────

const REDIRECT = 'https://planner.example/callback';
const VERSION = '2026-12-01T10:00:00.000Z';
const TOLD = {
  name: 'Cellar Planner', operator: 'Example AB', website: 'https://planner.example/', privacyUrl: 'https://planner.example/privacy', cost: 'Free',
};
const { cost: _cost, ...WHO } = TOLD;
const PURPOSE = 'Plans where new bottles go before you buy them.';

/** An add-on as its builder registered it, both rows. Returns the client row. */
function anAddOn(clientId = 'addon_planner', { scopes = ['wishlist_add', 'wine_match'], redirectUris = [REDIRECT], ...own } = {}) {
  const row = { ...TOLD, purpose: PURPOSE, contactEmail: 'hello@planner.example', owner: OTHER, updatedAt: new Date(VERSION), ...own };
  db.AddOn.push({ _id: new mongoose.Types.ObjectId(), clientId, ...row });
  const client = { _id: new mongoose.Types.ObjectId(), clientId, audience: 'api', clientName: row.name, scopes, redirectUris };
  db.OAuthClient.push(client);
  return client;
}

/** A key as a member holds it for an add-on; `over` makes it another member's, an ended one, an assistant's. */
function aKey(clientId, over = {}) {
  const key = {
    _id: new mongoose.Types.ObjectId(), user: ME, name: 'Cellar Planner', origin: 'oauth', audience: 'api', oauthClientId: clientId,
    scopes: ['identity', 'wishlist_add', 'wine_match'], createdAt: new Date(Date.now() - 60e3), expiresAt: new Date(Date.now() + 3600e3), lastUsedAt: null, revokedAt: null, ...over,
  };
  db.ApiToken.push(key);
  return key;
}
const assistantsKey = (clientId, over) => aKey(clientId, { audience: undefined, scopes: ['read', 'write'], ...over });

function aCode(clientId, over = {}) {
  const code = { _id: new mongoose.Types.ObjectId(), user: ME, clientId, scopes: ['identity', 'wishlist_add', 'wine_match'], consumedAt: null, ...over };
  db.OAuthAuthCode.push(code);
  return code;
}

const refusal = (status, code) => ({ error: { status, message: expect.any(String), code } });
const memberNumber = (n) => String(n).padStart(24, '0');

// ── The approve screen ──────────────────────────────────────────────────────

describe('what the approve screen shows', () => {
  const ask = (over) => consentView(ME, { clientId: 'addon_planner', redirectUri: REDIRECT, scope: 'wine_match identity wishlist_add', ...over });

  test('the add-on in its builder\'s words, the version of them, and nothing that is for Cellarion only', async () => {
    anAddOn('addon_planner', { redirectUris: [REDIRECT, 'https://other.example/cb'] });
    aKey('addon_planner', { user: OTHER });
    // Exactly these fields: no contact address, owner, other address or number of members.
    expect(await ask()).toEqual({
      addOn: { ...TOLD, purpose: PURPOSE, texts: [], checked: false, checkedAt: null },
      version: VERSION,
      rights: ['identity', 'wishlist_add', 'wine_match'],
      needs: [],
      held: [],
      returnTo: { host: 'planner.example', thisDevice: false },
      blocked: null,
    });
  });

  test('the rights it asked for that its row allows, identity always', async () => {
    anAddOn('addon_planner', { scopes: ['wine_match'] });
    expect((await ask({ scope: 'wishlist_add wine_match cellar_read read' })).rights).toEqual(['identity', 'wine_match']);
    expect((await ask({ scope: '' })).rights).toEqual(['identity']);
  });

  test('what it does not work without: only what it asks for now and its row allows', async () => {
    anAddOn('addon_planner', { scopes: ['wishlist_add', 'wine_match'], needs: ['bottles_add', 'wine_match'] });
    expect((await ask({ scope: 'wishlist_add wine_match bottles_add' })).needs).toEqual(['wine_match']);
    expect((await ask({ scope: 'wishlist_add' })).needs).toEqual([]);
  });

  test('what it holds already: on any live key of this member, and still on its row', async () => {
    anAddOn('addon_planner', { scopes: ['wishlist_add', 'bottles_add'] });
    aKey('addon_planner', { scopes: ['identity', 'wishlist_add'] });
    aKey('addon_planner', { scopes: ['identity', 'wine_match'] });
    aKey('addon_planner', { scopes: ['identity', 'bottles_add'], revokedAt: new Date() });
    aKey('addon_planner', { scopes: ['identity', 'bottles_add'], user: OTHER });
    aKey('addon_other', { scopes: ['identity', 'bottles_add'] });
    expect((await ask()).held).toEqual(['identity', 'wishlist_add']);
  });

  test.each([
    ['https://planner.example:8443/cb', 'planner.example:8443', false],
    ['http://localhost:4321/cb', 'localhost:4321', true],
    ['http://127.0.0.1/cb', '127.0.0.1', true],
    ['http://[::1]:4321/cb', '[::1]:4321', true],
    ['https://127.0.0.9/cb', '127.0.0.9', true],
    // A website that only begins like the member's own device.
    ['https://localhost.example/cb', 'localhost.example', false],
    ['https://127.0.0.1.example/cb', '127.0.0.1.example', false],
  ])('where the member is sent back to: %s', async (redirectUri, host, thisDevice) => {
    anAddOn('addon_planner', { redirectUris: [redirectUri] });
    expect((await ask({ redirectUri })).returnTo).toEqual({ host, thisDevice });
  });

  test('why it cannot be connected, before the member has ticked anything', async () => {
    anAddOn();
    for (let n = 0; n < 25; n += 1) aKey('addon_planner', { user: memberNumber(n) });
    expect((await ask()).blocked).toEqual({ error: expect.stringContaining('25'), code: 'addon_full', max: 25 });
  });

  test.each([
    ['no client', { clientId: '' }, 400, 'addon_link_invalid'],
    ['no return address', { redirectUri: '' }, 400, 'addon_link_invalid'],
    ['a return address that is not registered', { redirectUri: `${REDIRECT}/` }, 400, 'addon_link_invalid'],
    ['a client nobody knows', { clientId: 'addon_nobody' }, 404, 'addon_not_found'],
    ['an assistant, which has a page of its own', { clientId: 'mcpc_1' }, 404, 'addon_not_found'],
  ])('is refused: %s', async (_label, over, status, code) => {
    anAddOn();
    db.OAuthClient.push({ clientId: 'mcpc_1', redirectUris: [REDIRECT] });
    expect(await ask(over)).toEqual(refusal(status, code));
  });

  test('an add-on that is only half there does not exist', async () => {
    anAddOn();
    db.AddOn = [];
    expect(await ask()).toEqual(refusal(404, 'addon_not_found'));
    anAddOn('addon_two');
    db.OAuthClient = [];
    expect(await ask({ clientId: 'addon_two' })).toEqual(refusal(404, 'addon_not_found'));
  });
});

// ── The limits ──────────────────────────────────────────────────────────────

describe('an add-on that is not checked has places for 25 members', () => {
  const FULL = { error: expect.any(String), code: 'addon_full', max: 25 };
  let client;
  beforeEach(() => {
    client = anAddOn();
    for (let n = 0; n < 24; n += 1) aKey(client.clientId, { user: memberNumber(n) });
  });

  test('the 25th member gets in and the 26th does not', async () => {
    expect(await whyBlocked(ME, client)).toBeNull();
    aKey(client.clientId, { user: OTHER });
    expect(await whyBlocked(ME, client)).toEqual(FULL);
  });

  test('a member takes one place, whatever the number of their keys', async () => {
    for (let n = 0; n < 4; n += 1) aKey(client.clientId, { user: memberNumber(0) });
    expect(await whyBlocked(ME, client)).toBeNull();
  });

  test('a place is taken while a key was issued or refreshed in the last 30 days', async () => {
    const key = aKey(client.clientId, { user: OTHER, expiresAt: daysAgo(29) });
    expect(await whyBlocked(ME, client)).toEqual(FULL);
    key.expiresAt = daysAgo(31);
    expect(await whyBlocked(ME, client)).toBeNull();
  });

  // An add-on that ended its keys after each use would otherwise never be full.
  test('an ended key takes one for the same 30 days, and the member it was can come back to it', async () => {
    const key = aKey(client.clientId, { user: OTHER, revokedAt: new Date() });
    expect(await whyBlocked(ME, client)).toEqual(FULL);
    expect(await whyBlocked(OTHER, client)).toBeNull();
    key.expiresAt = daysAgo(31);
    expect(await whyBlocked(ME, client)).toBeNull();
    aKey(client.clientId);
    expect(await whyBlocked(OTHER, client)).toEqual(FULL);
  });

  test('another add-on\'s key and an assistant\'s take none', async () => {
    aKey('addon_other', { user: OTHER });
    assistantsKey(client.clientId, { user: OTHER });
    expect(await whyBlocked(ME, client)).toBeNull();
  });

  test('whoever uses it is never shut out, also when more members have it than fit; whoever came back after a year is, while it is full', async () => {
    for (let n = 24; n < 40; n += 1) aKey(client.clientId, { user: memberNumber(n) });
    const key = aKey(client.clientId);
    expect(await whyBlocked(ME, client)).toBeNull();
    key.expiresAt = daysAgo(365);
    expect(await whyBlocked(ME, client)).toEqual(FULL);
    db.ApiToken = db.ApiToken.filter((row) => row === key || String(row.user) === String(memberNumber(0)));
    expect(await whyBlocked(ME, client)).toBeNull();
  });
});

describe('a member can have 20 add-ons connected', () => {
  const NO_ROOM = { error: expect.any(String), code: 'addon_connections_full', max: 20 };
  let client;
  beforeEach(() => { client = anAddOn(); });
  const connectOthers = (count, over) => { for (let n = 0; n < count; n += 1) aKey(`addon_${n}`, over); };

  test('the 21st is refused', async () => {
    connectOthers(19);
    expect(await whyBlocked(ME, client)).toBeNull();
    aKey('addon_19');
    expect(await whyBlocked(ME, client)).toEqual(NO_ROOM);
  });

  test('add-ons are counted, not keys: one that connects again and again takes one place', async () => {
    connectOthers(19);
    for (let n = 0; n < 30; n += 1) aKey('addon_0');
    expect(await whyBlocked(ME, client)).toBeNull();
  });

  test('ended ones, assistants, and what another member connected do not count', async () => {
    connectOthers(20, { revokedAt: new Date() });
    connectOthers(20, { audience: undefined });
    connectOthers(20, { user: OTHER });
    expect(await whyBlocked(ME, client)).toBeNull();
  });

  test('one of the 20 can always be connected once more', async () => {
    connectOthers(20);
    expect(await whyBlocked(ME, { clientId: 'addon_7' })).toBeNull();
  });

  // Removing another add-on would not help the member then.
  test('an add-on that is full says so first', async () => {
    connectOthers(20);
    for (let n = 0; n < 25; n += 1) aKey(client.clientId, { user: memberNumber(n) });
    expect(await whyBlocked(ME, client)).toMatchObject({ code: 'addon_full' });
  });
});

// ── What is kept of a consent ───────────────────────────────────────────────

describe('the record of a consent', () => {
  test('says when, which rights, and what the member read about the add-on', async () => {
    const { consent } = await consentRecord(anAddOn(), ['identity', 'wine_match'], VERSION);
    expect(consent).toEqual({ at: expect.any(Date), rights: ['identity', 'wine_match'], ...TOLD, checked: false });
    expect(Date.now() - consent.at.getTime()).toBeLessThan(5000);
  });

  test.each([['an older version', '2026-11-30T10:00:00.000Z'], ['none', undefined], ['no text', { $ne: null }]])('is not made for %s', async (_label, version) => {
    expect(await consentRecord(anAddOn(), ['identity'], version)).toEqual({ error: 'changed' });
  });

  test('an add-on whose row is gone is not known', async () => {
    const client = anAddOn();
    db.AddOn = [];
    expect(await consentRecord(client, ['identity'], VERSION)).toEqual({ error: 'unknown' });
  });
});

// ── Taking a right back ─────────────────────────────────────────────────────

describe('a right the member unticks', () => {
  test('leaves every live key, and a code the add-on has not used yet', async () => {
    const client = anAddOn();
    const consent = { rights: ['identity', 'wishlist_add', 'wine_match'] };
    const [phone, tablet, code] = [aKey(client.clientId, { consent }), aKey(client.clientId), aCode(client.clientId)];
    await takeBack(ME, client, ['wine_match', 'bottles_add']);
    for (const row of [phone, tablet, code]) expect(row.scopes).toEqual(['identity', 'wishlist_add']);
    // The receipt says what was allowed at the time.
    expect(phone.consent.rights).toEqual(['identity', 'wishlist_add', 'wine_match']);
  });

  test('stays with every other member and add-on, and on what has ended', async () => {
    const client = anAddOn();
    const untouched = [
      aKey(client.clientId, { user: OTHER }), aKey('addon_other'), aKey(client.clientId, { revokedAt: new Date() }),
      aCode(client.clientId, { user: OTHER }), aCode('addon_other'),
    ];
    await takeBack(ME, client, ['wine_match']);
    for (const row of untouched) expect(row.scopes).toContain('wine_match');
  });

  // Its key may not be stored yet: /token ends a key whose code has fewer rights by then.
  test('leaves a code that was used a moment ago as well', async () => {
    const client = anAddOn();
    const code = aCode(client.clientId, { consumedAt: new Date() });
    await takeBack(ME, client, ['wine_match']);
    expect(code.scopes).toEqual(['identity', 'wishlist_add']);
  });

  test('identity cannot be taken back, and nothing to take back writes nothing', async () => {
    const client = anAddOn();
    const key = aKey(client.clientId);
    await takeBack(ME, client, ['identity', 'wine_match', 'wishlist_add']);
    expect(key.scopes).toEqual(['identity']);
    writes = [];
    await takeBack(ME, client, []);
    await takeBack(ME, client, ['identity']);
    expect(writes).toEqual([]);
  });
});

// ── Room for one more key ───────────────────────────────────────────────────

describe('making room for a key', () => {
  /** Keys of this member for one add-on, the first the oldest, stored in another order. */
  const keysByAge = (clientId, count) => {
    const keys = Array.from({ length: count }, (_, i) => aKey(clientId, { createdAt: daysAgo(count - i) }));
    db.ApiToken.reverse();
    return keys;
  };
  const endedOf = (keys) => keys.map((key) => !!key.revokedAt);

  test('ends the oldest, so that with the new one there are five', async () => {
    const client = anAddOn();
    const keys = keysByAge(client.clientId, 7);
    await makeRoom(ME, client);
    expect(endedOf(keys)).toEqual([true, true, true, false, false, false, false]);
    expect(eventBus.dropToken.mock.calls.map(([id]) => String(id)).sort()).toEqual(keys.slice(0, 3).map((key) => String(key._id)).sort());
    expect(ADDON_LIMITS.keysPerConnection).toBe(5);
  });

  test('ends nothing while there is room', async () => {
    const client = anAddOn();
    keysByAge(client.clientId, 4);
    aKey(client.clientId, { user: OTHER });
    aKey('addon_other');
    await makeRoom(ME, client);
    expect(writes).toEqual([]);
  });

  test('two calls at the same time end what one would', async () => {
    const client = anAddOn();
    const keys = keysByAge(client.clientId, 6);
    await Promise.all([makeRoom(ME, client), makeRoom(ME, client)]);
    expect(endedOf(keys)).toEqual([true, true, false, false, false, false]);
  });
});

// ── The list in Settings ────────────────────────────────────────────────────

describe('the connected add-ons', () => {
  test('one entry for an add-on, whatever the number of keys: the rights together, the first day, the last use', async () => {
    anAddOn('addon_planner', { scopes: ['wishlist_add', 'bottles_add'], name: 'Cellar Radio' });
    aKey('addon_planner', { createdAt: daysAgo(3), scopes: ['identity', 'bottles_add'], lastUsedAt: daysAgo(1) });
    aKey('addon_planner', { createdAt: daysAgo(9), scopes: ['identity', 'wishlist_add', 'wine_match'], lastUsedAt: daysAgo(2) });
    aKey('addon_planner', { createdAt: daysAgo(1) });
    const [entry, ...rest] = (await listConnected(ME)).connected;
    expect(rest).toEqual([]);
    expect(entry).toEqual({
      ...WHO, clientId: 'addon_planner', name: 'Cellar Radio', stopped: null,
      // wine_match is on the keys and not on the row any more.
      rights: ['identity', 'wishlist_add', 'bottles_add'],
      connectedAt: expect.any(Date), lastUsedAt: expect.any(Date), gone: false,
    });
    expect(Math.round((Date.now() - entry.connectedAt) / DAY)).toBe(9);
    expect(Math.round((Date.now() - entry.lastUsedAt) / DAY)).toBe(1);
  });

  test('the latest connected first, by the day it was connected first', async () => {
    for (const id of ['addon_a', 'addon_b', 'addon_c']) anAddOn(id);
    aKey('addon_a', { createdAt: daysAgo(30) });
    aKey('addon_c', { createdAt: daysAgo(5) });
    aKey('addon_b', { createdAt: daysAgo(10) });
    aKey('addon_a', { createdAt: daysAgo(1) });
    expect((await listConnected(ME)).connected.map((entry) => entry.clientId)).toEqual(['addon_c', 'addon_b', 'addon_a']);
  });

  test('not used yet is null, and nothing connected is an empty list', async () => {
    expect(await listConnected(ME)).toEqual({ connected: [] });
    anAddOn();
    aKey('addon_planner');
    expect((await listConnected(ME)).connected).toEqual([expect.objectContaining({ lastUsedAt: null })]);
  });

  test('an ended key, an assistant and another member\'s add-on are not in it', async () => {
    aKey('addon_planner', { revokedAt: new Date() });
    aKey('addon_planner', { user: OTHER });
    assistantsKey('mcpc_1');
    expect(await listConnected(ME)).toEqual({ connected: [] });
  });

  test('of an add-on that is gone it shows what the member was told, or the name on the key', async () => {
    const told = { rights: ['identity', 'wine_match'], ...TOLD, name: 'Old Planner', operator: 'Anna Example', checked: false };
    aKey('addon_gone', { createdAt: daysAgo(2), consent: told });
    aKey('addon_bare', { createdAt: daysAgo(1), name: 'Bare Planner' });
    // Its client row went and its own row did not: a removal that stopped half-way.
    anAddOn('addon_half');
    aKey('addon_half');
    db.OAuthClient = [];
    expect((await listConnected(ME)).connected).toEqual([
      expect.objectContaining({ ...WHO, clientId: 'addon_half', rights: ['identity'], gone: true }),
      { clientId: 'addon_bare', name: 'Bare Planner', operator: null, website: null, privacyUrl: null, rights: ['identity'], stopped: null, connectedAt: expect.any(Date), lastUsedAt: null, gone: true },
      expect.objectContaining({ ...WHO, clientId: 'addon_gone', name: 'Old Planner', operator: 'Anna Example', rights: ['identity'], gone: true }),
    ]);
  });
});

// ── Removing one ────────────────────────────────────────────────────────────

describe('removing a connected add-on', () => {
  const remove = (clientId = 'addon_planner') => disconnect({ req: REQ }, ME, clientId);

  test('the codes go first, then every live key ends with what it holds open', async () => {
    const code = aCode('addon_planner');
    const keys = [aKey('addon_planner', { createdAt: daysAgo(9), name: 'Old Name' }), aKey('addon_planner')];
    expect(await remove()).toEqual({ message: expect.any(String) });
    expect(writes).toEqual(['OAuthAuthCode.deleteMany', 'ApiToken.updateMany']);
    expect(db.OAuthAuthCode).not.toContain(code);
    for (const key of keys) expect(key.revokedAt).toBeInstanceOf(Date);
    expect(eventBus.dropToken.mock.calls.map(([id]) => String(id)).sort()).toEqual(keys.map((key) => String(key._id)).sort());
    expect(logAudit.mock.calls).toEqual([[REQ, 'addon.disconnected', { type: 'user', id: ME }, { clientId: 'addon_planner', name: 'Cellar Planner', keysEnded: 2 }]]);
  });

  test('leaves what is another member\'s, another add-on\'s, an assistant\'s, or ended before', async () => {
    aKey('addon_planner');
    const endedBefore = daysAgo(9);
    const ended = aKey('addon_planner', { revokedAt: endedBefore });
    const live = [aKey('addon_planner', { user: OTHER }), aKey('addon_other'), assistantsKey('addon_planner')];
    const codes = [aCode('addon_planner', { user: OTHER }), aCode('addon_other')];
    await remove();
    expect(live.map((key) => key.revokedAt)).toEqual([null, null, null]);
    expect(ended.revokedAt).toBe(endedBefore);
    expect(db.OAuthAuthCode).toEqual(codes);
  });

  test('an AI assistant is not for this list: its code stays', async () => {
    const code = aCode('mcpc_assistant');
    expect(await disconnect({ req: REQ }, ME, 'mcpc_assistant')).toEqual(refusal(404, 'addon_not_connected'));
    expect(db.OAuthAuthCode).toEqual([code]);
  });

  test('one that is not connected is a 404 without an audit row', async () => {
    aKey('addon_planner', { revokedAt: new Date() });
    expect(await remove()).toEqual(refusal(404, 'addon_not_connected'));
    expect(logAudit).not.toHaveBeenCalled();
  });

  // The code would become a key right after the member said no.
  test('a code that is not used yet goes also when there is no key', async () => {
    aCode('addon_planner');
    expect(await remove()).toEqual(refusal(404, 'addon_not_connected'));
    expect(db.OAuthAuthCode).toEqual([]);
  });

  // Its key may not be stored yet: /token ends a key whose code is gone.
  test('a code that was used a moment ago goes as well', async () => {
    aKey('addon_planner');
    aCode('addon_planner', { consumedAt: new Date() });
    await remove();
    expect(db.OAuthAuthCode).toEqual([]);
  });

  test('of two requests at the same time one removes it and one finds it gone', async () => {
    aKey('addon_planner');
    const answers = await Promise.all([remove(), remove()]);
    expect(answers).toEqual([{ message: expect.any(String) }, refusal(404, 'addon_not_connected')]);
    expect(logAudit).toHaveBeenCalledTimes(1);
  });
});
