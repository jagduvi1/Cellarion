/**
 * Reports on the published write-up of a tasting (services/tastingWriteupOps).
 * They stand in the queue of the forum's moderators, as rows of its model
 * (models/DiscussionReport `tasting`).
 *
 * The people a page can hurt are mostly not members, and it takes no more than
 * its link to read one, so it takes no more to report it. A report holds a
 * reason, what the reader wrote and, of a member, their account; its row in the
 * activity log is an ordinary one. The text of the page is not copied into it: a
 * moderator reads the text as it is now and is told when it changed.
 *
 * A report goes with its write-up: when the tasting is deleted, when its host's
 * account is erased (services/tastingErasure), and some time after a moderator
 * has dealt with it (services/tastingRetentionJob).
 */
const mongoose = require('mongoose');
const Tasting = require('../models/Tasting');
const DiscussionReport = require('../models/DiscussionReport');
const { plainText } = require('../utils/plainText');
const { logAudit } = require('./audit');
const { LIMITS, WRITEUP_REPORT_RETENTION_DAYS } = require('../config/tastings');
const { publishedWith } = require('./tastingWriteup');
const { REFUSE, DEMO_REFUSAL, invalid, cutTo } = require('./tastingShared');

const DAY_MS = 24 * 60 * 60 * 1000;
// What MongoDB answers where a unique index says no.
const DUPLICATE_KEY = 11000;
const REASONS = DiscussionReport.schema.path('reason').enumValues;
const DETAILS_MAX = 1000;
// Every report on a write-up, as the index of the model has them.
const ON_A_WRITEUP = { $gt: new mongoose.Types.ObjectId('0'.repeat(24)) };

// How often the words of a second report are added again: each miss is another one sent in the same moment.
const ATTEMPTS = 5;

/**
 * A member's second report while their first one waits: its words go into that
 * one, ahead of the ones there and as far as there is room, with its reason. It is
 * as new as those words then: it comes first in the queue, and a moderator who has
 * read it without them does not deal with it unread (PATCH /api/discussions/
 * moderation/reports/:id). One without words, or with the same ones, says nothing
 * new. → is there one that waits?
 */
async function addToTheirs(waiting, user, reason, words) {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const theirs = await DiscussionReport.findOne({ ...waiting, user }).select('details').lean();
    if (!theirs) return false;
    const old = theirs.details || '';
    if (!words || old.includes(words)) return true;
    const { matchedCount } = await DiscussionReport.updateOne(
      // As it was read, and no moderator has dealt with it since.
      { _id: theirs._id, status: 'pending', details: theirs.details ?? null },
      { $set: { reason, details: old ? cutTo(`${words}\n\n${old}`, DETAILS_MAX) : words, createdAt: new Date() } },
    );
    if (matchedCount) return true;
  }
  return true;
}

/**
 * Report the page behind this link, as a member or as nobody in particular. A
 * page has at most LIMITS.writeupReports waiting, and a member one of them: a
 * moderator has been called already. What somebody wrote is not lost for that
 * while it can be helped, since it may be the one thing that says who is hurt: a
 * member's goes into the report they have there (addToTheirs), and past the limit
 * a report with words takes the place of one that nobody signed and that has none.
 * With words in all of them nothing more is stored. The answer is always the
 * same, so nobody learns from it that others have complained.
 * REST POST /api/tasting-writeups/:token/report; an assistant reports a page with
 * create_support_ticket. → { reported: true } | { error }
 */
async function reportWriteup({ req }, token, { reason, details } = {}) {
  const page = publishedWith(token);
  const tasting = page && await Tasting.findOne(page).select('_id').lean();
  if (!tasting) return REFUSE.notFound();
  if (req.user?.isDemo) return DEMO_REFUSAL();
  if (!REASONS.includes(reason)) return invalid(`reason must be one of: ${REASONS.join(', ')}`);
  if (details !== undefined && details !== null && typeof details !== 'string') return invalid('details must be text');
  const words = plainText(details || '', DETAILS_MAX);
  if (words === null) return invalid(`details too long (max ${DETAILS_MAX} characters)`);

  const user = req.user ? req.user.id : null;
  const waiting = { tasting: tasting._id, status: 'pending' };
  const written = (report) => { if (report) logAudit(req, 'discussion_report.create', { type: 'discussion_report', id: report._id }, { target: 'tasting_writeup' }); };
  if (user && await addToTheirs(waiting, user, reason, words)) return { reported: true };
  try {
    if (await DiscussionReport.countDocuments(waiting) < LIMITS.writeupReports) {
      written(await DiscussionReport.create({ user, tasting: tasting._id, reason, details: words || undefined }));
    } else if (words) {
      written(await DiscussionReport.findOneAndUpdate(
        { ...waiting, user: null, details: { $in: [null, ''] } },
        { $set: { user, reason, details: words, createdAt: new Date() } },
      ).lean());
    }
  } catch (err) {
    // The same member's report, sent twice in one moment: the index let one through.
    if (err?.code !== DUPLICATE_KEY) throw err;
  }
  return { reported: true };
}

/** The reports on this write-up are dealt with, by this moderator (tastingWriteupOps.takeDownWriteup). → how many were waiting */
async function resolveWriteupReports(tastingId, moderator, now = new Date()) {
  const { modifiedCount } = await DiscussionReport.updateMany(
    { tasting: tastingId, status: 'pending' },
    { $set: { status: 'resolved', resolvedBy: moderator, resolvedAt: now } },
  );
  return modifiedCount;
}

/** Delete the reports on the write-ups of these tastings, which are gone. For tastingOps.deleteTasting and tastingErasure. */
async function forgetWriteupReports(tastingIds) {
  if (tastingIds.length) await DiscussionReport.deleteMany({ tasting: { $in: tastingIds } });
}

/**
 * Delete the reports on write-ups that were dealt with long enough ago, a step
 * of services/tastingRetentionJob. Reports in the forum have a rule of their own.
 * → how many
 */
async function deleteHandledWriteupReports(now = Date.now()) {
  const { deletedCount } = await DiscussionReport.deleteMany({
    tasting: ON_A_WRITEUP, status: { $in: ['resolved', 'dismissed'] }, resolvedAt: { $lt: new Date(now - WRITEUP_REPORT_RETENTION_DAYS * DAY_MS) },
  });
  return deletedCount;
}

module.exports = { reportWriteup, resolveWriteupReports, forgetWriteupReports, deleteHandledWriteupReports };
