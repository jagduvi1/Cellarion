/**
 * The retention of tastings (services/tastingRetentionJob) against a REAL
 * MongoDB: which tastings the daily pass closes, and how it deletes the
 * guests of the ones closed long enough ago.
 *
 * WHY THIS TEST EXISTS:
 * The pass is a pair of queries over stored dates and a guarded write for
 * each guest seat. A tasting closed too early is revealed for good, and a
 * seat deleted in the moment its guest takes it along loses that person's
 * scores: both show only in what is stored after the pass has run.
 *
 * Every case runs the pass with its own `now`; nothing waits for a clock.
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

const { tastingSuite } = require('../routes/tastings.mongo.fixtures');
const { GUEST_RETENTION_DAYS, AUTO_CLOSE_IDLE_DAYS, AUTO_CLOSE_REVEALED_DAYS } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_retention');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingRetentionJob.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('the retention of tastings (real MongoDB)', () => {
  const {
    api, guestApi, HOST, ANNA, BEN, CARL, OUTSIDER, newTasting, openLink, joinGuest, beforeNextWrite, clearTastings,
  } = suite;
  const DAY = 24 * 60 * 60 * 1000;

  let Tasting; let audit; let runTastingRetention;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting } = suite.models);
    audit = require('./audit');
    ({ runTastingRetention } = require('./tastingRetentionJob'));
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  // The pass reads every tasting there is: each case starts with none.
  beforeEach(clearTastings);
  afterEach(suite.tidy);

  const statusOf = async (id) => (await Tasting.findById(id).lean()).status;
  const passAt = (days) => runTastingRetention({ now: Date.now() + days * DAY });
  /** A tasting with one guest in its lobby; returns its id. */
  const withGuest = async (settings) => {
    const id = await newTasting(settings);
    await joinGuest(await openLink(id), 'Carla');
    return id;
  };

  describe('a tasting nobody closes', () => {
    test('one that holds a guest and has stood still for 45 days is closed; one of members only is left as it is', async () => {
      const withAGuest = await withGuest({ mode: 'blind' });
      const membersOnly = await newTasting({ mode: 'blind' });
      await api('POST', '/join', ANNA, { code: await openLink(membersOnly) });

      expect(await passAt(AUTO_CLOSE_IDLE_DAYS - 1)).toMatchObject({ closed: 0 });
      expect(await statusOf(withAGuest)).toBe('planned');
      expect(await passAt(AUTO_CLOSE_IDLE_DAYS + 1)).toMatchObject({ closed: 1 });
      expect(await statusOf(withAGuest)).toBe('closed');
      expect(await statusOf(membersOnly)).toBe('planned');
      expect(await passAt(400)).toMatchObject({ closed: 0 });
      expect(await statusOf(membersOnly)).toBe('planned');
    });

    test('what a guest who has left had said their bottle cost does not stay for good: a tasting that stopped while running closes for it as it does for the guest, and the points stay', async () => {
      const PRICE = 1234;
      /** Carla brings a bottle and says its price, Anna guesses it, and the evening stops with the host's wine still hidden. */
      const stopped = async (goes, { says = { price: PRICE }, ...settings } = {}) => {
        const id = await newTasting({ mode: 'blind', bring: true, currency: 'SEK', guessFields: [{ field: 'price', points: 10 }], wines: [{ name: 'Mystery Rioja' }], ...settings });
        const code = await openLink(id);
        await api('POST', '/join', ANNA, { code });
        const { guestKey } = await joinGuest(code, 'Carla');
        await guestApi('POST', `/${id}/my-wines`, guestKey, { wines: [{ name: 'Gran Reserva' }] });
        const carlas = async () => (await Tasting.findById(id).lean()).wines[1];
        expect((await guestApi('PATCH', `/${id}/my-wines/${(await carlas())._id}`, guestKey, { answer: says })).status).toBe(200);
        await api('POST', `/${id}/start`, HOST);
        const { letter } = await carlas();
        await api('PUT', `/${id}/entries/${letter}`, ANNA, { guess: { price: PRICE } });
        await api('POST', `/${id}/reveal`, HOST, { letters: [letter] });
        expect((await goes(id, guestKey)).status).toBe(200);
        return { id, letter, price: async () => (await carlas()).answer.price };
      };
      const leaves = (id, guestKey) => guestApi('DELETE', `/${id}/me`, guestKey);
      const takenOut = async (id) => api('DELETE', `/${id}/tasters/${(await Tasting.findById(id).lean()).tasters.find((row) => !row.user)._id}`, HOST);
      const annas = async (id) => { const { leaderboard, tasters } = (await api('GET', `/${id}`, HOST)).body.tasting; return leaderboard.find((row) => tasters.find((one) => String(one.id) === String(row.taster)).name === 'Anna').points; };

      const left = [await stopped(leaves), await stopped(takenOut)];
      const inTenDays = await stopped(leaves, { date: new Date(Date.now() + 10 * DAY).toISOString() });
      // Nothing of hers is in this one but what the wine is.
      const nothingSaid = await stopped(leaves, { says: { vintage: 2011 } });

      expect(await passAt(AUTO_CLOSE_IDLE_DAYS - 1)).toMatchObject({ closed: 0 });
      for (const { id, price } of left) expect([await statusOf(id), await price(), await annas(id)]).toEqual(['running', PRICE, 10]);
      expect(await passAt(AUTO_CLOSE_IDLE_DAYS + 1)).toMatchObject({ closed: 2 });
      for (const { id, price } of left) {
        expect([await statusOf(id), await price(), await annas(id)]).toEqual(['closed', null, 10]);
        // Not in any other place either, but for the guess Anna made herself.
        const { entries, ...stored } = await Tasting.findById(id).lean();
        expect(entries.map((entry) => entry.guess.price)).toEqual([PRICE]);
        expect(JSON.stringify(stored)).not.toMatch(new RegExp(`Carla|\\b${PRICE}\\b`));
      }
      expect([await statusOf(inTenDays.id), await inTenDays.price()]).toEqual(['running', PRICE]);
      expect(await passAt(10 + AUTO_CLOSE_IDLE_DAYS + 1)).toMatchObject({ closed: 1 });
      expect([await statusOf(inTenDays.id), await inTenDays.price()]).toEqual(['closed', null]);
      expect(await passAt(400)).toMatchObject({ closed: 0 });
      expect(await statusOf(nothingSaid.id)).toBe('running');
    });

    test('one of members only keeps who sat at it, and after 45 days nothing of who never did: the invitations, the noes, the waiting list and whom the host took out', async () => {
      const inTenDays = new Date(Date.now() + 10 * DAY).toISOString();
      const never = async (settings) => {
        const id = await newTasting({ mode: 'blind', seats: 1, place: 'Storgatan 1, my home', ...settings });
        await api('POST', `/${id}/invitations`, HOST, { userIds: [ANNA, BEN, CARL, OUTSIDER].map(String) });
        await api('POST', `/${id}/respond`, BEN, { accept: false });
        await api('POST', `/${id}/respond`, CARL, { accept: true });
        const { tasters } = await Tasting.findById(id).lean();
        await api('DELETE', `/${id}/tasters/${tasters.find((row) => String(row.user) === String(OUTSIDER))._id}`, HOST);
        return id;
      };
      const [planned, running, dated] = [await never(), await never(), await never({ date: inTenDays })];
      await api('POST', `/${running}/start`, HOST);
      const kept = async (id) => { const doc = await Tasting.findById(id).lean(); return [doc.status, doc.tasters.map((row) => row.state), doc.keptOut.length]; };
      const all = [['joined', 'invited', 'declined', 'waiting'], 1];
      expect(await kept(planned)).toEqual(['planned', ...all]);

      expect(await passAt(AUTO_CLOSE_IDLE_DAYS - 1)).toMatchObject({ closed: 0, unanswered: 0 });
      expect(await kept(planned)).toEqual(['planned', ...all]);
      const before = await Tasting.findById(planned).lean();
      expect(await passAt(AUTO_CLOSE_IDLE_DAYS + 1)).toMatchObject({ closed: 0, unanswered: 6 });
      expect(await kept(planned)).toEqual(['planned', ['joined'], 0]);
      expect(await kept(running)).toEqual(['running', ['joined'], 0]);
      // The evening of this one is not 45 days ago yet.
      expect(await kept(dated)).toEqual(['planned', ...all]);
      const after = await Tasting.findById(planned).lean();
      // The screens are told, and the clock of its last change stands.
      expect([after.version, after.updatedAt, after.wines]).toEqual([before.version + 1, before.updatedAt, before.wines]);
      for (const user of [ANNA, CARL]) expect((await api('GET', `/${planned}`, user)).status).toBe(404);
      expect((await api('GET', '', ANNA)).body.tastings.map((row) => row.id)).toEqual([dated]);
      expect(audit.logAudit.mock.calls.filter((c) => c[1] === 'tasting.invitations.expire').map((c) => [c[0], String(c[2].id), c[3]]))
        .toEqual([[null, planned, { rows: 3, via: 'retention' }], [null, running, { rows: 3, via: 'retention' }]]);
      expect(await passAt(AUTO_CLOSE_IDLE_DAYS + 1)).toMatchObject({ unanswered: 0 });
    });

    test('and an answer that comes while the pass is at work counts: who has a seat by then keeps it', async () => {
      const id = await newTasting({ mode: 'blind' });
      await api('POST', `/${id}/invitations`, HOST, { userIds: [ANNA, BEN].map(String) });
      const old = () => Tasting.updateOne({ _id: id }, { $set: { updatedAt: new Date(Date.now() - 100 * DAY) } }, { timestamps: false });
      await old();
      const waylaid = beforeNextWrite('findOneAndUpdate', async () => { await api('POST', `/${id}/respond`, ANNA, { accept: true }); await old(); }, (filter) => String(filter._id) === String(id));
      expect(await passAt(0)).toMatchObject({ unanswered: 1 });
      expect(waylaid.used).toBe(true);
      expect((await Tasting.findById(id).lean()).tasters.map((row) => String(row.user))).toEqual([HOST, ANNA].map(String));
    });

    test('closed by the pass before it ever started, it is a record like any other: letters, frozen figures, a shut link', async () => {
      const id = await withGuest({ mode: 'blind' });
      await passAt(AUTO_CLOSE_IDLE_DAYS + 1);
      const stored = await Tasting.findById(id).lean();
      expect(stored).toMatchObject({ status: 'closed', joinOpen: false, startedAt: null, lettersDealt: 3 });
      expect(stored.wines.map((w) => [w.letter, w.bag, Boolean(w.revealedAt), w.result && w.result.count])).toEqual([
        ['A', 1, true, 0], ['B', 2, true, 0], ['C', 3, true, 0],
      ]);
      expect(audit.logAudit.mock.calls.filter((c) => c[1] === 'tasting.close').map((c) => [c[0], c[3]])).toEqual([[null, { via: 'retention' }]]);
    });

    test('one its host comes back to while the pass is at work is left to them: nothing is revealed, and the table can taste', async () => {
      const id = await withGuest({ mode: 'blind' });
      const waylaid = beforeNextWrite('findOneAndUpdate', async () => {
        // The host presses Start on the day of the pass.
        await api('POST', `/${id}/start`, HOST);
        await Tasting.updateOne({ _id: id }, { $set: { updatedAt: new Date(Date.now() + (AUTO_CLOSE_IDLE_DAYS + 1) * DAY) } }, { timestamps: false });
      });
      expect(await passAt(AUTO_CLOSE_IDLE_DAYS + 1)).toMatchObject({ closed: 0 });
      expect(waylaid.used).toBe(true);
      const stored = await Tasting.findById(id).lean();
      expect(stored.status).toBe('running');
      expect(stored.wines.every((w) => !w.revealedAt)).toBe(true);
      expect(audit.logAudit.mock.calls.filter((c) => c[1] === 'tasting.close')).toEqual([]);

      // And one that is given a new date in that moment.
      const moved = await withGuest({ mode: 'blind' });
      beforeNextWrite('findOneAndUpdate', () => Tasting.updateOne({ _id: moved }, { $set: { date: new Date(Date.now() + 90 * DAY) } }, { timestamps: false }), (filter) => String(filter._id) === String(moved));
      await passAt(AUTO_CLOSE_IDLE_DAYS + 1);
      expect(await statusOf(moved)).toBe('planned');
    });

    test('one whose wines are all revealed is closed seven days later, whoever is in it', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(await passAt(AUTO_CLOSE_REVEALED_DAYS - 1)).toMatchObject({ closed: 0 });
      expect(await passAt(AUTO_CLOSE_REVEALED_DAYS + 1)).toMatchObject({ closed: 1 });
      expect(await statusOf(id)).toBe('closed');
    });

    test('a tasting planned for a date still ahead is never closed for standing still', async () => {
      const inTwoMonths = new Date(Date.now() + 60 * DAY).toISOString();
      const id = await withGuest({ mode: 'blind', date: inTwoMonths });
      // Set up early, one guest in the lobby, untouched since: the evening is still two weeks off.
      expect(await passAt(AUTO_CLOSE_IDLE_DAYS + 1)).toMatchObject({ closed: 0 });
      const stored = await Tasting.findById(id).lean();
      expect(stored.status).toBe('planned');
      expect(stored.wines.every((w) => !w.revealedAt && !w.letter)).toBe(true);
      expect(stored.joinOpen).toBe(true);
    });

    test('the 45 days count from the later of its last change and its date', async () => {
      const inTenDays = new Date(Date.now() + 10 * DAY).toISOString();
      const id = await withGuest({ mode: 'blind', date: inTenDays });
      // 46 days after the last change, 36 after the evening.
      expect(await passAt(AUTO_CLOSE_IDLE_DAYS + 1)).toMatchObject({ closed: 0 });
      expect(await statusOf(id)).toBe('planned');
      expect(await passAt(10 + AUTO_CLOSE_IDLE_DAYS - 1)).toMatchObject({ closed: 0 });
      expect(await passAt(10 + AUTO_CLOSE_IDLE_DAYS + 1)).toMatchObject({ closed: 1 });
      expect(await statusOf(id)).toBe('closed');

      // A date long past does not shorten the wait after a change made today.
      const lastYear = await withGuest({ mode: 'blind', date: new Date(Date.now() - 300 * DAY).toISOString() });
      expect(await passAt(AUTO_CLOSE_IDLE_DAYS - 1)).toMatchObject({ closed: 0 });
      expect(await statusOf(lastYear)).toBe('planned');
      expect(await passAt(AUTO_CLOSE_IDLE_DAYS + 1)).toMatchObject({ closed: 1 });
    });
  });

  describe('the guests of a tasting closed 30 days ago', () => {
    /** A closed tasting two guests scored in; returns its id and their keys. */
    const closedWithTwoGuests = async () => {
      const id = await newTasting({ mode: 'open' });
      const code = await openLink(id);
      const carla = (await joinGuest(code, 'Carla')).guestKey;
      const dora = (await joinGuest(code, 'Dora')).guestKey;
      await api('POST', `/${id}/start`, HOST);
      await guestApi('PUT', `/${id}/entries/A`, carla, { score: 90, note: 'Carla\'s' });
      await guestApi('PUT', `/${id}/entries/A`, dora, { score: 70, note: 'Dora\'s' });
      await api('PUT', `/${id}/entries/A`, HOST, { score: 80 });
      await api('POST', `/${id}/close`, HOST);
      return { id, carla, dora };
    };

    test('each seat goes with its scores, and the pass says how many it deleted', async () => {
      const { id, carla } = await closedWithTwoGuests();
      expect(await passAt(GUEST_RETENTION_DAYS - 1)).toMatchObject({ tastings: 0, guests: 0 });
      expect((await Tasting.findById(id).lean()).tasters).toHaveLength(3);

      jest.clearAllMocks();
      expect(await passAt(GUEST_RETENTION_DAYS + 1)).toMatchObject({ tastings: 1, guests: 2 });
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters.map((t) => String(t.user))).toEqual([String(HOST)]);
      expect(stored.entries.map((e) => e.score)).toEqual([80]);
      expect(stored.guestsPurgedAt).toBeInstanceOf(Date);
      expect(stored.wines[0].result).toMatchObject({ average: 80, count: 3 });
      expect((await guestApi('GET', `/${id}`, carla)).status).toBe(404);
      expect(audit.logAudit.mock.calls.filter((c) => c[1] === 'tasting.guests.delete').map((c) => [c[0], c[3]])).toEqual([[null, { guests: 2, via: 'retention' }]]);
      // Nothing is left for the next pass.
      expect(await passAt(GUEST_RETENTION_DAYS + 2)).toMatchObject({ tastings: 0, guests: 0 });
    });

    test('a seat its guest takes along while the pass is at work keeps its scores, and is not counted as deleted', async () => {
      const { id, carla, dora } = await closedWithTwoGuests();
      // The pass has read the tasting and is about to delete; Carla signs in and claims her seat.
      const waylaid = beforeNextWrite('updateOne', () => api('POST', `/${id}/claim`, CARL, { guestKey: carla }), (filter) => filter.status === 'closed');

      expect(await passAt(GUEST_RETENTION_DAYS + 1)).toMatchObject({ tastings: 1, guests: 1 });
      expect(waylaid.used).toBe(true);
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters.map((t) => String(t.user)).sort()).toEqual([String(HOST), String(CARL)].sort());
      expect(stored.entries.map((e) => [e.score, e.note]).sort()).toEqual([[80, ''], [90, 'Carla\'s']]);
      expect(stored.guestsPurgedAt).toBeInstanceOf(Date);
      expect((await guestApi('GET', `/${id}`, dora)).status).toBe(404);
      const carl = (await api('GET', `/${id}`, CARL)).body.tasting;
      expect(carl.glasses.find((g) => g.letter === 'A').my).toMatchObject({ score: 90, note: 'Carla\'s' });
    });
  });
});
