/**
 * Who is in a tasting (services/tastingPeopleOps), through both routers
 * against a REAL MongoDB: invitations and their daily budget, the join link,
 * guests and the seat a guest takes along, a demo account, a full table.
 *
 * WHY THIS TEST EXISTS:
 * Each of these is a guarded write on one stored document, and what goes
 * wrong goes wrong between a read and a write: a link replaced while someone
 * joins, a seat removed while it is claimed. The suite puts a second request
 * exactly there (`beforeNextWrite`) and reads what is stored afterwards.
 *
 * Needs CONTRACT_MONGO_URI; skipped without it. Shares its members and its
 * app with routes/tastings.mongo.test.js (routes/tastings.mongo.fixtures.js).
 */
process.env.LOG_LEVEL = 'silent';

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
const { LIMITS, RATE } = require('../config/tastings');
const { getClientIp } = require('../utils/clientIp');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_people');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingPeopleOps.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('the people of a tasting (real MongoDB)', () => {
  const {
    oid, token, raw, api, guestApi, HOST, ANNA, BEN, CARL, newTasting, openLink, joinGuest, settle, sentNotifications,
    beforeNextWrite, clearTastings,
  } = suite;
  const DAY = 24 * 60 * 60 * 1000;
  const DEMO_SENTENCE = 'This action is not available in the demo. Create a free account to use it.';

  let Tasting; let TastingInviteBudget; let audit;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting, TastingInviteBudget } = suite.models);
    audit = require('./audit');
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  const tasterOf = async (id, name) => (await api('GET', `/${id}`, HOST)).body.tasting.tasters.find((t) => t.name === name);
  /** New members, as many as asked for; returns their ids. */
  const newMembers = async (count, label) => {
    const ids = Array.from({ length: count }, () => oid());
    await mongoose.connection.collection('users').insertMany(ids.map((_id, i) => ({
      _id, username: `${label}${i}`, displayName: `${label} ${i}`, email: `${label}${i}@example.invalid`,
    })));
    return ids;
  };

  describe('invitations', () => {
    test('members named by username come back with the username each id stands for, so a skipped one can be named', async () => {
      const { memberIdsByUsername } = require('./tastingPeopleOps');
      const found = await memberIdsByUsername(['User1', '@user2', 'user1', 'nobody-by-this-name']);
      expect([...found.ids].sort()).toEqual([String(ANNA), String(BEN)].sort());
      expect(found.unknown).toEqual(['nobody-by-this-name']);
      expect(found.usernames).toEqual({ [String(ANNA)]: 'user1', [String(BEN)]: 'user2' });
      expect(await memberIdsByUsername([])).toEqual({ ids: [], unknown: [], usernames: {} });
    });

    test('a member who declined stays on the list: the host cannot take the row away and ask again', async () => {
      const id = await newTasting();
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      await api('POST', `/${id}/respond`, BEN, { accept: false });
      const ben = await tasterOf(id, 'Ben');
      expect(ben.state).toBe('declined');

      expect(await api('DELETE', `/${id}/tasters/${ben.id}`, HOST)).toMatchObject({ status: 409, body: { code: 'tasting_declined_stays' } });
      expect((await tasterOf(id, 'Ben')).state).toBe('declined');
      const again = await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      expect(again.body).toMatchObject({ invited: 0, skipped: [{ id: String(BEN), reason: 'declined' }] });
      await settle();
      expect(require('./notifications').createNotifications).toHaveBeenCalledTimes(1);

      // The way back in is the member's own: the link.
      expect((await api('POST', '/join', BEN, { code: await openLink(id) })).body.tasting.me.state).toBe('joined');
    });

    test('both notifications go by the member\'s own push setting for mentions', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(ANNA)] });
      const invitation = await sentNotifications();
      expect(invitation.map((n) => [n.type, n.category])).toEqual([['tasting_invitation', 'communityMention']]);

      jest.clearAllMocks();
      await api('POST', `/${id}/respond`, ANNA, { accept: true });
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const results = await sentNotifications();
      expect(results.map((n) => [String(n.userId), n.type, n.category])).toEqual([[String(ANNA), 'tasting_results', 'communityMention']]);
    });

    test('a host sends at most 60 invitations in a day, across tastings, and deleting a tasting gives none back', async () => {
      const members = (await newMembers(LIMITS.invitesPerDay + 6, 'invitee')).map(String);

      const first = await newTasting();
      const most = await api('POST', `/${first}/invitations`, HOST, { userIds: members.slice(0, 55) });
      expect(most.body).toMatchObject({ invited: 55, skipped: [] });
      expect(await api('DELETE', `/${first}`, HOST)).toMatchObject({ status: 200, body: { deleted: true } });

      // Five are left: the first five asked for get them, and the others are told why not.
      const second = await newTasting();
      const partly = await api('POST', `/${second}/invitations`, HOST, { userIds: members.slice(55, 62) });
      expect(partly.status).toBe(200);
      expect(partly.body.invited).toBe(5);
      expect(partly.body.skipped).toEqual(members.slice(60, 62).map((id) => ({ id, reason: 'invites_spent' })));
      expect((await Tasting.findById(second).lean()).tasters.filter((t) => t.state === 'invited')).toHaveLength(5);

      const spent = await api('POST', `/${second}/invitations`, HOST, { userIds: members.slice(60, 62) });
      expect(spent).toMatchObject({ status: 429, body: { code: 'tasting_invites_spent', max: LIMITS.invitesPerDay } });
      expect(spent.body.error).toBe('You have sent 60 invitations in the last day. Try again tomorrow, or share the join link.');
      expect((await Tasting.findById(second).lean()).tasters.filter((t) => t.state === 'invited')).toHaveLength(5);
      // Somebody else's budget is their own.
      const other = (await api('POST', '', ANNA, { name: 'Anna\'s own' })).body.tasting.id;
      expect((await api('POST', `/${other}/invitations`, ANNA, { userIds: [members[61]] })).body.invited).toBe(1);

      // A day later the budget is there again.
      await TastingInviteBudget.updateMany({ user: HOST }, { $set: { 'batches.$[].at': new Date(Date.now() - DAY - 60 * 1000) } });
      expect((await api('POST', `/${second}/invitations`, HOST, { userIds: members.slice(60, 62) })).body.invited).toBe(2);
      // What is kept of it: when and to how many, and only of the last day.
      const kept = await TastingInviteBudget.find({ user: HOST }).lean();
      expect(kept).toHaveLength(1);
      expect(kept[0].batches.map((batch) => batch.members)).toEqual([2]);
    });

    test('invitations sent in the same moment share the one budget: together they stay within the day\'s 60', async () => {
      const members = (await newMembers(8 * 20, 'burst')).map(String);
      const tastings = [];
      for (let i = 0; i < 8; i++) tastings.push(await newTasting());
      jest.clearAllMocks();

      const answers = await Promise.all(tastings.map((id, i) => api('POST', `/${id}/invitations`, HOST, { userIds: members.slice(i * 20, (i + 1) * 20) })));

      expect(answers.reduce((sum, res) => sum + (res.body.invited || 0), 0)).toBe(LIMITS.invitesPerDay);
      for (const res of answers.filter((one) => one.status !== 200)) {
        expect(res).toMatchObject({ status: 429, body: { code: 'tasting_invites_spent', max: LIMITS.invitesPerDay } });
      }
      const stored = await Tasting.find({ _id: { $in: tastings } }).lean();
      expect(stored.flatMap((t) => t.tasters).filter((t) => t.state === 'invited')).toHaveLength(LIMITS.invitesPerDay);
      await settle();
      const notified = require('./notifications').createNotifications.mock.calls.flatMap(([rows]) => rows);
      expect(notified).toHaveLength(LIMITS.invitesPerDay);
    });

    test('an invitation that does not land takes nothing from the budget', async () => {
      const members = (await newMembers(LIMITS.invitesPerDay, 'kept')).map(String);
      // The host closes the tasting on another screen just as the invitations are written.
      const closing = await newTasting();
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${closing}/close`, HOST),
        (filter) => JSON.stringify(filter).includes('$nin'));
      expect(await api('POST', `/${closing}/invitations`, HOST, { userIds: members.slice(0, 30) })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(waylaid.used).toBe(true);
      // A table with no room for them takes none of them.
      const crowded = await newTasting();
      await Tasting.updateOne({ _id: crowded }, {
        $push: { tasters: { $each: Array.from({ length: LIMITS.tasters - 3 }, () => ({ _id: oid(), user: oid(), role: 'taster', state: 'joined', joinedAt: new Date() })) } },
      });
      expect(await api('POST', `/${crowded}/invitations`, HOST, { userIds: members.slice(0, 5) })).toMatchObject({ status: 409, body: { code: 'tasting_full' } });

      // The whole day's budget is still to send.
      const [large, small] = [await newTasting(), await newTasting()];
      expect((await api('POST', `/${large}/invitations`, HOST, { userIds: members.slice(0, 59) })).body.invited).toBe(59);
      expect((await api('POST', `/${small}/invitations`, HOST, { userIds: members.slice(58, 60) })).body).toMatchObject({
        invited: 1, skipped: [{ id: members[59], reason: 'invites_spent' }],
      });
      expect(await api('POST', `/${small}/invitations`, HOST, { userIds: [members[59]] })).toMatchObject({ status: 429, body: { code: 'tasting_invites_spent' } });
    });
  });

  describe('a full table', () => {
    const seats = (count, guest) => Array.from({ length: count }, (_, i) => ({
      _id: oid(), user: guest ? null : oid(), guestName: guest ? `Seeded ${i}` : null, guestKeyHash: guest ? `${i}`.padStart(64, '0') : null,
      role: 'taster', state: 'joined', joinedAt: new Date(),
    }));

    test('the forty-first guest is refused, and a member still gets in', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      await Tasting.updateOne({ _id: id }, { $push: { tasters: { $each: seats(LIMITS.guests - 1, true) } } });
      expect((await guestApi('POST', '/join', null, { code, name: 'The last guest' })).status).toBe(201);
      expect(await guestApi('POST', '/join', null, { code, name: 'One too many' })).toMatchObject({ status: 409, body: { code: 'tasting_full' } });
      expect((await api('POST', '/join', ANNA, { code })).body.tasting.me.state).toBe('joined');
    });

    test('the sixty-first taster is refused, however they come: by link, as a guest or by invitation', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      await Tasting.updateOne({ _id: id }, { $push: { tasters: { $each: seats(LIMITS.tasters - 2, false) } } });
      expect((await api('POST', '/join', ANNA, { code })).body.tasting.me.state).toBe('joined');
      expect((await Tasting.findById(id).lean()).tasters).toHaveLength(LIMITS.tasters);

      expect(await api('POST', '/join', BEN, { code })).toMatchObject({ status: 409, body: { code: 'tasting_full' } });
      expect(await guestApi('POST', '/join', null, { code, name: 'Carla' })).toMatchObject({ status: 409, body: { code: 'tasting_full' } });
      expect(await api('POST', `/${id}/invitations`, HOST, { userIds: [String(CARL)] })).toMatchObject({ status: 409, body: { code: 'tasting_full' } });
      expect((await Tasting.findById(id).lean()).tasters).toHaveLength(LIMITS.tasters);
    });

    test('a member who declined holds no seat: a table of fifteen with forty-five declines still takes a guest, a member by the link and an invitation', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      const saidNo = Array.from({ length: 45 }, () => ({ _id: oid(), user: oid(), role: 'taster', state: 'declined', invitedAt: new Date() }));
      await Tasting.updateOne({ _id: id }, { $push: { tasters: { $each: [...seats(14, false), ...saidNo] } } });
      expect((await Tasting.findById(id).lean()).tasters).toHaveLength(LIMITS.tasters);

      expect((await guestApi('POST', '/join', null, { code, name: 'Carla' })).status).toBe(201);
      expect((await api('POST', '/join', ANNA, { code })).body.tasting.me.state).toBe('joined');
      expect((await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] })).body).toMatchObject({ invited: 1, skipped: [] });
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters.filter((t) => t.state !== 'declined')).toHaveLength(18);
      expect(stored.tasters.filter((t) => t.state === 'declined')).toHaveLength(45);
    });

    test('a member who declined comes back by the link only while a seat is free', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      await api('POST', `/${id}/respond`, BEN, { accept: false });
      // The table fills up after Ben said no.
      const others = seats(LIMITS.tasters - 1, false);
      await Tasting.updateOne({ _id: id }, { $push: { tasters: { $each: others } } });
      const bens = async () => (await Tasting.findById(id).lean()).tasters.find((t) => String(t.user) === String(BEN)).state;

      expect(await api('POST', '/join', BEN, { code })).toMatchObject({ status: 409, body: { code: 'tasting_full' } });
      expect(await bens()).toBe('declined');
      // Somebody leaves: the seat is Ben's to take.
      expect((await api('DELETE', `/${id}/tasters/${others[0]._id}`, HOST)).status).toBe(200);
      expect((await api('POST', '/join', BEN, { code })).body.tasting.me.state).toBe('joined');
      expect((await Tasting.findById(id).lean()).tasters.filter((t) => t.state !== 'declined')).toHaveLength(LIMITS.tasters);
    });

    test('the last seat goes to one of two who reach for it in the same moment, also when one of them takes it without a new row', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      await api('POST', `/${id}/respond`, BEN, { accept: false });
      await Tasting.updateOne({ _id: id }, { $push: { tasters: { $each: seats(LIMITS.tasters - 2, false) } } });
      // One seat is free. Ben, who had declined, comes back by the link after the guest was counted in and before the guest is written.
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', '/join', BEN, { code }));

      expect(await guestApi('POST', '/join', null, { code, name: 'Carla' })).toMatchObject({ status: 409, body: { code: 'tasting_full' } });
      expect(waylaid.used).toBe(true);
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters.filter((t) => t.state !== 'declined')).toHaveLength(LIMITS.tasters);
      expect(stored.tasters.filter((t) => !t.user)).toEqual([]);
      expect(stored.tasters.find((t) => String(t.user) === String(BEN)).state).toBe('joined');
    });
  });

  test('a guest who joins as another person leaves is still counted, and still gets a name of their own', async () => {
    const id = await newTasting();
    const code = await openLink(id);
    await api('POST', '/join', BEN, { code });
    // Ben goes and an Olga comes while this Olga is on her way in: as many rows as were read, and a name less that is free.
    const swap = async () => { await api('DELETE', `/${id}/me`, BEN); await joinGuest(code, 'Olga'); };
    let waylaid = beforeNextWrite('findOneAndUpdate', swap);
    expect((await joinGuest(code, 'olga')).tasting.me.name).toBe('olga 2');
    expect(waylaid.used).toBe(true);

    await api('POST', '/join', BEN, { code });
    await Tasting.updateOne({ _id: id }, { $push: { tasters: { $each: Array.from({ length: LIMITS.guests - 3 }, (_, i) => ({
      user: null, guestName: `Seeded ${i}`, guestKeyHash: `${i}`.padStart(64, '0'), role: 'taster', state: 'joined',
    })) } } });
    waylaid = beforeNextWrite('findOneAndUpdate', swap);
    expect(await guestApi('POST', '/join', null, { code, name: 'Too late' })).toMatchObject({ status: 409, body: { code: 'tasting_full' } });
    expect(waylaid.used).toBe(true);
    expect((await Tasting.findById(id).lean()).tasters.filter((t) => !t.user)).toHaveLength(LIMITS.guests);
  });

  describe('the join link', () => {
    test('it lets people in while the tasting is planned or running, and nobody once the wines are revealed', async () => {
      const id = await newTasting({ mode: 'open' });
      const code = await openLink(id);
      expect((await guestApi('POST', '/join', null, { code, name: 'In the lobby' })).status).toBe(201);
      await api('POST', `/${id}/start`, HOST);
      expect((await guestApi('GET', `/invite/${code}`)).body.invite).toMatchObject({ name: 'Friday flight', started: true });
      expect((await guestApi('POST', '/join', null, { code, name: 'Came late' })).status).toBe(201);
      const qr = await api('GET', `/${id}/join-qr`, HOST);
      expect(qr.body.url).toMatch(new RegExp(`/tastings/join/${code}$`));
      expect(qr.body.dataUrl).toMatch(/^data:image\/png;base64,/);

      // Everything is out: whoever came in now would read every result.
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const closedLink = { status: 404, body: { code: 'tasting_join_closed' } };
      expect(await guestApi('GET', `/invite/${code}`)).toMatchObject(closedLink);
      expect(await guestApi('POST', '/join', null, { code, name: 'After the reveal' })).toMatchObject(closedLink);
      expect(await api('POST', '/join', ANNA, { code })).toMatchObject(closedLink);
      expect(await api('GET', `/${id}/join-qr`, HOST)).toMatchObject(closedLink);
      expect(await api('PUT', `/${id}/join-link`, HOST, { open: true, reset: true })).toMatchObject(closedLink);
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters.map((t) => t.guestName || 'a member')).toEqual(['a member', 'In the lobby', 'Came late']);
      expect(stored.joinCode).toBe(code);
      // The host's screen says the link is shut.
      expect((await api('GET', `/${id}`, HOST)).body.tasting.join).toEqual({ open: false, code });
    });

    test('a link the host shut answers the QR code with the same refusal as the link itself', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      await api('PUT', `/${id}/join-link`, HOST, { open: false });
      const qr = await api('GET', `/${id}/join-qr`, HOST);
      expect(qr).toEqual({ status: 404, body: { error: 'This link no longer lets people join.', code: 'tasting_join_closed' } });
      expect((await guestApi('GET', `/invite/${code}`)).body).toEqual(qr.body);
    });

    test('a member who taps Join while the host replaces the link is not seated', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      beforeNextWrite('findOneAndUpdate', () => api('PUT', `/${id}/join-link`, HOST, { open: true, reset: true }));
      expect(await api('POST', '/join', ANNA, { code })).toMatchObject({ status: 404, body: { code: 'tasting_join_closed' } });
      expect((await Tasting.findById(id).lean()).tasters).toHaveLength(1);
    });

    test('an invited member who taps Join while the host shuts the link stays invited', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      beforeNextWrite('findOneAndUpdate', () => api('PUT', `/${id}/join-link`, HOST, { open: false }));
      expect(await api('POST', '/join', BEN, { code })).toMatchObject({ status: 404, body: { code: 'tasting_join_closed' } });
      expect((await Tasting.findById(id).lean()).tasters.find((t) => String(t.user) === String(BEN)).state).toBe('invited');
    });

    test('two taps on Join seat a member once, and both are answered with the tasting', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      let other;
      beforeNextWrite('findOneAndUpdate', async () => { other = await api('POST', '/join', ANNA, { code }); });
      const mine = await api('POST', '/join', ANNA, { code });
      for (const res of [mine, other]) expect(res).toMatchObject({ status: 200, body: { tasting: { id, me: { state: 'joined' } } } });
      expect((await Tasting.findById(id).lean()).tasters.filter((t) => String(t.user) === String(ANNA))).toHaveLength(1);
    });

    test.each([
      ['opened for the first time', null, { open: true }],
      ['replaced', 'there is one', { open: true, reset: true }],
    ])('a link %s from two devices at once is one link: the address each of them hands out lets people in', async (_, before, ask) => {
      const id = await newTasting();
      const first = before && await openLink(id);
      const put = () => api('PUT', `/${id}/join-link`, HOST, ask);
      let other;
      const waylaid = beforeNextWrite('findOneAndUpdate', async () => { other = await put(); });
      const mine = await put();
      expect(waylaid.used).toBe(true);
      const codes = [other, mine].map((res) => res.body.tasting.join.code);
      expect(codes[0]).toBe(codes[1]);
      expect(codes[0]).not.toBe(first);
      expect([other.body.already, mine.body.already]).toEqual([undefined, true]);
      expect((await guestApi('GET', `/invite/${codes[0]}`)).status).toBe(200);
      expect(audit.logAudit.mock.calls.filter((c) => c[1] === 'tasting.join_link').slice(before ? 1 : 0)).toHaveLength(1);
    });

    test('a link that is to be replaced while the tasting starts is not answered with the one that should go', async () => {
      const id = await newTasting({ mode: 'open' });
      const code = await openLink(id);
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/start`, HOST));
      expect(await api('PUT', `/${id}/join-link`, HOST, { open: true, reset: true })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect((await Tasting.findById(id).lean()).joinCode).toBe(code);
    });
  });

  describe('a demo account', () => {
    test('it tastes and joins by a link, but invites nobody, opens no link of its own and takes over no guest\'s seat', async () => {
      const [first, second] = await newMembers(2, 'demo');
      await mongoose.connection.collection('users').updateMany({ _id: { $in: [first, second] } }, { $set: { isDemo: true } });
      const asDemo = (user) => token(user, { isDemo: true });

      const id = await newTasting({ mode: 'open' });
      const code = await openLink(id);
      const { guestKey } = await joinGuest(code, 'Carla');
      await api('POST', `/${id}/start`, HOST);
      await guestApi('PUT', `/${id}/entries/A`, guestKey, { score: 88, note: 'lovely' });

      // A seat taken over by a demo account would be thrown away with it, scores and all.
      expect(await api('POST', `/${id}/claim`, asDemo(first), { guestKey })).toEqual({ status: 403, body: { error: DEMO_SENTENCE } });
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters.find((t) => !t.user).guestName).toBe('Carla');
      expect(stored.entries.map((e) => e.score)).toEqual([88]);
      expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(200);

      // Joining by the link, and tasting, stay open to it.
      expect((await api('POST', '/join', asDemo(second), { code })).body.tasting.me).toMatchObject({ state: 'joined', role: 'taster' });
      expect((await api('PUT', `/${id}/entries/A`, asDemo(second), { score: 90 })).status).toBe(200);

      // Its own tasting reaches nobody.
      const own = (await api('POST', '', asDemo(first), { name: 'Trying it out' })).body.tasting.id;
      expect(await api('POST', `/${own}/invitations`, asDemo(first), { userIds: [String(ANNA)] })).toEqual({ status: 403, body: { error: DEMO_SENTENCE } });
      expect(await api('PUT', `/${own}/join-link`, asDemo(first), { open: true })).toEqual({ status: 403, body: { error: DEMO_SENTENCE } });
      await settle();
      expect(require('./notifications').createNotifications).not.toHaveBeenCalled();
    });
  });

  describe('a guest who signs in', () => {
    test('takes the seat over an invitation they had not answered, in one step, and the helper\'s role comes along', async () => {
      const id = await newTasting({ mode: 'open' });
      const code = await openLink(id);
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(CARL)] });
      await api('PUT', `/${id}/helper`, HOST, { tasterId: (await tasterOf(id, 'Carl')).id });
      const { guestKey } = await joinGuest(code, 'Carl at the table');
      await api('POST', `/${id}/start`, HOST);
      await guestApi('PUT', `/${id}/entries/B`, guestKey, { score: 91 });
      const before = await Tasting.findById(id).lean();
      const seat = before.tasters.find((t) => !t.user);
      jest.clearAllMocks();

      const claimed = await api('POST', `/${id}/claim`, CARL, { guestKey });
      expect(claimed.body.tasting.me).toMatchObject({ guest: false, name: 'Carl', role: 'helper', state: 'joined' });
      expect(claimed.body.tasting.glasses.find((g) => g.letter === 'B').my.score).toBe(91);
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters.map((t) => [String(t._id), String(t.user), t.role, t.state, t.guestName, t.guestKeyHash])).toEqual([
        [String(before.tasters[0]._id), String(HOST), 'host', 'joined', null, null],
        [String(seat._id), String(CARL), 'helper', 'joined', null, null],
      ]);
      expect(stored.entries.map((e) => [String(e.taster), e.score])).toEqual([[String(seat._id), 91]]);
      expect(stored.version).toBe(before.version + 1);
      expect(stored.updatedAt.getTime()).toBeGreaterThanOrEqual(before.updatedAt.getTime());
      expect(audit.logAudit.mock.calls.map((c) => [c[1], c[3]])).toEqual([['tasting.guest.claim', { via: 'rest', taster: String(seat._id) }]]);
      expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(404);
    });

    test('a claim that misses takes nothing away: the invitation is where it was', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(CARL)] });
      const { guestKey } = await joinGuest(code, 'Carl at the table');
      const guest = await tasterOf(id, 'Carl at the table');
      // The host takes the guest's seat away just as it is being claimed.
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('DELETE', `/${id}/tasters/${guest.id}`, HOST),
        (filter) => JSON.stringify(filter).includes('guestKeyHash'));

      expect(await api('POST', `/${id}/claim`, CARL, { guestKey })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(waylaid.used).toBe(true);
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters.map((t) => [String(t.user), t.state])).toEqual([[String(HOST), 'joined'], [String(CARL), 'invited']]);
    });

    test('a member who accepts their invitation in the same moment keeps that seat: the claim is refused and takes nothing away', async () => {
      const id = await newTasting({ mode: 'open' });
      const code = await openLink(id);
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(CARL)] });
      const { guestKey } = await joinGuest(code, 'Carl at the table');
      await api('POST', `/${id}/start`, HOST);
      await guestApi('PUT', `/${id}/entries/A`, guestKey, { score: 80 });
      // On a laptop Carl accepts the invitation and scores, after the phone's claim read the tasting and before it writes.
      const waylaid = beforeNextWrite('findOneAndUpdate', async () => {
        await api('POST', `/${id}/respond`, CARL, { accept: true });
        await api('PUT', `/${id}/entries/B`, CARL, { score: 91 });
      }, (filter) => JSON.stringify(filter).includes('guestKeyHash'));

      expect(await api('POST', `/${id}/claim`, CARL, { guestKey })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(waylaid.used).toBe(true);
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters.map((t) => [t.user ? String(t.user) : t.guestName, t.state])).toEqual([
        [String(HOST), 'joined'], [String(CARL), 'joined'], ['Carl at the table', 'joined'],
      ]);
      // Both seats keep what was scored from them.
      const scoreOf = (row) => stored.entries.filter((e) => String(e.taster) === String(row._id)).map((e) => e.score);
      expect(stored.tasters.slice(1).map(scoreOf)).toEqual([[91], [80]]);
      expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(200);
    });
  });

  describe('a guest\'s name', () => {
    test('is one that can be seen: a name that shows nothing is asked for again, by the link and on paper', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      for (const name of ['\u200B', '\u3164', '\u2800', '\u200F\u200F', '\u{E0041}', '\u2060 \uFEFF', '\u0301', '\u115F\u00AD']) {
        expect([escape(name), (await guestApi('POST', '/join', null, { code, name })).body.code]).toEqual([escape(name), 'tasting_guest_name_needed']);
        expect([escape(name), (await api('POST', `/${id}/paper-tasters`, HOST, { names: ['Olga', name] })).body.code]).toEqual([escape(name), 'tasting_guest_name_needed']);
      }
      expect((await Tasting.findById(id).lean()).tasters).toHaveLength(1);
    });

    test('holds nothing that is not seen, so two that look the same are told apart; every script and an emoji are names', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      const nameOf = async (name) => (await joinGuest(code, name)).tasting.me.name;
      expect(await nameOf('An\u200Bna\u200F')).toBe('Anna');
      expect(await nameOf('Anna')).toBe('Anna 2');
      expect(await nameOf('Åsa\u2800\u2800B')).toBe('Åsa B');
      for (const name of ['Ξένια', '小林', 'עדה', '👩‍🍳 Eva ❤️', '7', '?']) expect(await nameOf(name)).toBe(name);
    });
  });

  describe('what is kept about a guest', () => {
    test('a guest\'s own actions are logged without the address and the browser they came from; a member\'s keep both', async () => {
      const id = await newTasting({ mode: 'open', ownScale: true, scale: '100' });
      const code = await openLink(id);
      await api('POST', '/join', ANNA, { code });
      const { guestKey } = await joinGuest(code, 'Carla');
      await api('POST', `/${id}/start`, HOST);
      // A scale chosen before anything is scored is a row of its own.
      await guestApi('PUT', `/${id}/entries/A`, guestKey, { scale: '20' });
      await guestApi('PUT', `/${id}/entries/A`, guestKey, { score: 17, note: 'lovely' });
      await api('PUT', `/${id}/entries/A`, ANNA, { score: 90 });
      await guestApi('DELETE', `/${id}/me`, guestKey);

      // What services/audit.logAudit stores of the request it is given.
      const kept = ([req, action, , detail]) => ({
        action, guest: detail.via === 'guest', user: req && req.user ? String(req.user.id) : null,
        address: getClientIp(req) || null, browser: (req && req.headers && req.headers['user-agent']) || null,
      });
      const rows = audit.logAudit.mock.calls.map(kept);
      const ofGuest = rows.filter((row) => row.guest);
      expect(ofGuest.map((row) => row.action)).toEqual(['tasting.guest.join', 'tasting.scale', 'tasting.score', 'tasting.leave']);
      for (const row of ofGuest) expect(row).toMatchObject({ user: null, address: null, browser: null });
      const ofAnna = rows.filter((row) => row.user === String(ANNA));
      expect(ofAnna.map((row) => row.action)).toEqual(['tasting.join', 'tasting.score']);
      for (const row of ofAnna) {
        expect(row.address).toMatch(/127\.0\.0\.1|::1/);
        expect(row.browser).toBeTruthy();
      }
      // Still no name and no free text in any row.
      expect(JSON.stringify(audit.logAudit.mock.calls.map((c) => [c[1], c[2], c[3]]))).not.toMatch(/Carla|lovely/);
    });
  });

  describe('somebody who goes out of a tasting that was closed without its figures', () => {
    test.each([
      ['a guest leaves', (id, { guestKey }) => guestApi('DELETE', `/${id}/me`, guestKey)],
      ['a member leaves', (id) => api('DELETE', `/${id}/me`, ANNA)],
      ['the host takes a guest out', async (id) => api('DELETE', `/${id}/tasters/${(await tasterOf(id, 'Carla')).id}`, HOST)],
    ])('%s: the group\'s figures are what the table saw', async (_, goes) => {
      const id = await newTasting({ mode: 'open' });
      const code = await openLink(id);
      const carla = await joinGuest(code, 'Carla');
      await api('POST', '/join', ANNA, { code });
      await api('POST', `/${id}/start`, HOST);
      for (const [letter, hosts, annas, carlas] of [['A', 60, 80, 100], ['B', 70, 75, 95]]) {
        await api('PUT', `/${id}/entries/${letter}`, HOST, { score: hosts });
        await api('PUT', `/${id}/entries/${letter}`, ANNA, { score: annas });
        await guestApi('PUT', `/${id}/entries/${letter}`, carla.guestKey, { score: carlas });
      }
      await api('POST', `/${id}/close`, HOST);
      const figures = async () => {
        const { wines, headToHead } = await Tasting.findById(id).lean();
        return { results: wines.map((wine) => wine.result), headToHead };
      };
      const asClosed = await figures();
      expect(asClosed).toMatchObject({ results: [{ average: 80, count: 3 }, { average: 80, count: 3 }, { count: 0 }], headToHead: { forFirst: 2, forSecond: 1 } });
      await Tasting.updateOne({ _id: id }, { $set: { 'wines.$[].result': null, headToHead: null } });

      expect((await goes(id, carla)).status).toBe(200);
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters).toHaveLength(2);
      expect(stored.entries).toHaveLength(4);
      expect(await figures()).toEqual(asClosed);
    });
  });

  describe('the guest router', () => {
    test('a key that is no guest\'s of that tasting gets the ordinary 404 before it is counted as a person, and the tasting is never loaded', async () => {
      const id = await newTasting({ mode: 'open' });
      const elsewhere = await newTasting();
      const { guestKey } = await joinGuest(await openLink(id), 'Carla');
      const { guestKey: strangersKey } = await joinGuest(await openLink(elsewhere), 'Somebody else\'s guest');
      await api('POST', `/${id}/start`, HOST);
      const forged = `ctg_${'ab'.repeat(32)}`;
      const limitOf = (res) => Number(res.headers.get('ratelimit-limit'));

      const loads = jest.spyOn(Tasting, 'findById');
      for (const key of [forged, strangersKey]) {
        for (const [method, path, body] of [
          ['GET', `/${id}`], ['GET', `/${id}?v=1`], ['GET', `/${id}/vocabulary`], ['PUT', `/${id}/entries/A`, { score: 90 }], ['DELETE', `/${id}/me`],
        ]) {
          const res = await raw(method, `/api/tasting-guest${path}`, { guestKey: key, body });
          expect([method, path, res.status, await res.json()]).toEqual([method, path, 404, { error: 'Tasting not found', code: 'tasting_not_found' }]);
          // Only the address ceiling has counted it: no person's budget was opened for a key nobody holds.
          expect(limitOf(res)).toBe(RATE.perAddress);
        }
      }
      expect(loads).not.toHaveBeenCalled();
      loads.mockRestore();

      const mine = await raw('GET', `/api/tasting-guest/${id}`, { guestKey });
      expect(mine.status).toBe(200);
      expect(limitOf(mine)).toBe(RATE.readsPerPerson);
      expect((await guestApi('PUT', `/${id}/entries/A`, guestKey, { score: 90 })).status).toBe(200);
      expect((await Tasting.findById(id).lean()).entries).toHaveLength(1);
    });
  });

  describe('a screen that is out of date', () => {
    test('a taster who is no longer in the tasting: the answer says the tasting changed, not that it is gone', async () => {
      const id = await newTasting();
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      await api('POST', `/${id}/respond`, BEN, { accept: false });
      const declined = await tasterOf(id, 'Ben');
      const stale = { status: 409, body: { code: 'tasting_changed' } };

      expect(await api('DELETE', `/${id}/tasters/${oid()}`, HOST)).toMatchObject(stale);
      expect(await api('PUT', `/${id}/helper`, HOST, { tasterId: String(oid()) })).toMatchObject(stale);
      expect(await api('PUT', `/${id}/helper`, HOST, { tasterId: declined.id })).toMatchObject(stale);
      // A value that is no id at all is no taster either, whatever it turns into as text.
      for (const tasterId of ['nobody', 7, { toString: 1 }, ['x']]) {
        expect(await api('PUT', `/${id}/helper`, HOST, { tasterId })).toMatchObject(stale);
      }
      expect((await api('GET', `/${id}`, HOST)).status).toBe(200);
    });

    test('a no from a member who has joined meanwhile: the answer says they are in, and they stay', async () => {
      const id = await newTasting();
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      await api('POST', `/${id}/respond`, BEN, { accept: true });
      expect(await api('POST', `/${id}/respond`, BEN, { accept: false })).toMatchObject({ status: 409, body: { code: 'tasting_already_in' } });
      const row = (await Tasting.findById(id).lean()).tasters.find((t) => String(t.user) === String(BEN));
      expect(row.state).toBe('joined');
    });

    test('a link opened in the moment the last wine is revealed does not stay open behind the reveal', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/start`, HOST);
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { all: true }));
      expect(await api('PUT', `/${id}/join-link`, HOST, { open: true })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      const stored = await Tasting.findById(id).lean();
      expect([stored.status, stored.joinOpen]).toEqual(['revealed', false]);
    });
  });
});
