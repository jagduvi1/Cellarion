/**
 * The seats of a tasting and the waiting list for them (services/tastingSeats
 * and every way in or out: services/tastingPeopleOps, tastingOps,
 * tastingErasure, tastingRetentionJob), through both routers against a REAL
 * MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * "Is a seat free", "does somebody wait for it" and "take it" are one filter on
 * the array the seats are in, asked by a write that others race. Whether twelve
 * yeses at once fill three seats and one line, and whether a seat given up in
 * the same moment as somebody joins the line is passed on, only shows on a
 * stored document. The names a guest and an erased member leave behind, or do
 * not, are looked for in the calls themselves.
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
const { LIMITS, AUTO_CLOSE_IDLE_DAYS } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_seats');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingSeats.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('the seats of a tasting and its waiting list (real MongoDB)', () => {
  const {
    oid, api, guestApi, HOST, ANNA, BEN, CARL, newTasting, openLink, joinGuest, settle, beforeNextWrite, clearTastings,
  } = suite;
  const DAY = 24 * 60 * 60 * 1000;

  let Tasting; let audit; let notifications;
  beforeAll(async () => {
    await suite.start();
    ({ Tasting } = suite.models);
    audit = require('./audit');
    notifications = require('./notifications');
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  const stored = (id) => Tasting.findById(id).lean();
  const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const rowsOf = async (id, state) => (await stored(id)).tasters.filter((t) => t.state === state);
  const stateOf = async (id, user) => (await stored(id)).tasters.find((t) => String(t.user) === String(user))?.state ?? null;
  /** The host's list of who waits, the first in line first. */
  const lineOf = async (id) => (await viewOf(id, HOST)).tasters.filter((t) => t.state === 'waiting').sort((a, b) => a.place - b.place).map((t) => t.name);
  const seatedNames = async (id) => (await viewOf(id, HOST)).tasters.filter((t) => t.state === 'joined').map((t) => t.name);
  const idOf = async (id, name) => (await viewOf(id, HOST)).tasters.find((t) => t.name === name).id;
  const invite = (id, ...users) => api('POST', `/${id}/invitations`, HOST, { userIds: users.map(String) });
  const sayYes = (id, user) => api('POST', `/${id}/respond`, user, { accept: true });
  const join = (code, user) => api('POST', '/join', user, { code });
  const setSeats = (id, seats) => api('PATCH', `/${id}`, HOST, { seats });
  const giveSeat = (id, tasterId, as = HOST) => api('PUT', `/${id}/tasters/${tasterId}/seat`, as);
  /** A yes a while ago: a seat held for less than ten minutes is given up without a word to the host. */
  const seatedSince = (id, minutes) => Tasting.updateOne(
    { _id: id }, { $set: { 'tasters.$[seated].joinedAt': new Date(Date.now() - minutes * 60000) } }, { arrayFilters: [{ 'seated.state': 'joined' }] },
  );
  const auditRows = (action) => audit.logAudit.mock.calls.filter((c) => c[1] === action).map(([req, , , detail]) => ({ by: req && req.user ? String(req.user.id) : null, ...detail }));
  /** Every notification sent since the last look: [to, type, message, actor]. */
  const told = async () => {
    await settle();
    const rows = notifications.createNotifications.mock.calls.flatMap(([batch]) => batch);
    notifications.createNotifications.mockClear();
    return rows.map((n) => [String(n.userId), n.type, n.message, n.actor ? String(n.actor) : null]);
  };
  const SEAT_NEWS = 'You have a seat at "Friday flight" now. If you cannot come, leave the tasting so the next person gets it.';
  const newMembers = async (count, label) => {
    const ids = Array.from({ length: count }, () => oid());
    await mongoose.connection.collection('users').insertMany(ids.map((_id, i) => ({
      _id, username: `${label}${i}${_id}`, displayName: `${label} ${i}`, email: `${_id}@example.invalid`,
    })));
    return ids;
  };

  /**
   * A tasting for two, the host and Anna, with a line: Ben by link, then the
   * guest Carla, then Carl. Returns its id, its link and Carla's key.
   */
  const fullTable = async (settings = {}) => {
    const id = await newTasting({ mode: 'open', seats: 2, ...settings });
    const code = await openLink(id);
    await join(code, ANNA);
    await join(code, BEN);
    const { guestKey } = await joinGuest(code, 'Carla');
    await join(code, CARL);
    await seatedSince(id, 30);
    await told();
    jest.clearAllMocks();
    return { id, code, guestKey };
  };

  describe('a yes', () => {
    test('without a limit everyone who says yes is seated', async () => {
      const id = await newTasting();
      expect(await viewOf(id, HOST)).toMatchObject({ seats: null, counts: { tasters: 1, waiting: 0 } });
      const code = await openLink(id);
      await invite(id, ANNA);
      expect((await sayYes(id, ANNA)).body).toMatchObject({ waiting: false, tasting: { me: { state: 'joined', place: null } } });
      expect((await join(code, BEN)).body).toMatchObject({ waiting: false, tasting: { me: { state: 'joined' } } });
      expect((await joinGuest(code, 'Carla')).tasting.me).toMatchObject({ state: 'joined', place: null });
      expect((await stored(id)).tasters.map((t) => [t.state, t.waitingSince])).toEqual(Array(4).fill(['joined', null]));
    });

    test('with every seat taken the next yeses wait in the order they were said: a member by link, a guest and an invited member alike', async () => {
      const id = await newTasting({ seats: 2 });
      const code = await openLink(id);
      await invite(id, ANNA, CARL);
      // An invitation holds no seat: two are out, and one seat is still free.
      expect((await viewOf(id, CARL)).me).toMatchObject({ state: 'invited', offer: 'seat' });
      expect((await guestApi('GET', `/invite/${code}`)).body.invite.offer).toBe('seat');
      expect((await sayYes(id, ANNA)).body.waiting).toBe(false);
      expect((await viewOf(id, CARL)).me.offer).toBe('waiting');

      expect((await join(code, BEN)).body).toMatchObject({ waiting: true, tasting: { me: { state: 'waiting', place: 1 } } });
      const carla = await joinGuest(code, 'Carla');
      expect(carla.guestKey).toMatch(/^ctg_[a-f0-9]{64}$/);
      expect(carla.tasting.me).toMatchObject({ guest: true, state: 'waiting', place: 2 });
      expect((await sayYes(id, CARL)).body).toMatchObject({ waiting: true, tasting: { me: { state: 'waiting', place: 3 } } });

      expect(await lineOf(id)).toEqual(['Ben', 'Carla', 'Carl']);
      expect(await seatedNames(id)).toEqual(['Hanna Host', 'Anna']);
      // Each reads their own place, and Carla finds hers again with her key.
      expect((await guestApi('GET', `/${id}`, carla.guestKey)).body.tasting.me.place).toBe(2);
      expect((await api('GET', '', BEN)).body.tastings).toEqual([expect.objectContaining({ id, state: 'waiting', seats: 2, waitingPlace: 1, offer: null, tasters: 2 })]);
      expect(auditRows('tasting.accept').map((row) => row.waiting)).toEqual([false, true]);
      expect(auditRows('tasting.join')).toEqual([expect.objectContaining({ by: 'link', waiting: true })]);
      expect(auditRows('tasting.guest.join')).toEqual([expect.objectContaining({ via: 'guest', waiting: true })]);
      // Nobody is told of a yes, nor of a place in the line.
      expect((await told()).filter(([, type]) => type !== 'tasting_invitation')).toEqual([]);
    });

    test('an invitation says on the list of tastings what a yes gets, and a no frees nothing', async () => {
      const id = await newTasting({ seats: 1 });
      await invite(id, ANNA, BEN);
      const rowFor = async (user) => (await api('GET', '', user)).body.tastings.find((row) => row.id === id);
      expect(await rowFor(ANNA)).toMatchObject({ state: 'invited', offer: 'waiting', waitingPlace: null, seats: 1 });
      expect((await sayYes(id, ANNA)).body.waiting).toBe(true);
      expect((await api('POST', `/${id}/respond`, BEN, { accept: false })).body).toEqual({ declined: true });
      expect([await stateOf(id, ANNA), await stateOf(id, BEN)]).toEqual(['waiting', 'declined']);
    });

    test('said a second time it keeps its place, by whichever way it is said', async () => {
      const { id, code } = await fullTable();
      const before = await stored(id);
      for (const again of [await join(code, BEN), await sayYes(id, BEN)]) {
        expect(again).toMatchObject({ status: 200, body: { waiting: true, already: true, tasting: { me: { place: 1 } } } });
      }
      const after = await stored(id);
      expect([after.version, after.tasters]).toEqual([before.version, before.tasters]);
      // A no is no way out of the line: leaving is.
      expect(await api('POST', `/${id}/respond`, BEN, { accept: false })).toMatchObject({ status: 409, body: { code: 'tasting_already_in' } });
      expect(await stateOf(id, BEN)).toBe('waiting');
    });

    test('two taps on Join in the same moment are one place in the line', async () => {
      const id = await newTasting({ seats: 1 });
      const code = await openLink(id);
      await invite(id, BEN);
      const taps = await Promise.all([sayYes(id, BEN), sayYes(id, BEN), join(code, BEN), join(code, ANNA), join(code, ANNA)]);
      for (const tap of taps) expect(tap).toMatchObject({ status: 200, body: { waiting: true } });
      expect((await rowsOf(id, 'waiting')).map((t) => String(t.user)).sort()).toEqual([String(ANNA), String(BEN)].sort());
    });

    test('twelve yeses at once for three seats: three are seated and nine wait, each of them once', async () => {
      const id = await newTasting({ seats: 4 });
      const code = await openLink(id);
      const members = await newMembers(9, 'yes');
      await invite(id, ...members.slice(0, 5));
      const answers = await Promise.all([
        ...members.slice(0, 5).map((user) => sayYes(id, user)),
        ...members.slice(5).map((user) => join(code, user)),
        ...['Gun', 'Gus', 'Gil'].map((name) => guestApi('POST', '/join', null, { code, name })),
      ]);
      expect(answers.map((res) => res.status).filter((status) => status >= 300)).toEqual([]);
      const { tasters } = await stored(id);
      expect(tasters).toHaveLength(13);
      expect(tasters.filter((t) => t.state === 'joined')).toHaveLength(4);
      expect(tasters.filter((t) => t.state === 'waiting')).toHaveLength(9);
      const line = (await viewOf(id, HOST)).tasters.filter((t) => t.state === 'waiting').map((t) => t.place);
      expect([...line].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    test('a newcomer never passes the line: with a seat free and somebody waiting for it, they queue behind', async () => {
      const { id, code } = await fullTable();
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, HOST, { score: 90 });
      await api('DELETE', `/${id}/me`, ANNA);
      expect((await viewOf(id, HOST)).counts).toMatchObject({ tasters: 1, waiting: 3 });
      expect((await guestApi('GET', `/invite/${code}`)).body.invite.offer).toBe('waiting');
      expect((await join(code, ANNA)).body).toMatchObject({ waiting: true, tasting: { me: { place: 4 } } });
      expect(await seatedNames(id)).toEqual(['Hanna Host']);
    });

    test('a seat that comes free between the look for one and the place in the line is theirs, and nobody has to tell them', async () => {
      const id = await newTasting({ seats: 2 });
      const code = await openLink(id);
      await join(code, ANNA);
      // Anna leaves after Ben found every seat taken and before he is written into the line.
      let writes = 0;
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('DELETE', `/${id}/me`, ANNA), () => { writes += 1; return writes === 2; });
      expect((await join(code, BEN)).body).toMatchObject({ waiting: false, tasting: { me: { state: 'joined', place: null } } });
      expect(waylaid.used).toBe(true);
      expect((await told()).filter(([, type]) => type === 'tasting_seat')).toEqual([]);
    });

    test('a full line takes nobody more by the link, and still somebody the host invited', async () => {
      const id = await newTasting({ seats: 1 });
      const code = await openLink(id);
      await Tasting.updateOne({ _id: id }, { $push: { tasters: { $each: Array.from({ length: LIMITS.waiting }, (_, i) => ({
        user: oid(), role: 'taster', state: 'waiting', waitingSince: new Date(Date.now() - (LIMITS.waiting - i) * 1000),
      })) } } });
      expect((await guestApi('GET', `/invite/${code}`)).body.invite.offer).toBe('none');
      const full = { status: 409, body: { code: 'tasting_full' } };
      expect(await join(code, ANNA)).toMatchObject(full);
      expect(await guestApi('POST', '/join', null, { code, name: 'Carla' })).toMatchObject(full);
      expect(await stateOf(id, ANNA)).toBeNull();
      await invite(id, BEN);
      expect((await sayYes(id, BEN)).body).toMatchObject({ waiting: true, tasting: { me: { place: LIMITS.waiting + 1 } } });
    });

    test('an invited helper who lands in the line is a taster there, and somebody waiting is not made the helper', async () => {
      const id = await newTasting({ mode: 'double_blind', keyHolder: 'helper', seats: 1 });
      await invite(id, ANNA);
      await api('PUT', `/${id}/helper`, HOST, { tasterId: await idOf(id, 'Anna') });
      expect((await sayYes(id, ANNA)).body.waiting).toBe(true);
      expect((await rowsOf(id, 'waiting')).map((t) => t.role)).toEqual(['taster']);
      expect(await api('PUT', `/${id}/helper`, HOST, { tasterId: await idOf(id, 'Anna') })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/waiting list/) } });
      expect(await api('POST', `/${id}/start`, HOST)).toMatchObject({ status: 400, body: { code: 'tasting_helper_needed' } });
    });
  });

  describe('a seat given up', () => {
    const erase = (user) => require('./tastingErasure').eraseMemberFromTastings(user);
    test.each([
      ['a member leaves', async (id) => api('DELETE', `/${id}/me`, ANNA), [`Anna left "Friday flight".`, ANNA]],
      ['the host takes them out', async (id) => api('DELETE', `/${id}/tasters/${await idOf(id, 'Anna')}`, HOST), null],
      ['their account is erased', () => erase(ANNA), ['Someone left "Friday flight".', null]],
    ])('before the first score it goes to the first in line, who is told: %s', async (_, goes, news) => {
      // Started ahead of the evening to bag the bottles; nobody has tasted yet.
      const { id } = await fullTable();
      await api('POST', `/${id}/start`, HOST);
      await goes(id);
      expect(await seatedNames(id)).toEqual(['Hanna Host', 'Ben']);
      expect(await lineOf(id)).toEqual(['Carla', 'Carl']);
      expect(auditRows('tasting.seat')).toEqual([{ by: 'line', taster: await idOf(id, 'Ben'), guest: false }]);
      expect(audit.logAudit.mock.calls.find((c) => c[1] === 'tasting.seat')[0]).toBeNull();
      // Ben by name of nobody, and the host only where it was not their own doing.
      const sent = await told();
      expect(sent.filter(([, type]) => type === 'tasting_seat')).toEqual([[String(BEN), 'tasting_seat', SEAT_NEWS, String(HOST)]]);
      expect(sent.filter(([, type]) => type === 'tasting_dropout')).toEqual(
        news ? [[String(HOST), 'tasting_dropout', news[0], news[1] && String(news[1])]] : [],
      );
      expect((await viewOf(id, BEN)).me).toMatchObject({ state: 'joined', place: null });
      expect((await viewOf(id, HOST)).tasters.find((t) => t.name === 'Ben').waited).toBe(true);
    });

    test('the log says whether a seat was given up, and how many bottles went with it', async () => {
      const { id } = await fullTable();
      await api('DELETE', `/${id}/me`, CARL);
      await api('DELETE', `/${id}/me`, ANNA);
      expect(auditRows('tasting.leave').map(({ seat, guest, wines }) => [seat, guest, wines])).toEqual([[false, false, 0], [true, false, 0]]);
      // Leaving the line frees no seat, and is no news.
      expect((await told()).filter(([, type]) => type === 'tasting_dropout')).toHaveLength(1);
    });

    test('once somebody has scored it stays free until the host gives it', async () => {
      const { id, guestKey } = await fullTable();
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, HOST, { score: 90 });
      await api('DELETE', `/${id}/me`, ANNA);
      expect(await seatedNames(id)).toEqual(['Hanna Host']);
      expect((await told()).map(([to, type]) => [to, type])).toEqual([[String(HOST), 'tasting_dropout']]);

      // Carl is at the door, and the two before him are at home; then one chair more than there are seats, for Carla.
      const given = await giveSeat(id, await idOf(id, 'Carl'));
      expect(given.body.tasting).toMatchObject({ seats: 2, counts: { tasters: 2, waiting: 2 } });
      expect(await lineOf(id)).toEqual(['Ben', 'Carla']);
      const carla = await idOf(id, 'Carla');
      expect((await giveSeat(id, carla)).body.tasting.counts).toMatchObject({ tasters: 3, waiting: 1 });
      expect((await told()).map(([to, type]) => [to, type])).toEqual([[String(CARL), 'tasting_seat']]);
      expect(auditRows('tasting.seat')).toEqual([
        expect.objectContaining({ by: 'host', guest: false, via: 'rest' }), { by: 'host', taster: carla, guest: true, via: 'rest' },
      ]);
      // Carla sits down in a running tasting, and gets what joining it by the link gives: the glasses.
      const hers = (await guestApi('GET', `/${id}`, guestKey)).body.tasting;
      expect(hers.me.state).toBe('joined');
      expect(hers.glasses.map((g) => g.letter)).toEqual(['A', 'B', 'C']);
      expect((await guestApi('PUT', `/${id}/entries/A`, guestKey, { score: 80 })).status).toBe(200);
    });

    test.each([
      ['they leave', {}, async (id) => api('DELETE', `/${id}/me`, ANNA)],
      ['the host takes them out', {}, async (id) => api('DELETE', `/${id}/tasters/${await idOf(id, 'Anna')}`, HOST)],
      ['their account is erased', {}, () => erase(ANNA)],
      ['they leave, and the wines were ranked', { method: 'rank' }, async (id) => api('DELETE', `/${id}/me`, ANNA)],
      ['they had cleared their score again', {}, async (id) => {
        await api('PUT', `/${id}/entries/A`, ANNA, { score: null });
        await api('DELETE', `/${id}/me`, ANNA);
      }],
    ])('the line does not start to move by itself again when the only one who had entered anything is gone: %s', async (_, settings, goes) => {
      const { runTastingRetention } = require('./tastingRetentionJob');
      const { id } = await fullTable(settings);
      await api('POST', `/${id}/start`, HOST);
      const entered = settings.method
        ? await api('PUT', `/${id}/ranking`, ANNA, { flight: 1, order: ['B', 'A', 'C'] })
        : await api('PUT', `/${id}/entries/A`, ANNA, { score: 90 });
      expect(entered.status).toBe(200);
      await goes(id);
      // The host means to give that chair to whoever is in the room; Ben is at home.
      expect((await stored(id)).entries).toEqual([]);
      expect(await runTastingRetention()).toMatchObject({ seated: 0 });
      expect(await seatedNames(id)).toEqual(['Hanna Host']);
      expect(await lineOf(id)).toEqual(['Ben', 'Carla', 'Carl']);
      expect((await told()).filter(([, type]) => type === 'tasting_seat')).toEqual([]);
      expect((await giveSeat(id, await idOf(id, 'Carl'))).status).toBe(200);
      expect(await seatedNames(id)).toEqual(['Hanna Host', 'Carl']);
    });

    test('nor does it move where the first score lands in the moment a seat comes free: nobody could be put back in it', async () => {
      const { id } = await fullTable();
      await api('POST', `/${id}/start`, HOST);
      const seatsSomebody = (filter) => (filter.$and || []).some((clause) => clause.tasters?.$elemMatch?.state === 'waiting');
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('PUT', `/${id}/entries/A`, HOST, { score: 90 }), seatsSomebody);
      expect((await api('DELETE', `/${id}/me`, ANNA)).status).toBe(200);
      expect([waylaid.used, (await stored(id)).scoringBegun]).toEqual([true, true]);
      expect(await seatedNames(id)).toEqual(['Hanna Host']);
      expect(await lineOf(id)).toEqual(['Ben', 'Carla', 'Carl']);
    });

    test('only the host gives a seat, once, and only to somebody who waits', async () => {
      const { id } = await fullTable();
      await invite(id, (await newMembers(1, 'asked'))[0]);
      const ben = await idOf(id, 'Ben');
      expect(await giveSeat(id, ben, ANNA)).toMatchObject({ status: 403, body: { code: 'tasting_host_only' } });
      expect(await giveSeat(id, await idOf(id, 'asked 0'))).toMatchObject({ status: 400 });
      expect(await giveSeat(id, String(oid()))).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(await stateOf(id, BEN)).toBe('waiting');

      // Two taps in the same moment: one seat, one word to Ben, and both are answered with the tasting.
      jest.clearAllMocks();
      let other;
      const waylaid = beforeNextWrite('findOneAndUpdate', async () => { other = await giveSeat(id, ben); });
      const mine = await giveSeat(id, ben);
      expect(waylaid.used).toBe(true);
      expect([other.body.already, mine.body.already]).toEqual([undefined, true]);
      expect((await told()).map(([to]) => to)).toEqual([String(BEN)]);
      expect(auditRows('tasting.seat')).toHaveLength(1);
      const { version } = await stored(id);
      expect((await giveSeat(id, ben)).body).toMatchObject({ already: true, tasting: { version } });
    });

    test('two seats freed at once go to the first two in line', async () => {
      const id = await newTasting({ seats: 3 });
      const code = await openLink(id);
      const [dina, emil] = await newMembers(2, 'seated');
      for (const user of [dina, emil, ANNA, BEN, CARL]) await join(code, user);
      expect(await lineOf(id)).toEqual(['Anna', 'Ben', 'Carl']);
      await Promise.all([api('DELETE', `/${id}/me`, dina), api('DELETE', `/${id}/me`, emil)]);
      expect(await seatedNames(id)).toEqual(['Hanna Host', 'Anna', 'Ben']);
      expect(await lineOf(id)).toEqual(['Carl']);
      expect((await told()).filter(([, type]) => type === 'tasting_seat').map(([to]) => to).sort()).toEqual([String(ANNA), String(BEN)].sort());
    });

    test('somebody who leaves the line in the moment they are given a seat leaves that seat free for the next', async () => {
      const { id } = await fullTable();
      // Ben was read as waiting; Anna goes, and he has her seat, before his own leaving is written.
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('DELETE', `/${id}/me`, ANNA));
      expect((await api('DELETE', `/${id}/me`, BEN)).body).toEqual({ left: true });
      expect(waylaid.used).toBe(true);
      expect(await seatedNames(id)).toEqual(['Hanna Host', 'Carla']);
      expect(await lineOf(id)).toEqual(['Carl']);
      // The seat Ben held for a moment is news to the host for one reason: a guest has it now.
      expect((await told()).filter(([, type]) => type === 'tasting_dropout').map(([, , text]) => text)).toEqual([
        'Anna left "Friday flight".',
        'Ben left "Friday flight". The seat went to a guest, who gets no notification: let them know.',
      ]);
    });

    test('a seat held for less than ten minutes is given up without a word to the host', async () => {
      const { id } = await fullTable();
      await seatedSince(id, 9);
      await api('DELETE', `/${id}/me`, ANNA);
      expect(await stateOf(id, BEN)).toBe('joined');
      expect((await told()).map(([, type]) => type)).toEqual(['tasting_seat']);
    });

    test('a seat given straight back is told to the host where a guest has it now, since nobody else tells that guest', async () => {
      const { id } = await fullTable();
      await api('DELETE', `/${id}/me`, ANNA);
      expect((await told()).map(([, type, text]) => [type, text])).toEqual(expect.arrayContaining([['tasting_dropout', 'Anna left "Friday flight".']]));
      // Ben reads that the seat is his and cannot come: what the notification asks of him then.
      await api('DELETE', `/${id}/me`, BEN);
      expect(await seatedNames(id)).toEqual(['Hanna Host', 'Carla']);
      expect(await told()).toEqual([
        [String(HOST), 'tasting_dropout', 'Ben left "Friday flight". The seat went to a guest, who gets no notification: let them know.', String(BEN)],
      ]);
    });

    test('one that goes to a guest: the host is told that nobody else tells them, and who it was, for the host alone', async () => {
      const { id, guestKey } = await fullTable();
      await api('DELETE', `/${id}/me`, BEN);
      await told();
      await api('DELETE', `/${id}/me`, ANNA);
      expect(await told()).toEqual([
        [String(HOST), 'tasting_dropout', 'Anna left "Friday flight". The seat went to a guest, who gets no notification: let them know.', String(ANNA)],
      ]);
      expect((await viewOf(id, HOST)).tasters.filter((t) => t.waited).map((t) => t.name)).toEqual(['Carla']);
      expect(JSON.stringify((await guestApi('GET', `/${id}`, guestKey)).body)).not.toContain('waited');
    });

    test('no notification and no row in the log holds a guest\'s name, whether they join the line, get a seat or give it up', async () => {
      const { id, code } = await fullTable();
      jest.clearAllMocks();
      const { guestKey } = await joinGuest(code, 'Dorotea');
      await setSeats(id, null);
      await seatedSince(id, 30);
      await guestApi('DELETE', `/${id}/me`, guestKey);
      await api('DELETE', `/${id}/tasters/${await idOf(id, 'Carla')}`, HOST);
      await settle();
      expect(notifications.createNotifications.mock.calls.flatMap(([batch]) => batch).filter((n) => n.type === 'tasting_dropout'))
        .toEqual([expect.objectContaining({ message: 'Someone left "Friday flight".', actor: null })]);
      const written = JSON.stringify([notifications.createNotifications.mock.calls, audit.logAudit.mock.calls.map((c) => [c[1], c[2], c[3]])]);
      expect(written).not.toMatch(/Dorotea|Carla/);
      expect(auditRows('tasting.guest.join')).toHaveLength(1);
    });

    test('an erased member is named in no notification, and their account\'s seat goes to the line even where it hosted the tasting', async () => {
      const [leaving] = await newMembers(1, 'Leaving Host');
      const own = (await api('POST', '', leaving, { name: 'Theirs', mode: 'open', seats: 2, wines: [{ name: 'Alfa' }] })).body.tasting.id;
      const code = (await api('PUT', `/${own}/join-link`, leaving, { open: true })).body.tasting.join.code;
      await join(code, ANNA);
      await join(code, BEN);
      await api('POST', `/${own}/start`, leaving);
      await seatedSince(own, 30);
      await told();
      await erase(leaving);
      const after = await stored(own);
      // Anna, who had a seat, hosts it now; Ben, who waited, has the seat that came free.
      expect([String(after.host), after.tasters.map((t) => [String(t.user), t.role, t.state])]).toEqual([
        String(ANNA), [[String(ANNA), 'host', 'joined'], [String(BEN), 'taster', 'joined']],
      ]);
      const sent = await told();
      expect(sent.map(([to, type, , actor]) => [to, type, actor]).sort()).toEqual([[String(ANNA), 'tasting_dropout', null], [String(BEN), 'tasting_seat', String(ANNA)]].sort());
      expect(JSON.stringify(sent)).not.toMatch(/Leaving/);
    });

    test('a line nobody seated stands in never inherits a tasting: it goes with the account of its host', async () => {
      const [leaving] = await newMembers(1, 'Alone');
      const own = (await api('POST', '', leaving, { name: 'For one', mode: 'open', seats: 1, wines: [{ name: 'Alfa' }] })).body.tasting.id;
      const code = (await api('PUT', `/${own}/join-link`, leaving, { open: true })).body.tasting.join.code;
      await join(code, ANNA);
      await api('POST', `/${own}/start`, leaving);
      expect(await erase(leaving)).toMatchObject({ deleted: 1, handedOver: 0 });
      expect(await stored(own)).toBeNull();
    });
  });

  describe('the host\'s number', () => {
    test('is a whole number from 1 to 60, or none', async () => {
      const id = await newTasting();
      for (const seats of [0, 61, 7.5, '12', true, [12]]) expect(await setSeats(id, seats)).toMatchObject({ status: 400, body: { error: expect.stringMatching(/^seats must be/) } });
      expect((await setSeats(id, 12)).body).toMatchObject({ changed: ['seats'], tasting: { seats: 12 } });
      expect((await setSeats(id, 12)).body.changed).toEqual([]);
      expect((await setSeats(id, '')).body.tasting.seats).toBeNull();
      expect(auditRows('tasting.update')[0]).toMatchObject({ fields: ['seats'] });
    });

    test('raised it seats the line in its order, lowered it takes nobody\'s seat, cleared it seats everyone', async () => {
      const { id, code } = await fullTable();
      const raised = await setSeats(id, 3);
      expect(raised.body.tasting).toMatchObject({ seats: 3, counts: { tasters: 3, waiting: 2 } });
      expect(await seatedNames(id)).toEqual(['Hanna Host', 'Anna', 'Ben']);
      expect(auditRows('tasting.seat')).toEqual([expect.objectContaining({ by: 'host', via: 'rest' })]);

      expect((await setSeats(id, 1)).body.tasting.counts).toMatchObject({ tasters: 3, waiting: 2 });
      await api('DELETE', `/${id}/me`, ANNA);
      // Two at the table and one seat: nobody new sits until it is below the number.
      expect(await seatedNames(id)).toEqual(['Hanna Host', 'Ben']);
      await told();

      expect((await setSeats(id, null)).body.tasting.counts).toMatchObject({ tasters: 4, waiting: 0 });
      expect(await seatedNames(id)).toEqual(['Hanna Host', 'Ben', 'Carla', 'Carl']);
      expect((await told()).map(([to, type]) => [to, type])).toEqual([[String(CARL), 'tasting_seat']]);
      expect((await join(code, ANNA)).body.waiting).toBe(false);
    });

    test('raised once the scoring has begun it seats the line too: that is the host\'s own hand', async () => {
      const { id } = await fullTable();
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, HOST, { score: 90 });
      await setSeats(id, 3);
      expect(await seatedNames(id)).toEqual(['Hanna Host', 'Anna', 'Ben']);
    });

    test('lowered it gives nobody a seat either, not even one that has stood free since the scoring began', async () => {
      const id = await newTasting({ mode: 'open', seats: 4 });
      const code = await openLink(id);
      const [dina, emil] = await newMembers(2, 'seated');
      for (const user of [dina, emil, ANNA, BEN, CARL]) await join(code, user);
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, HOST, { score: 90 });
      for (const user of [dina, emil]) await api('DELETE', `/${id}/me`, user);
      await told();

      // Two of four chairs are empty, and one of them is put away.
      const lowered = await setSeats(id, 3);
      expect(lowered.body).toMatchObject({ changed: ['seats'], tasting: { seats: 3, counts: { tasters: 2, waiting: 2 } } });
      expect(lowered.body).not.toHaveProperty('seated');
      expect(await lineOf(id)).toEqual(['Ben', 'Carl']);
      expect(await told()).toEqual([]);
      // More of them is the host's yes to the line, for as many as there are chairs.
      expect((await setSeats(id, 4)).body).toMatchObject({ seated: 2, tasting: { counts: { tasters: 4, waiting: 0 } } });
    });

    describe('sent with whom the host was told it gives a seat', () => {
      const setShown = (id, seats, seated) => api('PATCH', `/${id}`, HOST, { seats, shown: { seated } });
      const changed = { status: 409, body: { code: 'tasting_changed' } };
      const nothingMoved = async (id, before) => {
        const after = await stored(id);
        expect([after.version, after.seats, after.tasters]).toEqual([before.version, before.seats, before.tasters]);
        expect(auditRows('tasting.update')).toEqual([]);
        expect(await told()).toEqual([]);
      };

      test('it seats them, and nobody a screen that was behind did not show', async () => {
        const { id } = await fullTable();
        const [ben, carla, carl] = [await idOf(id, 'Ben'), await idOf(id, 'Carla'), await idOf(id, 'Carl')];
        const before = await stored(id);
        // The screen still showed nobody in line; or one of the two; or two of the three.
        expect(await setShown(id, null, [])).toMatchObject(changed);
        expect(await setShown(id, 4, [ben])).toMatchObject(changed);
        expect(await setShown(id, null, [ben, carl])).toMatchObject(changed);
        await nothingMoved(id, before);

        // Fewer seats give nobody one, so there is nothing to have been shown.
        expect((await setShown(id, 1, [])).status).toBe(200);
        expect((await setShown(id, 3, [ben])).body).toMatchObject({ seated: 1 });
        expect(await seatedNames(id)).toEqual(['Hanna Host', 'Anna', 'Ben']);
        // The answer was lost and the same is sent once more: it is so already.
        expect((await setShown(id, 3, [ben])).body).toMatchObject({ changed: [], tasting: { counts: { tasters: 3, waiting: 2 } } });
        // Somebody who has left the line since is nobody too many.
        await api('DELETE', `/${id}/me`, CARL);
        expect((await setShown(id, null, [carla, carl])).body).toMatchObject({ seated: 1, tasting: { counts: { tasters: 4, waiting: 0 } } });
      });

      test('whoever moves up to a place the host was not told of gets no seat by it', async () => {
        const { id } = await fullTable();
        const ben = await idOf(id, 'Ben');
        await api('DELETE', `/${id}/me`, BEN);
        const before = await stored(id);
        await told();
        expect(await setShown(id, 3, [ben])).toMatchObject(changed);
        await nothingMoved(id, before);
      });

      test('somebody who joins the line in the moment it is saved is not seated by a yes that never named them', async () => {
        const id = await newTasting({ mode: 'open', seats: 1 });
        const code = await openLink(id);
        audit.logAudit.mockClear();
        const waylaid = beforeNextWrite('findOneAndUpdate', () => join(code, BEN));
        expect(await setShown(id, null, [])).toMatchObject(changed);
        expect(waylaid.used).toBe(true);
        expect([await stateOf(id, BEN), (await stored(id)).seats]).toEqual(['waiting', 1]);
        expect(auditRows('tasting.update')).toEqual([]);
      });

      test('and what is no list of people is refused', async () => {
        const { id } = await fullTable();
        for (const shown of [[], 3, {}, { seated: 'Ben' }, { seated: ['Ben'] }]) {
          expect(await api('PATCH', `/${id}`, HOST, { seats: 3, shown })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/^shown must/) } });
        }
        expect((await stored(id)).seats).toBe(2);
      });
    });

    test('two numbers set in the same moment: the later one is measured against the first, and the same one twice seats once', async () => {
      const { id } = await fullTable();
      // Three were set while this one was on its way: one more than there are now, not two.
      const first = beforeNextWrite('findOneAndUpdate', () => setSeats(id, 1));
      expect((await setSeats(id, 3)).body).toMatchObject({ changed: ['seats'], seated: 1 });
      expect(first.used).toBe(true);
      expect(await seatedNames(id)).toEqual(['Hanna Host', 'Anna', 'Ben']);

      let other;
      const second = beforeNextWrite('findOneAndUpdate', async () => { other = await setSeats(id, 4); });
      const mine = await setSeats(id, 4);
      expect(second.used).toBe(true);
      expect([other.body.changed, other.body.seated, mine.body.changed, mine.body.seated]).toEqual([['seats'], 1, [], undefined]);
      expect(await lineOf(id)).toEqual(['Carl']);
    });

    test('a tasting deleted while its line is being seated fails nothing, and nobody is told of a seat in it', async () => {
      const { id } = await fullTable();
      let writes = 0;
      // The number, Ben's seat, and before Carla's: gone.
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('DELETE', `/${id}`, HOST), () => { writes += 1; return writes === 3; });
      expect((await setSeats(id, 4)).status).toBe(200);
      expect(waylaid.used).toBe(true);
      expect(await stored(id)).toBeNull();
      expect(await told()).toEqual([]);
    });

    test('people the host adds on paper sit down at once, also past it, and hold their seats', async () => {
      const { id } = await fullTable();
      const added = await api('POST', `/${id}/paper-tasters`, HOST, { names: ['Olga'] });
      expect(added.body.tasting.counts).toMatchObject({ tasters: 3, waiting: 3 });
      await api('DELETE', `/${id}/me`, ANNA);
      expect(await lineOf(id)).toEqual(['Ben', 'Carla', 'Carl']);
      await api('DELETE', `/${id}/tasters/${await idOf(id, 'Olga')}`, HOST);
      expect(await lineOf(id)).toEqual(['Carla', 'Carl']);
    });
  });

  describe('somebody waiting', () => {
    test('has no part in the evening yet: no score, no ranking, no bottle, and is told what they wait for', async () => {
      const { id, code, guestKey } = await fullTable({ bring: true, wines: [{ name: 'Alfa' }] });
      const noSeat = { status: 400, body: { error: expect.stringMatching(/waiting list/) } };
      expect(await api('POST', `/${id}/my-wines`, BEN, { wines: [{ name: 'Bravo' }] })).toMatchObject(noSeat);
      expect(await guestApi('POST', `/${id}/my-wines`, guestKey, { wines: [{ name: 'Charlie' }] })).toMatchObject(noSeat);
      await api('POST', `/${id}/start`, HOST);
      expect(await api('PUT', `/${id}/entries/A`, BEN, { score: 90 })).toMatchObject(noSeat);
      expect(await guestApi('PUT', `/${id}/ranking`, guestKey, { flight: 1, order: ['A'] })).toMatchObject(noSeat);
      const after = await stored(id);
      expect([after.wines.length, after.entries.length]).toEqual([1, 0]);
      expect((await viewOf(id, BEN)).glasses).toBeNull();
      // A seat of their own, and the bottle is welcome.
      await giveSeat(id, await idOf(id, 'Ben'));
      expect((await api('POST', `/${id}/my-wines`, BEN, { wines: [{ name: 'Bravo' }] })).body.added).toBe(1);
      expect((await join(code, BEN)).body).toMatchObject({ already: true, waiting: false });
    });

    test('gives up their place by leaving, a guest with everything we hold of them, and comes back at the end of the line', async () => {
      const { id, code, guestKey } = await fullTable();
      expect(await guestApi('DELETE', `/${id}/me`, guestKey)).toEqual({ status: 200, body: { left: true } });
      expect(JSON.stringify(await stored(id))).not.toContain('Carla');
      await api('DELETE', `/${id}/me`, BEN);
      expect(await lineOf(id)).toEqual(['Carl']);
      expect((await join(code, BEN)).body.tasting.me.place).toBe(2);
      // The host may take somebody off it too.
      const res = await api('DELETE', `/${id}/tasters/${await idOf(id, 'Carl')}`, HOST);
      expect(res.body.tasting.tasters.filter((t) => t.state === 'waiting').map((t) => [t.name, t.place])).toEqual([['Ben', 1]]);
    });

    test('a guest who signs in keeps their place in the line, and of two places the earlier one', async () => {
      const { id, code, guestKey } = await fullTable();
      const before = (await rowsOf(id, 'waiting')).find((t) => !t.user);
      // Carl waits with his account, behind the guest whose key he holds.
      const claimed = await api('POST', `/${id}/claim`, CARL, { guestKey });
      expect(claimed.body.tasting.me).toMatchObject({ guest: false, name: 'Carl', state: 'waiting', place: 2 });
      expect(await lineOf(id)).toEqual(['Ben', 'Carl']);
      const row = (await rowsOf(id, 'waiting')).find((t) => String(t.user) === String(CARL));
      expect([String(row._id), row.waitingSince]).toEqual([String(before._id), before.waitingSince]);

      // The other way round: the account stood in the line before the guest did.
      const later = await joinGuest(code, 'Ben again');
      const bens = (await rowsOf(id, 'waiting')).find((t) => String(t.user) === String(BEN)).waitingSince;
      expect((await api('POST', `/${id}/claim`, BEN, { guestKey: later.guestKey })).body.tasting.me).toMatchObject({ state: 'waiting', place: 1 });
      expect((await rowsOf(id, 'waiting')).find((t) => String(t.user) === String(BEN)).waitingSince).toEqual(bens);
      // From now on he hears of it.
      await api('DELETE', `/${id}/me`, ANNA);
      expect((await told()).filter(([, type]) => type === 'tasting_seat').map(([to]) => to)).toEqual([String(BEN)]);
    });

    test('a guest in the line who signs in with an invitation to help does not bring that role into the line', async () => {
      const id = await newTasting({ mode: 'double_blind', keyHolder: 'helper', seats: 1 });
      const code = await openLink(id);
      await invite(id, CARL);
      await api('PUT', `/${id}/helper`, HOST, { tasterId: await idOf(id, 'Carl') });
      const { guestKey } = await joinGuest(code, 'Carl at the door');
      expect((await api('POST', `/${id}/claim`, CARL, { guestKey })).body.tasting.me).toMatchObject({ state: 'waiting', role: 'taster', place: 1 });
      expect((await rowsOf(id, 'waiting')).map((t) => t.role)).toEqual(['taster']);
    });

    test('reads their own place in the line in the export of their data, and nobody else\'s', async () => {
      const { tastingExportRow } = require('./tastingErasure');
      const { id } = await fullTable();
      const doc = await stored(id);
      const row = tastingExportRow(doc, String(CARL));
      expect(row).toMatchObject({ state: 'waiting', seats: 2, placeInLine: 3, waitingSince: doc.tasters.find((t) => String(t.user) === String(CARL)).waitingSince, joinedAt: null });
      expect(JSON.stringify(row)).not.toMatch(/Carla|Anna|Ben/);
      expect(tastingExportRow(doc, String(ANNA))).toMatchObject({ state: 'joined', seats: 2, placeInLine: null, waitingSince: null });
    });
  });

  describe('the end of the line', () => {
    test('when the results are out nobody waits any more, and somebody who leaves then seats and tells nobody', async () => {
      const { id, guestKey } = await fullTable();
      await api('POST', `/${id}/start`, HOST);
      // One wine is no result yet: the line stands.
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });
      expect(await lineOf(id)).toEqual(['Ben', 'Carla', 'Carl']);
      const out = await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(out.body.tasting).toMatchObject({ status: 'revealed', counts: { tasters: 2, waiting: 0 } });
      expect(auditRows('tasting.reveal').map(({ complete, unseated }) => [complete, unseated])).toEqual([[false, undefined], [true, 3]]);
      expect((await api('GET', `/${id}`, BEN)).status).toBe(404);
      expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(404);
      expect(JSON.stringify(await stored(id))).not.toContain('Carla');
      // The results are for the ones who tasted.
      expect((await told()).map(([to, type]) => [to, type])).toEqual([[String(ANNA), 'tasting_results']]);

      await api('DELETE', `/${id}/me`, ANNA);
      expect(await told()).toEqual([]);
      expect(await seatedNames(id)).toEqual(['Hanna Host']);
    });

    test('an invitation still open when the results are out gets no place in the line, and no seat, not even a free one', async () => {
      const id = await newTasting({ mode: 'open', seats: 1 });
      await invite(id, ANNA, BEN);
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      for (const seats of [1, 2, null]) {
        await setSeats(id, seats);
        expect(await sayYes(id, ANNA)).toMatchObject({ status: 409, body: { code: 'tasting_not_running' } });
        expect((await viewOf(id, ANNA)).me).toMatchObject({ state: 'invited', offer: 'none' });
      }
    });

    test('taking out the last hidden wine reveals the tasting, and empties the line with it', async () => {
      const { id } = await fullTable();
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A', 'B'] });
      const last = (await stored(id)).wines.find((w) => !w.revealedAt);
      expect((await api('DELETE', `/${id}/wines/${last._id}`, HOST)).body.tasting).toMatchObject({ status: 'revealed', counts: { waiting: 0 } });
      expect(auditRows('tasting.wines.remove')).toEqual([expect.objectContaining({ complete: true, unseated: 3 })]);
    });

    test('closing keeps only the people who had a seat: who waited, who never answered and who said no are gone', async () => {
      const { id } = await fullTable();
      const [silent, no] = await newMembers(2, 'asked');
      await invite(id, silent, no);
      await api('POST', `/${id}/respond`, no, { accept: false });
      expect((await api('GET', '', silent)).body.tastings.map((row) => row.state)).toEqual(['invited']);
      await api('POST', `/${id}/close`, HOST);
      expect((await stored(id)).tasters.map((t) => [String(t.user), t.state])).toEqual([[String(HOST), 'joined'], [String(ANNA), 'joined']]);
      expect(auditRows('tasting.close')).toEqual([expect.objectContaining({ via: 'rest', unseated: 5 })]);
      for (const user of [silent, no, BEN]) expect((await api('GET', '', user)).body.tastings).toEqual([]);
      expect(await sayYes(id, silent)).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
    });

    test.each([
      ['the results are out', (id) => api('POST', `/${id}/reveal`, HOST, { all: true })],
      ['the tasting is closed', (id) => api('POST', `/${id}/close`, HOST)],
    ])('since when somebody had waited for their seat goes with the line: %s', async (_, ends) => {
      const { tastingExportRow } = require('./tastingErasure');
      const { id } = await fullTable();
      await setSeats(id, 4);
      await api('POST', `/${id}/start`, HOST);
      const exportOf = async (user) => tastingExportRow(await stored(id), String(user));
      expect((await exportOf(BEN)).waitingSince).toBeInstanceOf(Date);
      expect((await ends(id)).status).toBe(200);
      const { tasters } = await stored(id);
      expect(tasters.map((t) => [t.state, t.waitingSince])).toEqual(Array(4).fill(['joined', null]));
      // The rest of each row is as it was.
      expect(tasters.map((t) => (t.user ? String(t.user) : t.guestName))).toEqual([String(HOST), String(ANNA), String(BEN), 'Carla']);
      expect(tasters.every((t) => t.joinedAt instanceof Date)).toBe(true);
      expect((await exportOf(BEN)).waitingSince).toBeNull();
    });

    describe('a yes that lands in the line in the moment that ends', () => {
      /** What gets in between the place in the line and the look for a seat: the first read of the tasting by its id that `nth` counts to. */
      const beforeTheLook = (nth, between) => {
        let reads = 0;
        return beforeNextWrite('findById', between, () => { reads += 1; return reads === nth; });
      };
      const out = (id) => () => api('POST', `/${id}/reveal`, HOST, { all: true });
      const running = async () => {
        const table = await fullTable();
        await api('POST', `/${table.id}/start`, HOST);
        audit.logAudit.mockClear();
        return table;
      };

      test('a guest is told that the link lets nobody in any more, and gets no key to nothing', async () => {
        const { id, code } = await running();
        const waylaid = beforeTheLook(1, out(id));
        const res = await guestApi('POST', '/join', null, { code, name: 'Dorotea' });
        expect(waylaid.used).toBe(true);
        expect(res).toMatchObject({ status: 404, body: { code: 'tasting_join_closed' } });
        expect(res.body).not.toHaveProperty('guestKey');
        expect(auditRows('tasting.guest.join')).toEqual([expect.objectContaining({ waiting: true })]);
        expect(JSON.stringify(await stored(id))).not.toContain('Dorotea');
      });

      test('a member by the link is told the same, and nobody is logged as seated who never was', async () => {
        const { id, code } = await running();
        const [late] = await newMembers(1, 'late');
        beforeTheLook(1, out(id));
        expect(await join(code, late)).toMatchObject({ status: 404, body: { code: 'tasting_join_closed' } });
        expect(auditRows('tasting.join')).toEqual([expect.objectContaining({ waiting: true })]);
      });

      test('an invited member is told that the tasting has moved on', async () => {
        const { id } = await running();
        const [late] = await newMembers(1, 'late');
        await invite(id, late);
        // The first read is their own of the invitation.
        const waylaid = beforeTheLook(2, out(id));
        expect(await sayYes(id, late)).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
        expect(waylaid.used).toBe(true);
        expect(auditRows('tasting.accept')).toEqual([expect.objectContaining({ waiting: true })]);
      });

      test('somebody the host takes off the line at once is not let in anew by the same yes', async () => {
        const { id, code } = await running();
        beforeTheLook(1, async () => {
          const row = (await stored(id)).tasters.find((t) => t.guestName === 'Dorotea');
          await api('DELETE', `/${id}/tasters/${row._id}`, HOST);
        });
        expect(await guestApi('POST', '/join', null, { code, name: 'Dorotea' })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
        expect(await lineOf(id)).toEqual(['Ben', 'Carla', 'Carl']);
      });
    });

    test('a yes that crosses the closing is told that the tasting is not there for them any more, and leaves nothing behind', async () => {
      const { id, code } = await fullTable();
      const [late] = await newMembers(1, 'late');
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/close`, HOST));
      expect(await join(code, late)).toMatchObject({ status: 404, body: { code: 'tasting_join_closed' } });
      expect((await stored(id)).tasters).toHaveLength(2);
    });
  });

  describe('a drop-out where each taster brings a bottle', () => {
    const table = async () => {
      const id = await newTasting({ mode: 'blind', bring: true, seats: 2, wines: [{ name: 'Alfa' }] });
      const code = await openLink(id);
      await join(code, ANNA);
      await join(code, BEN);
      await api('POST', `/${id}/my-wines`, ANNA, { wines: [{ name: 'Bravo' }] });
      return id;
    };
    const names = async (id) => (await stored(id)).wines.map((w) => [w.label.name, w.broughtBy && String(w.broughtBy)]);

    test('before the start the bottle goes with them, after it the bottle stays without their name; their seat goes to the line either way', async () => {
      const planned = await table();
      const hostRow = String((await stored(planned)).tasters[0]._id);
      await api('DELETE', `/${planned}/me`, ANNA);
      expect(await names(planned)).toEqual([['Alfa', hostRow]]);
      expect(await stateOf(planned, BEN)).toBe('joined');
      expect(auditRows('tasting.leave')[0]).toMatchObject({ seat: true, wines: 1 });

      const running = await table();
      await api('POST', `/${running}/start`, HOST);
      await api('DELETE', `/${running}/me`, ANNA);
      expect((await names(running)).find(([name]) => name === 'Bravo')).toEqual(['Bravo', null]);
      expect(await stateOf(running, BEN)).toBe('joined');
      expect(auditRows('tasting.leave')[1]).toMatchObject({ seat: true, wines: 0 });
    });
  });

  describe('when the server stops between a leave and the seat it frees', () => {
    test('the daily pass seats whoever was left waiting, and nobody whose seat is the host\'s to give', async () => {
      const { runTastingRetention } = require('./tastingRetentionJob');
      const { id } = await fullTable();
      const { id: scored } = await fullTable();
      await api('POST', `/${scored}/start`, HOST);
      await api('PUT', `/${scored}/entries/A`, HOST, { score: 90 });
      // Anna's row went, and nothing after it ran.
      for (const one of [id, scored]) await Tasting.updateOne({ _id: one }, { $pull: { tasters: { user: ANNA } } });
      jest.clearAllMocks();
      expect(await runTastingRetention()).toMatchObject({ seated: 1, closed: 0 });
      expect(await seatedNames(id)).toEqual(['Hanna Host', 'Ben']);
      expect(await lineOf(scored)).toEqual(['Ben', 'Carla', 'Carl']);
      expect((await told()).map(([to, type]) => [to, type])).toEqual([[String(BEN), 'tasting_seat']]);
      expect(await runTastingRetention()).toMatchObject({ seated: 0 });
    });

    describe('and the first in line is a guest, the host is told to tell them, and nobody is named', () => {
      const GUEST_NEWS = [String(HOST), 'tasting_dropout', 'Someone left "Friday flight". The seat went to a guest, who gets no notification: let them know.', null];
      /** Carla is first in line, and Anna's row went with nothing after it. */
      const cutShort = async () => {
        const table = await fullTable();
        await api('DELETE', `/${table.id}/me`, BEN);
        await Tasting.updateOne({ _id: table.id }, { $pull: { tasters: { user: ANNA } } });
        await told();
        return table;
      };

      test('by the daily pass', async () => {
        const { runTastingRetention } = require('./tastingRetentionJob');
        const { id } = await cutShort();
        expect(await runTastingRetention()).toMatchObject({ seated: 1 });
        expect(await seatedNames(id)).toEqual(['Hanna Host', 'Carla']);
        expect(await told()).toEqual([GUEST_NEWS]);
      });

      test('and by the next yes, where that comes first', async () => {
        const { id, code } = await cutShort();
        expect((await join(code, BEN)).body).toMatchObject({ waiting: true, tasting: { me: { place: 2 } } });
        expect(await seatedNames(id)).toEqual(['Hanna Host', 'Carla']);
        expect(await told()).toEqual([GUEST_NEWS]);
      });
    });

    test('and where the limit was cleared, everyone who waited for it, also after the first score', async () => {
      const { runTastingRetention } = require('./tastingRetentionJob');
      const { id } = await fullTable();
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, HOST, { score: 90 });
      await Tasting.updateOne({ _id: id }, { $set: { seats: null } });
      expect(await runTastingRetention()).toMatchObject({ seated: 3 });
      expect(await rowsOf(id, 'waiting')).toEqual([]);
      // Nobody left: the host is not told that somebody did.
      expect((await told()).filter(([, type]) => type === 'tasting_dropout')).toEqual([]);
    });

    test('a waiting list that cannot be seated fails neither the leave that freed the seat nor the deletion of old guests', async () => {
      const { id } = await fullTable();
      const real = Tasting.findById;
      const broken = jest.spyOn(Tasting, 'findById').mockImplementation((...args) => {
        // The one read of fillSeats; every other goes through.
        if (new Error().stack.includes('fillSeats')) throw new Error('the database is away');
        return real.apply(Tasting, args);
      });
      expect(await api('DELETE', `/${id}/me`, ANNA)).toEqual({ status: 200, body: { left: true } });
      broken.mockRestore();
      expect(audit.logger.warn).toHaveBeenCalled();
      expect(await stateOf(id, ANNA)).toBeNull();
      expect(auditRows('tasting.leave')).toHaveLength(1);
      expect((await told()).map(([, type]) => type)).toEqual(['tasting_dropout']);
    });

    test('a guest who waits in a tasting nobody touches is deleted the day it is closed for standing still', async () => {
      const { runTastingRetention } = require('./tastingRetentionJob');
      const { id, guestKey } = await fullTable();
      expect(await runTastingRetention({ now: Date.now() + (AUTO_CLOSE_IDLE_DAYS + 1) * DAY })).toMatchObject({ closed: 1 });
      expect(JSON.stringify(await stored(id))).not.toContain('Carla');
      expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(404);
      expect(auditRows('tasting.close')).toEqual([{ by: null, via: 'retention', unseated: 3 }]);
    });
  });
});
