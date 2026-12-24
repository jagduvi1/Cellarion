/**
 * What a tasting group must not let happen, against a REAL MongoDB: somebody
 * reads an evening they missed, comes back in after the host took them out, is
 * named to the organiser from a table the organiser was not at, or is asked
 * again and again; a host's prices are shown because another host showed theirs;
 * a change of the group moves a clock of its tastings; two people take one seat.
 *
 * WHY THIS TEST EXISTS:
 * An evening started from a group seats every member as invited, so what was an
 * exception in a tasting (an invitation nobody answered) is the ordinary case
 * there. What a group does when it is asked properly is
 * services/tastingGroupOps.mongo.test.js.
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
jest.mock('./tastingNotify', () => jest.requireActual('../routes/tastings.mongo.fixtures')
  .notifyThatCanBeAwaited(jest.requireActual('./tastingNotify')));

const { tastingSuite } = require('../routes/tastings.mongo.fixtures');
const { groupHelpers } = require('../routes/tastingGroups.mongo.fixtures');
const { logAudit } = require('./audit');
const { createNotifications } = require('./notifications');
const { LIMITS, GROUP_INVITE_RETENTION_DAYS } = require('../config/tastings');

jest.setTimeout(120000);

const DAY = 24 * 60 * 60 * 1000;
const suite = tastingSuite('cellarion_contract_tastings_group_guards');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingGroupGuards.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('what a tasting group must not let happen (real MongoDB)', () => {
  const {
    oid, api, guestApi, groupApi, raw, HOST, ANNA, BEN, CARL, OUTSIDER, BOTTLE, BAROLO, CHABLIS, newTasting, openLink, joinGuest, settle, beforeNextWrite, clearTastings,
  } = suite;
  const { stored, rowOf, memberId, page, newGroup, newEvening, crowd, rowsFor } = groupHelpers(suite);

  let Tasting; let TastingGroup; let TastingInviteBudget; let Notification; let runTastingRetention;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting, TastingGroup, TastingInviteBudget } = suite.models);
    Notification = require('../models/Notification');
    await TastingGroup.syncIndexes();
    ({ runTastingRetention } = require('./tastingRetentionJob'));
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => Promise.all([TastingGroup.deleteMany({}), Notification.deleteMany({})]));

  const tasting = (id) => Tasting.findById(id).lean();
  const seatOf = async (id, user) => (await tasting(id)).tasters.find((row) => String(row.user) === String(user)) || null;
  const accept = (id, user) => api('POST', `/${id}/respond`, user, { accept: true });
  const rowOnPage = async (group, evening, as) => (await page(group, as)).history.rows.find((row) => row.id === evening);
  const erase = async (user) => {
    const { REGISTRY } = require('./userDataRegistry');
    for (const model of [Tasting, TastingGroup]) await REGISTRY.find((entry) => entry.model === model).purge({ userId: String(user) });
  };
  const exportOf = (model, user) => require('./userDataRegistry').REGISTRY.find((entry) => entry.model === model).exportFragment({ userId: String(user), truncated: {} });

  describe('an evening one missed', () => {
    /** An evening at Hanna's home that Ben came to and scored, Anna never answered and Carl said no to; not revealed yet. */
    const missedByAnna = async () => {
      const group = await newGroup({ joined: [ANNA, BEN, CARL] });
      const id = await newEvening(group, HOST, { mode: 'blind', place: 'Storgatan 5', wines: [{ name: 'One' }, { name: 'Two' }] });
      await accept(id, BEN);
      await api('POST', `/${id}/respond`, CARL, { accept: false });
      await api('POST', `/${id}/start`, HOST);
      for (const [user, score] of [[HOST, 88], [BEN, 77]]) await api('PUT', `/${id}/entries/A`, user, { score, note: 'quince' });
      return { group, id };
    };

    test('a member who never answered cannot come in once every wine is revealed, and is not offered to', async () => {
      const { group, id } = await missedByAnna();
      expect((await api('GET', `/${id}`, ANNA)).body.tasting.can.respond).toBe(true);
      await api('POST', `/${id}/reveal`, HOST, { all: true });

      const res = await accept(id, ANNA);
      expect(res).toMatchObject({ status: 409, body: { code: 'tasting_not_running' } });
      expect((await seatOf(id, ANNA)).state).toBe('invited');
      const now = (await api('GET', `/${id}`, ANNA)).body.tasting;
      expect(now).toMatchObject({ can: { respond: false }, glasses: null, me: { state: 'invited' } });
      expect(JSON.stringify([res.body, now])).not.toContain('quince');
      // Nor is it an invitation in their list, or a link on the group's page.
      expect((await api('GET', '', ANNA)).body.tastings).toEqual([]);
      expect(await rowOnPage(group, id, ANNA)).toMatchObject({ status: 'revealed', mine: null, canJoin: false });
      // Who was at the table has it in both.
      expect((await api('GET', '', BEN)).body.tastings.map((row) => row.id)).toEqual([id]);
      expect((await rowOnPage(group, id, BEN)).mine).toBe('joined');
    });

    test('a yes that lands just after the last reveal lets nobody in; two at once before it are one seat', async () => {
      const { id } = await missedByAnna();
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { all: true }), (filter) => (filter.$and || []).some((clause) => clause.tasters?.$elemMatch?.state === 'invited'));
      expect(await accept(id, ANNA)).toMatchObject({ status: 409, body: { code: 'tasting_not_running' } });
      expect(waylaid.used).toBe(true);
      expect((await seatOf(id, ANNA)).state).toBe('invited');

      const other = await newEvening(await newGroup({ name: 'Another' }));
      const both = await Promise.all([1, 2].map(() => accept(other, ANNA)));
      expect(both.map((res) => [res.status, res.body.tasting?.me.state])).toEqual([[200, 'joined'], [200, 'joined']]);
    });

    test('nobody is invited to a tasting that is revealed, since nobody could come: nothing is sent, and the day\'s invitations are not touched', async () => {
      const { id } = await missedByAnna();
      expect((await api('GET', `/${id}`, HOST)).body.tasting.can.invite).toBe(true);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      await settle();
      createNotifications.mockClear();
      expect((await api('GET', `/${id}`, HOST)).body.tasting.can.invite).toBe(false);
      const { batches } = await TastingInviteBudget.findOne({ user: HOST }).lean();
      expect(await api('POST', `/${id}/invitations`, HOST, { userIds: [String(OUTSIDER)] })).toMatchObject({ status: 409, body: { code: 'tasting_not_running' } });
      await settle();
      expect(createNotifications).not.toHaveBeenCalled();
      expect((await TastingInviteBudget.findOne({ user: HOST }).lean()).batches).toEqual(batches);
    });

    test('an invitation nobody answered, and a no, are deleted when the tasting closes: it cannot be opened, its place is not read, and nothing of it is left to them', async () => {
      const { group, id } = await missedByAnna();
      await api('POST', `/${id}/close`, HOST);
      expect((await tasting(id)).tasters.map((row) => [String(row.user), row.state])).toEqual([[String(HOST), 'joined'], [String(BEN), 'joined']]);
      for (const user of [ANNA, CARL]) {
        expect(await api('GET', `/${id}`, user)).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
        expect((await api('POST', `/${id}/respond`, user, { accept: true })).status).toBe(404);
        expect((await api('GET', '', user)).body.tastings).toEqual([]);
        expect(await rowOnPage(group, id, user)).toMatchObject({ status: 'closed', mine: null, canJoin: false });
        expect(JSON.stringify(await page(group, user))).not.toContain('Storgatan');
        expect((await exportOf(Tasting, user)).tastings).toEqual([]);
      }
      // What the table did is as it was.
      expect((await tasting(id)).entries.map((entry) => entry.score)).toEqual([88, 77]);
      expect((await api('GET', `/${id}`, BEN)).body.tasting.place).toBe('Storgatan 5');
    });

    test('so they are where the daily job closes the tasting', async () => {
      const { id } = await missedByAnna();
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(await runTastingRetention({ now: Date.now() + 8 * DAY })).toMatchObject({ closed: 1 });
      expect((await tasting(id)).tasters.map((row) => String(row.user))).toEqual([HOST, BEN].map(String));
    });
  });

  test('a host\'s prices are not shown because the host before them showed theirs; what they chose themselves is copied', async () => {
    const group = await newGroup();
    const first = await newEvening(group, HOST, { mode: 'open', showPrices: true, currency: 'SEK' });

    // Anna has not chosen it: her guest reads no price.
    const annas = await newEvening(group, ANNA, { wines: [{ name: 'Hers' }] });
    expect(await tasting(annas)).toMatchObject({ mode: 'open', currency: 'SEK', showPrices: false });
    await Tasting.updateOne({ _id: annas }, { $set: { 'wines.0.answer.price': 600, 'wines.0.answer.currency': 'SEK' } });
    const { guestKey } = await joinGuest(await openLink(annas, ANNA), 'Carla');
    await api('POST', `/${annas}/start`, ANNA);
    await api('POST', `/${annas}/reveal`, ANNA, { all: true });
    expect(JSON.stringify((await guestApi('GET', `/${annas}`, guestKey)).body)).not.toMatch(/\b600\b/);
    // Nor is it where the evening it is made from is named, or came to its host with somebody's account.
    expect((await tasting(await newEvening(group, ANNA, { copyFrom: first }))).showPrices).toBe(false);
    const inherited = await newEvening(group, HOST, { copyFrom: first, wines: [{ bottleId: String(BOTTLE) }] });
    expect((await tasting(inherited)).showPrices).toBe(true);
    await Tasting.updateOne({ _id: inherited }, { $set: { hostInherited: true } });
    expect((await tasting(await newEvening(group, HOST, { copyFrom: inherited }))).showPrices).toBe(false);
    // Asked for it is theirs.
    expect((await tasting(await newEvening(group, ANNA, { showPrices: true }))).showPrices).toBe(true);
  });

  test('nor because the host before them had the price guessed, which tells it at the reveal whatever the switch says', async () => {
    const group = await newGroup();
    const first = await newEvening(group, ANNA, { mode: 'open', guessFields: [{ field: 'country', points: 5 }, { field: 'price', points: 20 }], currency: 'SEK' });
    const hannas = await newEvening(group, HOST, { wines: [{ bottleId: String(BOTTLE) }] });
    expect((await tasting(hannas)).guessFields).toEqual([{ field: 'country', points: 5 }]);
    const { guestKey } = await joinGuest(await openLink(hannas), 'Carla');
    await api('POST', `/${hannas}/start`, HOST);
    await api('POST', `/${hannas}/reveal`, HOST, { all: true });
    const seen = (await guestApi('GET', `/${hannas}`, guestKey)).body.tasting;
    expect([seen.glasses[0].answer, seen.currency]).toEqual([{ country: expect.objectContaining({ name: 'Italy' }) }, null]);
    // The price as a word of its own: three digits like it stand in an id now and then.
    expect(JSON.stringify(seen)).not.toMatch(/\b600\b/);
    // The one who chose it has it again, and whoever asks for it.
    expect((await tasting(await newEvening(group, ANNA, { copyFrom: first }))).guessFields.map((one) => one.field)).toEqual(['country', 'price']);
    expect((await tasting(await newEvening(group, HOST, { copyFrom: first, guessFields: ['price'] }))).guessFields.map((one) => one.field)).toEqual(['price']);
  });

  describe('whom the organiser is offered to invite', () => {
    const offered = async (group) => (await page(group, HOST)).candidates.map((one) => one.name);

    test('nobody from an evening the organiser is not at: who sits there is not theirs to know', async () => {
      const group = await newGroup();
      const id = await newEvening(group, ANNA);
      await api('POST', '/join', CARL, { code: await openLink(id, ANNA) });
      expect(await offered(group)).toEqual([]);
      await api('POST', `/${id}/respond`, HOST, { accept: false });
      expect(await offered(group)).toEqual([]);
      expect(JSON.stringify(await page(group, HOST))).not.toContain('Carl');
      // At the same table they read his name in the tasting itself.
      await api('POST', `/${id}/seat`, HOST);
      expect(await offered(group)).toEqual(['Carl']);
    });

    test('nobody who has left the group, or was taken out of it: their name is not on its page any more; the organiser can still ask them by name', async () => {
      const group = await newGroup({ joined: [ANNA, BEN] });
      const id = await newEvening(group);
      for (const user of [ANNA, BEN]) await accept(id, user);
      await groupApi('DELETE', `/${group}/me`, ANNA);
      await groupApi('DELETE', `/${group}/members/${await memberId(group, BEN)}`, HOST);
      expect(await offered(group)).toEqual([]);
      expect(JSON.stringify(await page(group, HOST))).not.toMatch(/Anna|Ben/);

      const again = await groupApi('POST', `/${group}/invitations`, HOST, { userIds: [String(ANNA)] });
      expect(again.body).toMatchObject({ invited: 1, skipped: [] });
      await groupApi('POST', `/${group}/respond`, ANNA, { accept: true });
      expect((await page(group, HOST)).members.map((row) => row.name)).toEqual(['Hanna Host', 'Anna']);
    });

    test('that they left is kept as long as a no is, and then neither it nor the evenings from before it name them; an erased account leaves no trace of it', async () => {
      const [gone] = await crowd(1);
      const group = await newGroup({ joined: [ANNA, gone] });
      const id = await newEvening(group);
      for (const user of [ANNA, gone]) await accept(id, user);
      for (const user of [ANNA, gone]) await groupApi('DELETE', `/${group}/me`, user);
      expect((await exportOf(TastingGroup, ANNA)).tastingGroups).toEqual([expect.objectContaining({ name: 'Tuesday Club', state: 'left', organiser: false, leftAt: expect.any(Date) })]);
      await erase(gone);
      expect(JSON.stringify(await stored(group))).not.toContain(String(gone));

      await runTastingRetention({ now: Date.now() + (GROUP_INVITE_RETENTION_DAYS - 1) * DAY });
      expect(JSON.stringify(await stored(group))).toContain(String(ANNA));
      await runTastingRetention({ now: Date.now() + (GROUP_INVITE_RETENTION_DAYS + 1) * DAY });
      expect(JSON.stringify(await stored(group))).not.toContain(String(ANNA));
      expect((await exportOf(TastingGroup, ANNA)).tastingGroups).toEqual([]);
      const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + (GROUP_INVITE_RETENTION_DAYS + 1) * DAY);
      try {
        const { getGroupView } = require('./tastingGroupView');
        expect((await getGroupView(String(HOST), group)).view.candidates).toEqual([]);
      } finally {
        clock.mockRestore();
      }
    });

    test('no demo account, which cannot be in a group', async () => {
      const [demo, member] = await crowd(2);
      await suite.models.Bottle.db.collection('users').updateOne({ _id: demo }, { $set: { isDemo: true } });
      const group = await newGroup();
      const id = await newEvening(group);
      await Tasting.updateOne({ _id: id }, { $push: { tasters: { $each: [demo, member].map((user) => ({ user, role: 'taster', state: 'joined', joinedAt: new Date() })) } } });
      expect(await offered(group)).toEqual([`Crowd ${member}`]);
    });
  });

  describe('a seat through the group', () => {
    test('is not there for a member the host has taken out of the tasting, invited or joined, until the host invites them again', async () => {
      const group = await newGroup();
      const id = await newEvening(group, HOST, { place: 'Storgatan 5' });
      await accept(id, BEN);
      for (const user of [ANNA, BEN]) {
        expect((await api('DELETE', `/${id}/tasters/${(await seatOf(id, user))._id}`, HOST)).status).toBe(200);
        expect(await rowOnPage(group, id, user)).toMatchObject({ mine: null, canJoin: false });
        expect(await api('POST', `/${id}/seat`, user)).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
        expect(await seatOf(id, user)).toBeNull();
      }
      // The host's screen has nobody on it who is not in the tasting.
      expect((await api('GET', `/${id}`, HOST)).body.tasting.tasters.map((row) => row.name)).toEqual(['Hanna Host']);

      // The host has changed their mind: Ben is invited, and after leaving by himself can come back by himself.
      expect((await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] })).body.invited).toBe(1);
      expect((await api('POST', `/${id}/seat`, BEN)).status).toBe(200);
      await api('DELETE', `/${id}/me`, BEN);
      expect((await rowOnPage(group, id, BEN)).canJoin).toBe(true);
      expect((await api('POST', `/${id}/seat`, BEN)).body.tasting.me.state).toBe('joined');
    });

    /** The filter of a yes said through the group (services/tastingGroupSeat). */
    const throughTheGroup = (filter) => (filter.$and || []).some((clause) => 'group' in clause);

    test('taken out just as they take it, they are out', async () => {
      const group = await newGroup();
      const id = await newEvening(group);
      const { _id } = await seatOf(id, ANNA);
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('DELETE', `/${id}/tasters/${_id}`, HOST), throughTheGroup);
      expect((await api('POST', `/${id}/seat`, ANNA)).status).toBe(404);
      expect(waylaid.used).toBe(true);
      expect(await seatOf(id, ANNA)).toBeNull();

      // Carl, who joined the group later, taps twice: he is in by the one, and out again before the other lands.
      await groupApi('POST', `/${group}/invitations`, HOST, { userIds: [String(CARL)] });
      await groupApi('POST', `/${group}/respond`, CARL, { accept: true });
      const between = async () => {
        await api('POST', `/${id}/seat`, CARL);
        await api('DELETE', `/${id}/tasters/${(await seatOf(id, CARL))._id}`, HOST);
      };
      beforeNextWrite('findOneAndUpdate', between, throughTheGroup);
      expect((await api('POST', `/${id}/seat`, CARL)).status).toBe(404);
      expect(await seatOf(id, CARL)).toBeNull();
    });

    test('is not there either for somebody the host took out before the tasting was put in the group', async () => {
      const own = await newTasting({ place: 'Storgatan 5' });
      await api('POST', '/join', ANNA, { code: await openLink(own) });
      await api('DELETE', `/${own}/tasters/${(await seatOf(own, ANNA))._id}`, HOST);
      const group = await newGroup();
      expect((await api('PUT', `/${own}/group`, HOST, { group })).status).toBe(200);
      expect(await rowOnPage(group, own, ANNA)).toMatchObject({ mine: null, canJoin: false });
      const res = await api('POST', `/${own}/seat`, ANNA);
      expect(res).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
      expect(JSON.stringify(res.body)).not.toContain('Storgatan');
      expect(await seatOf(own, ANNA)).toBeNull();
      // Who was never taken out of it comes in as from any evening of the group.
      expect((await api('POST', `/${own}/seat`, BEN)).status).toBe(200);
    });

    test('whom the host took out is noted only while a seat could be had, and goes when the tasting closes or the account does', async () => {
      const [gone] = await crowd(1);
      const own = await newTasting();
      for (const user of [ANNA, gone]) await api('POST', '/join', user, { code: await openLink(own) });
      await api('POST', `/${own}/start`, HOST);
      await api('POST', `/${own}/reveal`, HOST, { all: true });
      await api('DELETE', `/${own}/tasters/${(await seatOf(own, ANNA))._id}`, HOST);
      // Nobody comes in any more, so there is no seat to take back: nothing is kept about her.
      expect(JSON.stringify(await tasting(own))).not.toContain(String(ANNA));

      const group = await newGroup({ joined: [ANNA, gone] });
      const id = await newEvening(group);
      for (const user of [ANNA, gone]) await api('DELETE', `/${id}/tasters/${(await seatOf(id, user))._id}`, HOST);
      expect((await exportOf(Tasting, ANNA)).tastings).toEqual([expect.objectContaining({ name: 'Tuesday Club 1', state: 'removed' })]);
      await erase(gone);
      expect(JSON.stringify(await tasting(id))).not.toContain(String(gone));
      await api('POST', `/${id}/close`, HOST);
      expect(JSON.stringify(await tasting(id))).not.toContain(String(ANNA));
    });

    test('is not there once the tasting\'s host is not in the group any more: whom the group lets in later is not the host\'s guest', async () => {
      const group = await newGroup({ joined: [ANNA, BEN] });
      const id = await newEvening(group, ANNA, { place: 'Annas home 5' });
      await groupApi('DELETE', `/${group}/me`, ANNA);
      await groupApi('POST', `/${group}/invitations`, HOST, { userIds: [String(CARL)] });
      await groupApi('POST', `/${group}/respond`, CARL, { accept: true });
      expect(await rowOnPage(group, id, CARL)).toMatchObject({ mine: null, canJoin: false, host: null });
      const res = await api('POST', `/${id}/seat`, CARL);
      expect(res).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
      expect(JSON.stringify(res.body)).not.toContain('Annas home');
      // Whom she invited herself can still say yes to her.
      expect((await accept(id, BEN)).body.tasting.me.state).toBe('joined');
    });

    test('the last one goes to one of two members who reach for it in the same moment', async () => {
      const group = await newGroup();
      const id = await newEvening(group);
      await Tasting.updateOne({ _id: id }, { $pull: { tasters: { state: 'invited' } } });
      const people = await crowd(LIMITS.tasters - 2);
      await Tasting.updateOne({ _id: id }, { $push: { tasters: { $each: people.map((user) => ({ user, role: 'taster', state: 'joined', joinedAt: new Date() })) } } });
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/seat`, BEN), (filter) => throughTheGroup(filter) && filter.$and.some((clause) => 'tasters.user' in clause));
      expect(await api('POST', `/${id}/seat`, ANNA)).toMatchObject({ status: 409, body: { code: 'tasting_full' } });
      expect(waylaid.used).toBe(true);
      expect((await tasting(id)).tasters).toHaveLength(LIMITS.tasters);
      expect((await seatOf(id, BEN)).state).toBe('joined');
    });

    test('is not taken where the last wine is revealed in the same moment, with an invitation or without', async () => {
      const group = await newGroup();
      const id = await newEvening(group, HOST, { wines: [{ name: 'One' }] });
      await Tasting.updateOne({ _id: id }, { $pull: { tasters: { user: BEN } } });
      await api('POST', `/${id}/start`, HOST);
      for (const [user, before] of [[ANNA, 'invited'], [BEN, undefined]]) {
        const waylaid = beforeNextWrite('findOneAndUpdate', () => Tasting.collection.updateOne({ _id: (new Tasting({ _id: id }))._id }, { $set: { status: 'revealed' } }), throughTheGroup);
        expect(await api('POST', `/${id}/seat`, user)).toMatchObject({ status: 409, body: { code: 'tasting_not_running' } });
        expect(waylaid.used).toBe(true);
        expect((await seatOf(id, user))?.state).toBe(before);
        await Tasting.updateOne({ _id: id }, { $set: { status: 'running' } });
      }
    });

    test('is written down as one: who took it through the group, on the tasting', async () => {
      const id = await newEvening(await newGroup());
      logAudit.mockClear();
      await api('POST', `/${id}/seat`, ANNA);
      await api('POST', `/${id}/seat`, ANNA);
      expect(logAudit.mock.calls.map(([req, action, resource, detail]) => [String(req.user.id), action, resource.type, String(resource.id), detail]))
        .toEqual([[String(ANNA), 'tasting.join', 'tasting', id, { by: 'group', waiting: false, via: 'rest' }]]);
    });
  });

  test('of an evening that is not closed no record is made, whoever asks for it by its id: the query itself asks for closed ones', async () => {
    const { closedRecords } = require('./tastingView');
    const group = await newGroup();
    const [running, closed] = [await newEvening(group, HOST, { wines: [{ name: 'One' }] }), await newEvening(group, HOST, { wines: [{ name: 'Two' }] })];
    for (const id of [running, closed]) await api('POST', `/${id}/start`, HOST);
    await api('POST', `/${closed}/close`, HOST);
    expect([...(await closedRecords(group, [running, closed])).keys()]).toEqual([closed]);
  });

  describe('two at once', () => {
    test('two identical invitations to the group make one row for the person', async () => {
      const id = await newGroup({ joined: [] });
      const waylaid = beforeNextWrite('findOneAndUpdate', () => groupApi('POST', `/${id}/invitations`, HOST, { userIds: [String(ANNA)] }), (filter) => '$and' in filter, TastingGroup);
      expect(await groupApi('POST', `/${id}/invitations`, HOST, { userIds: [String(ANNA)] })).toMatchObject({ status: 409, body: { code: 'tasting_group_changed' } });
      expect(waylaid.used).toBe(true);
      expect((await stored(id)).members.map((row) => String(row.user))).toEqual([String(HOST), String(ANNA)]);
      await settle();
      expect(createNotifications).toHaveBeenCalledTimes(1);
      expect((await TastingInviteBudget.findOne({ user: HOST }).lean()).batches.map((batch) => batch.members)).toEqual([1]);
    });

    test('a tasting filed in two groups in the same moment is in the first, and the second is told to look again; the same group twice is one change', async () => {
      const [first, second] = [await newGroup({ name: 'First' }), await newGroup({ name: 'Second' })];
      const id = await newTasting();
      const put = (group) => api('PUT', `/${id}/group`, HOST, { group });
      beforeNextWrite('findOneAndUpdate', () => put(first), (filter) => 'group' in filter);
      expect(await put(second)).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(String((await tasting(id)).group)).toBe(first);

      const { version } = await tasting(id);
      const both = await Promise.all([1, 2].map(() => put(second)));
      expect(both.map((res) => [res.status, res.body.tasting.group.name])).toEqual([[200, 'Second'], [200, 'Second']]);
      expect((await tasting(id)).version).toBe(version + 1);
    });

    test('a group handed to a member in the moment their account is erased passes on, and no group is left with an organiser there is none of', async () => {
      const id = await newGroup({ joined: [ANNA, BEN] });
      const theirs = await memberId(id, ANNA);
      let handed;
      const waylaid = beforeNextWrite('updateMany', async () => { handed = await groupApi('PUT', `/${id}/owner`, HOST, { memberId: theirs }); }, (filter) => 'members.user' in filter, TastingGroup);
      expect(await require('./tastingGroupErasure').eraseMemberFromGroups(ANNA)).toEqual({ handedOver: 1, deleted: 0, left: 0 });
      expect([waylaid.used, handed.status]).toEqual([true, 200]);
      const left = await stored(id);
      expect([String(left.owner), rowOf(left, HOST).state]).toEqual([String(HOST), 'joined']);
      expect(JSON.stringify(left)).not.toContain(String(ANNA));
      expect((await groupApi('PATCH', `/${id}`, HOST, { name: 'Still ours' })).status).toBe(200);
    });

    test('a no given in the moment the organiser takes the invitation back stays: its row is what keeps them from being asked again', async () => {
      const id = await newGroup({ joined: [], invited: [BEN] });
      const waylaid = beforeNextWrite('findOneAndUpdate', () => groupApi('POST', `/${id}/respond`, BEN, { accept: false }), (filter) => 'owner' in filter && 'members' in filter, TastingGroup);
      expect((await groupApi('DELETE', `/${id}/members/${await memberId(id, BEN)}`, HOST)).body.error).toMatch(/said no/);
      expect(waylaid.used).toBe(true);
      expect(rowOf(await stored(id), BEN).state).toBe('declined');
    });

    test('the same start sent twice makes one evening, and invites the group once', async () => {
      const group = await newGroup();
      const start = (body = {}) => api('POST', '', ANNA, { group, name: 'Friday', date: '2027-02-06T19:00:00Z', requestKey: 'a'.repeat(32), ...body });
      const both = await Promise.all([start(), start()]);
      expect(both.map((res) => res.status)).toEqual([201, 201]);
      const [id] = new Set(both.map((res) => res.body.tasting.id));
      expect(both.map((res) => Boolean(res.body.already)).sort()).toEqual([false, true]);
      await settle();
      expect(createNotifications).toHaveBeenCalledTimes(1);
      expect((await stored(group)).sends.count).toBe(1);

      // Much later, from a page that never heard the answer.
      expect((await start({ name: 'Friday, corrected' })).body).toMatchObject({ already: true, tasting: { id, name: 'Friday' } });
      expect(await Tasting.countDocuments({ group })).toBe(1);
      // The key is the member's own, and another one is another evening.
      expect((await api('POST', '', BEN, { group, requestKey: 'a'.repeat(32) })).body.tasting.id).not.toBe(id);
      expect((await start({ requestKey: 'b'.repeat(32) })).body.tasting.id).not.toBe(id);
      for (const requestKey of ['', 'short', 7, { $gt: '' }, 'x'.repeat(200)]) expect([requestKey, (await start({ requestKey })).status]).toEqual([requestKey, 400]);
      expect(await Tasting.countDocuments({ group })).toBe(3);
    });

    test('the last start of the day sent twice is one evening, not one and a refusal', async () => {
      const group = await newGroup();
      await TastingGroup.updateOne({ _id: group }, { $set: { sends: { day: new Date().toISOString().slice(0, 10), count: LIMITS.groupSendsPerDay - 1 } } });
      const start = () => api('POST', '', ANNA, { group, requestKey: 'c'.repeat(32) });
      expect((await start()).status).toBe(201);
      expect((await start()).body).toMatchObject({ already: true });
      expect((await stored(group)).sends.count).toBe(LIMITS.groupSendsPerDay);
    });
  });

  describe('the clocks of the group\'s tastings', () => {
    const LONG_AGO = new Date(Date.now() - 100 * DAY);
    // Past Mongoose, which would set the time of the change.
    const lastChanged = (id, at) => Tasting.collection.updateOne({ _id: new Tasting({ _id: id })._id }, { $set: { updatedAt: at } });

    test('renaming the group does not keep a forgotten tasting, and the guests in it, for longer', async () => {
      const group = await newGroup();
      const id = await newEvening(group, ANNA);
      await joinGuest(await openLink(id, ANNA), 'Carla');
      await lastChanged(id, LONG_AGO);
      const { version } = await tasting(id);
      expect((await groupApi('PATCH', `/${group}`, HOST, { name: 'Wednesday Club' })).status).toBe(200);
      expect(await tasting(id)).toMatchObject({ version: version + 1, updatedAt: LONG_AGO });
      expect(await runTastingRetention()).toMatchObject({ closed: 1 });
    });

    test('nor does a merge in the wine registry, whichever of its wines it is about', async () => {
      const id = await newTasting();
      await joinGuest(await openLink(id), 'Carla');
      await lastChanged(id, LONG_AGO);
      await require('./wineMergeOps').reassignWineRefs(CHABLIS, BAROLO);
      const now = await tasting(id);
      expect([now.updatedAt, now.wines.filter((wine) => String(wine.wineDefinition) === String(BAROLO)).length]).toEqual([LONG_AGO, 2]);
      expect(await runTastingRetention()).toMatchObject({ closed: 1 });
    });

    test('nor does taking a tasting out of the group, deleting the group, its organiser\'s account going, or the daily job clearing up after it', async () => {
      const [leaving] = await crowd(1);
      const group = await newGroup();
      const out = await newEvening(group, ANNA);
      const deleted = await newEvening(group, ANNA);
      const { _id: theirs } = await TastingGroup.create({ name: 'Theirs', owner: leaving, members: rowsFor([leaving]) });
      const [orphaned, dangling] = [await newTasting(), await newTasting()];
      await Tasting.updateOne({ _id: orphaned }, { $set: { group: theirs } });
      await Tasting.updateOne({ _id: dangling }, { $set: { group: oid() } });
      for (const id of [out, deleted, orphaned, dangling]) await lastChanged(id, LONG_AGO);

      await groupApi('DELETE', `/${group}/tastings/${out}`, HOST);
      await groupApi('DELETE', `/${group}`, HOST);
      await erase(leaving);
      expect(await runTastingRetention()).toMatchObject({ groupPointers: 1 });
      for (const id of [out, deleted, orphaned, dangling]) expect(await tasting(id)).toMatchObject({ group: null, updatedAt: LONG_AGO });
    });
  });

  test('a value that is no id names nothing: an object or a list where an id belongs is answered like an unknown one, and an odd page is the first', async () => {
    const group = await newGroup();
    const id = await newTasting();
    for (const odd of [{ toString: 1 }, { $gt: '' }, [group], [id], 7, true]) {
      expect([odd, (await groupApi('POST', '', HOST, { fromTasting: odd })).body.code]).toEqual([odd, 'tasting_not_found']);
      expect([odd, (await api('POST', '', HOST, { group: odd, name: 'x' })).body.code]).toEqual([odd, 'tasting_group_not_found']);
      expect([odd, (await api('PUT', `/${id}/group`, HOST, { group: odd })).body.code]).toEqual([odd, 'tasting_group_not_found']);
      expect([odd, (await api('POST', '', HOST, { name: 'x', copyFrom: odd })).body.code]).toEqual([odd, 'tasting_not_found']);
    }
    expect((await api('POST', '', HOST, { group, name: { toString: 1 } })).status).toBe(400);
    expect(await Tasting.countDocuments({})).toBe(1);
    for (const query of ['limit[toString]=1&page[toString]=1', 'page=2&page=3', 'limit=x']) {
      const res = await raw('GET', `/api/tasting-groups/${group}?${query}`, { as: String(HOST) });
      expect([query, res.status, (await res.json()).group.history.page]).toEqual([query, 200, 1]);
    }
  });

  describe('being asked', () => {
    // The rows in the bell, which the suites mock away, are what tells who was asked today.
    beforeEach(() => {
      createNotifications.mockImplementation(async (items) => Notification.insertMany(items.map(({ userId, type, title, message, link, actor }) => ({ user: userId, type, title, message, link, actor }))));
    });
    afterEach(() => { createNotifications.mockImplementation(async () => {}); });
    const bells = (user) => Notification.countDocuments({ user, type: 'tasting_group_invitation' });
    const invite = async (id, user) => {
      const res = await groupApi('POST', `/${id}/invitations`, HOST, { userIds: [String(user)] });
      await settle();
      return res;
    };

    test('an invitation taken back and sent again does not ring again the same day; another group\'s does, and so does this one\'s the day after', async () => {
      const id = await newGroup({ joined: [] });
      for (let n = 0; n < 4; n++) {
        expect((await invite(id, BEN)).body.invited).toBe(1);
        await groupApi('DELETE', `/${id}/members/${await memberId(id, BEN)}`, HOST);
      }
      expect(await bells(BEN)).toBe(1);
      // The invitation itself is there for them all the same.
      await invite(id, BEN);
      expect((await groupApi('GET', '', BEN)).body.groups.map((row) => row.state)).toEqual(['invited']);

      const another = await newGroup({ name: 'Champagne Club', joined: [] });
      await invite(another, BEN);
      expect(await bells(BEN)).toBe(2);

      await Notification.updateMany({}, { $set: { createdAt: new Date(Date.now() - 2 * DAY) } });
      await groupApi('DELETE', `/${id}/members/${await memberId(id, BEN)}`, HOST);
      await invite(id, BEN);
      expect(await bells(BEN)).toBe(3);
    });

    test('nor does deleting the group and making it again ring twice', async () => {
      const id = await newTasting();
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      for (let n = 0; n < 3; n++) {
        const made = await groupApi('POST', '', HOST, { fromTasting: id });
        expect(made.body.invited).toBe(1);
        await settle();
        await groupApi('POST', `/${made.body.group.id}/respond`, ANNA, { accept: false });
        await groupApi('DELETE', `/${made.body.group.id}`, HOST);
      }
      expect(await bells(ANNA)).toBe(1);
    });
  });

  describe('how many groups one member organises', () => {
    const organised = (user) => TastingGroup.countDocuments({ owner: user });
    const seed = (user, count) => TastingGroup.insertMany(Array.from({ length: count }, (_, n) => ({ name: `Group ${n}`, owner: user, members: rowsFor([user]) })));

    test('foundings in the same moment do not pass the limit, and one that would tells nobody and leaves the tasting in no group', async () => {
      await seed(HOST, LIMITS.groupsPerOwner - 1);
      const id = await newTasting();
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await settle();
      jest.clearAllMocks();
      // One more of the organiser's is made between the count and the write.
      const real = TastingGroup.create.bind(TastingGroup);
      const spy = jest.spyOn(TastingGroup, 'create').mockImplementationOnce(async (...args) => { await seed(HOST, 1); return real(...args); });
      expect(await groupApi('POST', '', HOST, { fromTasting: id })).toMatchObject({ status: 400, body: { code: 'tasting_too_many_groups' } });
      spy.mockRestore();
      expect(await organised(HOST)).toBe(LIMITS.groupsPerOwner);
      expect((await tasting(id)).group).toBeNull();
      await settle();
      expect(createNotifications).not.toHaveBeenCalled();
      expect((await TastingInviteBudget.findOne({ user: HOST }).lean()).batches).toEqual([]);

      await TastingGroup.deleteMany({});
      await Promise.all(Array.from({ length: 30 }, (_, n) => groupApi('POST', '', HOST, { name: `At once ${n}` })));
      expect(await organised(HOST)).toBeLessThanOrEqual(LIMITS.groupsPerOwner);
    });

    test('a group is not handed to a member who organises as many as one can', async () => {
      await seed(ANNA, LIMITS.groupsPerOwner);
      const id = await newGroup({ joined: [ANNA, BEN] });
      expect(await groupApi('PUT', `/${id}/owner`, HOST, { memberId: await memberId(id, ANNA) }))
        .toMatchObject({ status: 409, body: { code: 'tasting_group_organiser_full', max: LIMITS.groupsPerOwner } });
      expect(String((await stored(id)).owner)).toBe(String(HOST));
      expect((await groupApi('PUT', `/${id}/owner`, HOST, { memberId: await memberId(id, BEN) })).status).toBe(200);
    });
  });

  test('a join link is looked up by its own index, not by reading the open tastings one by one', async () => {
    for (let n = 0; n < 12; n++) await newTasting({ name: `Open ${n}`, wines: [] });
    const code = await openLink(await newTasting({ wines: [] }));
    const find = jest.spyOn(Tasting, 'findOne');
    expect((await guestApi('GET', `/invite/${code}`)).body.invite.name).toBe('Friday flight');
    const [asked] = find.mock.calls.find(([filter]) => 'joinCode' in filter);
    find.mockRestore();
    const { queryPlanner, executionStats } = await Tasting.findOne(asked).explain('executionStats');
    expect(JSON.stringify(queryPlanner.winningPlan)).toContain('joinCode_1');
    expect(executionStats.totalDocsExamined).toBe(1);
  });
});
