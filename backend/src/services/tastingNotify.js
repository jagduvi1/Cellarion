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

/** Tell the members just invited to a tasting group. */
function notifyGroupInvited(group, userIds) {
  return send(ofGroup(group), userIds, 'tasting_group_invitation', (t, who) => ({
    title: t('notifications.tastings.groupInvitation.title'),
    message: t('notifications.tastings.groupInvitation.message', { who, group: group.name }),
  }));
}

module.exports = { notifyInvited, notifyResults, notifyGroupInvited };
