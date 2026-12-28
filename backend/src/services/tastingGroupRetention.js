/**
 * The retention of tasting groups, a part of the daily pass of services/
 * tastingRetentionJob.
 *
 * A group is kept until its organiser deletes it or nobody is left in it, and a
 * member's row until they leave. An invitation is not kept like that: one that
 * nobody answered goes GROUP_INVITE_RETENTION_DAYS after it was sent, and one
 * that was declined as long after the no, which is how long the organiser cannot
 * ask again. That a member has left is forgotten after as many days, which is as
 * long as the organiser is not offered them (services/tastingGroupView).
 */
const mongoose = require('mongoose');
const TastingGroup = require('../models/TastingGroup');
const Tasting = require('../models/Tasting');
const { logAudit, logger } = require('./audit');
const { GROUP_INVITE_RETENTION_DAYS } = require('../config/tastings');

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 500;

/** Delete the invitations nobody answered, and the declined ones, that are old enough. → how many rows */
async function expireGroupInvitations(now = Date.now()) {
  const before = new Date(now - GROUP_INVITE_RETENTION_DAYS * DAY_MS);
  const old = { $or: [{ state: 'invited', invitedAt: { $lt: before } }, { state: 'declined', declinedAt: { $lt: before } }] };
  const isOld = (row) => (row.state === 'invited' && row.invitedAt < before) || (row.state === 'declined' && row.declinedAt < before);
  const due = await TastingGroup.find({ members: { $elemMatch: old } }).select('_id').limit(BATCH).lean();
  let expired = 0;
  for (const { _id } of due) {
    try {
      // The group as it was before the write: an invitation answered since the list was read is not among the rows that went.
      const was = await TastingGroup.findOneAndUpdate({ _id, members: { $elemMatch: old } }, { $pull: { members: old } }).lean();
      const rows = was ? was.members.filter(isOld).length : 0;
      if (!rows) continue;
      expired += rows;
      logAudit(null, 'tasting.group.invitations.expire', { type: 'tasting_group', id: _id }, { rows, via: 'retention' });
    } catch (err) {
      logger.warn({ err, group: String(_id) }, 'deleting the old invitations of a tasting group failed');
    }
  }
  return expired;
}

/** Forget who left a group long enough ago. → how many groups remembered somebody no longer */
async function forgetWhoLeft(now = Date.now()) {
  const old = { leftAt: { $lt: new Date(now - GROUP_INVITE_RETENTION_DAYS * DAY_MS) } };
  const { modifiedCount } = await TastingGroup.updateMany({ former: { $elemMatch: old } }, { $pull: { former: old } }, { timestamps: false });
  return modifiedCount;
}

/**
 * Take the tastings out of a group that is gone: one whose deletion was cut
 * short before its tastings were told, or that a tasting was just being started
 * from. Until then they read as tastings of no group. → how many tastings
 */
async function clearGroupPointers() {
  const gone = await Tasting.aggregate([
    // Every one that names a group, as their index has them (models/Tasting).
    { $match: { group: { $gt: new mongoose.Types.ObjectId('0'.repeat(24)) } } },
    { $group: { _id: '$group' } },
    { $lookup: { from: TastingGroup.collection.name, localField: '_id', foreignField: '_id', as: 'found' } },
    { $match: { 'found.0': { $exists: false } } },
    { $limit: BATCH },
  ]);
  if (!gone.length) return 0;
  // No change of the tastings themselves (tastingGroupOps.tellItsTastings).
  const { modifiedCount } = await Tasting.updateMany({ group: { $in: gone.map((row) => row._id) } }, { $set: { group: null }, $inc: { version: 1 } }, { timestamps: false });
  return modifiedCount;
}

/** All three, each on its own: one that fails does not keep the others from running. → { groupInvitations, groupsForgetting, groupPointers } */
async function runGroupRetention(now = Date.now()) {
  const done = { groupInvitations: 0, groupsForgetting: 0, groupPointers: 0 };
  for (const [key, run] of [['groupInvitations', () => expireGroupInvitations(now)], ['groupsForgetting', () => forgetWhoLeft(now)], ['groupPointers', clearGroupPointers]]) {
    try {
      done[key] = await run();
    } catch (err) {
      logger.warn({ err, step: key }, 'a step of the retention of tasting groups failed');
    }
  }
  return done;
}

module.exports = { runGroupRetention };
