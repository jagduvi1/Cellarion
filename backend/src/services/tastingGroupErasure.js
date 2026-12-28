/**
 * Tasting groups in the two GDPR jobs of services/userDataRegistry (entry in
 * services/userData/community.js): erasing a member's account, and the member's
 * data export.
 *
 * Erasure: their row goes from every group, and with it their name from its page
 * and its tables, and so does the note that they left one. A group they organise passes to the member who has been in it
 * longest, or is deleted when nobody else has joined it; its tastings then stay
 * and belong to no group. Nobody is told whom a group passed from.
 *
 * Export: the member's own rows, those they left included while that is kept,
 * never anybody else's name.
 */
const mongoose = require('mongoose');
const TastingGroup = require('../models/TastingGroup');
const Tasting = require('../models/Tasting');
const { LIMITS } = require('../config/tastings');
const { memberIn } = require('./tastingShared');

const sameId = (a, b) => String(a) === String(b);

/**
 * One group the erased member organises. Each write names what its read found
 * (this heir still a member, or nobody else in it); a miss is read again, so an
 * heir who leaves in the same moment is passed over for the next.
 * → 'deleted' | 'handedOver' | null
 */
async function passOnOrDelete(groupId, uid) {
  // As many rounds as a group has rows: each miss means somebody moved.
  for (let round = 0; round <= LIMITS.groupMembers; round++) {
    const group = await TastingGroup.findOne({ _id: groupId, owner: uid }).lean();
    if (!group) return null;
    const [heir] = group.members.filter((row) => row.state === 'joined' && !sameId(row.user, uid))
      .sort((a, b) => new Date(a.joinedAt || 0) - new Date(b.joinedAt || 0));
    if (!heir) {
      const gone = await TastingGroup.deleteOne({
        _id: groupId, owner: uid, members: { $not: { $elemMatch: { user: { $ne: uid }, state: 'joined' } } },
      });
      if (!gone.deletedCount) continue;
      // No change of the tastings themselves (tastingGroupOps.tellItsTastings).
      await Tasting.updateMany({ group: groupId }, { $set: { group: null }, $inc: { version: 1 } }, { timestamps: false });
      return 'deleted';
    }
    const handed = await TastingGroup.updateOne(
      { _id: groupId, owner: uid, members: { $elemMatch: { _id: heir._id, user: heir.user, state: 'joined' } } },
      { $set: { owner: heir.user }, $pull: { members: { user: uid } } },
    );
    if (handed.matchedCount) return 'handedOver';
  }
  return null;
}

/**
 * Take a member out of every group. A group can be handed to them, or they be
 * asked into one, until their row is out of it, so it is looked again until
 * nothing of theirs is found: an organiser there is no account of could never be
 * replaced. Called by the registry's purge for the TastingGroup model.
 * → { handedOver, deleted, left }
 */
async function eraseMemberFromGroups(userId) {
  const uid = new mongoose.Types.ObjectId(String(userId));
  const counts = { handedOver: 0, deleted: 0, left: 0 };
  // As many rounds as a member may organise groups: each miss is one that became theirs meanwhile.
  for (let round = 0; round <= LIMITS.groupsPerOwner; round++) {
    const theirs = await TastingGroup.find({ $or: [{ owner: uid }, { 'members.user': uid }] }).select('owner').lean();
    if (!theirs.length) break;
    for (const { _id } of theirs.filter((group) => sameId(group.owner, uid))) {
      const outcome = await passOnOrDelete(_id, uid);
      if (outcome) counts[outcome]++;
    }
    const { modifiedCount } = await TastingGroup.updateMany({ 'members.user': uid, owner: { $ne: uid } }, { $pull: { members: { user: uid } } });
    counts.left += modifiedCount;
  }
  await TastingGroup.updateMany({ 'former.user': uid }, { $pull: { former: { user: uid } } }, { timestamps: false });
  return counts;
}

/**
 * One group as the member's export carries it (GET /api/users/me/export and the
 * MCP account export): what it is called, and their own row. → a plain object
 */
function groupExportRow(group, userId) {
  const me = memberIn(group, userId);
  const was = me ? null : (group.former || []).find((row) => sameId(row.user, userId));
  if (was) return { name: group.name, state: 'left', organiser: false, leftAt: was.leftAt, createdAt: group.createdAt };
  return {
    name: group.name,
    state: me ? me.state : null,
    organiser: sameId(group.owner, userId),
    invitedAt: me ? me.invitedAt : null,
    joinedAt: me ? me.joinedAt : null,
    declinedAt: me ? me.declinedAt : null,
    createdAt: group.createdAt,
  };
}

module.exports = { eraseMemberFromGroups, groupExportRow };
