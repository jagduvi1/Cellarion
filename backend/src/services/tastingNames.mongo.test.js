/**
 * Whose name a host may read, and when (services/tastingNames): a member with a
 * private profile who is invited to a tasting or a tasting group, through the
 * routers and the MCP tools against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A private profile's name cannot be looked up by its account id: neither the
 * profile page (routes/users.js) nor a tag in a journal entry (routes/journal.js)
 * gives it, nor says that there is such an account. An invitation is answered with
 * the list of who is invited, before the invited person has said a word, so it
 * would be the way around both.
 *
 * Needs CONTRACT_MONGO_URI; skipped without it.
 */
// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));
jest.mock('./notifications', () => ({
  createNotification: jest.fn(async () => {}),
  createNotifications: jest.fn(async () => {}),
}));
jest.mock('./audit', () => ({
  logAudit: jest.fn(),
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  onCellarChange: jest.fn(),
}));
jest.mock('./restockChecker', () => ({ checkRestockGap: jest.fn(async () => {}) }));
jest.mock('../mcp/actionLedger', () => ({ logAction: jest.fn(), replay: jest.fn(async () => null) }));
jest.mock('./tastingNotify', () => jest.requireActual('../routes/tastings.mongo.fixtures')
  .notifyThatCanBeAwaited(jest.requireActual('./tastingNotify')));

const mongoose = require('mongoose');
const { tastingSuite } = require('../routes/tastings.mongo.fixtures');
const { groupHelpers } = require('../routes/tastingGroups.mongo.fixtures');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_names');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingNames.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('the name of a member with a private profile (real MongoDB)', () => {
  const { oid, api, groupApi, HOST, ANNA, newTasting, openLink, clearTastings } = suite;
  const { newGroup, newEvening, memberId } = groupHelpers(suite);
  const KARIN = oid();
  const REAL = 'Karin Realname';

  let TastingGroup; let Follow; let tools;
  beforeAll(async () => {
    await suite.start();
    ({ TastingGroup } = suite.models);
    Follow = require('../models/Follow');
    require('../mcp/tools/tastings');
    require('../mcp/tools/tastingGroups');
    tools = require('../mcp/registry').allTools();
    await mongoose.connection.collection('users').insertOne({ _id: KARIN, username: 'nightjar77', displayName: REAL, email: 'karin@example.invalid', profileVisibility: 'private' });
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => Promise.all([TastingGroup.deleteMany({}), Follow.deleteMany({})]));

  const asTool = async (name, args) => {
    const user = { id: String(HOST), roles: ['user'] };
    const sent = await tools.find((one) => one.name === name).handler(args, { user, req: { user, headers: {} }, scopes: ['read', 'write'] });
    return JSON.parse(sent.content[0].text);
  };
  const invite = (id, user = KARIN) => api('POST', `/${id}/invitations`, HOST, { userIds: [String(user)] });
  const inviteToGroup = (id, user = KARIN) => groupApi('POST', `/${id}/invitations`, HOST, { userIds: [String(user)] });

  test('by its id alone the account is answered like one there is none of, by a tasting and by a group, and nothing is sent', async () => {
    const [id, group] = [await newTasting(), await newGroup({ joined: [] })];
    for (const [ask, there] of [[invite, id], [inviteToGroup, group]]) {
      const [hers, nobodys] = [await ask(there, KARIN), await ask(there, oid())];
      expect([hers.status, hers.body.invited, hers.body.skipped]).toEqual([200, 0, [{ id: String(KARIN), reason: 'not_found' }]]);
      expect([nobodys.status, nobodys.body.invited, nobodys.body.skipped[0].reason]).toEqual([200, 0, 'not_found']);
      expect(JSON.stringify(hers.body)).not.toMatch(/Karin|nightjar/);
    }
    // A public one is invited as ever.
    expect((await invite(id, ANNA)).body).toMatchObject({ invited: 1, skipped: [] });
  });

  test('by the username the host typed she is invited, and goes by that until she says yes', async () => {
    const id = await newTasting();
    const sent = await asTool('update_tasting', { tasting_id: id, invite_usernames: ['nightjar77'] });
    expect(sent.data.applied).toEqual({ invited: { invited: 1 } });
    expect(sent.data.tasters.map((row) => [row.name, row.state])).toEqual([['Hanna Host', 'joined'], ['nightjar77', 'invited']]);
    const seen = async () => JSON.stringify((await api('GET', `/${id}`, HOST)).body);
    expect([JSON.stringify(sent).includes(REAL), (await seen()).includes(REAL)]).toEqual([false, false]);
    // Her own screen calls her what she is called.
    expect((await api('GET', `/${id}`, KARIN)).body.tasting.me.name).toBe(REAL);
    // A no says no more than the invitation did.
    await api('POST', `/${id}/respond`, KARIN, { accept: false });
    expect(await seen()).not.toContain(REAL);

    const other = await newTasting({ seats: 1 });
    await asTool('update_tasting', { tasting_id: other, invite_usernames: ['nightjar77'] });
    // With a place in the line she has said yes.
    await api('POST', `/${other}/respond`, KARIN, { accept: true });
    expect((await api('GET', `/${other}`, HOST)).body.tasting.tasters.map((row) => [row.name, row.state])).toEqual([['Hanna Host', 'joined'], [REAL, 'waiting']]);
  });

  test('the same in a group: its organiser reads the username until she has joined, and the others nothing', async () => {
    const group = await newGroup({ joined: [ANNA] });
    const sent = await asTool('save_tasting_group', { group_id: group, invite_usernames: ['nightjar77'] });
    expect(sent.data.members.map((row) => [row.name, row.state])).toEqual([['Hanna Host', 'joined'], ['Anna', 'joined'], ['nightjar77', 'invited']]);
    expect(JSON.stringify(sent)).not.toContain(REAL);
    await groupApi('POST', `/${group}/respond`, KARIN, { accept: true });
    for (const user of [HOST, ANNA]) expect((await groupApi('GET', `/${group}`, user)).body.group.members.map((row) => row.name)).toEqual(['Hanna Host', 'Anna', REAL]);
  });

  test('somebody the host has sat at a table with, is in a group with or follows is known to them: by id too, and by name at once', async () => {
    const table = await newTasting();
    await api('POST', '/join', KARIN, { code: await openLink(table) });
    const next = await newTasting();
    expect((await invite(next)).body).toMatchObject({ invited: 1, tasting: { tasters: [{ name: 'Hanna Host' }, { name: REAL, state: 'invited' }] } });
    await clearTastings();

    const group = await newGroup({ joined: [KARIN] }).catch(() => null);
    expect(group).toBeTruthy();
    expect((await groupApi('GET', `/${group}`, HOST)).body.group.members.map((row) => row.name)).toEqual(['Hanna Host']);
    await asTool('save_tasting_group', { group_id: group, invite_usernames: ['nightjar77'] });
    await groupApi('POST', `/${group}/respond`, KARIN, { accept: true });
    const evening = await newEvening(group);
    expect((await api('GET', `/${evening}`, HOST)).body.tasting.tasters.map((row) => [row.name, row.state])).toEqual([['Hanna Host', 'joined'], [REAL, 'invited']]);
    await groupApi('DELETE', `/${group}/members/${await memberId(group, KARIN)}`, HOST);
    await clearTastings();

    expect((await invite(await newTasting())).body.invited).toBe(0);
    await Follow.create({ follower: HOST, following: KARIN });
    expect((await invite(await newTasting())).body.tasting.tasters.map((row) => row.name)).toEqual(['Hanna Host', REAL]);
  });
});
