/**
 * The notifications a tasting sends, each in its reader's own language:
 * an invitation (services/tastingPeopleOps.inviteMembers) and "the results
 * are in" (services/tastingOps, when the last wine is revealed or the
 * tasting closes with wines still hidden). Guests have no account and get
 * none; their screen shows it by itself.
 *
 * The host is the actor of both, so erasing the host's account takes the
 * rows with it. Sending never fails the action that caused it.
 *
 * Both go to the bell, and to a phone only where the member turned push on
 * for mentions (services/notifications PUSH_PREF_PATH): a tasting names them
 * the way a mention does, and a member who wants no push for those gets none.
 */
const { createNotifications } = require('./notifications');
const { tForUsers } = require('./recipientLanguage');
const { displayNames } = require('./tastingShared');
const { logger } = require('./audit');

const linkTo = (tasting) => `/tastings/${tasting._id}`;
const PUSH_CATEGORY = 'communityMention';

async function send(tasting, userIds, type, text) {
  if (!userIds.length) return;
  try {
    const names = await displayNames([tasting.host]);
    const tOf = await tForUsers(userIds);
    await createNotifications(userIds.map((userId) => {
      const t = tOf(userId);
      const who = names.get(String(tasting.host)) || t('notifications.sharing.someone');
      return { userId, type, ...text(t, who), link: linkTo(tasting), category: PUSH_CATEGORY, actor: tasting.host };
    }));
  } catch (err) {
    logger.warn({ err, tasting: String(tasting._id), type }, 'tasting notification failed');
  }
}

/** Tell the members just invited. */
function notifyInvited(tasting, userIds) {
  return send(tasting, userIds, 'tasting_invitation', (t, who) => ({
    title: t('notifications.tastings.invitation.title'),
    message: t('notifications.tastings.invitation.message', { who, tasting: tasting.name }),
  }));
}

/** Tell the members who took part, other than the host, that the results are out. */
function notifyResults(tasting) {
  const userIds = (tasting.tasters || [])
    .filter((taster) => taster.user && taster.state === 'joined' && taster.role !== 'host')
    .map((taster) => String(taster.user));
  return send(tasting, userIds, 'tasting_results', (t) => ({
    title: t('notifications.tastings.results.title'),
    message: t('notifications.tastings.results.message', { tasting: tasting.name }),
  }));
}

module.exports = { notifyInvited, notifyResults };
