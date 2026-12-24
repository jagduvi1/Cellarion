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
 * What one person can repeat without end does not ring each time: a host's
 * invitations to the same member (notRungLately), those to a group
 * (notToldToday), and a seat that people with the link pass back and forth
 * (notSaidYet). What the notification is about is there to see all the same.
 *
 * All go to the bell, and to a phone only where the member turned push on
 * for mentions (services/notifications PUSH_PREF_PATH): a tasting names them
 * the way a mention does, and a member who wants no push for those gets none.
 */
const { createNotifications } = require('./notifications');
const { tForUsers } = require('./recipientLanguage');
const { displayNames } = require('./tastingShared');
const { logger } = require('./audit');
const { SEAT_NOTICE_AFTER_MS, INVITATION_RINGS } = require('../config/tastings');
const { isValidId } = require('../utils/validation');
const Notification = require('../models/Notification');
const Tasting = require('../models/Tasting');
const TastingGroup = require('../models/TastingGroup');

const DAY_MS = 24 * 60 * 60 * 1000;
const PUSH_CATEGORY = 'communityMention';
// Who a notification is from, and where it leads. `about` is the member a text about a tasting is about, the host
// unless told otherwise; null for somebody it does not name.
const ofTasting = (tasting, about = tasting.host) => ({ actor: about, link: `/tastings/${tasting._id}` });
const ofGroup = (group) => ({ actor: group.owner, link: `/tastings/groups/${group._id}` });

/** Of these notifications the ones that did not say the very same in the last `ms`. */
async function notSaidYet(items, ms) {
  const said = await Promise.all(items.map(({ userId, type, link, message }) => Notification.exists({
    user: userId, type, link, message, createdAt: { $gt: new Date(Date.now() - ms) },
  })));
  return items.filter((item, i) => !said[i]);
}

// What is being sent for each of the keys below, the last of them.
const sending = new Map();
/**
 * Run these sends one after the other for the same key. Whether something rings is
 * read off the rows that are there, so of several sent in one moment each has to
 * wait for the row of the one before it. (One server process sends them all.)
 */
function inTurn(key, run) {
  const turn = (sending.get(key) || Promise.resolve()).then(run);
  sending.set(key, turn);
  return turn.finally(() => { if (sending.get(key) === turn) sending.delete(key); });
}

/** `onceIn`: for so long the same words about the same thing are not said again to the same person. Never rejects. */
async function send({ actor, link }, userIds, type, text, { onceIn } = {}) {
  if (!userIds.length) return;
  try {
    const names = await displayNames([actor]);
    const tOf = await tForUsers(userIds);
    const items = userIds.map((userId) => {
      const t = tOf(userId);
      const who = names.get(String(actor)) || t('notifications.sharing.someone');
      return { userId, type, ...text(t, who), link, category: PUSH_CATEGORY, actor };
    });
    const news = onceIn ? await notSaidYet(items, onceIn) : items;
    if (news.length) await createNotifications(news);
  } catch (err) {
    logger.warn({ err, link, type }, 'tasting notification failed');
  }
}

// The tasting or the group a notification leads to.
const idIn = (row) => String(row.link).split('/').pop();

/**
 * Of these members, the ones this host's invitations may ring now (config/
 * tastings INVITATION_RINGS): whom none of them, to whatever tasting, has rung in
 * the last day, nor in the last week where it came to nothing. That is where the
 * member said no, or the host took it back or deleted the tasting: nothing is left
 * of the invitation there but the row in their bell. A host can invite, take back
 * and rename as often as they like, and members cannot block one another.
 */
async function notRungLately(host, userIds) {
  const { everyMs, afterNoMs } = INVITATION_RINGS;
  const rung = await Notification.find({
    user: { $in: userIds }, actor: host, type: 'tasting_invitation', createdAt: { $gt: new Date(Date.now() - afterNoMs) },
  }).select('user link createdAt').lean();
  if (!rung.length) return userIds;
  const stands = await Tasting.find({ _id: { $in: rung.map(idIn).filter(isValidId) }, 'tasters.user': { $in: userIds } }).select('tasters.user tasters.state').lean();
  const stillThere = new Set(stands.flatMap((tasting) => tasting.tasters.filter((row) => row.user && row.state !== 'declined').map((row) => `${tasting._id} ${row.user}`)));
  const today = Date.now() - everyMs;
  const quiet = new Set(rung.filter((row) => row.createdAt.getTime() > today || !stillThere.has(`${idIn(row)} ${row.user}`)).map((row) => String(row.user)));
  return userIds.filter((userId) => !quiet.has(String(userId)));
}

/**
 * Tell the members just invited, but for those this host has rung lately. An
 * evening started from a group (`byGroup`) rings each time: its members said yes
 * to being invited to them, and the group counts how many there are in a day.
 */
function notifyInvited(tasting, userIds, { byGroup = false } = {}) {
  return inTurn(`host ${tasting.host}`, async () => {
    let toRing = userIds;
    try {
      if (userIds.length && !byGroup) toRing = await notRungLately(tasting.host, userIds);
    } catch (err) {
      logger.warn({ err, tasting: String(tasting._id) }, 'whom a host has invited lately could not be read');
    }
    return send(ofTasting(tasting), toRing, 'tasting_invitation', (t, who) => ({
      title: t('notifications.tastings.invitation.title'),
      message: t('notifications.tastings.invitation.message', { who, tasting: tasting.name }),
    }));
  });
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

// The one text behind the two below, to the host; nothing where it is no `news`, nor once the results are out. The same
// words once in a while: nobody who left without an account is named in them, so two people with the join link who take
// turns at a seat would send them without end. Who has a seat from the line the host's list says at any time.
function tellHostOfDropout(tasting, news, wentToGuest, about) {
  const toHost = news && (tasting.status === 'planned' || tasting.status === 'running');
  return inTurn(`tasting ${tasting._id}`, () => send(ofTasting(tasting, about), toHost ? [String(tasting.host)] : [], 'tasting_dropout', (t, who) => ({
    title: t('notifications.tastings.dropout.title'),
    message: wentToGuest
      ? t('notifications.tastings.dropout.messageGuest', { who, tasting: tasting.name })
      : t('notifications.tastings.dropout.message', { who, tasting: tasting.name }),
  }), { onceIn: SEAT_NOTICE_AFTER_MS }));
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
  const others = new Set(await TastingGroup.distinct('_id', { _id: { $in: told.map(idIn).filter(isValidId), $ne: group._id } }).then((ids) => ids.map(String)));
  const again = new Set(told.filter((row) => !others.has(idIn(row))).map((row) => String(row.user)));
  return userIds.filter((userId) => !again.has(String(userId)));
}

/** Tell the members just invited to a tasting group, but for those who were told today. */
function notifyGroupInvited(group, userIds) {
  return inTurn(`organiser ${group.owner}`, async () => {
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
  });
}

module.exports = { notifyInvited, notifyResults, notifySeated, notifyDropout, notifyGuestSeated, notifyGroupInvited };
