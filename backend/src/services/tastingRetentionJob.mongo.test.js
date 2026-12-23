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
    api, guestApi, HOST, ANNA, CARL, newTasting, openLink, joinGuest, beforeNextWrite, clearTastings,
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
