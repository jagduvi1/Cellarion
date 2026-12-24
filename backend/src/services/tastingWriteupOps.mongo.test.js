/**
 * The write-up of a closed tasting, from its host's text to the page anybody
 * with the link reads, against a REAL MongoDB: who may write, publish, read,
 * report and take down (services/tastingWriteupOps, tastingWriteupReports,
 * routes/tastingWriteups), and that a page dies with whatever it stood on.
 *
 * WHY THIS TEST EXISTS:
 * A page is public and names people if its host lets it. What it holds is
 * decided by what one query selects, that a link is dead by one guarded update,
 * and that nothing of it is left by deletions in three places. None of that
 * shows on a mocked model. What the page holds field by field is
 * services/tastingWriteup.test.js.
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
const { logAudit, logger } = require('./audit');
const { LIMITS, RATE, WRITEUP_REPORTS, WRITEUP_REPORT_RETENTION_DAYS, GUEST_RETENTION_DAYS } = require('../config/tastings');

jest.setTimeout(120000);

const DAY = 24 * 60 * 60 * 1000;
const suite = tastingSuite('cellarion_contract_tastings_writeup', { mount: (app) => app.use('/api/discussions', require('../routes/discussions')) });
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingWriteupOps.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('the write-up of a closed tasting (real MongoDB)', () => {
  const {
    api, guestApi, raw, call, token, HOST, ANNA, BEN, CARL, OUTSIDER, BAROLO, CHABLIS, newTasting, openLink, joinGuest, beforeNextWrite, clearTastings,
  } = suite;

  let Tasting; let DiscussionReport; let limits;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting } = suite.models);
    DiscussionReport = require('../models/DiscussionReport');
    // A member's one waiting report is what its unique index says.
    await DiscussionReport.syncIndexes();
    limits = require('../middleware/tastingLimits');
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  // Every request here comes from one address: each case has the address's whole budget.
  beforeEach(() => {
    for (const limiter of [limits.writeupReadLimiter, limits.writeupReportLimiter]) for (const key of ['127.0.0.1', '::ffff:127.0.0.1', '::1', '::/64']) limiter.resetKey(key);
  });
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => DiscussionReport.deleteMany({}));

  const MODERATOR = suite.oid();
  const asModerator = () => token(MODERATOR, { roles: ['moderator'] });
  const asDemo = () => token(HOST, { isDemo: true });
  const stored = (id) => Tasting.findById(id).lean();
  const write = (id, as, body) => api('PUT', `/${id}/writeup`, as, body);
  /** The same without a request, for a case that saves more often than one member may. */
  const saved = (id, text) => require('./tastingWriteupOps').setWriteup({ req: { user: { id: String(HOST) } } }, id, { text });
  const page = (link) => call('GET', `/api/tasting-writeups/${link}`);
  const report = (link, body = { reason: 'harassment' }, as) => call('POST', `/api/tasting-writeups/${link}/report`, { body, as });
  const takeDown = (id, body, as = asModerator()) => api('POST', `/${id}/writeup/takedown`, as, body);
  const queue = async (as = asModerator()) => (await call('GET', '/api/discussions/moderation/reports', { as })).body.reports;
  const auditOf = (action) => logAudit.mock.calls.filter(([, name]) => name === action);
  const GONE = { status: 404, body: { error: 'Tasting not found', code: 'tasting_not_found' } };

  /** A tasting Anna, Ben and a guest came to and scored; closed unless told otherwise. */
  const evening = async ({ close = true, ...settings } = {}) => {
    const id = await newTasting({ place: 'Storgatan 5', theme: 'Secret theme', date: '2026-11-20T19:00:00.000Z', currency: 'SEK', showPrices: true, ...settings });
    const code = await openLink(id);
    for (const user of [ANNA, BEN]) await api('POST', '/join', user, { code });
    const { guestKey } = await joinGuest(code, 'Guest Carla');
    await api('POST', `/${id}/start`, HOST);
    for (const [user, score] of [[HOST, 90], [ANNA, 88], [BEN, 77]]) await api('PUT', `/${id}/entries/A`, user, { score, note: 'quince and tar' });
    await guestApi('PUT', `/${id}/entries/A`, guestKey, { score: 81, note: 'like my cellar' });
    await api('PUT', `/${id}/entries/B`, HOST, { score: 93 });
    if (close) await api('POST', `/${id}/close`, HOST);
    jest.clearAllMocks();
    return { id, guestKey, code };
  };
  /** The same with a published write-up → { id, guestKey, link, code } */
  const published = async (text = 'C was the surprise.', settings) => {
    const made = await evening(settings);
    const res = await write(made.id, HOST, { text, published: true });
    if (res.status !== 200) throw new Error(`not published: ${JSON.stringify(res.body)}`);
    return { ...made, link: res.body.tasting.writeup.token };
  };

  describe('writing and publishing', () => {
    test('only the host writes it, and only once the tasting is closed', async () => {
      const { id, guestKey } = await evening({ close: false });
      expect(await write(id, HOST, { text: 'Too early' })).toMatchObject({ status: 409, body: { code: 'tasting_not_closed' } });
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(await write(id, HOST, { text: 'Still open', published: true })).toMatchObject({ status: 409, body: { code: 'tasting_not_closed' } });
      expect((await stored(id)).writeup).toBeUndefined();
      await api('POST', `/${id}/close`, HOST);

      expect(await write(id, ANNA, { text: 'Mine' })).toMatchObject({ status: 403, body: { code: 'tasting_host_only' } });
      expect(await write(id, OUTSIDER, { text: 'Mine' })).toMatchObject(GONE);
      // A guest's key is no session, and their own router has no such route.
      expect((await raw('PUT', `/api/tastings/${id}/writeup`, { guestKey, body: { text: 'Mine' } })).status).toBe(401);
      expect((await raw('PUT', `/api/tasting-guest/${id}/writeup`, { guestKey, body: { text: 'Mine' } })).status).toBe(404);
      expect((await stored(id)).writeup).toBeUndefined();

      const res = await write(id, HOST, { text: 'What an evening' });
      expect(res).toMatchObject({ status: 200, body: { changed: ['text'], tasting: { writeup: { text: 'What an evening', published: false, token: null, takenDown: false }, can: { writeup: true, publish: true } } } });
    });

    test('publishing gives a 22-character link that answers without a session, kept by nothing on the way and out of every index', async () => {
      const { link } = await published();
      expect(link).toMatch(/^[A-Za-z0-9_-]{22}$/);
      for (const [path, status] of [[link, 200], ['A'.repeat(22), 404]]) {
        const res = await raw('GET', `/api/tasting-writeups/${path}`);
        expect([path, res.status, res.headers.get('cache-control'), res.headers.get('x-robots-tag')]).toEqual([path, status, 'no-store', 'noindex, nofollow']);
      }
    });

    test('the public answer is the host\'s preview, and holds nobody\'s name, score or note, no price, place, theme or join code, and no id but the registry\'s', async () => {
      const { id, link, code } = await published();
      const preview = (await api('GET', `/${id}`, HOST)).body.tasting.writeup.page;
      const { status, body } = await page(link);
      expect(status).toBe(200);
      expect(body).toEqual({ page: preview });
      expect(body.page).toMatchObject({ name: 'Friday flight', date: '2026-11-20T19:00:00.000Z', mode: 'blind', method: 'score', scale: '100', text: 'C was the surprise.' });
      // Four scored A, one alone scored B: that one's average is a person's own score, so it is not told.
      const row = (letter) => body.page.wines.find((wine) => wine.letter === letter);
      expect(row('A')).toMatchObject({ average: 84, count: 4 });
      expect(row('B')).toMatchObject({ average: null, count: 1, rank: 1 });

      const doc = await stored(id);
      const sent = JSON.stringify(body);
      const secrets = [
        'quince', 'cellar', 'Hanna', 'Anna', 'Ben', 'Carla', 'user0', 'Storgatan', 'Secret theme', 'SEK', code, link,
        id, HOST, ANNA, ...doc.tasters.map((t) => t._id), ...doc.wines.flatMap((w) => [w._id, w.bottle, w.pick]).filter(Boolean),
      ].map(String);
      expect(secrets.filter((secret) => sent.includes(secret))).toEqual([]);
      // The price and the lone score as words of their own: figures like theirs stand in an id now and then.
      expect(sent).not.toMatch(/\b(600|93)\b/);
      // Beside the wines anyone may open there is a link, and only there.
      expect(body.page.wines.map((wine) => wine.wineId).filter(Boolean).sort()).toEqual([String(BAROLO), String(CHABLIS)].sort());
    });

    test('a text that is saved shows on the page at once, as plain text of at most 4,000 characters', async () => {
      const { id, link } = await published('First');
      const typed = 'Two\r\nlines, <b>bold</b><script>alert(1)</script>\n\n\n\n\u202Eevil\u202C <3 and\ta\u0007 tab https://example.com ';
      expect((await write(id, HOST, { text: typed })).body.changed).toEqual(['text']);
      expect((await page(link)).body.page.text).toBe('Two\nlines, boldalert(1)\n\nevil <3 and a tab https://example.com');

      expect((await write(id, HOST, { text: 'x'.repeat(LIMITS.writeup) })).status).toBe(200);
      for (const text of ['x'.repeat(LIMITS.writeup + 1), 'x'.repeat(10001), 12, { a: 1 }]) expect((await write(id, HOST, { text })).status).toBe(400);
      expect((await page(link)).body.page.text).toHaveLength(LIMITS.writeup);
      // Emptied, the page shows the results alone.
      expect((await write(id, HOST, { text: null })).status).toBe(200);
      expect((await page(link)).body.page).toMatchObject({ text: '', name: 'Friday flight' });
    });

    test('glasses that are compared without a space lose nothing of what stands after them, on the page or in the draft', async () => {
      const { id, link } = await published('First');
      const said = [
        ['By score it was A<B<C, and nobody expected that.\n\nThen came D.', 'By score it was A < B < C, and nobody expected that.\n\nThen came D.'],
        ['To me A<B, and C>D. <b>Really</b>.', 'To me A < B, and C>D. Really.'],
        ['A<B and C=D, so B>A', 'A < B and C=D, so B>A'],
        ['a <b\nc> d, A</B, </3 and <3, 2016 < 2019', 'a < b\nc> d, A < /B, < /3 and <3, 2016 < 2019'],
        ['See <a href="https://example.com">this</a><br/>and <img src=x onerror=alert(1)>that<!', 'See thisand that < !'],
      ];
      for (const [typed, kept] of said) {
        expect((await saved(id, typed)).changed).toEqual(['text']);
        expect((await page(link)).body.page.text).toBe(kept);
        // What is kept is kept as it is when it is saved again.
        expect((await saved(id, kept)).changed).toEqual([]);
      }
    });

    test('no character that is taken out joins two pieces into markup', async () => {
      const { id, link } = await published('First');
      for (const gone of ['\u0001', '\u0007', '\u202A', '\u202E', '\u2066', '\u0085']) {
        for (const typed of [`Hi <${gone}img src=x onerror=alert(1)> and <${gone}script>alert(2)<${gone}/script>!`, `<${gone}<${gone}b>script>x`, `<${gone}scr<${gone}b>ipt>x`]) {
          expect((await saved(id, typed)).error).toBeUndefined();
          expect((await page(link)).body.page.text).not.toMatch(/<[a-z/!?]|[\p{Cc}\u202A-\u202E\u2066-\u2069]/iu);
        }
      }
    });

    test('unpublishing kills the link at once and keeps the text; publishing again makes a new link, and the old one stays dead', async () => {
      const { id, link } = await published();
      const off = await write(id, HOST, { published: false });
      expect(off.body).toMatchObject({ changed: ['published'], tasting: { writeup: { text: 'C was the surprise.', published: false, token: null, publishedAt: null } } });
      expect(await page(link)).toEqual(GONE);
      const again = (await write(id, HOST, { published: true })).body.tasting.writeup;
      expect(again.token).not.toBe(link);
      expect((await page(again.token)).status).toBe(200);
      expect(await page(link)).toEqual(GONE);
    });

    test('two publishes in the same moment leave one link, and both are answered with it', async () => {
      const { id } = await evening();
      const both = await Promise.all([1, 2].map(() => write(id, HOST, { text: 'Once', published: true })));
      const links = both.map((res) => res.body.tasting.writeup.token);
      expect(both.map((res) => res.status)).toEqual([200, 200]);
      expect(links[0]).toBe(links[1]);
      expect((await stored(id)).writeup.token).toBe(links[0]);
      expect(auditOf('tasting.writeup.publish')).toHaveLength(1);
    });

    test('what was so already writes nothing, moves nothing and leaves no audit row', async () => {
      const { id } = await published();
      const before = await stored(id);
      jest.clearAllMocks();
      for (const body of [{ published: true }, { text: ' C was the surprise.\n' }, { text: 'C was the surprise.', published: true }]) {
        expect(await write(id, HOST, body)).toMatchObject({ status: 200, body: { changed: [] } });
      }
      for (const body of [{}, { published: 'yes' }, { text: 'x', shown: {} }]) expect((await write(id, HOST, body)).status).toBe(400);
      const after = await stored(id);
      expect([after.version, after.updatedAt, after.writeup]).toEqual([before.version, before.updatedAt, before.writeup]);
      expect(logAudit).not.toHaveBeenCalled();
    });

    test('a text saved as a draft, on a screen that has not heard of the publication, is not put on the page', async () => {
      const { id, link } = await published('For everyone');
      expect(await write(id, HOST, { text: 'Half a sent', shown: { published: false } })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect((await page(link)).body.page.text).toBe('For everyone');
      expect((await write(id, HOST, { text: 'The whole sentence', shown: { published: true } })).status).toBe(200);
      expect((await page(link)).body.page.text).toBe('The whole sentence');
      // Also where the page is published while the draft is on its way.
      const { id: other } = await evening();
      const waylaid = beforeNextWrite('findOneAndUpdate', () => write(other, HOST, { text: 'For everyone', published: true }), (filter) => 'writeup.token' in filter);
      expect((await write(other, HOST, { text: 'Half a sent', shown: { published: false } })).status).toBe(409);
      expect(waylaid.used).toBe(true);
      expect((await stored(other)).writeup.text).toBe('For everyone');
    });

    test('what goes public is the text that is sent with it, also where another one is saved in the same moment; with the time of the text they read that is refused', async () => {
      const { id } = await evening();
      const anotherTab = (text) => beforeNextWrite('findOneAndUpdate', () => write(id, HOST, { text }), (filter) => 'writeup.token' in filter);
      // On a screen that knows which text it read, and on one that sends no text at all.
      for (const body of [{ text: 'The text I read' }, {}]) {
        const read = (await write(id, HOST, { text: 'The text I read' })).body.tasting.writeup.editedAt;
        const crossed = anotherTab('PRIVATE half a draft');
        expect(await write(id, HOST, { ...body, published: true, shown: { published: false, editedAt: read } })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
        expect(crossed.used).toBe(true);
        expect((await stored(id)).writeup).toMatchObject({ text: 'PRIVATE half a draft' });
        expect((await stored(id)).writeup.token ?? null).toBeNull();
      }

      await write(id, HOST, { text: 'The text I read' });
      const crossed = anotherTab('PRIVATE half a draft');
      const { status, body } = await write(id, HOST, { text: 'The text I read', published: true });
      expect([status, crossed.used]).toEqual([200, true]);
      expect((await page(body.tasting.writeup.token)).body.page.text).toBe('The text I read');
    });

    test('a text that was changed since the person read it is not replaced, whether it is a draft or on the page; what they read is', async () => {
      const { id } = await evening();
      const changed = { status: 409, body: { code: 'tasting_changed' } };
      // Written elsewhere while their field was still empty.
      const { editedAt: first } = (await write(id, HOST, { text: 'Three thousand characters', shown: { published: false, editedAt: null } })).body.tasting.writeup;
      expect(await write(id, HOST, { text: 'Half a sentence', shown: { published: false, editedAt: null } })).toMatchObject(changed);
      const { link, editedAt: second } = await write(id, HOST, { text: 'Four thousand', published: true, shown: { published: false, editedAt: first } })
        .then((res) => ({ link: res.body.tasting.writeup.token, editedAt: res.body.tasting.writeup.editedAt }));
      for (const text of ['Three thousand characters, without the typo', null]) {
        expect(await write(id, HOST, { text, shown: { published: true, editedAt: first } })).toMatchObject(changed);
      }
      expect((await page(link)).body.page.text).toBe('Four thousand');

      expect((await write(id, HOST, { text: 'Four thousand and one', shown: { published: true, editedAt: second } })).body.changed).toEqual(['text']);
      // Sent once more because the answer was lost: it is so already. And a page is taken down whatever its text is by now.
      expect(await write(id, HOST, { text: 'Four thousand and one', shown: { published: true, editedAt: second } })).toMatchObject({ status: 200, body: { changed: [] } });
      expect((await write(id, HOST, { published: false, shown: { editedAt: first } })).body.changed).toEqual(['published']);
      for (const editedAt of ['yesterday', { a: 1 }]) expect((await write(id, HOST, { text: 'x', shown: { editedAt } })).status).toBe(400);
    });

    test('two screens that save another text over the same one do it once: the later is told to look again', async () => {
      const { id } = await evening();
      const { editedAt } = (await write(id, HOST, { text: 'Before' })).body.tasting.writeup;
      const both = await Promise.all(['From the phone', 'From the laptop'].map((text) => write(id, HOST, { text, shown: { published: false, editedAt } })));
      expect(both.map((res) => res.status).sort()).toEqual([200, 409]);
      expect((await stored(id)).writeup.text).toBe(both.find((res) => res.status === 200).body.tasting.writeup.text);
    });

    test('a demo account and a member banned from discussions put no words before the public, and can always write a draft and take a page down', async () => {
      const users = mongoose.connection.collection('users');
      const demo = { set: { isDemo: true }, as: asDemo(), clear: { isDemo: '' } };
      const banned = { set: { discussionBan: { active: true, expiresAt: null } }, as: HOST, clear: { discussionBan: '' } };
      for (const { set, as, clear } of [demo, banned]) {
        const { id, link } = await published('Before');
        await users.updateOne({ _id: HOST }, { $set: set });
        try {
          expect((await write(id, as, { text: 'New words' })).status).toBe(403);
          expect((await write(id, as, { text: 'New words', published: true })).status).toBe(403);
          expect((await page(link)).body.page.text).toBe('Before');
          expect((await write(id, as, { published: false })).status).toBe(200);
          expect(await page(link)).toEqual(GONE);
          expect((await write(id, as, { text: 'A draft' })).status).toBe(200);
          expect((await write(id, as, { published: true })).status).toBe(403);
          expect((await stored(id)).writeup).toMatchObject({ text: 'A draft', token: null });
        } finally {
          await users.updateOne({ _id: HOST }, { $unset: clear });
        }
      }
    });

    test('a page is not taken down by somebody who was told there was none: its link still works, and who knows of it ends it for good', async () => {
      const { id, link } = await published();
      expect(await write(id, HOST, { published: false, shown: { published: false } })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(await write(id, HOST, { text: 'New words', published: false, shown: { published: false } })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect((await page(link)).body.page.text).toBe('C was the surprise.');
      expect(auditOf('tasting.writeup.unpublish')).toEqual([]);
      expect((await write(id, HOST, { published: false, shown: { published: true } })).status).toBe(200);
      expect(await page(link)).toEqual(GONE);
    });

    test('a tasting without wines has no write-up', async () => {
      const id = await newTasting({ wines: [] });
      await api('POST', `/${id}/close`, HOST);
      expect((await write(id, HOST, { text: 'Called off', published: true })).status).toBe(400);
      expect((await api('GET', `/${id}`, HOST)).body.tasting).toMatchObject({ writeup: null, can: { writeup: false, publish: false } });
    });

    test('the page of a tasting that was closed without its figures has them all the same', async () => {
      const { id } = await evening();
      await Tasting.updateOne({ _id: id }, { $set: { 'wines.$[].result': null } });
      const res = await write(id, HOST, { text: 'Late', published: true });
      expect((await stored(id)).wines.every((wine) => wine.result)).toBe(true);
      const { body } = await page(res.body.tasting.writeup.token);
      expect(body.page.wines.find((wine) => wine.letter === 'A')).toMatchObject({ average: 84, count: 4 });
    });

    test('who was there gets the link and the text; the list says which tastings are published, to those who were in them', async () => {
      const { id, guestKey, link } = await published();
      const theirs = { published: true, token: link, text: 'C was the surprise.' };
      expect((await api('GET', `/${id}`, ANNA)).body.tasting.writeup).toMatchObject(theirs);
      expect((await guestApi('GET', `/${id}`, guestKey)).body.tasting.writeup).toMatchObject(theirs);
      expect(Object.keys((await api('GET', `/${id}`, ANNA)).body.tasting.writeup).sort()).toEqual(['published', 'publishedAt', 'text', 'token']);
      const { id: draft } = await evening();
      await write(draft, HOST, { text: 'Not yet' });
      const listed = async (as, search = '') => Object.fromEntries((await api('GET', search, as)).body.tastings.map((row) => [row.id, row.published]));
      for (const as of [HOST, ANNA]) {
        expect(await listed(as)).toEqual({ [id]: true, [draft]: undefined });
        expect(await listed(as, '?q=friday')).toEqual({ [id]: true, [draft]: undefined });
      }
      expect((await api('GET', `/${draft}`, ANNA)).body.tasting.writeup).toBeNull();
      expect(JSON.stringify((await guestApi('GET', `/${draft}`, guestKey)).body)).not.toContain('Not yet');
    });
  });

  describe('the link', () => {
    test('unknown, not shaped like one, unpublished, taken down and deleted are the same not-found', async () => {
      const [one, two, three] = [await published(), await published(), await published()];
      await write(one.id, HOST, { published: false });
      await takeDown(two.id);
      await api('DELETE', `/${three.id}`, HOST);
      const id = one.id;
      for (const link of ['A'.repeat(22), 'short', `${'A'.repeat(21)}%20`, id, one.link, two.link, three.link]) {
        expect([link, await page(link)]).toEqual([link, GONE]);
        expect([link, await report(link)]).toEqual([link, GONE]);
        limits.writeupReportLimiter.resetKey('127.0.0.1');
        limits.writeupReportLimiter.resetKey('::ffff:127.0.0.1');
      }
      expect(await DiscussionReport.countDocuments({})).toBe(0);
    });

    test('while tastings are switched off there is no such route', async () => {
      const { id, link } = await published();
      require('../config/featureFlags').set({});
      const off = { status: 404, body: { error: 'Route not found' } };
      expect(await page(link)).toEqual(off);
      expect(await report(link)).toEqual(off);
      expect(await takeDown(id)).toEqual(off);
    });

    test('one address reads so many pages in a quarter of an hour and no more, and sends so many reports in a day', async () => {
      const { link } = await published();
      const statuses = [];
      for (let sent = 0; sent < RATE.writeupReadsPerAddress; sent += 40) statuses.push(...await Promise.all(Array.from({ length: 40 }, async () => (await page(link)).status)));
      expect(new Set(statuses)).toEqual(new Set([200]));
      const one = await raw('GET', `/api/tasting-writeups/${link}`);
      expect([one.status, one.headers.get('cache-control')]).toEqual([429, 'no-store']);
      expect(RATE.writeupReadsPerAddress).toBe(120);
      for (let sent = 0; sent < WRITEUP_REPORTS.perAddress; sent++) expect((await report(link)).status).toBe(201);
      const tooMany = await report(link);
      // Somebody a page has hurt is told the other way to reach us.
      expect(tooMany).toMatchObject({ status: 429, body: { error: expect.stringMatching(/tomorrow.*Privacy Policy/) } });
    });
  });

  describe('reports and moderation', () => {
    test('a reader without an account can report a page; a member\'s second report, also in the same moment, is not stored and not told', async () => {
      const { id, link } = await published();
      expect(await report(link, { reason: 'harassment', details: ' It says <b>I</b> was drunk ' })).toEqual({ status: 201, body: { reported: true } });
      const both = await Promise.all([1, 2].map(() => report(link, { reason: 'spam' }, OUTSIDER)));
      expect([...both, await report(link, { reason: 'other' }, OUTSIDER)]).toEqual(Array(3).fill({ status: 201, body: { reported: true } }));
      const rows = await DiscussionReport.find({ tasting: id }).sort({ createdAt: 1 }).lean();
      expect(rows.map((row) => [row.user && String(row.user), row.reason, row.details, row.status])).toEqual([
        [null, 'harassment', 'It says I was drunk', 'pending'], [String(OUTSIDER), 'spam', undefined, 'pending'],
      ]);
      expect(auditOf('discussion_report.create').map(([, , , detail]) => detail)).toEqual([{ target: 'tasting_writeup' }, { target: 'tasting_writeup' }]);
    });

    test('a member whose session ran out is told to renew it: their report never becomes one that nobody signed', async () => {
      const { id, link } = await published();
      const expired = token(OUTSIDER, { exp: Math.floor(Date.now() / 1000) - 60 });
      expect(await report(link, { reason: 'spam', details: 'my words' }, expired)).toMatchObject({ status: 401 });
      expect((await raw('POST', `/api/tasting-writeups/${link}/report`, { guestKey: 'ctg_nonsense', body: { reason: 'spam' } })).status).toBe(401);
      expect(await DiscussionReport.countDocuments({})).toBe(0);
      expect((await report(link, { reason: 'spam', details: 'my words' }, OUTSIDER)).status).toBe(201);
      expect((await DiscussionReport.find({ tasting: id }).lean()).map((row) => String(row.user))).toEqual([String(OUTSIDER)]);
    });

    test('a report needs a reason off the list, is no demo account\'s to send, and one past twenty that wait is dropped', async () => {
      const { id, link } = await published();
      expect((await report(link, { reason: 'boring' })).status).toBe(400);
      expect((await report(link, { reason: 'spam', details: { a: 1 } })).status).toBe(400);
      expect((await report(link, { reason: 'spam' }, asDemo())).status).toBe(403);
      expect(await DiscussionReport.countDocuments({})).toBe(0);
      const { reportWriteup } = require('./tastingWriteupReports');
      const send = () => reportWriteup({ req: { user: null, headers: {} } }, link, { reason: 'spam' });
      for (let i = 0; i < LIMITS.writeupReports; i++) await send();
      expect(await DiscussionReport.countDocuments({ tasting: id })).toBe(LIMITS.writeupReports);
      expect(await send()).toEqual({ reported: true });
      expect(await DiscussionReport.countDocuments({ tasting: id })).toBe(LIMITS.writeupReports);
    });

    test('a forum report still needs its member', async () => {
      await expect(DiscussionReport.create({ discussion: suite.oid(), reason: 'spam' })).rejects.toThrow(/user/);
    });

    test('a moderator takes a page down: the link dies, the text stays with its host, who is told, and its reports are dealt with; nobody else can', async () => {
      const { id, link } = await published();
      await report(link);
      await report(link, { reason: 'spam' }, OUTSIDER);
      for (const as of [HOST, ANNA, OUTSIDER]) expect((await takeDown(id, undefined, as)).status).toBe(403);
      expect((await page(link)).status).toBe(200);

      expect(await takeDown(id)).toEqual({ status: 200, body: { takenDown: true, reports: 2 } });
      expect(await page(link)).toEqual(GONE);
      const host = (await api('GET', `/${id}`, HOST)).body.tasting;
      expect(host).toMatchObject({ writeup: { text: 'C was the surprise.', published: false, takenDown: true }, can: { writeup: true, publish: false } });
      expect((await api('GET', `/${id}`, ANNA)).body.tasting.writeup).toBeNull();
      const rows = await DiscussionReport.find({ tasting: id }).lean();
      expect(rows.every((row) => row.status === 'resolved' && String(row.resolvedBy) === String(MODERATOR) && row.resolvedAt)).toBe(true);
      expect(auditOf('tasting.writeup.takedown').map(([, , resource, detail]) => [String(resource.id), detail])).toEqual([[id, { reports: 2, via: 'rest' }]]);

      // Asked for a second time it is so already; of a tasting without a page there is nothing to take down.
      expect((await takeDown(id)).body).toEqual({ takenDown: true, reports: 0, already: true });
      const { id: draft } = await evening();
      for (const other of [draft, String(suite.oid()), 'nonsense']) expect([other, await takeDown(other)]).toEqual([other, GONE]);
    });

    test('a page that was taken down stays down though its reports could not be dealt with, and the next try deals with them', async () => {
      const { id, link } = await published();
      await report(link);
      const failing = jest.spyOn(DiscussionReport, 'updateMany').mockRejectedValueOnce(new Error('the database is away'));
      expect((await takeDown(id)).body).toEqual({ takenDown: true, reports: 0 });
      failing.mockRestore();
      expect(logger.warn).toHaveBeenCalled();
      expect(await page(link)).toEqual(GONE);
      expect((await takeDown(id)).body).toEqual({ takenDown: true, reports: 1, already: true });
    });

    test('a text its host has changed since the moderator read it is not taken down unread', async () => {
      const { id, link } = await published('A nasty word');
      await report(link);
      const [{ tasting }] = await queue();
      await write(id, HOST, { text: 'A kind word' });
      expect(await takeDown(id, { shown: { editedAt: tasting.writeup.editedAt } })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect((await page(link)).body.page.text).toBe('A kind word');
      const [{ tasting: now }] = await queue();
      expect((await takeDown(id, { shown: { editedAt: now.writeup.editedAt } })).status).toBe(200);
      expect((await takeDown(id, { shown: { editedAt: 'yesterday' } })).status).toBe(400);
    });

    test('after a take-down the same text is not published again, a changed one is', async () => {
      const { id } = await published('A nasty word');
      await takeDown(id);
      for (const body of [{ published: true }, { text: 'A nasty word', published: true }]) {
        expect(await write(id, HOST, body)).toMatchObject({ status: 403, body: { code: 'tasting_writeup_taken_down' } });
      }
      const res = await write(id, HOST, { text: 'A kind word', published: true });
      expect(res.body.tasting.writeup).toMatchObject({ published: true, takenDown: false, text: 'A kind word' });
      // Also when the change was saved first and published later.
      await takeDown(id);
      await write(id, HOST, { text: 'Kinder still' });
      expect((await api('GET', `/${id}`, HOST)).body.tasting).toMatchObject({ writeup: { takenDown: true }, can: { publish: true } });
      expect((await write(id, HOST, { published: true })).status).toBe(200);
    });

    test('a publication that crosses a take-down does not bring the page back', async () => {
      const { id } = await published('A nasty word');
      await write(id, HOST, { published: false });
      const waylaid = beforeNextWrite('findOneAndUpdate', async () => {
        await write(id, HOST, { published: true });
        await takeDown(id);
      }, (filter) => 'writeup.token' in filter);
      expect(await write(id, HOST, { published: true })).toMatchObject({ status: 403, body: { code: 'tasting_writeup_taken_down' } });
      expect(waylaid.used).toBe(true);
      expect((await stored(id)).writeup.token).toBeNull();
    });

    test('moderators see a published text in the queue with its host, never a draft, and nobody else sees the queue', async () => {
      const { id, link } = await published();
      await report(link);
      const [row] = await queue();
      expect(row.tasting).toEqual({
        _id: id, name: 'Friday flight', host: { _id: String(HOST), username: 'user0', displayName: 'Hanna Host' },
        writeup: { text: 'C was the surprise.', token: link, editedAt: expect.any(String) },
      });
      await write(id, HOST, { published: false });
      await write(id, HOST, { text: 'A draft nobody reads' });
      const [now] = await queue();
      expect(now.tasting).toBeNull();
      expect((await call('GET', '/api/discussions/moderation/reports', { as: ANNA })).status).toBe(403);
    });
  });

  describe('what a page stood on goes, and the page with it', () => {
    test('deleting the tasting kills the page and deletes its reports, also where the reports have to wait', async () => {
      const { id, link } = await published();
      const kept = await published();
      await report(link);
      await report(kept.link);
      expect((await api('DELETE', `/${id}`, HOST)).body).toEqual({ deleted: true });
      expect(await page(link)).toEqual(GONE);
      expect((await DiscussionReport.find({}).lean()).map((row) => String(row.tasting))).toEqual([kept.id]);
      expect(auditOf('tasting.delete').map(([, , , detail]) => detail.published)).toEqual([true]);

      const failing = jest.spyOn(DiscussionReport, 'deleteMany').mockRejectedValueOnce(new Error('the database is away'));
      expect((await api('DELETE', `/${kept.id}`, HOST)).body).toEqual({ deleted: true });
      failing.mockRestore();
      expect(logger.warn).toHaveBeenCalled();
    });

    test('erasing the host takes the write-up out of a tasting that goes to somebody else, and deletes the one that does not; links and reports are gone', async () => {
      const { eraseMemberFromTastings } = require('./tastingErasure');
      // Hosted by somebody who is about to leave, with the results of an evening behind it.
      const leaving = suite.oid();
      const handOver = (id, tasters) => Tasting.updateOne({ _id: id }, { $set: { host: leaving, tasters } });
      const passed = await published('Written by who leaves');
      const alone = await published('With nobody to go to');
      const draft = await evening();
      await write(draft.id, HOST, { text: 'Only a draft' });
      for (const { id } of [passed, draft]) await handOver(id, (await stored(id)).tasters.map((t) => (t.role === 'host' ? { ...t, user: leaving } : t)));
      await handOver(alone.id, (await stored(alone.id)).tasters.filter((t) => t.role === 'host' || !t.user).map((t) => (t.role === 'host' ? { ...t, user: leaving } : t)));
      for (const { link } of [passed, alone]) await report(link);
      jest.clearAllMocks();

      expect(await eraseMemberFromTastings(leaving)).toMatchObject({ handedOver: 2, deleted: 1 });
      for (const { link } of [passed, alone]) expect(await page(link)).toEqual(GONE);
      expect(await stored(alone.id)).toBeNull();
      for (const { id } of [passed, draft]) expect('writeup' in await stored(id)).toBe(false);
      expect(await DiscussionReport.countDocuments({})).toBe(0);
      expect(auditOf('tasting.writeup.unpublish').map(([req, , resource, detail]) => [req, String(resource.id), detail])).toEqual([[null, passed.id, { via: 'erasure' }]]);
      // It is the new host's to write one of their own.
      const mine = await write(passed.id, ANNA, { text: 'Anna\'s words', published: true });
      expect(mine).toMatchObject({ status: 200, body: { tasting: { writeup: { text: 'Anna\'s words', takenDown: false } } } });
    });

    /** A published evening of somebody who is about to leave, with a report on its page and an heir. */
    const leavingHost = async () => {
      const leaving = suite.oid();
      const made = await published('Written by who leaves');
      const { tasters } = await stored(made.id);
      await Tasting.updateOne({ _id: made.id }, { $set: { host: leaving, tasters: tasters.map((t) => (t.role === 'host' ? { ...t, user: leaving } : t)) } });
      await report(made.link, { reason: 'harassment', details: 'about the erased host' });
      jest.clearAllMocks();
      return { ...made, leaving };
    };

    test('a report on the erased host\'s page never comes to stand beside the next host\'s words, though deleting it failed at first', async () => {
      const { eraseMemberFromTastings } = require('./tastingErasure');
      const { id, link, leaving } = await leavingHost();
      const failing = jest.spyOn(DiscussionReport, 'deleteMany').mockRejectedValueOnce(new Error('the database is away'));
      await expect(eraseMemberFromTastings(leaving)).rejects.toThrow('the database is away');
      failing.mockRestore();
      // Nothing is half done: the next run finds the tasting as theirs, and does all of it.
      expect(String((await stored(id)).host)).toBe(String(leaving));
      expect(await eraseMemberFromTastings(leaving)).toMatchObject({ handedOver: 1 });
      expect(await page(link)).toEqual(GONE);
      expect(await DiscussionReport.countDocuments({})).toBe(0);
      expect((await write(id, ANNA, { text: 'Anna\'s words', published: true })).status).toBe(200);
      expect(await queue()).toEqual([]);
    });

    test('a report that is sent while its page goes is deleted with the others; where that fails it is logged, and the erasure goes on', async () => {
      const { eraseMemberFromTastings } = require('./tastingErasure');
      for (const fails of [false, true]) {
        const { id, link, leaving } = await leavingHost();
        const waylaid = beforeNextWrite('updateOne', () => report(link, { reason: 'spam', details: 'just in time' }), (filter) => String(filter.host) === String(leaving));
        const real = DiscussionReport.deleteMany;
        const spy = jest.spyOn(DiscussionReport, 'deleteMany');
        if (fails) spy.mockImplementationOnce((...args) => real.apply(DiscussionReport, args)).mockRejectedValueOnce(new Error('the database is away'));
        expect(await eraseMemberFromTastings(leaving)).toMatchObject({ handedOver: 1 });
        spy.mockRestore();
        expect([waylaid.used, String((await stored(id)).host)]).toEqual([true, String(ANNA)]);
        expect(await DiscussionReport.countDocuments({ tasting: id })).toBe(fails ? 1 : 0);
        expect(logger.warn).toHaveBeenCalledTimes(fails ? 1 : 0);
      }
    });

    test('somebody who leaves, is taken out or erased, and the end of the guests\' thirty days, change nothing on the page', async () => {
      const { eraseMemberFromTastings } = require('./tastingErasure');
      const { runTastingRetention } = require('./tastingRetentionJob');
      const { id, link } = await published();
      const before = (await page(link)).body;
      await api('DELETE', `/${id}/me`, BEN);
      await eraseMemberFromTastings(ANNA);
      expect(await runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS + 1) * DAY })).toMatchObject({ guests: 1 });
      expect((await stored(id)).tasters.map((t) => t.role)).toEqual(['host']);
      expect((await page(link)).body).toEqual(before);
    });

    test('reports that were dealt with are deleted 90 days later, those that wait and the forum\'s are not', async () => {
      const { runTastingRetention } = require('./tastingRetentionJob');
      expect(WRITEUP_REPORT_RETENTION_DAYS).toBe(90);
      const ago = (days) => new Date(Date.now() - days * DAY);
      const about = { tasting: suite.oid(), reason: 'spam' };
      await DiscussionReport.insertMany([
        { ...about, details: 'old', status: 'resolved', resolvedAt: ago(91) }, { ...about, details: 'old', status: 'dismissed', resolvedAt: ago(91) },
        { ...about, details: 'recent', status: 'resolved', resolvedAt: ago(89) }, { ...about, details: 'waits', createdAt: ago(200) },
        { user: ANNA, discussion: suite.oid(), reason: 'spam', details: 'forum', status: 'resolved', resolvedAt: ago(400) },
      ]);
      expect(await runTastingRetention()).toMatchObject({ writeupReports: 2 });
      expect((await DiscussionReport.find({}).lean()).map((row) => row.details).sort()).toEqual(['forum', 'recent', 'waits']);
    });
  });

  describe('what is kept about whom', () => {
    test('a host\'s export has the text and no link, a taster\'s has nothing of it, and a member\'s own report is in theirs with what they wrote', async () => {
      const { tastingExportRow } = require('./tastingErasure');
      const { id, link } = await published('Said by the host');
      const doc = await stored(id);
      const host = tastingExportRow(doc, String(HOST));
      expect(host.writeup).toEqual({ text: 'Said by the host', published: true, publishedAt: doc.writeup.publishedAt, editedAt: doc.writeup.editedAt, takenDown: false });
      expect(JSON.stringify(host)).not.toContain(link);
      const taster = tastingExportRow(doc, String(ANNA));
      expect('writeup' in taster).toBe(false);
      expect(JSON.stringify(taster)).not.toMatch(/Said by the host/);

      await report(link, { reason: 'spam', details: 'my own words' }, CARL);
      const { REGISTRY } = require('./userDataRegistry');
      const { reports } = await REGISTRY.find((entry) => entry.model === DiscussionReport).exportFragment({ userId: String(CARL), truncated: {} });
      expect(reports.discussions).toEqual([{ reason: 'spam', details: 'my own words', tastingWriteup: true, createdAt: expect.any(Date) }]);
    });

    test('no audit row holds the text, the link, a name or a reader\'s words', async () => {
      const { id, link } = await published('Said by the host');
      await write(id, HOST, { text: 'Said again by the host' });
      await report(link, { reason: 'spam', details: 'a reader wrote this' });
      await takeDown(id);
      await write(id, HOST, { text: 'Said better', published: true });
      await write(id, HOST, { published: false });
      const rows = logAudit.mock.calls.map(([, action, resource, detail]) => ({ action, resource, detail }));
      expect(rows.map((row) => row.action)).toEqual([
        'tasting.writeup.publish', 'tasting.writeup.save', 'discussion_report.create', 'tasting.writeup.takedown', 'tasting.writeup.publish', 'tasting.writeup.unpublish',
      ]);
      expect(rows[0].detail).toEqual({ chars: 'Said by the host'.length, via: 'rest' });
      expect(JSON.stringify(rows)).not.toMatch(new RegExp(`Said|reader|Friday|Hanna|${link}`));
    });
  });
});
