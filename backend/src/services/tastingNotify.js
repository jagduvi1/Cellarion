/**
 * The notifications a tasting sends, each in its reader's own language:
 * an invitation (services/tastingPeopleOps.inviteMembers), "the results
 * are in" (services/tastingOps, when the last wine is revealed or the
 * tasting closes with wines still hidden), a seat for somebody who waited
 * (services/tastingSeats) and, to the host, a seat that was given up
 * (services/tastingPeopleOps.leaveTasting, services/tastingErasure). Guests
 * have no account and get none; their screen shows it by itself, and where a
 * seat became theirs without the host's doing the host is told to tell them.
 *
 * The actor is the member the text names, so erasing their account takes the
 * rows with it; where nobody is named there is none. Sending never fails the
 * action that caused it.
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

const linkTo = (tasting) => `/tastings/${tasting._id}`;
const PUSH_CATEGORY = 'communityMention';

// `about` is the member the text is about, the host unless told otherwise; null for somebody it does not name.
async function send(tasting, userIds, type, text, { about } = {}) {
  if (!userIds.length) return;
  try {
    const actor = about === undefined ? tasting.host : about;
    const names = await displayNames([actor]);
    const tOf = await tForUsers(userIds);
    await createNotifications(userIds.map((userId) => {
      const t = tOf(userId);
      const who = names.get(String(actor)) || t('notifications.sharing.someone');
      return { userId, type, ...text(t, who), link: linkTo(tasting), category: PUSH_CATEGORY, actor };
    }));
  } catch (err) {
    logger.warn({ err, tasting: String(tasting?._id), type }, 'tasting notification failed');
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

/**
 * Tell the members among these taster rows that the seat they waited for is
 * theirs. `quietFor` is the row of somebody who reads it in the answer they
 * are waiting for.
 */
function notifySeated(tasting, rows, { quietFor } = {}) {
  const userIds = rows.filter((row) => row.user && String(row._id) !== String(quietFor)).map((row) => String(row.user));
  return send(tasting, userIds, 'tasting_seat', (t) => ({
    title: t('notifications.tastings.seat.title'),
    message: t('notifications.tastings.seat.message', { tasting: tasting.name }),
  }));
}

// Nobody but the host tells a guest that a seat is theirs.
const anyGuest = (rows) => rows.some((row) => !row.user);

// The one text behind the two below, to the host; nothing where it is no `news`, nor once the results are out.
function tellHostOfDropout(tasting, news, wentToGuest, about) {
  const toHost = news && (tasting.status === 'planned' || tasting.status === 'running');
  return send(tasting, toHost ? [String(tasting.host)] : [], 'tasting_dropout', (t, who) => ({
    title: t('notifications.tastings.dropout.title'),
    message: wentToGuest
      ? t('notifications.tastings.dropout.messageGuest', { who, tasting: tasting.name })
      : t('notifications.tastings.dropout.message', { who, tasting: tasting.name }),
  }), { about });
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

module.exports = { notifyInvited, notifyResults, notifySeated, notifyDropout, notifyGuestSeated };
