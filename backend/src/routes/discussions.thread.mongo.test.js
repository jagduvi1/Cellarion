/**
 * A long thread, through the real router against a REAL MongoDB: the number of
 * a reply, the page that holds a certain reply, where a member stopped reading,
 * the list the slider is drawn from, and where a notice leads.
 *
 * WHY THIS TEST EXISTS:
 * A number is a place in a sort order, a place is kept by an update pipeline on
 * a row that may lack the field, and both are compared with times that can be
 * equal. Only a real database shows that they agree.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_thread`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'forum-thread-'.repeat(3);
process.env.FRONTEND_URL = 'https://cellar.example';
process.env.VAPID_PUBLIC_KEY = 'public';
process.env.VAPID_PRIVATE_KEY = 'private';

jest.mock('web-push', () => ({ setVapidDetails: jest.fn(), sendNotification: jest.fn(async () => {}) }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn(), error: jest.fn() } }));
jest.mock('../services/indexNow', () => ({ submitUrls: jest.fn() }));
jest.mock('../services/mailgun', () => ({ sendDiscussionReplyEmail: jest.fn(async () => {}), EMAIL_VERIFICATION_ENABLED: true }));
jest.mock('../services/search', () => ({ getIsAvailable: () => false, indexDiscussion: jest.fn() }));
// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches it.
jest.mock('meilisearch', () => ({ Meilisearch: class { index() { return {}; } } }));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const webpush = require('web-push');
const { assertContractDb } = require('../openapi/contract.fixtures');
const { sendDiscussionReplyEmail } = require('../services/mailgun');
const { submitUrls } = require('../services/indexNow');
const { logger } = require('../services/audit');
const DiscussionReply = require('../models/DiscussionReply');
const DiscussionRead = require('../models/DiscussionRead');
const DiscussionWatch = require('../models/DiscussionWatch');
const Notification = require('../models/Notification');
const PushSubscription = require('../models/PushSubscription');
const { TIMELINE_MAX } = require('../services/threadReplies');
const userData = require('../services/userData/community');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_thread'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/discussions.thread.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

const id = () => new mongoose.Types.ObjectId();
const person = (username, displayName, extra = {}) => ({
  _id: id(), username, displayName, email: `${username}@cellar.example`, emailVerified: true, roles: ['user'],
  preferences: { notifications: {
    communityReply: { email: true, push: true }, communityMention: { email: true, push: true }, communityFollow: { push: true },
  } },
  ...extra,
});
const [OWNER, WRITER, READER, FOLLOWER, MODERATOR, GONE] = [
  person('owner', 'The Owner'), person('writer', 'A Writer'), person('reader', null), person('follower', 'A Follower'),
  person('moderator', 'A Moderator', { roles: ['moderator'] }), person('__deleted__', null),
];
const PEOPLE = [OWNER, WRITER, READER, FOLLOWER, MODERATOR, GONE];

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 9, 1, 12);
const at = (day) => new Date(START + day * DAY);

/** What is done after the answer was sent: asks until `check` agrees, then once more so that it says what is wrong. */
async function eventually(check) {
  for (let tries = 0; tries < 60; tries += 1) {
    try { await check(); return; } catch { await new Promise((r) => setTimeout(r, 50)); }
  }
  await check();
}

const signIn = (who, extra = {}, expiresIn = '1h') =>
  ({ Authorization: `Bearer ${jwt.sign({ id: String(who._id), roles: who.roles, ...extra }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn })}` });

describeWithMongo('a forum thread (real MongoDB)', () => {
  let server; let base; let slugs = 0;

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await Promise.all([DiscussionReply, DiscussionRead, DiscussionWatch].map((model) => model.syncIndexes()));
    await mongoose.connection.db.collection('users').insertMany(PEOPLE);

    const app = express();
    app.use(express.json());
    app.use('/api/discussions', require('./discussions'));
    app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
    server = http.createServer(app).listen(0);
    base = `http://127.0.0.1:${server.address().port}/api/discussions`;
  }, 180000);

  afterAll(async () => {
    if (server) await new Promise((r) => { server.closeAllConnections(); server.close(r); });
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(() => jest.clearAllMocks());
  afterEach(() => expect(logger.warn).not.toHaveBeenCalled());

  /** A thread with one reply a day, by WRITER unless `each(i)` says otherwise (i from 0). */
  async function thread(count, each = () => ({})) {
    slugs += 1;
    const discussion = { _id: id(), slug: `a-long-thread-${slugs}`, title: 'A long thread', body: '<p>Hello</p>', author: OWNER._id, category: 'general', createdAt: at(-1), updatedAt: at(-1) };
    const replies = Array.from({ length: count }, (_, i) => ({
      _id: id(), discussion: discussion._id, author: WRITER._id, body: `<p>Reply ${i + 1}</p>`, isDeleted: false, createdAt: at(i), updatedAt: at(i), ...each(i),
    }));
    const db = mongoose.connection.db;
    await db.collection('discussions').insertOne(discussion);
    if (count) await db.collection('discussionreplies').insertMany(replies);
    return { ...discussion, replies };
  }

  const call = async (path, { headers = {}, method = 'GET', body } = {}) => {
    const res = await fetch(`${base}/${path}`, {
      method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body),
    });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  const replies = (t, query, who) => call(`${t.slug}/replies?${query}`, { headers: who ? signIn(who) : {} });
  const numbers = ({ body }) => body.replies.map((r) => r.number);
  const keep = (t, number, who = READER, extra) =>
    call(`${t.slug}/place`, { method: 'PUT', headers: signIn(who, extra), body: { reply: String(t.replies[number - 1]._id) } });
  const row = (t, who = READER) => DiscussionRead.findOne({ user: who._id, discussion: t._id }).lean();

  describe('the number of a reply', () => {
    test('is its place in the thread, and a removed reply keeps it', async () => {
      const t = await thread(5, (i) => (i === 1 ? { isDeleted: true, body: '[gone]', deletedBody: '<p>What it said</p>' } : {}));
      const page = await replies(t, 'page=1&limit=3');
      expect(numbers(page)).toEqual([1, 2, 3]);
      expect(page.body).toMatchObject({ total: 5, page: 1, pages: 2 });
      expect(page.body.replies[1]).toMatchObject({ isDeleted: true, body: '[gone]' });
      expect(JSON.stringify(page.body)).not.toContain('What it said');
      expect(page.body).not.toHaveProperty('place');
      expect(numbers(await replies(t, 'page=2&limit=3'))).toEqual([4, 5]);
      expect(numbers(await replies(t, 'offset=2&limit=2'))).toEqual([3, 4]);
    });

    test('goes by id where replies were written in the same millisecond, on every page', async () => {
      const t = await thread(9, () => ({ createdAt: at(1) }));
      const order = t.replies.map((r) => String(r._id)).sort();
      const all = [];
      for (const page of [1, 2, 3]) all.push(...(await replies(t, `page=${page}&limit=3`)).body.replies);
      expect(all.map((r) => r._id)).toEqual(order);
      for (const [i, replyId] of order.entries()) {
        const { body } = await replies(t, `reply=${replyId}&limit=3`);
        expect(body.replies.find((r) => r._id === replyId).number).toBe(i + 1);
      }
    });
  });

  describe('the page that holds a reply', () => {
    test('by its number, with some of what comes before it', async () => {
      const t = await thread(40);
      expect(numbers(await replies(t, 'number=20&limit=9'))).toEqual([17, 18, 19, 20, 21, 22, 23, 24, 25]);
      expect(numbers(await replies(t, 'number=1&limit=9'))[0]).toBe(1);
      // The end is a full page too, and a number past it is the end.
      expect(numbers(await replies(t, 'number=40&limit=9'))).toEqual([32, 33, 34, 35, 36, 37, 38, 39, 40]);
      expect(numbers(await replies(t, 'number=900&limit=9')).at(-1)).toBe(40);
    });

    test('by its id', async () => {
      const t = await thread(40);
      const { body } = await replies(t, `reply=${t.replies[30]._id}&limit=9`);
      expect(body.replies.find((r) => r._id === String(t.replies[30]._id)).number).toBe(31);
      expect(body.replies).toHaveLength(9);
    });

    test('a reply of another thread is not found, and leaves the place alone', async () => {
      const [t, other] = [await thread(3), await thread(3)];
      const res = await replies(t, `resume=1&reply=${other.replies[0]._id}`, READER);
      expect(res).toEqual({ status: 404, body: { error: 'Reply not found' } });
      expect(await row(t)).toBeNull();
    });

    test.each(['number=0', 'number=-3', 'number=two', 'number=1.5', 'number[$gt]=1', 'number=', 'reply=nope', 'reply[$ne]=x', 'reply='])(
      '%s is refused', async (query) => {
        const t = await thread(1);
        expect((await replies(t, query)).status).toBe(400);
      });
  });

  describe('where a member stopped', () => {
    test('the thread opens at the first new reply, and tells the place from before this visit', async () => {
      const t = await thread(40);
      await replies(t, 'resume=1', READER);
      expect((await keep(t, 31)).status).toBe(204);

      for (let visit = 0; visit < 2; visit += 1) {
        const { body } = await replies(t, 'resume=1&limit=9', READER);
        expect(body.place).toEqual({ read: 31, newCount: 9, firstNew: 32 });
        expect(body.replies.map((r) => r.number)).toContain(32);
      }
      await keep(t, 40);
      const { body } = await replies(t, 'resume=1&limit=9', READER);
      expect(body.place).toEqual({ read: 40, newCount: 0, firstNew: null });
      expect(body.replies[0].number).toBe(1);
    });

    test('a visitor and a first visit have no place, and start at the top', async () => {
      const t = await thread(40);
      for (const who of [null, READER]) {
        const { body } = await replies(t, 'resume=1&limit=9', who);
        expect(body.place).toBeNull();
        expect(body.replies[0].number).toBe(1);
      }
      expect(await DiscussionRead.countDocuments({ discussion: t._id })).toBe(1);
      // Opened, and nothing read: the next visit is like the first.
      expect((await replies(t, 'resume=1', READER)).body.place).toBeNull();
    });

    test('a token that has run out is refused, so that the app gets a new one, and is not answered as a visitor', async () => {
      const t = await thread(40);
      await keep(t, 31);
      const headers = signIn(READER, {}, -1);
      expect(await call(`${t.slug}/replies?resume=1`, { headers })).toEqual({ status: 401, body: { error: 'Token expired' } });
      expect((await replies(t, 'resume=1', READER)).body.place).toEqual({ read: 31, newCount: 9, firstNew: 32 });
      // Every other public read goes on without who is asking.
      expect((await call(`${t.slug}/replies?page=1`, { headers })).status).toBe(200);
    });

    test('only moves forward', async () => {
      const t = await thread(10);
      await replies(t, 'resume=1', READER);
      await keep(t, 7);
      await keep(t, 3);
      expect((await row(t)).readTo).toEqual(at(6));
      await keep(t, 8);
      expect((await row(t)).readTo).toEqual(at(7));
    });

    test('a row from before the place was kept counts as read up to the last visit, on every request of this one', async () => {
      const t = await thread(10);
      await DiscussionRead.collection.insertOne({ user: READER._id, discussion: t._id, lastReadAt: at(5.5) });
      // Not the opening request: it must not take the old place away.
      await replies(t, 'page=1&limit=3', READER);
      await eventually(async () => expect((await row(t)).readTo).toEqual(at(5.5)));
      expect((await replies(t, 'resume=1', READER)).body.place).toEqual({ read: 6, newCount: 4, firstNew: 7 });
      const now = await row(t);
      expect(now.readTo).toEqual(at(5.5));
      expect(now.lastReadAt.getTime()).toBeGreaterThan(at(5.5).getTime());
    });

    test('a place that arrives on such a row does not take it back', async () => {
      const t = await thread(10);
      await DiscussionRead.collection.insertOne({ user: READER._id, discussion: t._id, lastReadAt: at(5.5) });
      await keep(t, 2);
      expect(await row(t)).toMatchObject({ readTo: at(5.5), lastReadAt: at(5.5) });
    });

    test('their own replies and removed ones are not new', async () => {
      const t = await thread(8, (i) => ({
        ...([3, 6].includes(i) ? { author: READER._id } : {}), ...(i === 4 ? { isDeleted: true } : {}),
      }));
      await replies(t, 'resume=1', READER);
      await keep(t, 3);
      expect((await replies(t, 'resume=1', READER)).body.place).toEqual({ read: 3, newCount: 2, firstNew: 6 });
      await keep(t, 6);
      expect((await replies(t, 'resume=1', READER)).body.place).toEqual({ read: 6, newCount: 1, firstNew: 8 });
    });

    test('a thread opened while it had no replies has been read: the ones that come are new', async () => {
      const t = await thread(0);
      expect((await replies(t, 'resume=1', READER)).body).toMatchObject({ replies: [], total: 0 });
      await DiscussionReply.create([1, 2].map(() => ({ discussion: t._id, author: WRITER._id, body: 'Here' })));
      expect((await replies(t, 'resume=1', READER)).body.place).toEqual({ read: 0, newCount: 2, firstNew: 1 });
    });

    test('a reply in the same millisecond that was not on the screen is still new', async () => {
      const t = await thread(4, (i) => (i === 2 ? { createdAt: at(1) } : {}));
      const [second, third] = t.replies.slice(1, 3).sort((a, b) => (String(a._id) < String(b._id) ? -1 : 1));
      await replies(t, 'resume=1', READER);
      const send = (reply) => call(`${t.slug}/place`, { method: 'PUT', headers: signIn(READER), body: { reply: String(reply._id) } });
      await send(second);
      expect((await replies(t, 'resume=1', READER)).body.place).toEqual({ read: 1, newCount: 3, firstNew: 2 });
      await send(third);
      expect((await replies(t, 'resume=1', READER)).body.place).toEqual({ read: 3, newCount: 1, firstNew: 4 });
    });

    test('is for a member, in their own thread row, and only with a reply of this thread', async () => {
      const [t, other] = [await thread(3), await thread(3)];
      const body = { reply: String(t.replies[0]._id) };
      expect((await call(`${t.slug}/place`, { method: 'PUT', body })).status).toBe(401);
      expect((await keep(other, 1, READER)).status).toBe(204);
      expect((await call(`${other.slug}/place`, { method: 'PUT', headers: signIn(READER), body })).status).toBe(404);
      for (const reply of [undefined, 'nope', { $ne: null }, [String(t.replies[0]._id)], 7]) {
        expect((await call(`${t.slug}/place`, { method: 'PUT', headers: signIn(READER), body: { reply } })).status).toBe(400);
      }
      expect((await call('no-such-thread/place', { method: 'PUT', headers: signIn(READER), body })).status).toBe(404);

      const demo = person('visitor', null, { isDemo: true });
      await mongoose.connection.db.collection('users').insertOne(demo);
      expect((await keep(t, 1, demo, { isDemo: true })).status).toBe(403);
      expect(await DiscussionRead.countDocuments({ discussion: t._id })).toBe(0);
    });

    test('reading on does not touch the unread mark in the list of threads, which goes by visits', async () => {
      const t = await thread(3);
      await DiscussionRead.collection.insertOne({ user: READER._id, discussion: t._id, lastReadAt: at(0), readTo: null });
      await keep(t, 3);
      expect((await row(t)).lastReadAt).toEqual(at(0));
    });

    test('is in the data export, and goes with the account', async () => {
      const t = await thread(3);
      await keep(t, 2, FOLLOWER);
      const entry = userData.find((e) => e.model === DiscussionRead);
      const { discussionReads } = await entry.exportFragment({ userId: FOLLOWER._id, truncated: {} });
      expect(discussionReads).toEqual([{ discussion: t._id, lastReadAt: expect.any(Date), readTo: at(1) }]);
      await entry.purge({ userId: FOLLOWER._id });
      expect(await DiscussionRead.countDocuments({ user: FOLLOWER._id })).toBe(0);
    });
  });

  describe('the list for the slider', () => {
    test('says when each reply was written and by whom, for everybody, and nothing else', async () => {
      const t = await thread(4, (i) => ({ author: [WRITER, GONE, { _id: id() }, WRITER][i]._id, ...(i === 3 ? { isDeleted: true, deletedBody: 'What it said' } : {}) }));
      const { status, body } = await call(`${t.slug}/timeline`);
      expect(status).toBe(200);
      expect(Object.keys(body).sort()).toEqual(['points', 'total', 'writers']);
      expect(body.total).toBe(4);
      const named = body.points.map((p) => [p.number, p.at, p.by === null ? null : body.writers[p.by].username]);
      expect(named).toEqual([
        [1, at(0).toISOString(), 'writer'], [2, at(1).toISOString(), '__deleted__'], [3, at(2).toISOString(), null], [4, at(3).toISOString(), 'writer'],
      ]);
      expect(body.writers.find((w) => w.username === 'writer')).toEqual({ username: 'writer', displayName: 'A Writer' });
      expect((await call('no-such-thread/timeline')).status).toBe(404);
    });

    test('leaves replies out of a very long thread, never the first or the last', async () => {
      const t = await thread(TIMELINE_MAX * 2 + 2);
      const { body } = await call(`${t.slug}/timeline`);
      expect(body.total).toBe(TIMELINE_MAX * 2 + 2);
      expect(body.points.length).toBeLessThanOrEqual(TIMELINE_MAX + 1);
      expect(body.points[0].number).toBe(1);
      expect(body.points.at(-1).number).toBe(body.total);
      for (const p of body.points) expect(p.at).toBe(at(p.number - 1).toISOString());
    });
  });

  test('a quote has the number of the post it came from, unless that is removed, gone or elsewhere', async () => {
    const elsewhere = await thread(1);
    const first = id(); const removed = id();
    const quote = (replyId) => ({ quote: { replyId, authorId: WRITER._id, authorName: 'A Writer', body: 'Reply' } });
    const t = await thread(8, (i) => [
      { _id: first }, { _id: removed, isDeleted: true }, quote(first), quote(removed), quote(id()), quote(elsewhere.replies[0]._id),
    ][i] || quote(first));
    const quoted = ({ body }) => body.replies.map((r) => r.quote?.number ?? null);
    expect(quoted(await replies(t, 'page=1&limit=50'))).toEqual([null, null, 1, null, null, null, 1, 1]);
    // The quoted post is on another page.
    expect(quoted(await replies(t, 'offset=2&limit=5'))).toEqual([1, null, null, null, 1]);
  });

  test('a moderator sees what a removed reply said, as before', async () => {
    const t = await thread(1, () => ({ isDeleted: true, deletedBody: '<p>What it said</p>' }));
    expect((await replies(t, 'resume=1', MODERATOR)).body.replies[0].deletedBody).toBe('<p>What it said</p>');
    expect((await replies(t, 'resume=1', READER)).body.replies[0]).not.toHaveProperty('deletedBody');
  });

  test('a new reply is answered with its number, and every notice about it leads to it', async () => {
    const t = await thread(4);
    await Notification.deleteMany({});
    await DiscussionWatch.create({ user: FOLLOWER._id, discussion: t._id });
    await PushSubscription.insertMany([OWNER, WRITER, MODERATOR, FOLLOWER].map((p) => ({
      user: p._id, endpoint: `https://push.example/${p.username}`, keys: { p256dh: 'k', auth: 'a' },
    })));
    const { status, body } = await call(`${t.slug}/replies`, {
      method: 'POST', headers: signIn(READER),
      body: { body: '<p>I agree, @moderator</p>', quote: { replyId: String(t.replies[1]._id) } },
    });
    expect(status).toBe(201);
    expect(body.reply).toMatchObject({ number: 5, quote: { number: 2 }, author: { username: 'reader' } });

    const link = `/community/discussions/${t.slug}#reply-${body.reply._id}`;
    await eventually(async () => {
      const rows = await Notification.find({}).lean();
      expect(Object.fromEntries(rows.map((n) => [String(n.user), n.link]))).toEqual({
        [OWNER._id]: link, [WRITER._id]: link, [MODERATOR._id]: link, [FOLLOWER._id]: link,
      });
      expect(webpush.sendNotification.mock.calls.map(([, payload]) => JSON.parse(payload).link)).toEqual([link, link, link, link]);
      expect(sendDiscussionReplyEmail.mock.calls.map((c) => [c[0], c[5], c[7]]).sort()).toEqual([
        ['moderator@cellar.example', `https://cellar.example${link}`, 'mention'],
        ['owner@cellar.example', `https://cellar.example${link}`, 'reply'],
        ['writer@cellar.example', `https://cellar.example${link}`, 'quote'],
      ]);
    });
    // A search engine is told of the thread, not of a place in it.
    expect(submitUrls).toHaveBeenCalledWith(`/community/discussions/${t.slug}`);
    expect((await replies(t, `reply=${body.reply._id}`)).body.replies.at(-1)).toMatchObject({ _id: body.reply._id, number: 5 });
  });
});
