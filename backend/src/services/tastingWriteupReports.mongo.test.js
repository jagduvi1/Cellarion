/**
 * What readers write about the page of a write-up (services/
 * tastingWriteupReports), and the times a text is known by (tastingWriteupOps),
 * through the routers against a REAL MongoDB. The rest of the write-up is
 * services/tastingWriteupOps.mongo.test.js, a suite of its own because every
 * request in one comes out of the budget of the same few people.
 *
 * WHY THIS TEST EXISTS:
 * A reader is always answered that their report was sent, so that nobody learns
 * that others have complained. A report that was dropped looks the same to them,
 * and it may have been the one that said who is hurt.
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
const { LIMITS } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_reports', { mount: (app) => app.use('/api/discussions', require('../routes/discussions')) });
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingWriteupReports.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('reports on a write-up (real MongoDB)', () => {
  const { api, call, token, HOST, BEN, CARL, newTasting, clearTastings } = suite;

  let DiscussionReport; let limits;
  beforeAll(async () => {
    await suite.start();
    DiscussionReport = require('../models/DiscussionReport');
    await DiscussionReport.syncIndexes();
    limits = require('../middleware/tastingLimits');
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  // Every request here comes from one address: each case has the address's whole budget.
  beforeEach(() => { for (const key of ['127.0.0.1', '::ffff:127.0.0.1', '::1', '::/64']) limits.writeupReportLimiter.resetKey(key); });
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => DiscussionReport.deleteMany({}));

  const asModerator = () => token(suite.oid(), { roles: ['moderator'] });
  const report = (link, body, as) => call('POST', `/api/tasting-writeups/${link}/report`, { body, as });
  /** A closed tasting of the host's with a published page. */
  const published = async () => {
    const id = await newTasting();
    await api('POST', `/${id}/start`, HOST);
    await api('POST', `/${id}/close`, HOST);
    const res = await api('PUT', `/${id}/writeup`, HOST, { text: 'C was the surprise.', published: true });
    if (res.status !== 200) throw new Error(`not published: ${JSON.stringify(res.body)}`);
    return { id, link: res.body.tasting.writeup.token };
  };

  test('what a member writes while their first report waits is added to that one, the newest words first, and a second one without words takes none away', async () => {
    const { id, link } = await published();
    const theirs = async () => (await DiscussionReport.find({ tasting: id }).lean()).map((row) => [String(row.user), row.reason, row.details]);
    await report(link, { reason: 'other' }, BEN);
    expect(await report(link, { reason: 'harassment', details: 'It names my daughter Eva and her school' }, BEN)).toEqual({ status: 201, body: { reported: true } });
    expect(await theirs()).toEqual([[String(BEN), 'harassment', 'It names my daughter Eva and her school']]);
    await report(link, { reason: 'other' }, BEN);
    expect(await theirs()).toEqual([[String(BEN), 'harassment', 'It names my daughter Eva and her school']]);
    // Sent twice in one moment, by an impatient tap.
    await Promise.all([1, 2].map(() => report(link, { reason: 'other', details: 'And our street' }, BEN)));
    expect(await theirs()).toEqual([[String(BEN), 'other', 'And our street\n\nIt names my daughter Eva and her school']]);
    // As long as one report may be, and what was written last is whole.
    const { reportWriteup } = require('./tastingWriteupReports');
    await reportWriteup({ req: { user: { id: String(BEN) }, headers: {} } }, link, { reason: 'other', details: 'x'.repeat(990) });
    const [[, , details]] = await theirs();
    expect([details.length <= 1000, details.startsWith('x'.repeat(990))]).toEqual([true, true]);
    // Once a moderator has dealt with it, the next one is a report of its own.
    await DiscussionReport.updateMany({}, { $set: { status: 'dismissed' } });
    await reportWriteup({ req: { user: { id: String(BEN) }, headers: {} } }, link, { reason: 'spam', details: 'Still there' });
    expect((await theirs()).map(([, reason, words]) => [reason, words]).sort()).toEqual([['other', details], ['spam', 'Still there']]);
  });

  test('twenty reports without a word do not keep out the one that says who is hurt', async () => {
    const { id, link } = await published();
    const { reportWriteup } = require('./tastingWriteupReports');
    const send = (body, user = null) => reportWriteup({ req: { user: user && { id: String(user) }, headers: {} } }, link, body);
    await send({ reason: 'spam', details: 'I was here first' });
    for (let i = 1; i < LIMITS.writeupReports; i++) await send({ reason: 'spam' });
    expect(await report(link, { reason: 'other', details: 'I am Eva. Please take my name away' })).toEqual({ status: 201, body: { reported: true } });
    await send({ reason: 'harassment', details: 'Mine too' }, CARL);
    const rows = await DiscussionReport.find({ tasting: id }).lean();
    expect(rows).toHaveLength(LIMITS.writeupReports);
    expect(rows.filter((row) => row.details).map((row) => [row.user && String(row.user), row.reason, row.details]).sort((a, b) => a[2].localeCompare(b[2]))).toEqual([
      [null, 'other', 'I am Eva. Please take my name away'], [null, 'spam', 'I was here first'], [String(CARL), 'harassment', 'Mine too'],
    ]);
    // With words in all of them nothing gives way, and one without words never takes a place.
    for (let i = 3; i < LIMITS.writeupReports; i++) await send({ reason: 'other', details: `Words ${i}` });
    await send({ reason: 'other', details: 'One too many' });
    const texts = (await DiscussionReport.find({ tasting: id }).lean()).map((row) => row.details);
    expect([texts.length, texts.includes('One too many'), texts.includes('I was here first')]).toEqual([LIMITS.writeupReports, false, true]);
  });

  describe('in the moderators\' queue', () => {
    const queue = async () => (await call('GET', '/api/discussions/moderation/reports', { as: asModerator() })).body.reports;
    /** A moderator has dealt with this report, as they had it on their screen. */
    const dealWith = (row, body) => call('PATCH', `/api/discussions/moderation/reports/${row._id}`, { as: asModerator(), body: { status: 'dismissed', shown: { createdAt: row.createdAt }, ...body } });
    const stored = (row) => DiscussionReport.findById(row._id).lean();
    const LOOK_AGAIN = { status: 409, body: { code: 'report_changed', error: expect.stringMatching(/look again/i) } };

    test('words a member adds to their waiting report are not dismissed by a moderator who has not read them', async () => {
      const { link } = await published();
      await report(link, { reason: 'spam' }, BEN);
      const [read] = await queue();
      expect(read.details).toBeUndefined();
      await report(link, { reason: 'harassment', details: 'It names my daughter Eva and her school' }, BEN);
      for (const status of ['dismissed', 'resolved']) expect(await dealWith(read, { status })).toMatchObject(LOOK_AGAIN);
      expect(await stored(read)).toMatchObject({ status: 'pending', details: 'It names my daughter Eva and her school' });
      const [now] = await queue();
      expect(now).toMatchObject({ _id: read._id, details: 'It names my daughter Eva and her school' });
      expect(await dealWith(now)).toMatchObject({ status: 200, body: { report: { status: 'dismissed' } } });
      expect(await queue()).toEqual([]);
    });

    test('nor is a report with words that took the place of one without', async () => {
      const { link } = await published();
      const { reportWriteup } = require('./tastingWriteupReports');
      for (let i = 0; i < LIMITS.writeupReports; i++) await reportWriteup({ req: { user: null, headers: {} } }, link, { reason: 'spam' });
      const read = await queue();
      await report(link, { reason: 'other', details: 'I am Eva. Please take my name away' });
      const hers = await DiscussionReport.findOne({ details: /Eva/ }).lean();
      expect(await dealWith(read.find((row) => row._id === String(hers._id)))).toMatchObject(LOOK_AGAIN);
      expect((await stored(hers)).status).toBe('pending');
      // The others are as they were read.
      expect((await dealWith(read.find((row) => row._id !== String(hers._id)))).status).toBe(200);
    });

    test('a report whose words are new goes to the front, and is later than the text its words are about', async () => {
      const { id, link } = await published();
      await report(link, { reason: 'spam' }, BEN);
      await report(link, { reason: 'other', details: 'Not my taste' }, CARL);
      expect((await queue()).map((row) => row.user.username)).toEqual(['user3', 'user2']);
      expect((await api('PUT', `/${id}/writeup`, HOST, { text: 'Eva fell asleep.' })).status).toBe(200);
      await report(link, { reason: 'harassment', details: 'Now it names Eva' }, BEN);
      const [first, second] = await queue();
      expect([first, second].map((row) => [row.user.username, row.createdAt > row.tasting.writeup.editedAt])).toEqual([['user2', true], ['user3', false]]);
      // One that says nothing new stays where it is.
      await report(link, { reason: 'other', details: 'Not my taste' }, CARL);
      expect((await queue()).map((row) => row.user.username)).toEqual(['user2', 'user3']);
    });

    test('what was on the screen is a time or is refused, and without it a report is dealt with as it stands', async () => {
      const { link } = await published();
      await report(link, { reason: 'spam', details: 'Words' }, BEN);
      const [row] = await queue();
      for (const createdAt of ['yesterday', { a: 1 }, null, 7]) expect([createdAt, (await dealWith(row, { shown: { createdAt } })).status]).toEqual([createdAt, 400]);
      expect((await dealWith(row, { status: 'pending' })).status).toBe(400);
      expect((await dealWith({ _id: String(suite.oid()), createdAt: row.createdAt })).status).toBe(404);
      expect((await stored(row)).status).toBe('pending');
      expect(await dealWith(row, { shown: undefined, status: 'resolved' })).toMatchObject({ status: 200, body: { report: { status: 'resolved', resolvedAt: expect.any(String) } } });
    });
  });

  test('a time that is no time is refused as that, whatever was sent for it, and never an error of the server', async () => {
    const { id } = await published();
    for (const editedAt of [{ toString: 1 }, [{ toString: 1 }], { toString: 1, valueOf: 1 }, ['2026-11-22'], 'yesterday', true, 7]) {
      const shown = { editedAt };
      expect([editedAt, (await api('PUT', `/${id}/writeup`, HOST, { text: 'x', shown })).status]).toEqual([editedAt, 400]);
      expect([editedAt, (await api('POST', `/${id}/writeup/takedown`, asModerator(), { shown })).status]).toEqual([editedAt, 400]);
    }
  });
});
