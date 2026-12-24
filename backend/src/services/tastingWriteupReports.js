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
const { REFUSE, DEMO_REFUSAL, invalid } = require('./tastingShared');

const DAY_MS = 24 * 60 * 60 * 1000;
// What MongoDB answers where a unique index says no.
const DUPLICATE_KEY = 11000;
const REASONS = DiscussionReport.schema.path('reason').enumValues;
const DETAILS_MAX = 1000;
// Every report on a write-up, as the index of the model has them.
const ON_A_WRITEUP = { $gt: new mongoose.Types.ObjectId('0'.repeat(24)) };

/**
 * Report the page behind this link, as a member or as nobody in particular.
 * A member's second report while the first one waits is not stored, and neither
 * is one past LIMITS.writeupReports: a moderator has been called already. The
 * answer is the same, so nobody learns from it that others have complained.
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
  const enough = await DiscussionReport.countDocuments(waiting) >= LIMITS.writeupReports
    || Boolean(user && await DiscussionReport.exists({ ...waiting, user }));
  if (enough) return { reported: true };
  try {
    const report = await DiscussionReport.create({ user, tasting: tasting._id, reason, details: words || undefined });
    logAudit(req, 'discussion_report.create', { type: 'discussion_report', id: report._id }, { target: 'tasting_writeup' });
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
