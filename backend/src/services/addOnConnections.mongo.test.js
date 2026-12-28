/**
 * services/addOnConnections on REAL documents in a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * What this service answers rests on the database: members counted by a
 * distinct over ObjectIds while the caller holds a string, keys ended and rights
 * pulled by updates that must hit one member's rows, two requests that arrive
 * together, and an index that is only used when a filter names the audience.
 * addOnConnections.test.js has the rules themselves, on stand-ins that would
 * agree with a wrong filter; the way through the real routes is in
 * routes/addOnConnect.mongo.test.js.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_addon_connections`, dropped before and after. Skipped
 * without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'add-on-connections-suite-'.repeat(3);

const crypto = require('crypto');
const mongoose = require('mongoose');
const AddOn = require('../models/AddOn');
const ApiToken = require('../models/ApiToken');
const AuditLog = require('../models/AuditLog');
const OAuthAuthCode = require('../models/OAuthAuthCode');
const OAuthClient = require('../models/OAuthClient');
const featureFlags = require('../config/featureFlags');
const { assertContractDb } = require('../openapi/contract.fixtures');
const {
  consentView, whyBlocked, consentRecord, takeBack, makeRoom, listConnected, disconnect,
} = require('./addOnConnections');
const { factsOf } = require('./addOnChecked');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_addon_connections'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/addOnConnections.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(Date.now() - n * DAY);
const oid = () => new mongoose.Types.ObjectId();
const REDIRECT = 'https://planner.example/callback';
const RIGHTS = ['identity', 'wishlist_add', 'wine_match'];

describeWithMongo('the add-ons a member connects (real MongoDB)', () => {
  beforeAll(async () => {
    featureFlags.set({ addOns: { state: 'beta' } });
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await Promise.all([AddOn, ApiToken, OAuthClient, OAuthAuthCode].map((model) => model.syncIndexes()));
  });

  afterAll(async () => {
    featureFlags.set({});
    if (mongoose.connection.readyState !== 1) return;
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  let made = 0;
  /** Both rows of an add-on, as its registration writes them. Returns the client row. */
  const anAddOn = async () => {
    made += 1;
    const [clientId, name] = [OAuthClient.generateAddOnClientId(), `Cellar Planner ${made}`];
    await AddOn.create({
      owner: oid(), name, nameKey: `key${made}`, purpose: 'Plans where new bottles go.', operator: 'Example AB', website: 'https://planner.example/',
      privacyUrl: 'https://planner.example/privacy', contactEmail: 'hello@planner.example', cost: 'Free', clientId, rulesVersion: '2026-12', rulesAcceptedAt: new Date(),
    });
    return OAuthClient.create({ clientId, clientName: name, audience: 'api', scopes: ['wishlist_add', 'wine_match'], redirectUris: [REDIRECT], memberIdSalt: OAuthClient.generateMemberIdSalt() });
  };
  const aKey = (user, { clientId, clientName }, over = {}) => ApiToken.create({
    user, name: clientName, tokenHash: crypto.randomUUID(), scopes: RIGHTS, origin: 'oauth', audience: 'api', oauthClientId: clientId,
    expiresAt: new Date(Date.now() + 3600e3), ...over,
  });
  const aCode = (user, { clientId }, over = {}) => OAuthAuthCode.create({
    codeHash: crypto.randomUUID(), clientId, user, redirectUri: REDIRECT, codeChallenge: 'x', scopes: RIGHTS, expiresAt: new Date(Date.now() + 300e3), ...over,
  });
  const live = (user, { clientId }) => ApiToken.find({ user, oauthClientId: clientId, revokedAt: null }).sort({ createdAt: 1 }).lean();

  test('25 members fill an add-on: each counts once, and one who has not used it for a month not at all', async () => {
    const client = await anAddOn();
    const members = Array.from({ length: 24 }, oid);
    await Promise.all(members.flatMap((user) => [aKey(user, client), aKey(user, client)]));
    const idle = oid();
    await aKey(idle, client, { expiresAt: daysAgo(31) });

    const newcomer = String(oid());
    expect(await whyBlocked(newcomer, client)).toBeNull();
    await aKey(newcomer, client);
    expect(await whyBlocked(String(oid()), client)).toMatchObject({ code: 'addon_full', max: 25 });
    // Connected is connected, whether the caller holds the id as text or not.
    for (const user of [newcomer, members[0]]) expect(await whyBlocked(user, client)).toBeNull();
    // The month is over, and somebody else has that place.
    expect(await whyBlocked(String(idle), client)).toMatchObject({ code: 'addon_full' });
  });

  test('a member who removed a full add-on, or whose keys it ended itself, keeps their place for the 30 days', async () => {
    const client = await anAddOn();
    const members = Array.from({ length: 25 }, oid);
    await Promise.all(members.map((user) => aKey(user, client)));
    const [removed, signedOut] = members.map(String);
    await disconnect({ req: { user: { id: removed, roles: ['user'] }, headers: {} } }, removed, client.clientId);
    await ApiToken.updateMany({ user: signedOut }, { $set: { revokedAt: new Date() } });

    const newcomer = String(oid());
    expect(await whyBlocked(newcomer, client)).toMatchObject({ code: 'addon_full' });
    for (const user of [removed, signedOut]) expect([await live(user, client), await whyBlocked(user, client)]).toEqual([[], null]);
    await ApiToken.updateMany({ user: removed }, { $set: { expiresAt: daysAgo(31) } });
    expect(await whyBlocked(newcomer, client)).toBeNull();
  });

  test('20 add-ons fill a member, however many keys one of them has', async () => {
    const me = oid();
    const clients = await Promise.all(Array.from({ length: 21 }, anAddOn));
    await Promise.all(clients.slice(0, 19).flatMap((client) => [aKey(me, client), aKey(me, client)]));
    expect(await whyBlocked(String(me), clients[20])).toBeNull();
    await aKey(me, clients[19]);
    expect(await whyBlocked(String(me), clients[20])).toMatchObject({ code: 'addon_connections_full', max: 20 });
  });

  test('the version the screen got is the one the record is made for, until the builder changes something', async () => {
    const client = await anAddOn();
    const me = String(oid());
    const { version, held } = await consentView(me, { clientId: client.clientId, redirectUri: REDIRECT, scope: RIGHTS.join(' ') });
    expect(held).toEqual([]);

    const { consent } = await consentRecord(client, RIGHTS, version);
    const code = await aCode(me, client, { consent });
    const key = await aKey(me, client, { consent: (await OAuthAuthCode.findById(code._id)).consent });
    expect((await ApiToken.findById(key._id).lean()).consent).toEqual(consent);

    await new Promise((r) => setTimeout(r, 5));
    await AddOn.findOneAndUpdate({ clientId: client.clientId }, { $set: { operator: 'Somebody Else' } });
    expect(await consentRecord(client, RIGHTS, version)).toEqual({ error: 'changed' });
  });

  test('the price in the record is the one the member read: beside the mark the one an admin has read', async () => {
    const client = await anAddOn();
    const own = await AddOn.findOne({ clientId: client.clientId }).lean();
    await AddOn.collection.updateOne({ _id: own._id }, { $set: { check: { checkedAt: new Date(), facts: factsOf(own, client) }, shown: { purpose: 'Plans.', cost: '3 € a month' } } });
    const { addOn, version } = await consentView(String(oid()), { clientId: client.clientId, redirectUri: REDIRECT, scope: RIGHTS.join(' ') });
    expect(addOn).toMatchObject({ checked: true, cost: '3 € a month' });
    expect((await consentRecord(client, RIGHTS, version)).consent).toMatchObject({ checked: true, cost: '3 € a month' });
  });

  test('a right that is taken back leaves this member\'s keys and unused codes and nothing else', async () => {
    const client = await anAddOn();
    const [me, other] = [oid(), oid()];
    const consent = { at: new Date(), rights: RIGHTS };
    const mine = await Promise.all([aKey(me, client, { consent }), aKey(me, client), aCode(me, client)]);
    const theirs = await Promise.all([aKey(other, client), aCode(other, client), aKey(me, client, { revokedAt: new Date() })]);
    await takeBack(String(me), client, ['wine_match']);

    const scopesOf = async (rows) => Promise.all(rows.map(async (row) => [...(await row.constructor.findById(row._id)).scopes]));
    expect(await scopesOf(mine)).toEqual(Array(3).fill(['identity', 'wishlist_add']));
    expect(await scopesOf(theirs)).toEqual(Array(3).fill(RIGHTS));
    expect((await ApiToken.findById(mine[0]._id).lean()).consent.rights).toEqual(RIGHTS);
  });

  test('two keys issued at the same time end the oldest ones and leave the newest four', async () => {
    const client = await anAddOn();
    const me = oid();
    const keys = await Promise.all([7, 6, 5, 4, 3, 2, 1].map((days) => aKey(me, client, { createdAt: daysAgo(days) })));
    await Promise.all([makeRoom(me, client), makeRoom(me, client)]);
    expect((await live(me, client)).map((key) => String(key._id))).toEqual(keys.slice(3).map((key) => String(key._id)));
  });

  // One key: an update of several is not one step, and two requests could end one each.
  test('three removals at the same time: one ends the key and is logged, the others find nothing', async () => {
    const [client, kept] = await Promise.all([anAddOn(), anAddOn()]);
    const [me, other] = [oid(), oid()];
    await Promise.all([aKey(me, client), aKey(me, kept), aKey(other, client), aCode(me, client), aCode(other, client)]);
    expect((await listConnected(String(me))).connected.map((entry) => entry.clientId).sort()).toEqual([client.clientId, kept.clientId].sort());

    const req = { user: { id: String(me), roles: ['user'] }, headers: {} };
    const answers = await Promise.all([1, 2, 3].map(() => disconnect({ req }, String(me), client.clientId)));
    expect(answers.filter((answer) => answer.message)).toHaveLength(1);
    expect(answers.filter((answer) => answer.error?.code === 'addon_not_connected')).toHaveLength(2);
    expect(await live(me, client)).toEqual([]);
    expect([await live(me, kept), await live(other, client)].map((rows) => rows.length)).toEqual([1, 1]);
    expect((await OAuthAuthCode.find({ clientId: client.clientId }).lean()).map((code) => String(code.user))).toEqual([String(other)]);
    expect((await listConnected(String(me))).connected.map((entry) => entry.clientId)).toEqual([kept.clientId]);

    // The row is written after the answer; one the schema cannot cast would be lost.
    let rows = [];
    for (let tries = 0; tries < 100 && !rows.length; tries += 1) {
      if (tries) await new Promise((r) => setTimeout(r, 50));
      rows = await AuditLog.find({ action: 'addon.disconnected', 'actor.userId': me }).lean();
    }
    expect(rows.map((row) => [String(row.resource.id), row.detail])).toEqual([[String(me), { clientId: client.clientId, name: client.clientName, keysEnded: 1 }]]);
  });

  test('members are counted through an index, and not by reading every key the add-on ever had', async () => {
    const client = await anAddOn();
    const member = oid();
    await aKey(member, client);
    await Promise.all(Array.from({ length: 30 }, () => aKey(member, client, { revokedAt: daysAgo(60), expiresAt: daysAgo(60) })));
    const asked = jest.spyOn(ApiToken, 'distinct');
    await whyBlocked(String(oid()), client);
    const [key, query] = asked.mock.calls.find(([field]) => field === 'user');
    asked.mockRestore();
    const plan = await mongoose.connection.db.command({ explain: { distinct: ApiToken.collection.name, key, query }, verbosity: 'executionStats' });
    expect(JSON.stringify(plan.queryPlanner.winningPlan)).toContain('oauthClientId_1_expiresAt_1');
    expect(plan.executionStats.totalDocsExamined).toBe(1);
  });
});
