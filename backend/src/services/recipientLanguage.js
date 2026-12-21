/**
 * A t() for each recipient of a notification, in their own
 * preferences.language (serverI18n), for code that holds only user ids.
 * One query for any number of recipients. An id with no user, or a user with
 * no language, gets English.
 */
const User = require('../models/User');
const { tFor } = require('../utils/serverI18n');

async function tForUsers(userIds) {
  const users = userIds.length
    ? await User.find({ _id: { $in: userIds } }).select('preferences.language').lean()
    : [];
  const languages = new Map(users.map((u) => [String(u._id), u.preferences?.language]));
  return (userId) => tFor(languages.get(String(userId)));
}

module.exports = { tForUsers };
