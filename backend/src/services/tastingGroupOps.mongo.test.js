/**
 * Tasting groups end to end: the group router and the group's routes of the
 * tasting router against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * Who is in a group decides who is invited to an evening, who may take a seat
 * in it and whose name stands on a page others read. Each of those is one
 * guarded update on a stored document, and two people act at once: two make a
 * group of one tasting, two hand it on, the last seat goes twice. Whether a
 * guard holds only shows there. What the page of a group may say is
 * services/tastingGroupView.test.js.
 *
 * Needs CONTRACT_MONGO_URI; skipped without it. Shares its members and its
 * app with routes/tastings.mongo.test.js (routes/tastings.mongo.fixtures.js).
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
jest.mock('./tastingNotify', () => jest.requireActual('../routes/tastings.mongo.fixtures')
  .notifyThatCanBeAwaited(jest.requireActual('./tastingNotify')));

const mongoose = require('mongoose');
const { tastingSuite } = require('../routes/tastings.mongo.fixtures');
const { logAudit } = require('./audit');
const { createNotifications } = require('./notifications');
const { LIMITS, GROUP, GROUP_INVITE_RETENTION_DAYS } = require('../config/tastings');

jest.setTimeout(120000);

const DAY = 24 * 60 * 60 * 1000;
const suite = tastingSuite('cellarion_contract_tastings_groups');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingGroupOps.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('tasting groups (real MongoDB)', () => {
  const {
    oid, api, guestApi, groupApi, raw, token, HOST, ANNA, BEN, CARL, OUTSIDER, CHABLIS, newTasting, openLink, joinGuest, settle, sentNotifications, beforeNextWrite, clearTastings,
  } = suite;
  const NAMES = ['Hanna Host', 'Anna', 'Ben', 'Carl', 'Olle'];

  let Tasting; let TastingGroup; let TastingInviteBudget; let runTastingRetention;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting, TastingGroup, TastingInviteBudget } = suite.models);
    await TastingGroup.syncIndexes();
    ({ runTastingRetention } = require('./tastingRetentionJob'));
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => TastingGroup.deleteMany({}));

  const stored = (id) => TastingGroup.findById(id).lean();
  const rowOf = (group, user) => group.members.find((row) => String(row.user) === String(user));
  const memberId = async (id, user) => String(rowOf(await stored(id), user)._id);
  const page = async (id, as) => (await groupApi('GET', `/${id}`, as)).body.group;

  /** A group organised by HOST in which the others of `joined` have said yes and `invited` have not answered; returns its id. */
  const newGroup = async ({ name = 'Tuesday Club', joined = [ANNA, BEN], invited = [] } = {}) => {
    const made = await groupApi('POST', '', HOST, { name });
    if (made.status !== 201) throw new Error(`the group was not made: ${made.status} ${JSON.stringify(made.body)}`);
    const { id } = made.body.group;
    const others = [...joined, ...invited];
    if (others.length) await groupApi('POST', `/${id}/invitations`, HOST, { userIds: others.map(String) });
    for (const user of joined) await groupApi('POST', `/${id}/respond`, user, { accept: true });
    await settle();
    jest.clearAllMocks();
    return id;
  };
  /** A tasting of `host`'s in that group, made with these settings. */
  const newEvening = async (group, host = HOST, body = {}) => {
    const res = await api('POST', '', host, { group, ...body });
    if (res.status !== 201) throw new Error(`the tasting was not made: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.tasting.id;
  };
  /** Members who exist only to fill a group or a table; returns their ids. */
  const crowd = async (count, fields = {}) => {
    const people = Array.from({ length: count }, () => oid());
    await mongoose.connection.collection('users').insertMany(people.map((_id) => ({ _id, username: `crowd${_id}`, displayName: `Crowd ${_id}`, email: `${_id}@example.invalid`, ...fields })));
    return people;
  };
  const rowsFor = (users, state = 'joined') => users.map((user) => ({ user, state, invitedAt: new Date(), joinedAt: state === 'joined' ? new Date() : null }));

  test('while the flag is off the group routes answer the ordinary 404, and nobody comes in without an account', async () => {
    const id = await newGroup();
    require('../config/featureFlags').set({});
    expect(await groupApi('GET', '', HOST)).toMatchObject({ status: 404, body: { error: 'Route not found' } });
    expect(await groupApi('GET', `/${id}`, HOST)).toMatchObject({ status: 404, body: { error: 'Route not found' } });
    require('../config/featureFlags').set({ tastings: { state: 'beta' } });
    const tasting = await newTasting();
    const { guestKey } = await joinGuest(await openLink(tasting), 'Carla');
    expect((await raw('GET', `/api/tasting-groups/${id}`, {})).status).toBe(401);
    expect((await raw('GET', `/api/tasting-groups/${id}`, { guestKey })).status).toBe(401);
  });

  describe('founding', () => {
    test('the host makes a group of a tasting: every member who joined is invited and told; guests and the merely invited are not in it', async () => {
      const id = await newTasting({ name: 'Barolo night' });
      const code = await openLink(id);
      await api('POST', '/join', ANNA, { code });
      await joinGuest(code, 'Carla');
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      await settle();
      jest.clearAllMocks();

      const res = await groupApi('POST', '', HOST, { fromTasting: id });
      expect(res).toMatchObject({ status: 201, body: { invited: 1, skipped: [], group: { name: 'Barolo night', owner: { name: 'Hanna Host' }, counts: { members: 1, tastings: 1 } } } });
      const group = await stored(res.body.group.id);
      expect(group.members.map((row) => [String(row.user), row.state])).toEqual([[String(HOST), 'joined'], [String(ANNA), 'invited']]);
      expect(JSON.stringify(group)).not.toContain('Carla');
      expect((await sentNotifications()).map((sent) => [String(sent.userId), sent.type, sent.link, String(sent.actor)]))
        .toEqual([[String(ANNA), 'tasting_group_invitation', `/tastings/groups/${group._id}`, String(HOST)]]);
      expect(createNotifications.mock.calls[0][0][0].message).toBe('Hanna Host invites you to the tasting group "Barolo night".');

      // Its evening is that tasting: the taster invited to the group can open its page from it, the guest reads the name only.
      const anna = (await api('GET', `/${id}`, ANNA)).body.tasting;
      expect(anna.group).toEqual({ id: String(group._id), name: 'Barolo night' });
      expect((await api('GET', `/${id}`, HOST)).body.tasting.can).toMatchObject({ makeGroup: false, setGroup: true });
      expect(anna.can).toMatchObject({ makeGroup: false, setGroup: false });
    });

    test('a guest and a taster outside the group read the group\'s name, and no id that opens it', async () => {
      const group = await newGroup();
      const id = await newEvening(group);
      const code = await openLink(id);
      await api('POST', '/join', OUTSIDER, { code });
      const { guestKey } = await joinGuest(code, 'Carla');
      expect((await api('GET', `/${id}`, OUTSIDER)).body.tasting.group).toEqual({ name: 'Tuesday Club' });
      expect((await guestApi('GET', `/${id}`, guestKey)).body.tasting.group).toEqual({ name: 'Tuesday Club' });
      expect(await groupApi('GET', `/${group}`, OUTSIDER)).toMatchObject({ status: 404, body: { code: 'tasting_group_not_found' } });
      expect(await groupApi('GET', `/${oid()}`, OUTSIDER)).toMatchObject({ status: 404, body: { code: 'tasting_group_not_found' } });
    });

    test('a tasting belongs to one group: a second founding from it is refused, also two at once, and the loser leaves nothing behind and tells nobody', async () => {
      const id = await newTasting();
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const both = await Promise.all([1, 2].map(() => groupApi('POST', '', HOST, { fromTasting: id })));
      expect(both.map((res) => res.status).sort()).toEqual([201, 409]);
      expect(both.find((res) => res.status === 409).body.code).toBe('tasting_group_changed');
      expect(await groupApi('POST', '', HOST, { fromTasting: id, name: 'Another' })).toMatchObject({ status: 409, body: { code: 'tasting_group_changed' } });
      expect(await TastingGroup.countDocuments({})).toBe(1);
      expect(String((await Tasting.findById(id).lean()).group)).toBe(both.find((res) => res.status === 201).body.group.id);
      await settle();
      expect(createNotifications).toHaveBeenCalledTimes(1);
      // What the loser had taken of the day's invitations is given back.
      const [budget] = await TastingInviteBudget.find({}).lean();
      expect(budget.batches.map((batch) => batch.members)).toEqual([1]);
    });

    test('only its host makes a group of a tasting; by name alone it holds the organiser alone; it needs a name, and there is an end to them', async () => {
      const id = await newTasting();
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      expect((await groupApi('POST', '', ANNA, { fromTasting: id })).body.code).toBe('tasting_host_only');
      expect((await groupApi('POST', '', BEN, { fromTasting: id })).body.code).toBe('tasting_not_found');
      for (const name of [undefined, '', '   ', '<b></b>', 'x'.repeat(LIMITS.groupName + 1), 7]) expect([name, (await groupApi('POST', '', HOST, { name })).status]).toEqual([name, 400]);
      expect((await groupApi('POST', '', HOST, { name: ' <i>Tuesday</i> Club ' })).body).toMatchObject({ invited: 0, group: { name: 'Tuesday Club', counts: { members: 1, tastings: 0 } } });

      await TastingGroup.insertMany(Array.from({ length: LIMITS.groupsPerOwner - 1 }, (_, n) => ({ name: `Group ${n}`, owner: HOST, members: rowsFor([HOST]) })));
      expect(await groupApi('POST', '', HOST, { name: 'One too many' })).toMatchObject({ status: 400, body: { code: 'tasting_too_many_groups', max: LIMITS.groupsPerOwner } });
    });

    test('a demo account founds no group, and nobody invites one', async () => {
      const [demo] = await crowd(1, { isDemo: true });
      const res = await raw('POST', '/api/tasting-groups', { as: token(HOST, { isDemo: true }), body: { name: 'Demo' } });
      // The demo account of the token has been deleted, or it is told that this is not for the demo.
      expect([401, 403]).toContain(res.status);
      const id = await newGroup({ joined: [] });
      expect((await groupApi('POST', `/${id}/invitations`, HOST, { userIds: [String(demo)] })).body).toMatchObject({ invited: 0, skipped: [{ id: String(demo), reason: 'not_found' }] });
      const tasting = await newTasting();
      await Tasting.updateOne({ _id: tasting }, { $push: { tasters: { user: demo, role: 'taster', state: 'joined', joinedAt: new Date() } } });
      expect((await groupApi('POST', '', HOST, { fromTasting: tasting })).body.invited).toBe(0);
    });
  });

  describe('invitations to the group', () => {
    test('an invited member sees little until they accept, and everything a member sees after', async () => {
      const id = await newGroup({ joined: [ANNA], invited: [BEN] });
      await newEvening(id, HOST, { name: 'Champagne' });
      const before = await page(id, BEN);
      expect(before).toEqual({
        id, name: 'Tuesday Club', owner: { name: 'Hanna Host' }, counts: { members: 2, tastings: 1 },
        me: { memberId: await memberId(id, BEN), state: 'invited' }, can: { respond: true, decline: true },
      });
      expect((await groupApi('GET', '', BEN)).body.groups).toEqual([{ id, name: 'Tuesday Club', owner: { name: 'Hanna Host' }, state: 'invited', members: 2, tastings: 1, last: null }]);
      const accepted = await groupApi('POST', `/${id}/respond`, BEN, { accept: true });
      expect(accepted.body.group.members.map((row) => row.name)).toEqual(['Hanna Host', 'Anna', 'Ben']);
      expect(accepted.body.group.history.rows.map((row) => row.name)).toEqual(['Champagne']);
      // The same yes once more changes nothing.
      const joinedAt = rowOf(await stored(id), BEN).joinedAt;
      expect((await groupApi('POST', `/${id}/respond`, BEN, { accept: true })).body.already).toBe(true);
      expect(rowOf(await stored(id), BEN).joinedAt).toEqual(joinedAt);
      expect((await groupApi('POST', `/${id}/respond`, BEN, { accept: false })).status).toBe(400);
    });

    test('a no stays a no: the organiser can neither take the row away nor ask again, and the person can still say yes', async () => {
      const id = await newGroup({ joined: [], invited: [BEN] });
      expect((await groupApi('POST', `/${id}/respond`, BEN, { accept: false })).body).toEqual({ declined: true });
      expect((await groupApi('POST', `/${id}/respond`, BEN, { accept: false })).body).toEqual({ declined: true, already: true });
      expect((await groupApi('GET', '', BEN)).body.groups).toEqual([]);

      expect((await groupApi('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] })).body).toMatchObject({ invited: 0, skipped: [{ id: String(BEN), reason: 'declined' }] });
      expect((await groupApi('DELETE', `/${id}/members/${await memberId(id, BEN)}`, HOST)).status).toBe(400);
      expect(rowOf(await stored(id), BEN).state).toBe('declined');
      await settle();
      expect(createNotifications).not.toHaveBeenCalled();

      expect((await page(id, BEN)).can).toEqual({ respond: true, decline: false });
      expect((await groupApi('POST', `/${id}/respond`, BEN, { accept: true })).body.group.me.state).toBe('joined');
    });

    test('an answer that lands on an invitation just taken back finds no group', async () => {
      const id = await newGroup({ joined: [], invited: [BEN] });
      const row = await memberId(id, BEN);
      const waylaid = beforeNextWrite('findOneAndUpdate', () => TastingGroup.updateOne({ _id: id }, { $pull: { members: { _id: row } } }), (filter) => 'members' in filter, TastingGroup);
      expect(await groupApi('POST', `/${id}/respond`, BEN, { accept: true })).toMatchObject({ status: 404, body: { code: 'tasting_group_not_found' } });
      expect(waylaid.used).toBe(true);
      expect((await stored(id)).members).toHaveLength(1);
    });

    test('who cannot be invited is said with the reason, and only the organiser invites', async () => {
      const id = await newGroup({ joined: [ANNA] });
      const nobody = oid();
      expect((await groupApi('POST', `/${id}/invitations`, HOST, { userIds: [HOST, ANNA, nobody, BEN, BEN].map(String) })).body)
        .toMatchObject({ invited: 1, skipped: [{ id: String(HOST), reason: 'self' }, { id: String(ANNA), reason: 'already_in' }, { id: String(nobody), reason: 'not_found' }] });
      expect((await groupApi('POST', `/${id}/invitations`, ANNA, { userIds: [String(CARL)] })).body.code).toBe('tasting_group_owner_only');
      expect((await groupApi('POST', `/${id}/invitations`, OUTSIDER, { userIds: [String(CARL)] })).body.code).toBe('tasting_group_not_found');
      for (const userIds of [undefined, [], 'x', [{}], ['no-id']]) expect((await groupApi('POST', `/${id}/invitations`, HOST, { userIds })).status).toBe(400);
    });

    test('two invitations at once never pass forty members, and what did not land is not counted against the day', async () => {
      const people = await crowd(LIMITS.groupMembers + 1);
      const { _id } = await TastingGroup.create({ name: 'Nearly full', owner: HOST, members: rowsFor([HOST, ...people.slice(0, LIMITS.groupMembers - 3)]) });
      const [first, second] = [people.slice(-4, -2), people.slice(-2)];
      const both = await Promise.all([first, second].map((userIds) => groupApi('POST', `/${_id}/invitations`, HOST, { userIds: userIds.map(String) })));
      expect(both.map((res) => res.status).sort()).toEqual([200, 409]);
      expect((await stored(_id)).members).toHaveLength(LIMITS.groupMembers);
      expect(await groupApi('POST', `/${_id}/invitations`, HOST, { userIds: [String(CARL)] })).toMatchObject({ status: 409, body: { code: 'tasting_group_full', max: LIMITS.groupMembers } });
      expect((await TastingInviteBudget.findOne({ user: HOST }).lean()).batches.map((batch) => batch.members)).toEqual([2]);
    });

    test('groups and tastings share the invitations of a day: past them the rest is left out by name, and with none left it is refused', async () => {
      const people = await crowd(4);
      const id = await newGroup({ joined: [] });
      await TastingInviteBudget.create({ user: HOST, askedAt: new Date(), batches: [{ at: new Date(), members: LIMITS.invitesPerDay - 3 }] });
      const some = await groupApi('POST', `/${id}/invitations`, HOST, { userIds: people.map(String) });
      expect(some.body).toMatchObject({ invited: 3, skipped: [{ id: String(people[3]), reason: 'invites_spent' }] });
      expect(await groupApi('POST', `/${id}/invitations`, HOST, { userIds: [String(people[3])] })).toMatchObject({ status: 429, body: { code: 'tasting_group_invites_spent' } });
      const tasting = await newTasting();
      expect((await api('POST', `/${tasting}/invitations`, HOST, { userIds: [String(people[3])] })).body.code).toBe('tasting_invites_spent');
      await api('POST', '/join', ANNA, { code: await openLink(tasting) });
      expect((await groupApi('POST', '', HOST, { fromTasting: tasting })).body.code).toBe('tasting_group_invites_spent');
      expect(await TastingGroup.countDocuments({})).toBe(1);
    });

    test('the organiser is offered the members who sat at the group\'s table and are not in it, the last ones seen first', async () => {
      const id = await newGroup({ joined: [ANNA], invited: [BEN] });
      const [older, newer] = [await newEvening(id), await newEvening(id, ANNA)];
      await api('POST', '/join', CARL, { code: await openLink(older) });
      await api('POST', '/join', OUTSIDER, { code: await openLink(newer, ANNA) });
      await api('POST', '/join', BEN, { code: await openLink(newer, ANNA) });
      await joinGuest(await openLink(newer, ANNA), 'Carla');
      expect((await page(id, HOST)).candidates).toEqual([{ userId: String(OUTSIDER), name: 'Olle' }, { userId: String(CARL), name: 'Carl' }]);
      expect(await page(id, ANNA)).not.toHaveProperty('candidates');
    });
  });

  describe('the next evening', () => {
    const SETTINGS = {
      mode: 'semi_blind', scale: '20', ownScale: true, revealStep: 'flight', method: 'score', currency: 'SEK', showPrices: true, bring: false,
      guessFields: [{ field: 'wine', points: 5 }, { field: 'country', points: 20 }],
    };
    const settingsOf = (tasting) => Object.fromEntries([...Object.keys(SETTINGS), 'keyHolder'].map((key) => [key, tasting[key]]));

    test('a member starts it: it runs like the group\'s newest, with none of its wines, date, place or theme; everyone who joined is invited, and the one who starts it hosts it', async () => {
      const id = await newGroup({ joined: [ANNA, BEN], invited: [CARL] });
      await newEvening(id, HOST, { mode: 'open', scale: '100', name: 'The first' });
      await newEvening(id, HOST, { ...SETTINGS, name: 'The second', date: '2027-01-15T19:00:00Z', place: 'Storgatan 5', theme: 'Nebbiolo', wines: [{ wineId: String(CHABLIS) }] });
      await settle();
      jest.clearAllMocks();

      const res = await api('POST', '', ANNA, { group: id });
      expect(res).toMatchObject({ status: 201, body: { invited: 2 } });
      const { tasting } = res.body;
      expect(tasting).toMatchObject({ name: 'Tuesday Club 3', date: null, place: '', theme: '', status: 'planned', me: { role: 'host' }, group: { id, name: 'Tuesday Club' }, counts: { wines: 0 } });
      expect(settingsOf(tasting)).toEqual({ ...SETTINGS, keyHolder: 'host' });
      expect(tasting.tasters.map((taster) => [taster.name, taster.role, taster.state])).toEqual([['Anna', 'host', 'joined'], ['Hanna Host', 'taster', 'invited'], ['Ben', 'taster', 'invited']]);
      const sent = await sentNotifications();
      expect(sent.map((one) => [String(one.userId), one.type, one.link])).toEqual([HOST, BEN].map((user) => [String(user), 'tasting_invitation', `/tastings/${tasting.id}`]));
      expect(logAudit.mock.calls.find(([, action]) => action === 'tasting.create')[3]).toEqual({ mode: 'semi_blind', wines: 0, group: true, invited: 2, copied: true, via: 'rest' });
      // A group invites its own: it is counted by the group, and not against the day of who starts it.
      expect(await TastingInviteBudget.countDocuments({ user: ANNA })).toBe(0);
    });

    test('what is asked for wins over the copy, and a copied setting that does not fit it gives way', async () => {
      const id = await newGroup();
      await newEvening(id, HOST, SETTINGS);
      const blind = (await api('POST', '', ANNA, { group: id, mode: 'double_blind', name: 'By hand' })).body.tasting;
      expect(blind).toMatchObject({ name: 'By hand', mode: 'double_blind', keyHolder: 'helper', scale: '20', guessFields: [{ field: 'country', points: 20 }] });
      const wineByWine = await newEvening(id, HOST, { revealStep: 'wine', mode: 'blind' });
      expect((await api('POST', '', ANNA, { group: id, method: 'rank' })).body.tasting).toMatchObject({ method: 'rank', revealStep: 'flight' });
      // Asked for, the same is refused, and nothing is made.
      const before = await Tasting.countDocuments({});
      expect((await api('POST', '', ANNA, { group: id, copyFrom: wineByWine, method: 'rank', revealStep: 'wine' })).status).toBe(400);
      expect((await api('POST', '', ANNA, { group: id, mode: 'blind', guessFields: ['wine'] })).status).toBe(400);
      expect(await Tasting.countDocuments({})).toBe(before);
    });

    test('ranking, bringing a bottle and showing the prices are copied like the rest, and what each brings is their own again', async () => {
      const id = await newGroup();
      await newEvening(id, HOST, { mode: 'blind', method: 'rank', bring: true, showPrices: true, currency: 'EUR' });
      const next = await api('POST', '', ANNA, { group: id, wines: [{ name: 'Anna\'s own' }] });
      expect(next.body.tasting).toMatchObject({ method: 'rank', bring: true, keyHolder: 'bringers', showPrices: true, currency: 'EUR' });
      const mine = (await Tasting.findById(next.body.tasting.id).lean());
      expect(String(mine.wines[0].broughtBy)).toBe(String(mine.tasters[0]._id));
    });

    test('a tasting can be held again without a group: its settings are copied, and nobody is invited', async () => {
      const id = await newTasting({ ...SETTINGS, mode: 'semi_blind' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const again = await api('POST', '', HOST, { copyFrom: id, name: 'Once more' });
      expect(settingsOf(again.body.tasting)).toEqual({ ...SETTINGS, keyHolder: 'host' });
      expect(again.body.tasting).toMatchObject({ group: null, counts: { wines: 0, tasters: 1 } });
      expect(again.body).not.toHaveProperty('invited');
      expect(again.body.tasting.tasters).toHaveLength(1);
      expect((await api('POST', '', HOST, { copyFrom: id })).status).toBe(400);
    });

    test('only a member starts one from the group, and a tasting that is neither theirs nor the group\'s is not copied', async () => {
      const id = await newGroup({ joined: [ANNA], invited: [BEN] });
      const elsewhere = (await api('POST', '', OUTSIDER, { name: 'Olle\'s', scale: '5' })).body.tasting.id;
      expect(await api('POST', '', OUTSIDER, { group: id })).toMatchObject({ status: 404, body: { code: 'tasting_group_not_found' } });
      expect(await api('POST', '', BEN, { group: id })).toMatchObject({ status: 409, body: { code: 'tasting_not_joined' } });
      expect(await api('POST', '', ANNA, { group: id, copyFrom: elsewhere })).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
      expect((await api('POST', '', ANNA, { group: id, copyFrom: 'x' })).status).toBe(404);
      const own = (await api('POST', '', ANNA, { name: 'Anna\'s', scale: '5' })).body.tasting.id;
      expect((await api('POST', '', ANNA, { group: id, copyFrom: own })).body.tasting.scale).toBe('5');
      expect((await stored(id)).sends.count).toBe(1);
    });

    test('the seventh tasting started from a group in one day is refused, also when two are started at once; one that is refused or fails uses none up', async () => {
      const id = await newGroup();
      const none = () => api('POST', '', HOST, { group: id, scale: '7' });
      expect((await none()).status).toBe(400);
      expect((await stored(id)).sends).toBeNull();
      for (let n = 1; n < LIMITS.groupSendsPerDay; n++) await newEvening(id, n % 2 ? HOST : ANNA);

      const spy = jest.spyOn(Tasting, 'create').mockRejectedValueOnce(new Error('the database is away'));
      expect((await api('POST', '', HOST, { group: id })).status).toBe(500);
      spy.mockRestore();

      const both = await Promise.all([HOST, ANNA].map((user) => api('POST', '', user, { group: id })));
      expect(both.map((res) => res.status).sort()).toEqual([201, 429]);
      expect(both.find((res) => res.status === 429).body).toMatchObject({ code: 'tasting_group_sends', max: LIMITS.groupSendsPerDay });
      expect(await Tasting.countDocuments({ group: id })).toBe(LIMITS.groupSendsPerDay);
      // Deleting one does not make room for the next; another day does.
      const last = await Tasting.findOne({ group: id, host: HOST }).lean();
      await api('DELETE', `/${last._id}`, HOST);
      expect((await api('POST', '', HOST, { group: id })).status).toBe(429);
      await TastingGroup.updateOne({ _id: id }, { $set: { 'sends.day': '2026-01-01' } });
      expect((await api('POST', '', HOST, { group: id })).status).toBe(201);
      expect((await stored(id)).sends.count).toBe(1);
    });

    test('two who start the first one of the day at the same moment are both counted', async () => {
      const id = await newGroup();
      await Promise.all([HOST, ANNA].map((user) => newEvening(id, user)));
      expect((await stored(id)).sends.count).toBe(2);
    });
  });

  describe('a seat of one\'s own', () => {
    test('a member takes one in a planned or running tasting of the group and sees letters only', async () => {
      const id = await newGroup();
      const evening = await newEvening(id, HOST, { mode: 'blind', wines: [{ wineId: String(CHABLIS), vintage: '2020' }, { name: 'Mystery Rioja' }] });
      await groupApi('POST', `/${id}/invitations`, HOST, { userIds: [String(CARL)] });
      await groupApi('POST', `/${id}/respond`, CARL, { accept: true });

      // Carl joined the group after the invitations; Ben says no, and can come after all.
      expect((await api('POST', `/${evening}/seat`, CARL)).body.tasting).toMatchObject({ me: { role: 'taster', state: 'joined' }, glasses: null });
      await api('POST', `/${evening}/respond`, BEN, { accept: false });
      await api('POST', `/${evening}/start`, HOST);
      const ben = (await api('POST', `/${evening}/seat`, BEN)).body;
      expect(ben.tasting.glasses.map((glass) => [glass.letter, glass.wine])).toEqual([['A', null], ['B', null]]);
      expect(JSON.stringify(ben)).not.toMatch(/Chablis|Rioja|Dauvissat/);
      // Anna's invitation becomes a seat, and a second tap finds the first one's.
      await api('POST', `/${evening}/seat`, ANNA);
      const { version } = await Tasting.findById(evening).lean();
      expect((await api('POST', `/${evening}/seat`, ANNA)).body.already).toBe(true);
      const { tasters, version: after } = await Tasting.findById(evening).lean();
      expect(after).toBe(version);
      expect(tasters.map((taster) => [String(taster.user), taster.state])).toEqual([HOST, ANNA, BEN, CARL].map((user) => [String(user), 'joined']));
    });

    test('two taps at once take one seat', async () => {
      const id = await newGroup();
      const evening = await newEvening(id);
      await Tasting.updateOne({ _id: evening }, { $pull: { tasters: { user: ANNA } } });
      const both = await Promise.all([1, 2].map(() => api('POST', `/${evening}/seat`, ANNA)));
      expect(both.map((res) => res.status)).toEqual([200, 200]);
      expect((await Tasting.findById(evening).lean()).tasters.filter((taster) => String(taster.user) === String(ANNA))).toHaveLength(1);
    });

    test('a revealed or a closed one refuses, a full one says so, and to anyone not in the group it is not there', async () => {
      const id = await newGroup({ joined: [ANNA], invited: [BEN] });
      const evening = await newEvening(id, HOST, { wines: [{ name: 'One' }] });
      await Tasting.updateOne({ _id: evening }, { $pull: { tasters: { user: ANNA } } });
      for (const user of [BEN, OUTSIDER]) expect(await api('POST', `/${evening}/seat`, user)).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
      expect((await api('POST', `/${await newTasting()}/seat`, ANNA)).body.code).toBe('tasting_not_found');

      const people = await crowd(LIMITS.tasters - 1);
      await Tasting.updateOne({ _id: evening }, { $push: { tasters: { $each: people.map((user) => ({ user, role: 'taster', state: 'joined', joinedAt: new Date() })) } } });
      expect(await api('POST', `/${evening}/seat`, ANNA)).toMatchObject({ status: 409, body: { code: 'tasting_full' } });
      await Tasting.updateOne({ _id: evening }, { $pull: { tasters: { user: { $in: people } } } });

      await api('POST', `/${evening}/start`, HOST);
      await api('POST', `/${evening}/reveal`, HOST, { all: true });
      expect((await api('POST', `/${evening}/seat`, ANNA)).body.code).toBe('tasting_not_running');
      await api('POST', `/${evening}/close`, HOST);
      expect((await api('POST', `/${evening}/seat`, ANNA)).body.code).toBe('tasting_closed');
    });

    test('a seat that was asked for while the tasting left the group is not taken', async () => {
      const id = await newGroup();
      const evening = await newEvening(id);
      await Tasting.updateOne({ _id: evening }, { $pull: { tasters: { user: ANNA } } });
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('PUT', `/${evening}/group`, HOST, { group: null }), (filter) => 'group' in filter && 'tasters.user' in filter);
      expect((await api('POST', `/${evening}/seat`, ANNA)).body.code).toBe('tasting_not_found');
      expect(waylaid.used).toBe(true);
      expect((await Tasting.findById(evening).lean()).tasters.map((taster) => String(taster.user))).not.toContain(String(ANNA));
    });

    test('being in a group opens no tasting: a member who was not at an evening cannot read it, and its row on the page is no link', async () => {
      const id = await newGroup();
      const evening = await newEvening(id, HOST, { mode: 'open', place: 'Storgatan 5', wines: [{ wineId: String(CHABLIS) }] });
      await api('POST', `/${evening}/respond`, BEN, { accept: true });
      await Tasting.updateOne({ _id: evening }, { $pull: { tasters: { user: ANNA } } });
      await api('POST', `/${evening}/start`, HOST);
      for (const [user, score] of [[HOST, 88], [BEN, 90]]) await api('PUT', `/${evening}/entries/A`, user, { score, note: 'quince' });
      await api('POST', `/${evening}/close`, HOST);
      expect((await api('GET', `/${evening}`, ANNA)).status).toBe(404);
      const [row] = (await page(id, ANNA)).history.rows;
      expect(row).toMatchObject({ mine: null, canJoin: false, host: { name: 'Hanna Host' }, winners: [{ wine: { name: 'Chablis Les Clos', producer: 'Dauvissat', wineId: String(CHABLIS) }, average: 89, scale: '100' }] });
      expect(JSON.stringify(await page(id, ANNA))).not.toMatch(/Storgatan|quince/);
      expect((await page(id, BEN)).history.rows[0].mine).toBe('joined');
    });
  });

  describe('running the group', () => {
    test('the organiser gives it another name, which the open tastings show at once and the closed ones when they are next read', async () => {
      const id = await newGroup();
      const [open, closed] = [await newEvening(id), await newEvening(id, HOST, { wines: [{ name: 'One' }] })];
      await api('POST', `/${closed}/close`, HOST);
      const versions = async () => (await Tasting.find({ _id: { $in: [open, closed] } }).sort({ createdAt: 1 }).lean()).map((tasting) => tasting.version);
      const before = await versions();
      expect((await groupApi('PATCH', `/${id}`, ANNA, { name: 'Mine' })).body.code).toBe('tasting_group_owner_only');
      expect((await groupApi('PATCH', `/${id}`, HOST, { name: 'Wednesday Club' })).body.group.name).toBe('Wednesday Club');
      expect(await versions()).toEqual([before[0] + 1, before[1]]);
      for (const evening of [open, closed]) expect((await api('GET', `/${evening}`, HOST)).body.tasting.group.name).toBe('Wednesday Club');
      // The same name again is no change.
      logAudit.mockClear();
      expect((await groupApi('PATCH', `/${id}`, HOST, { name: 'Wednesday Club' })).body.already).toBe(true);
      expect(await versions()).toEqual([before[0] + 1, before[1]]);
      expect(logAudit).not.toHaveBeenCalled();
    });

    test('two hand-overs at once leave exactly one organiser, and the organiser cannot leave or be removed before', async () => {
      const id = await newGroup();
      const [hanna, anna, ben] = await Promise.all([HOST, ANNA, BEN].map((user) => memberId(id, user)));
      expect((await groupApi('DELETE', `/${id}/me`, HOST)).body.error).toMatch(/hand it on or delete it/);
      expect((await groupApi('DELETE', `/${id}/members/${hanna}`, HOST)).status).toBe(400);
      expect((await groupApi('PUT', `/${id}/owner`, HOST, { memberId: hanna })).body.already).toBe(true);

      const both = await Promise.all([anna, ben].map((row) => groupApi('PUT', `/${id}/owner`, HOST, { memberId: row })));
      expect(both.map((res) => res.status).sort()).toEqual([200, 403]);
      const { owner, members } = await stored(id);
      expect([String(ANNA), String(BEN)]).toContain(String(owner));
      expect(members.map((row) => row.state)).toEqual(['joined', 'joined', 'joined']);
      // Who organised it is a member like the others now.
      expect((await page(id, HOST)).can).toEqual({ startTasting: true, leave: true });
      expect((await groupApi('DELETE', `/${id}`, HOST)).body.code).toBe('tasting_group_owner_only');
      expect((await groupApi('DELETE', `/${id}/me`, HOST)).body).toEqual({ left: true });
    });

    test('the group is handed to nobody who has not joined, or who leaves in the same moment', async () => {
      const id = await newGroup({ joined: [ANNA], invited: [BEN] });
      expect((await groupApi('PUT', `/${id}/owner`, HOST, { memberId: await memberId(id, BEN) })).status).toBe(400);
      expect((await groupApi('PUT', `/${id}/owner`, HOST, { memberId: String(oid()) })).body.code).toBe('tasting_group_changed');
      beforeNextWrite('findOneAndUpdate', () => TastingGroup.updateOne({ _id: id }, { $pull: { members: { user: ANNA } } }), (filter) => 'owner' in filter, TastingGroup);
      expect((await groupApi('PUT', `/${id}/owner`, HOST, { memberId: await memberId(id, ANNA) })).body.code).toBe('tasting_group_changed');
      expect(String((await stored(id)).owner)).toBe(String(HOST));
    });

    test('a member who leaves just as the group is handed to them stays: a group is never without its organiser', async () => {
      const id = await newGroup();
      const anna = await memberId(id, ANNA);
      beforeNextWrite('findOneAndUpdate', () => TastingGroup.updateOne({ _id: id }, { $set: { owner: ANNA } }), (filter) => 'members' in filter, TastingGroup);
      expect(await groupApi('DELETE', `/${id}/me`, ANNA)).toMatchObject({ status: 400, body: { error: expect.stringMatching(/organiser cannot leave/) } });
      expect(await memberId(id, ANNA)).toBe(anna);
    });

    test('removing a member, and leaving, change no tasting; an invitation can be taken back', async () => {
      const id = await newGroup({ joined: [ANNA, BEN], invited: [CARL] });
      const evening = await newEvening(id, ANNA, { wines: [{ name: 'One' }] });
      await api('POST', `/${evening}/respond`, BEN, { accept: true });
      await api('POST', `/${evening}/start`, ANNA);
      await api('PUT', `/${evening}/entries/A`, BEN, { score: 90 });
      const before = await Tasting.findById(evening).lean();

      expect((await groupApi('DELETE', `/${id}/members/${await memberId(id, BEN)}`, ANNA)).body.code).toBe('tasting_group_owner_only');
      expect((await groupApi('DELETE', `/${id}/members/${await memberId(id, BEN)}`, HOST)).body.group.members.map((row) => row.name)).toEqual(['Hanna Host', 'Anna', 'Carl']);
      expect((await groupApi('DELETE', `/${id}/members/${await memberId(id, CARL)}`, HOST)).status).toBe(200);
      expect((await groupApi('DELETE', `/${id}/me`, ANNA)).body).toEqual({ left: true });
      expect((await stored(id)).members).toHaveLength(1);
      expect(await Tasting.findById(evening).lean()).toEqual(before);
      // They are at the table as before, and the group is not theirs to read.
      expect((await api('GET', `/${evening}`, BEN)).body.tasting.group).toEqual({ name: 'Tuesday Club' });
      expect((await groupApi('GET', `/${id}`, BEN)).status).toBe(404);
      expect((await page(id, HOST)).history.rows[0].host).toBeNull();
      expect((await groupApi('DELETE', `/${id}/me`, ANNA)).body.code).toBe('tasting_group_not_found');
    });

    test('the host files a tasting into a group they are in and takes it out again; the organiser takes any out', async () => {
      const id = await newGroup({ joined: [ANNA], invited: [BEN] });
      const annas = (await api('POST', '', ANNA, { name: 'Anna\'s own' })).body.tasting.id;
      const put = (as, group, tasting = annas) => api('PUT', `/${tasting}/group`, as, { group });
      expect((await put(ANNA, id)).body.tasting.group).toEqual({ id, name: 'Tuesday Club' });
      const { version, tasters } = await Tasting.findById(annas).lean();
      expect(tasters).toHaveLength(1);
      expect((await put(ANNA, id)).body.already).toBe(true);
      expect((await Tasting.findById(annas).lean()).version).toBe(version);
      expect((await put(HOST, null)).body.code).toBe('tasting_not_found');
      expect((await put(ANNA, null)).body.tasting).toMatchObject({ group: null, can: { makeGroup: true } });
      expect((await put(ANNA, null)).body.already).toBe(true);
      expect((await put(ANNA, undefined)).status).toBe(400);
      // Not a group they are not in, or have not said yes to.
      const bens = (await api('POST', '', BEN, { name: 'Ben\'s own' })).body.tasting.id;
      expect((await put(BEN, id, bens)).body.code).toBe('tasting_not_joined');
      expect((await put(ANNA, String(oid()))).body.code).toBe('tasting_group_not_found');

      await put(ANNA, id);
      expect((await groupApi('DELETE', `/${id}/tastings/${annas}`, ANNA)).body.code).toBe('tasting_group_owner_only');
      expect((await groupApi('DELETE', `/${id}/tastings/${annas}`, HOST)).body.group.history.rows).toEqual([]);
      // Taken out already, in no group, or no tasting at all: the same answer.
      for (const other of [annas, bens, String(oid()), 'x']) expect((await groupApi('DELETE', `/${id}/tastings/${other}`, HOST)).body.code).toBe('tasting_not_found');
      expect((await Tasting.findById(annas).lean()).group).toBeNull();
    });

    test('deleting the group leaves its tastings whole and in no group; a pointer to a group that is gone reads as none, and the daily job clears it', async () => {
      const id = await newGroup();
      const evening = await newEvening(id);
      const { group: _group, version, updatedAt: _at, ...before } = await Tasting.findById(evening).lean();
      expect((await groupApi('DELETE', `/${id}`, HOST)).body).toEqual({ deleted: true });
      expect(await stored(id)).toBeNull();
      const after = await Tasting.findById(evening).lean();
      expect(after).toMatchObject({ ...before, group: null, version: version + 1 });

      // One whose deletion was cut short.
      await Tasting.updateOne({ _id: evening }, { $set: { group: oid() } });
      expect((await api('GET', `/${evening}`, HOST)).body.tasting).toMatchObject({ group: null, can: { makeGroup: true } });
      const other = await newGroup({ name: 'Another' });
      const kept = await newEvening(other);
      expect(await runTastingRetention()).toMatchObject({ groupPointers: 1 });
      expect((await Tasting.findById(evening).lean()).group).toBeNull();
      expect(String((await Tasting.findById(kept).lean()).group)).toBe(other);
    });

    test('a group can be made of a tasting whose group is gone', async () => {
      const evening = await newTasting();
      await Tasting.updateOne({ _id: evening }, { $set: { group: oid() } });
      expect((await groupApi('POST', '', HOST, { fromTasting: evening })).status).toBe(201);
    });
  });

  describe('its page', () => {
    test('the history comes in pages, the newest evening first, and the winners of the older ones are named too', async () => {
      const id = await newGroup();
      const count = 5;
      await Tasting.insertMany(Array.from({ length: count }, (_, n) => ({
        host: HOST, name: `Evening ${n}`, group: id, status: 'closed', startedAt: new Date(2026, 0, n + 1), date: new Date(2026, 0, n + 1, 19), closedAt: new Date(2026, 0, n + 1, 23),
        tasters: [{ user: HOST, role: 'host', state: 'joined', joinedAt: new Date() }],
        wines: [{ letter: 'A', bag: 1, label: { name: `Wine ${n}` }, revealedAt: new Date(), result: { average: 80 + n, count: 3, spread: 1, low: 79, high: 90, rank: 1 } }],
      })));
      const first = (await groupApi('GET', `/${id}?limit=2`, ANNA)).body.group;
      expect(first.history).toMatchObject({ page: 1, pages: 3, rows: [{ name: 'Evening 4' }, { name: 'Evening 3' }] });
      const third = (await groupApi('GET', `/${id}?limit=2&page=3`, ANNA)).body.group;
      expect(third.history.rows).toMatchObject([{ name: 'Evening 0', winners: [{ wine: { name: 'Wine 0' }, average: 80 }] }]);
      // Past the end is the last page, and the tables are of the group whatever page is read.
      expect((await groupApi('GET', `/${id}?limit=2&page=99`, ANNA)).body.group.history.page).toBe(3);
      expect(third.best.map((row) => row.average)).toEqual([84, 83, 82, 81, 80]);
      expect((await groupApi('GET', `/${id}?limit=9999`, ANNA)).body.group.history.rows).toHaveLength(count);
      expect((await groupApi('GET', '', ANNA)).body.groups[0]).toMatchObject({ members: 3, tastings: count, last: new Date(2026, 0, count, 19).toISOString() });
    });

    test('the evenings of a group are found by their own index', async () => {
      const id = await newGroup();
      await newEvening(id);
      const { queryPlanner } = await Tasting.find({ group: id }).sort({ createdAt: -1 }).explain();
      expect(JSON.stringify(queryPlanner.winningPlan)).toContain('group_1_createdAt_-1');
    });

    test('an invitation is listed before the groups one is in, and those by their newest tasting', async () => {
      const [quiet, busy] = [await newGroup({ name: 'Quiet' }), await newGroup({ name: 'Busy' })];
      await newEvening(quiet, HOST, { date: '2027-01-01T19:00:00Z' });
      await newEvening(busy, HOST, { date: '2027-02-01T19:00:00Z' });
      await newGroup({ name: 'Asked', joined: [], invited: [ANNA] });
      const { groups, truncated } = (await groupApi('GET', '', ANNA)).body;
      expect(groups.map((group) => [group.name, group.state])).toEqual([['Asked', 'invited'], ['Busy', 'joined'], ['Quiet', 'joined']]);
      expect(truncated).toBe(false);
      expect(GROUP.listed).toBeGreaterThan(groups.length);
    });
  });

  describe('what is kept', () => {
    const entryOf = (model) => require('./userDataRegistry').REGISTRY.find((entry) => entry.model === model);
    const erase = async (user) => { for (const model of [Tasting, TastingGroup]) await entryOf(model).purge({ userId: String(user) }); };
    /** Give the members' joining days an order. */
    const joinedInOrder = async (id, users) => {
      for (const [n, user] of users.entries()) await TastingGroup.updateOne({ _id: id, 'members.user': user }, { $set: { 'members.$.joinedAt': new Date(2026, 0, n + 1) } });
    };

    test('erasure: a member\'s row goes, whatever its state', async () => {
      const [gone, asked] = await crowd(2);
      const id = await newGroup({ joined: [ANNA, gone], invited: [asked] });
      for (const user of [gone, asked]) await erase(user);
      const group = await stored(id);
      expect(group.members.map((row) => String(row.user))).toEqual([String(HOST), String(ANNA)]);
      expect(String(group.owner)).toBe(String(HOST));
    });

    test('erasure: an organiser\'s group passes to the member who has been in it longest, and the evening they hosted passes on marked as inherited, credited to nobody', async () => {
      const [leaving] = await crowd(1);
      const { _id } = await TastingGroup.create({ name: 'Theirs', owner: leaving, members: rowsFor([leaving, BEN, ANNA]) });
      await joinedInOrder(_id, [leaving, ANNA, BEN]);
      const evening = await newEvening(String(_id), leaving, { wines: [{ name: 'One' }] });
      for (const user of [ANNA, BEN]) await api('POST', `/${evening}/respond`, user, { accept: true });
      await api('POST', `/${evening}/start`, leaving);
      await api('POST', `/${evening}/close`, leaving);
      await erase(leaving);

      const group = await stored(_id);
      expect(String(group.owner)).toBe(String(ANNA));
      expect(group.members.map((row) => String(row.user)).sort()).toEqual([ANNA, BEN].map(String).sort());
      const tasting = await Tasting.findById(evening).lean();
      expect(tasting).toMatchObject({ hostInherited: true, group: _id });
      const view = await page(_id, ANNA);
      expect(view.history.rows[0].host).toBeNull();
      expect(view.members.map((row) => [row.name, row.hosted, row.tastings])).toEqual([['Anna', 0, 1], ['Ben', 0, 1]]);
      const { exportFragment } = entryOf(Tasting);
      const exported = async (user) => (await exportFragment({ userId: String(user), truncated: {} })).tastings[0];
      expect(await exported(tasting.host)).toMatchObject({ hostedByMe: true, hostInherited: true });
      // Of who is not its host the export says it no more than their screen does.
      expect(await exported([ANNA, BEN].find((user) => String(user) !== String(tasting.host)))).not.toHaveProperty('hostInherited');
    });

    test('erasure: with nobody else in it the group goes, and its tastings are in none; an heir who leaves in the same moment is passed over', async () => {
      const [leaving, other] = await crowd(2);
      const [alone, both] = await Promise.all([
        TastingGroup.create({ name: 'Alone', owner: leaving, members: [...rowsFor([leaving]), ...rowsFor([ANNA], 'invited')] }),
        TastingGroup.create({ name: 'Both', owner: leaving, members: rowsFor([leaving, ANNA, BEN]) }),
      ]);
      await joinedInOrder(both._id, [leaving, ANNA, BEN]);
      const evening = (await api('POST', '', other, { name: 'Somebody else\'s' })).body.tasting.id;
      await Tasting.updateOne({ _id: evening }, { $set: { group: alone._id } });
      const waylaid = beforeNextWrite('updateOne', () => TastingGroup.collection.updateOne({ _id: both._id }, { $pull: { members: { user: ANNA } } }), (filter) => 'owner' in filter, TastingGroup);
      await erase(leaving);
      expect(waylaid.used).toBe(true);
      expect(await stored(alone._id)).toBeNull();
      expect((await Tasting.findById(evening).lean()).group).toBeNull();
      const { owner, members } = await stored(both._id);
      expect(String(owner)).toBe(String(BEN));
      expect(members.map((row) => String(row.user))).toEqual([String(BEN)]);
    });

    test('the export holds the member\'s own row in each group, and no other member\'s name or account', async () => {
      const id = await newGroup({ joined: [ANNA], invited: [BEN] });
      const read = async (user) => (await entryOf(TastingGroup).exportFragment({ userId: String(user), truncated: {} })).tastingGroups;
      expect(await read(ANNA)).toEqual([{ name: 'Tuesday Club', state: 'joined', organiser: false, invitedAt: expect.any(Date), joinedAt: expect.any(Date), declinedAt: null, createdAt: expect.any(Date) }]);
      expect(await read(HOST)).toMatchObject([{ state: 'joined', organiser: true, invitedAt: null }]);
      await groupApi('POST', `/${id}/respond`, BEN, { accept: false });
      expect(await read(BEN)).toMatchObject([{ state: 'declined', declinedAt: expect.any(Date), joinedAt: null }]);
      const text = JSON.stringify(await read(ANNA));
      for (const other of ['Hanna', 'Ben', String(HOST), String(BEN), String(ANNA)]) expect(text).not.toContain(other);
      expect(await read(OUTSIDER)).toEqual([]);
    });

    test('unanswered and declined invitations are deleted after 90 days, and can then be sent again; members stay', async () => {
      const id = await newGroup({ joined: [ANNA], invited: [BEN, CARL] });
      await groupApi('POST', `/${id}/respond`, CARL, { accept: false });
      await TastingGroup.updateOne({ _id: id }, { $set: { 'members.$[].invitedAt': new Date(Date.now() - 2 * DAY) } });
      // Carl said no two days after he was asked: his row goes two days after Ben's.
      expect(await runTastingRetention({ now: Date.now() + (GROUP_INVITE_RETENTION_DAYS - 3) * DAY })).toMatchObject({ groupInvitations: 0 });
      logAudit.mockClear();
      expect(await runTastingRetention({ now: Date.now() + (GROUP_INVITE_RETENTION_DAYS - 1) * DAY })).toMatchObject({ groupInvitations: 1 });
      expect((await stored(id)).members.map((row) => [String(row.user), row.state])).toEqual([[String(HOST), 'joined'], [String(ANNA), 'joined'], [String(CARL), 'declined']]);
      expect(logAudit.mock.calls).toEqual([[null, 'tasting.group.invitations.expire', { type: 'tasting_group', id: expect.anything() }, { rows: 1, via: 'retention' }]]);
      expect(await runTastingRetention({ now: Date.now() + (GROUP_INVITE_RETENTION_DAYS + 1) * DAY })).toMatchObject({ groupInvitations: 1 });
      expect((await groupApi('POST', `/${id}/invitations`, HOST, { userIds: [BEN, CARL].map(String) })).body.invited).toBe(2);
    });

    test('every change writes one audit row about the group or the tasting, and none holds the group\'s name, a person\'s name or an account id', async () => {
      const evening = await newTasting({ name: 'Barolo night' });
      await api('POST', '/join', ANNA, { code: await openLink(evening) });
      logAudit.mockClear();
      const id = (await groupApi('POST', '', HOST, { fromTasting: evening, name: 'Tuesday Club' })).body.group.id;
      await groupApi('POST', `/${id}/respond`, ANNA, { accept: true });
      await groupApi('POST', `/${id}/invitations`, HOST, { userIds: [BEN, CARL].map(String) });
      await groupApi('POST', `/${id}/respond`, BEN, { accept: false });
      await groupApi('PATCH', `/${id}`, HOST, { name: 'Wednesday Club' });
      await groupApi('DELETE', `/${id}/members/${await memberId(id, CARL)}`, HOST);
      await groupApi('DELETE', `/${id}/tastings/${evening}`, HOST);
      await api('PUT', `/${evening}/group`, HOST, { group: id });
      await groupApi('PUT', `/${id}/owner`, HOST, { memberId: await memberId(id, ANNA) });
      await groupApi('DELETE', `/${id}/me`, HOST);
      await groupApi('DELETE', `/${id}`, ANNA);
      const rows = logAudit.mock.calls.map(([, action, resource, detail]) => ({ action, resource, detail }));
      expect(rows.map((row) => [row.action, row.resource.type])).toEqual([
        ['tasting.group.create', 'tasting_group'], ['tasting.group.accept', 'tasting_group'], ['tasting.group.invite', 'tasting_group'], ['tasting.group.decline', 'tasting_group'],
        ['tasting.group.update', 'tasting_group'], ['tasting.group.member.remove', 'tasting_group'], ['tasting.group.tasting.remove', 'tasting_group'], ['tasting.group.set', 'tasting'],
        ['tasting.group.owner', 'tasting_group'], ['tasting.group.leave', 'tasting_group'], ['tasting.group.delete', 'tasting_group'],
      ]);
      expect(rows.every((row) => mongoose.isValidObjectId(String(row.resource.id)) && row.detail.via === 'rest')).toBe(true);
      const details = JSON.stringify(rows.map((row) => row.detail));
      for (const secret of ['Club', 'Barolo', ...NAMES, ...[HOST, ANNA, BEN, CARL].map(String)]) expect(details).not.toContain(secret);
    });
  });
});
