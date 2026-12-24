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
 * invitations to the same member (rungLately), those to a group
 * (notToldToday), and a seat that people with the link pass back and forth
 * (notSaidYet). What the notification is about is there to see all the same, and
 * the host is told whom an invitation did not ring.
 *
 * While only the super admin has tastings, nobody else is told of one: the page
 * a notification leads to is not there for them (toldApart).
 *
 * All go to the bell, and to a phone only where the member turned push on
 * for mentions (services/notifications PUSH_PREF_PATH): a tasting names them
 * the way a mention does, and a member who wants no push for those gets none.
 */
const { createNotifications } = require('./notifications');
const { tForUsers } = require('./recipientLanguage');
const { displayNames } = require('./tastingShared');
const { logger } = require('./audit');
const { isOpenFor } = require('./featureAccess');
const { isOnlyForSuperAdmin } = require('../config/featureFlags');
const { SEAT_NOTICE_AFTER_MS, INVITATION_RINGS } = require('../config/tastings');
const { isValidId } = require('../utils/validation');
const Notification = require('../models/Notification');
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

/** Settles once the rows are in the bell: neither the next send nor the answer to a request waits until a phone is reached. */
const written = (items) => new Promise((resolve, reject) => { createNotifications(items, { onWritten: resolve }).then(resolve, reject); });

/** These members as { reached, unreached }: whom a notification may be sent to, and for whom tastings are not there. */
async function toldApart(userIds) {
  if (!isOnlyForSuperAdmin('tastings')) return { reached: userIds, unreached: [] };
  const open = await Promise.all(userIds.map((userId) => isOpenFor('tastings', userId)));
  return { reached: userIds.filter((_, i) => open[i]), unreached: userIds.filter((_, i) => !open[i]) };
}

/** `onceIn`: for so long the same words about the same thing are not said again to the same person. Never rejects. */
async function send({ actor, link }, members, type, text, { onceIn } = {}) {
  if (!members.length) return;
  try {
    const { reached: userIds } = await toldApart(members);
    if (!userIds.length) return;
    const names = await displayNames([actor]);
    const tOf = await tForUsers(userIds);
    const items = userIds.map((userId) => {
      const t = tOf(userId);
      const who = names.get(String(actor)) || t('notifications.sharing.someone');
      return { userId, type, ...text(t, who), link, category: PUSH_CATEGORY, actor };
    });
    const news = onceIn ? await notSaidYet(items, onceIn) : items;
    if (news.length) await written(news);
  } catch (err) {
    logger.warn({ err, link, type }, 'tasting notification failed');
  }
}

// The tasting or the group a notification leads to.
const idIn = (row) => String(row.link).split('/').pop();

/**
 * Of these members, the ones this host's invitations do not ring now (config/
 * tastings INVITATION_RINGS): whom one of them, to whatever tasting, has rung in
 * the last day, or in the last week where one has come to nothing since
 * (invitationCameToNothing). A host can invite, take back and rename as often as
 * they like, and members cannot block one another. That a tasting is gone, or was
 * closed before they answered, is no answer of theirs.
 */
async function rungLately(host, userIds) {
  const since = (ms) => ({ createdAt: { $gt: new Date(Date.now() - ms) } });
  const rung = await Notification.distinct('user', {
    user: { $in: userIds }, actor: host, type: 'tasting_invitation',
    $or: [since(INVITATION_RINGS.everyMs), { ...since(INVITATION_RINGS.afterNoMs), 'cameToNothing.0': { $exists: true } }],
  });
  const quiet = new Set(rung.map(String));
  return userIds.filter((userId) => quiet.has(String(userId)));
}

/**
 * Tell the members just invited, but for those this host has rung lately. An
 * evening started from a group (`byGroup`) rings each time: its members said yes
 * to being invited to them, and the group counts how many there are in a day.
 * → the ones who were not told, for the host to tell. Never rejects
 */
function notifyInvited(tasting, userIds, { byGroup = false } = {}) {
  return inTurn(`host ${tasting.host}`, async () => {
    let quiet = [];
    try {
      if (userIds.length && !byGroup) quiet = await rungLately(tasting.host, userIds);
    } catch (err) {
      logger.warn({ err, tasting: String(tasting._id) }, 'whom a host has invited lately could not be read');
    }
    const { unreached } = await toldApart(userIds);
    quiet = [...new Set([...quiet, ...unreached])];
    await send(ofTasting(tasting), userIds.filter((userId) => !quiet.includes(userId)), 'tasting_invitation', (t, who) => ({
      title: t('notifications.tastings.invitation.title'),
      message: t('notifications.tastings.invitation.message', { who, tasting: tasting.name }),
    }));
    return quiet;
  });
}

/** Write down in this member's bell what became of an invitation, after the row of it where that is still being written. Never rejects. */
const noteWhatCame = (tasting, write) => inTurn(`host ${tasting.host}`, async () => {
  try {
    await write();
  } catch (err) {
    logger.warn({ err, tasting: String(tasting._id) }, 'what became of an invitation to a tasting could not be noted');
  }
});

/**
 * Nothing came of the invitation to this tasting: the member said no or gave
 * their seat back before the results were out, or the host took them out
 * (services/tastingPeopleOps). The host's next ones stay quiet for longer. Noted
 * on the last invitation of this host's that rang them, whichever tasting that was
 * to: the one that came to nothing may not have rung, and how long it stays quiet
 * counts from the last time it did. Never rejects.
 */
function invitationCameToNothing(tasting, userId) {
  return noteWhatCame(tasting, () => Notification.findOneAndUpdate(
    { user: userId, actor: tasting.host, type: 'tasting_invitation' },
    { $addToSet: { cameToNothing: tasting._id } },
    { sort: { createdAt: -1, _id: -1 } },
  ));
}

/**
 * They are in after all: a yes to this tasting, by whatever way
 * (services/tastingSeats.takePlace, services/tastingPeopleOps.claimGuestSeat),
 * takes away that nothing came of it, and of no other one. A guest has no bell.
 * Never rejects.
 */
function saidYesAfterAll(tasting, userId) {
  if (!userId) return Promise.resolve();
  return noteWhatCame(tasting, () => Notification.updateMany(
    { user: userId, actor: tasting.host, type: 'tasting_invitation', cameToNothing: tasting._id },
    { $pull: { cameToNothing: tasting._id } },
  ));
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

module.exports = { notifyInvited, invitationCameToNothing, saidYesAfterAll, notifyResults, notifySeated, notifyDropout, notifyGuestSeated, notifyGroupInvited };
