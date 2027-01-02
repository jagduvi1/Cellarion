/**
 * The replies of one forum thread: which page holds a certain reply, how far a
 * member has read, and the short list the slider beside a long thread is drawn
 * from. Called by routes/discussions.
 *
 * A reply's number is its place in the thread, by time and then by id. A
 * removed reply stays in the list and keeps its place, so a number never
 * changes once it is given.
 */

const mongoose = require('mongoose');
const DiscussionReply = require('../models/DiscussionReply');
const DiscussionReaction = require('../models/DiscussionReaction');
const DiscussionRead = require('../models/DiscussionRead');
const User = require('../models/User');
const { logger } = require('./audit');
const { parsePagination } = require('../utils/pagination');
const { isValidId, coerceStringQuery } = require('../utils/validation');
const { DISCUSSIONS_PER_PAGE, DISCUSSIONS_MAX_PER_PAGE } = require('../config/constants');

const REPLY_ORDER = { createdAt: 1, _id: 1 };

// The slider has a few hundred pixels to stand on. Up to this many replies it
// knows every one of them; in a longer thread it knows every second, third, ….
const TIMELINE_MAX = 1000;

const fail = (code, message) => ({ ok: false, code, message });
const toId = (id) => new mongoose.Types.ObjectId(String(id));

/** The number of a reply ({ _id, createdAt }) in its thread. */
function numberOf(discussionId, reply) {
  return DiscussionReply.countDocuments({
    discussion: discussionId,
    $or: [{ createdAt: { $lt: reply.createdAt } }, { createdAt: reply.createdAt, _id: { $lte: reply._id } }],
  });
}

/** Where a page of `limit` starts so that it holds `number`, with about a third of it before that reply. */
function offsetFor(number, limit, total) {
  const wanted = Math.min(number, total) - 1;
  return Math.max(0, Math.min(wanted - Math.floor(limit / 3), total - limit));
}

// ── How far a member has read ───────────────────────────────────────────────

// A row without `readTo` was written before places were kept: everything up to
// the last visit counts as read. null is somebody who opened the thread and has
// not had a reply on the screen yet.
const KEPT_PLACE = {
  $cond: [{ $eq: [{ $type: '$readTo' }, 'missing'] }, { $ifNull: ['$lastReadAt', null] }, '$readTo'],
};

/**
 * Notes that a member opened the thread, which is what the unread mark in the
 * list of threads goes by, and returns the time up to which they had read
 * before this visit: null for a first one. The place itself does not move,
 * except in a thread without replies: there is nothing left to read in it.
 */
async function recordVisit(userId, discussionId, { empty }) {
  const now = new Date();
  const before = await DiscussionRead.findOneAndUpdate(
    { user: userId, discussion: discussionId },
    [{ $set: { readTo: empty ? now : KEPT_PLACE, lastReadAt: now } }],
    { upsert: true, returnDocument: 'before', updatePipeline: true }
  ).lean();
  if (!before) return null;
  return before.readTo === undefined ? before.lastReadAt : before.readTo;
}

/**
 * What a time means in the thread: { read, newCount, firstNew }, the number of
 * the last reply read, how many are new since and the number of the first new
 * one. The member's own replies and removed ones are never new.
 */
async function describePlace(discussionId, userId, readTo) {
  const fresh = { discussion: discussionId, createdAt: { $gt: readTo }, author: { $ne: userId }, isDeleted: { $ne: true } };
  const [read, newCount, first] = await Promise.all([
    DiscussionReply.countDocuments({ discussion: discussionId, createdAt: { $lte: readTo } }),
    DiscussionReply.countDocuments(fresh),
    DiscussionReply.findOne(fresh).sort(REPLY_ORDER).select('createdAt').lean(),
  ]);
  return { read, newCount, firstNew: first ? await numberOf(discussionId, first) : null };
}

/** The member's place as it was before this visit, or null where there is none. Never fails the page. */
async function openPlace(discussionId, userId, { empty }) {
  try {
    const readTo = await recordVisit(userId, discussionId, { empty });
    return readTo ? await describePlace(discussionId, userId, readTo) : null;
  } catch (err) {
    logger.warn({ err, discussion: String(discussionId) }, 'the place in a thread could not be read');
    return null;
  }
}

/**
 * Keeps how far a member has read: `replyId` is the furthest reply that was on
 * their screen. The place only moves forward. PUT /api/discussions/:idOrSlug/place.
 *
 * No audit row: it is a bookmark that moves as somebody reads, as the time of
 * the last visit is, and a row for each would be a log of their reading.
 */
async function savePlace(discussionId, userId, replyId) {
  if (!isValidId(replyId)) return fail('invalid', 'Invalid reply ID');
  const reply = await DiscussionReply.findOne({ _id: replyId, discussion: discussionId }).select('createdAt').lean();
  if (!reply) return fail('not_found', 'Reply not found');

  // The place is a time. Where another reply was written in the same
  // millisecond and comes after this one, it stays just before both: the
  // member then sees one reply again, and never misses one.
  const unseenTwin = await DiscussionReply.exists({
    discussion: discussionId, createdAt: reply.createdAt, _id: { $gt: reply._id },
  });
  const readTo = new Date(reply.createdAt.getTime() - (unseenTwin ? 1 : 0));

  await DiscussionRead.findOneAndUpdate(
    { user: userId, discussion: discussionId },
    [{ $set: { readTo: { $max: [KEPT_PLACE, readTo] }, lastReadAt: { $ifNull: ['$lastReadAt', '$$NOW'] } } }],
    { upsert: true, updatePipeline: true }
  );
  return { ok: true };
}

// ── The replies ─────────────────────────────────────────────────────────────

/** Reaction counts for the replies, and which of them the reader gave. */
async function reactionsFor(replyIds, userId) {
  const counts = new Map(); // replyId → { kind: count }
  const mine = new Map();   // replyId → [kind]
  if (replyIds.length === 0) return { counts, mine };

  const [rows, own] = await Promise.all([
    DiscussionReaction.aggregate([
      { $match: { reply: { $in: replyIds } } },
      { $group: { _id: { reply: '$reply', kind: '$kind' }, count: { $sum: 1 } } },
    ]),
    userId ? DiscussionReaction.find({ user: userId, reply: { $in: replyIds } }).select('reply kind').lean() : [],
  ]);
  for (const { _id, count } of rows) {
    const key = String(_id.reply);
    counts.set(key, { ...counts.get(key), [_id.kind]: count });
  }
  for (const { reply, kind } of own) mine.set(String(reply), [...(mine.get(String(reply)) || []), kind]);
  return { counts, mine };
}

/**
 * The numbers of the posts these replies quote, by id. A post that is removed,
 * gone or from another thread has none: the screen offers the way to a quoted
 * post by this number.
 */
async function quotedNumbers(discussionId, replies, onPage = new Map()) {
  const numbers = new Map();
  const elsewhere = new Set();
  for (const { quote } of replies) {
    if (!quote?.replyId) continue;
    const key = String(quote.replyId);
    const near = onPage.get(key);
    if (!near) elsewhere.add(key);
    else if (!near.isDeleted) numbers.set(key, near.number);
  }
  if (elsewhere.size === 0) return numbers;

  const quoted = await DiscussionReply.find({
    _id: { $in: [...elsewhere] }, discussion: discussionId, isDeleted: { $ne: true },
  }).select('createdAt').lean();
  await Promise.all(quoted.map(async (reply) => numbers.set(String(reply._id), await numberOf(discussionId, reply))));
  return numbers;
}

const withQuoteNumber = (reply, numbers) => {
  const number = numbers.get(String(reply.quote?.replyId));
  return number ? { ...reply, quote: { ...reply.quote, number } } : reply;
};

/**
 * One page of a thread's replies. GET /api/discussions/:idOrSlug/replies.
 *
 * `query` is ?page / ?offset with ?limit, or one of:
 *   ?number=31   the page that holds reply 31 (the last one, where there are fewer)
 *   ?reply=<id>  the page that holds that reply
 *   ?resume=1    the page where this member stopped reading: the first reply
 *                that is new to them, or the start. Also beside ?reply.
 * With ?resume the answer has `place` (describePlace), as it was before this
 * visit; null for a visitor and on a first visit.
 *
 * Returns { ok, replies, total, page, pages, place? }. Each reply has its
 * `number`, and its quote has one where the quoted post can be opened.
 * `deletedBody` is for a moderator's eyes (`seesRemoved`) only.
 */
async function listReplies(discussionId, { query, userId = null, seesRemoved = false }) {
  const thread = toId(discussionId);
  const { limit, ...asked } = parsePagination(query, { limit: DISCUSSIONS_PER_PAGE, maxLimit: DISCUSSIONS_MAX_PER_PAGE });
  const resume = query.resume === '1';

  let number = null;
  if (query.reply !== undefined) {
    const replyId = coerceStringQuery(query.reply);
    if (!isValidId(replyId)) return fail('invalid', 'Invalid reply ID');
    const reply = await DiscussionReply.findOne({ _id: replyId, discussion: thread }).select('createdAt').lean();
    if (!reply) return fail('not_found', 'Reply not found');
    number = await numberOf(thread, reply);
  } else if (query.number !== undefined) {
    const digits = coerceStringQuery(query.number);
    number = /^\d{1,9}$/.test(digits) ? Number(digits) : 0;
    if (number < 1) return fail('invalid', 'number must be a whole number from 1');
  }

  const total = await DiscussionReply.countDocuments({ discussion: thread });

  let place = null;
  if (userId && resume) {
    place = await openPlace(thread, userId, { empty: total === 0 });
    number ??= place?.firstNew ?? null;
  } else if (userId) {
    recordVisit(userId, thread, { empty: total === 0 }).catch((err) =>
      logger.warn({ err, discussion: String(thread) }, 'a visit to a thread could not be recorded'));
  }

  let { offset, page } = asked;
  if (number !== null || resume) {
    offset = number === null ? 0 : offsetFor(number, limit, total);
    page = Math.floor(offset / limit) + 1;
  }

  const docs = await DiscussionReply.find({ discussion: thread })
    .sort(REPLY_ORDER)
    .skip(offset)
    .limit(limit)
    .populate('author', 'username displayName roles contribution.tier contribution.specialty')
    .populate({ path: 'wineDefinition', select: 'name producer type colour', populate: { path: 'country', select: 'name' } });
  const rows = docs.map((doc, i) => ({ ...doc.toObject(), number: offset + i + 1 }));

  const [{ counts, mine }, quoted] = await Promise.all([
    reactionsFor(rows.map((r) => r._id), userId),
    quotedNumbers(thread, rows, new Map(rows.map((r) => [String(r._id), r]))),
  ]);
  const replies = rows.map((row) => {
    const reply = withQuoteNumber(row, quoted);
    reply.reactions = counts.get(String(row._id)) || {};
    reply.myReactions = mine.get(String(row._id)) || [];
    if (!seesRemoved) delete reply.deletedBody;
    return reply;
  });

  return { ok: true, replies, total, page, pages: Math.ceil(total / limit), ...(resume ? { place } : {}) };
}

/**
 * A reply that was just stored, as the list would show it: with its number and
 * the number of the post it quotes. POST /api/discussions/:idOrSlug/replies.
 * The reply is stored whatever happens here, so a failure answers it without.
 */
async function withNumbers(reply) {
  try {
    const plain = reply.toObject();
    const [number, quoted] = await Promise.all([
      numberOf(reply.discussion, reply),
      quotedNumbers(reply.discussion, [plain]),
    ]);
    return { ...withQuoteNumber(plain, quoted), number };
  } catch (err) {
    logger.warn({ err, reply: String(reply._id) }, 'a new reply could not be numbered');
    return reply;
  }
}

/**
 * What the slider beside a long thread shows while it is dragged: when each
 * reply was written and by whom. GET /api/discussions/:idOrSlug/timeline.
 *
 * Returns { total, writers, points }. A point is { number, at, by }, where `by`
 * is an index into `writers` ({ username, displayName }, as an author is named
 * everywhere) and null where the account is gone. In a thread of more than
 * TIMELINE_MAX replies only some have a point, always the first and the last.
 */
async function getTimeline(discussionId) {
  const rows = await DiscussionReply.find({ discussion: discussionId }).sort(REPLY_ORDER).select('createdAt author').lean();
  const step = Math.ceil(rows.length / TIMELINE_MAX);
  const kept = rows
    .map((row, i) => ({ ...row, number: i + 1 }))
    .filter((row, i) => i % step === 0 || i === rows.length - 1);

  const authors = [...new Set(kept.filter((row) => row.author).map((row) => String(row.author)))];
  const writers = await User.find({ _id: { $in: authors } }).select('username displayName').lean();
  const indexOf = new Map(writers.map((w, i) => [String(w._id), i]));
  return {
    total: rows.length,
    writers: writers.map(({ username, displayName }) => ({ username, displayName })),
    points: kept.map(({ number, createdAt, author }) => ({ number, at: createdAt, by: indexOf.get(String(author)) ?? null })),
  };
}

module.exports = { listReplies, savePlace, getTimeline, withNumbers, TIMELINE_MAX };
