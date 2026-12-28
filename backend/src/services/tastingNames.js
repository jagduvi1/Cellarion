/**
 * Whose name a member may read in a tasting or a tasting group they host, and
 * whose account they may ask by its id. A member with a private profile is not
 * looked up by an account id anywhere else (routes/users.js GET /public/:userId,
 * routes/journal.js redactPeople): the answer would say that there is such an
 * account and what its owner is called. An invitation is written before they have
 * said anything, so it goes by the same rule: by the username, which whoever
 * invites them has typed, until they say yes themselves.
 *
 * Not where the two know each other already: they have both had a seat at a
 * tasting, are both in a tasting group, or the one who asks follows the other,
 * and has read the name there.
 */
const mongoose = require('mongoose');
const Tasting = require('../models/Tasting');
const TastingGroup = require('../models/TastingGroup');
const User = require('../models/User');
const Follow = require('../models/Follow');
const { SAID_YES } = require('./tastingShared');

const joinedWith = (user) => ({ $elemMatch: { user, state: 'joined' } });

/** Of these accounts, all with a private profile, the ones `userId` does not know. → Set of ids */
async function unknownTo(userId, ids) {
  if (!ids.length) return new Set();
  const me = new mongoose.Types.ObjectId(String(userId));
  const together = (list) => ({ $and: [{ [list]: joinedWith(me) }, { [list]: joinedWith({ $in: ids }) }] });
  const [tastings, groups, follows] = await Promise.all([
    Tasting.find(together('tasters')).select('tasters.user tasters.state').lean(),
    TastingGroup.find(together('members')).select('members.user members.state').lean(),
    Follow.find({ follower: me, following: { $in: ids } }).select('following').lean(),
  ]);
  const met = [...tastings.flatMap((tasting) => tasting.tasters), ...groups.flatMap((group) => group.members)].filter((row) => row.user && row.state === 'joined');
  const known = new Set([String(userId), ...met.map((row) => String(row.user)), ...follows.map((follow) => String(follow.following))]);
  return new Set(ids.map(String).filter((id) => !known.has(id)));
}

/**
 * Of these account ids, the ones that must look to `userId` as if there were no
 * such account. One nobody has is not among them. For the invitations
 * (services/tastingPeopleOps, tastingGroupOps). → Set of ids
 */
async function hiddenFrom(userId, ids) {
  if (!ids.length) return new Set();
  const users = await User.find({ _id: { $in: ids }, profileVisibility: 'private' }).select('_id').lean();
  return unknownTo(userId, users.map((user) => user._id));
}

/**
 * The names `userId` reads beside these rows of a tasting's tasters or a group's
 * members ({ user, state }), and beside `others`, accounts whose name is no
 * question. For the views (services/tastingView, tastingGroupView).
 * → Map(user id → name), like tastingShared.displayNames
 */
async function namesFor(userId, rows, others = []) {
  const ids = [...new Set([...others, ...rows.map((row) => row.user)].filter(Boolean).map(String))];
  const users = await User.find({ _id: { $in: ids } }).select('username displayName profileVisibility').lean();
  const unanswered = new Set(rows.filter((row) => row.user && !SAID_YES.includes(row.state)).map((row) => String(row.user)));
  const hidden = await unknownTo(userId, users.filter((user) => user.profileVisibility === 'private' && unanswered.has(String(user._id))).map((user) => user._id));
  return new Map(users.map((user) => [String(user._id), (!hidden.has(String(user._id)) && user.displayName) || user.username || '']));
}

module.exports = { hiddenFrom, namesFor };
