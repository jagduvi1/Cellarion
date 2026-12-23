/**
 * The notifications a tasting sends, each in its reader's own language:
 * an invitation (services/tastingPeopleOps.inviteMembers, and
 * tastingOps.createTasting for one started from a group) and "the results
 * are in" (services/tastingOps, when the last wine is revealed or the
 * tasting closes with wines still hidden); and the invitation to a tasting
 * group (services/tastingGroupOps). Guests have no account and get none; their
 * screen shows it by itself.
 *
 * The host, or the group's organiser, is the actor, so erasing their account
 * takes the rows with it. Sending never fails the action that caused it.
 *
 * All go to the bell, and to a phone only where the member turned push on
 * for mentions (services/notifications PUSH_PREF_PATH): a tasting names them
 * the way a mention does, and a member who wants no push for those gets none.
 */
const { createNotifications } = require('./notifications');
const { tForUsers } = require('./recipientLanguage');
const { displayNames } = require('./tastingShared');
const { logger } = require('./audit');
const { isValidId } = require('../utils/validation');
const Notification = require('../models/Notification');
const TastingGroup = require('../models/TastingGroup');

const DAY_MS = 24 * 60 * 60 * 1000;
const PUSH_CATEGORY = 'communityMention';
// Who a notification is from, and where it leads.
const ofTasting = (tasting) => ({ actor: tasting.host, link: `/tastings/${tasting._id}` });
const ofGroup = (group) => ({ actor: group.owner, link: `/tastings/groups/${group._id}` });

async function send({ actor, link }, userIds, type, text) {
  if (!userIds.length) return;
  try {
    const names = await displayNames([actor]);
    const tOf = await tForUsers(userIds);
    await createNotifications(userIds.map((userId) => {
      const t = tOf(userId);
      const who = names.get(String(actor)) || t('notifications.sharing.someone');
      return { userId, type, ...text(t, who), link, category: PUSH_CATEGORY, actor };
    }));
  } catch (err) {
    logger.warn({ err, link, type }, 'tasting notification failed');
  }
}

/** Tell the members just invited. */
function notifyInvited(tasting, userIds) {
  return send(ofTasting(tasting), userIds, 'tasting_invitation', (t, who) => ({
    title: t('notifications.tastings.invitation.title'),
    message: t('notifications.tastings.invitation.message', { who, tasting: tasting.name }),
  }));
}

/** Tell the members who took part, other than the host, that the results are out. */
function notifyResults(tasting) {
  const userIds = (tasting.tasters || [])
    .filter((taster) => taster.user && taster.state === 'joined' && taster.role !== 'host')
    .map((taster) => String(taster.user));
  return send(ofTasting(tasting), userIds, 'tasting_results', (t) => ({
    title: t('notifications.tastings.results.title'),
    message: t('notifications.tastings.results.message', { tasting: tasting.name }),
  }));
}

/**
 * Of these members, the ones the organiser has not told in the last day: of
 * this group, or of one that is gone since. An invitation taken back and sent
 * again, or one to a group deleted and made anew, is there for them to answer,
 * and rings once a day.
 */
async function notToldToday(group, userIds) {
  const told = await Notification.find({
    user: { $in: userIds }, actor: group.owner, type: 'tasting_group_invitation', createdAt: { $gt: new Date(Date.now() - DAY_MS) },
  }).select('user link').lean();
  if (!told.length) return userIds;
  // Another group that is still there is another matter, and is told of.
  const groupIn = (row) => String(row.link).split('/').pop();
  const others = new Set(await TastingGroup.distinct('_id', { _id: { $in: told.map(groupIn).filter(isValidId), $ne: group._id } }).then((ids) => ids.map(String)));
  const again = new Set(told.filter((row) => !others.has(groupIn(row))).map((row) => String(row.user)));
  return userIds.filter((userId) => !again.has(String(userId)));
}

/** Tell the members just invited to a tasting group, but for those who were told today. */
async function notifyGroupInvited(group, userIds) {
  let untold = userIds;
  try {
    if (userIds.length) untold = await notToldToday(group, userIds);
  } catch (err) {
    logger.warn({ err, group: String(group._id) }, 'who was told of a tasting group today could not be read');
  }
  return send(ofGroup(group), untold, 'tasting_group_invitation', (t, who) => ({
    title: t('notifications.tastings.groupInvitation.title'),
    message: t('notifications.tastings.groupInvitation.message', { who, group: group.name }),
  }));
}

module.exports = { notifyInvited, notifyResults, notifyGroupInvited };
