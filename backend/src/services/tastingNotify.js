/**
 * The notifications a tasting sends, each in its reader's own language:
 * an invitation (services/tastingPeopleOps.inviteMembers, and
 * tastingOps.createTasting for one started from a group), "the results
 * are in" (services/tastingOps, when the last wine is revealed or the
 * tasting closes with wines still hidden), a seat for somebody who waited
 * (services/tastingSeats), to the host a seat that was given up
 * (services/tastingPeopleOps.leaveTasting, services/tastingErasure), and the
 * invitation to a tasting group (services/tastingGroupOps). Guests have no
 * account and get none; their screen shows it by itself, and where a seat became
 * theirs without the host's doing the host is told to tell them.
 *
 * The actor is the host, or the group's organiser; of a seat given up it is the
 * member who left, and nobody where that person may not be named. Erasing the
 * account of an actor takes the rows with it. Sending never fails the action that
 * caused it.
 *
 * All go to the bell, and to a phone only where the member turned push on
 * for mentions (services/notifications PUSH_PREF_PATH): a tasting names them
 * the way a mention does, and a member who wants no push for those gets none.
 */
const { createNotifications } = require('./notifications');
const { tForUsers } = require('./recipientLanguage');
const { displayNames } = require('./tastingShared');
const { logger } = require('./audit');
const { SEAT_NOTICE_AFTER_MS } = require('../config/tastings');
const { isValidId } = require('../utils/validation');
const Notification = require('../models/Notification');
const TastingGroup = require('../models/TastingGroup');

const DAY_MS = 24 * 60 * 60 * 1000;
const PUSH_CATEGORY = 'communityMention';
// Who a notification is from, and where it leads. `about` is the member a text about a tasting is about, the host
// unless told otherwise; null for somebody it does not name.
const ofTasting = (tasting, about = tasting.host) => ({ actor: about, link: `/tastings/${tasting._id}` });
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
 * Tell the members among these taster rows that the seat they waited for is
 * theirs. `quietFor` is the row of somebody who reads it in the answer they
 * are waiting for.
 */
function notifySeated(tasting, rows, { quietFor } = {}) {
  const userIds = rows.filter((row) => row.user && String(row._id) !== String(quietFor)).map((row) => String(row.user));
  return send(ofTasting(tasting), userIds, 'tasting_seat', (t) => ({
    title: t('notifications.tastings.seat.title'),
    message: t('notifications.tastings.seat.message', { tasting: tasting.name }),
  }));
}

// Nobody but the host tells a guest that a seat is theirs.
const anyGuest = (rows) => rows.some((row) => !row.user);

// The one text behind the two below, to the host; nothing where it is no `news`, nor once the results are out.
function tellHostOfDropout(tasting, news, wentToGuest, about) {
  const toHost = news && (tasting.status === 'planned' || tasting.status === 'running');
  return send(ofTasting(tasting, about), toHost ? [String(tasting.host)] : [], 'tasting_dropout', (t, who) => ({
    title: t('notifications.tastings.dropout.title'),
    message: wentToGuest
      ? t('notifications.tastings.dropout.messageGuest', { who, tasting: tasting.name })
      : t('notifications.tastings.dropout.message', { who, tasting: tasting.name }),
  }));
}

/**
 * Tell the host that somebody gave up their seat before the results were out:
 * `leaver` is the taster row that went, `seated` the rows that got a seat for
 * it. A guest was promised that their name is deleted at once, and a
 * notification stays for weeks, so a guest is not named; nor is a member whose
 * account is being erased (`erased`). A seat held for less than
 * SEAT_NOTICE_AFTER_MS is not announced, unless a guest has it now: whoever
 * gets a seat from the line and cannot come gives it back at once, and the guest
 * after them would hear of it from nobody.
 */
function notifyDropout(tasting, leaver, seated, { erased = false } = {}) {
  const heldFor = leaver.joinedAt ? Date.now() - new Date(leaver.joinedAt).getTime() : Infinity;
  const wentToGuest = anyGuest(seated);
  return tellHostOfDropout(tasting, heldFor >= SEAT_NOTICE_AFTER_MS || wentToGuest, wentToGuest, erased ? null : leaver.user || null);
}

/**
 * The same for a seat that was found free and passed on by somebody other than
 * the one who gave it up: the daily pass (services/tastingRetentionJob) or the
 * next yes (services/tastingSeats.takePlace). Who left is not known there, so
 * nobody is named, and only a guest among `seated` is news. Where there is no
 * limit nobody left: the host took it away.
 */
function notifyGuestSeated(tasting, seated) {
  const limited = tasting.seats !== null && tasting.seats !== undefined;
  return tellHostOfDropout(tasting, limited && anyGuest(seated), true, null);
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

module.exports = { notifyInvited, notifyResults, notifySeated, notifyDropout, notifyGuestSeated, notifyGroupInvited };
