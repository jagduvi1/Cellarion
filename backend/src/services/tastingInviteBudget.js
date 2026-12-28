/**
 * The invitations a host may send in a day (config/tastings
 * LIMITS.invitesPerDay), over all their tastings and the groups they organise.
 *
 * An invitation takes its part of the budget BEFORE it is written, in one
 * guarded update of the host's own document (models/TastingInviteBudget), so
 * invitations sent in the same moment cannot each find the whole budget free.
 * A part that was taken for an invitation that did not land is given back.
 * The activity log still records each invitation; it is not what is counted.
 */
const mongoose = require('mongoose');
const TastingInviteBudget = require('../models/TastingInviteBudget');
const { LIMITS } = require('../config/tastings');

const DAY_MS = 24 * 60 * 60 * 1000;
const DUPLICATE_KEY = 11000;

/**
 * Take up to `wanted` invitations out of what is left of this host's day.
 * services/tastingPeopleOps.inviteMembers calls it (REST POST
 * /api/tastings/:id/invitations and MCP update_tasting), and for the members of
 * a group services/tastingGroupOps (createGroup, inviteToGroup).
 * → { id, members } (how many were granted, and the id to give them back
 *   by), or null when none is left
 */
async function reserveInvitations(userId, wanted, now = new Date()) {
  const user = new mongoose.Types.ObjectId(String(userId));
  const id = new mongoose.Types.ObjectId();
  const dayAgo = new Date(now.getTime() - DAY_MS);
  // As a pipeline, because what is granted depends on the batches it reads:
  // first the batches of the last day are kept, then this one is added with
  // as many members as are left, or not at all.
  const update = [
    {
      $set: {
        batches: { $filter: { input: { $ifNull: ['$batches', []] }, as: 'batch', cond: { $gt: ['$$batch.at', dayAgo] } } },
        askedAt: now,
      },
    },
    {
      $set: {
        batches: {
          $let: {
            vars: { granted: { $min: [wanted, { $subtract: [LIMITS.invitesPerDay, { $sum: '$batches.members' }] }] } },
            in: {
              $cond: [
                { $gt: ['$$granted', 0] },
                { $concatArrays: ['$batches', [{ _id: id, at: now, members: '$$granted' }]] },
                '$batches',
              ],
            },
          },
        },
      },
    },
  ];
  // Twice at most: two first invitations of a host in the same moment both
  // try to make the document, and the one that loses finds it there.
  for (let attempt = 0; ; attempt++) {
    try {
      const budget = await TastingInviteBudget.findOneAndUpdate({ user }, update, { upsert: true, returnDocument: 'after', updatePipeline: true }).lean();
      const mine = ((budget && budget.batches) || []).find((batch) => String(batch._id) === String(id));
      return mine ? { id, members: mine.members } : null;
    } catch (err) {
      if (attempt > 0 || !err || err.code !== DUPLICATE_KEY) throw err;
    }
  }
}

/**
 * Give back what reserveInvitations granted, for an invitation that did not
 * land (the table was full, or the tasting changed under it). Called where it
 * was taken. → nothing
 */
async function releaseInvitations(userId, id) {
  await TastingInviteBudget.updateOne({ user: new mongoose.Types.ObjectId(String(userId)) }, { $pull: { batches: { _id: id } } });
}

module.exports = { reserveInvitations, releaseInvitations };
