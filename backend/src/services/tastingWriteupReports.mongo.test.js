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

const suite = tastingSuite('cellarion_contract_tastings_reports');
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

  test('a time that is no time is refused as that, whatever was sent for it, and never an error of the server', async () => {
    const { id } = await published();
    for (const editedAt of [{ toString: 1 }, [{ toString: 1 }], { toString: 1, valueOf: 1 }, ['2026-11-22'], 'yesterday', true, 7]) {
      const shown = { editedAt };
      expect([editedAt, (await api('PUT', `/${id}/writeup`, HOST, { text: 'x', shown })).status]).toEqual([editedAt, 400]);
      expect([editedAt, (await api('POST', `/${id}/writeup/takedown`, asModerator(), { shown })).status]).toEqual([editedAt, 400]);
    }
  });
});
