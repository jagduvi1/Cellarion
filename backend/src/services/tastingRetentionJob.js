/**
 * The retention of tastings, run daily by services/scheduler.
 *
 * A guest is a person without an account, with a phone or on paper: a display
 * name and their scores and notes in one tasting. They are deleted GUEST_RETENTION_DAYS after the
 * tasting closed, which is what the join page tells a guest (the Privacy
 * Policy has to say it too before the `tastings` flag leaves off:
 * config/featureFlags), unless the guest signed in and took the seat along
 * (services/tastingPeopleOps.claimGuestSeat). For that clock to start, a
 * tasting has to close even when its host never does:
 *   - one whose wines are all revealed closes AUTO_CLOSE_REVEALED_DAYS later
 *   - one that holds guests closes AUTO_CLOSE_IDLE_DAYS after the later of
 *     its last change and its date, whatever stage it stopped at. Never
 *     before its date: a tasting set up well ahead stands still until the
 *     evening, and closing it would reveal its wines for good
 *   - so does one that keeps what a guest who has left had said their bottle
 *     cost: only the closing takes that away, and the points the others earned
 *     on it are frozen then (services/tastingBringers.withoutTasters)
 * Any other tasting of members only that was left unfinished stays as its host
 * left it, and keeps who has a seat at it. Whoever has none goes after the same
 * 45 days: an invitation nobody answered, a no, a place on the waiting list, and
 * that the host took somebody out. All of that is deleted when a tasting closes,
 * and this one may never.
 *
 * A place on the waiting list goes sooner than any of it: when the results are
 * out or the tasting closes (services/tastingOps). And because a seat is given
 * up in one write and passed on in the next, the pass first seats whoever was
 * left waiting where the server stopped between the two, and tells the host when
 * that was a guest, whom nobody else tells.
 *
 * The group's figures are frozen when a tasting closes, the votes between the
 * first two wines with them, so the record of the evening reads the same after
 * its guests are gone; only who judged alike then compares the tasters who are
 * left (services/tastingStats). A guest's share of what the evening cost stays
 * as a count too, so that nobody's own changes a month later; whether it was
 * paid goes with the guest (services/tastingCost).
 *
 * The same pass deletes the old invitations to tasting groups, and that
 * somebody left one (services/tastingGroupRetention), and the reports on
 * write-ups that were dealt with long enough ago (services/tastingWriteupReports).
 */
const Tasting = require('../models/Tasting');
const { logAudit, logger } = require('./audit');
const { closeAsSystem, freezeResults } = require('./tastingOps');
const { withoutTasters, keepsPriceOfGuestWhoLeft } = require('./tastingBringers');
const { sharesStay } = require('./tastingCost');
const { fillSeats, lineIsDue } = require('./tastingSeats');
const { notifyGuestSeated } = require('./tastingNotify');
const { runGroupRetention } = require('./tastingGroupRetention');
const { deleteHandledWriteupReports } = require('./tastingWriteupReports');
const { LINK_STAGES } = require('./tastingShared');
const { GUEST_RETENTION_DAYS, AUTO_CLOSE_REVEALED_DAYS, AUTO_CLOSE_IDLE_DAYS } = require('../config/tastings');

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 500;
const HAS_GUEST = { $elemMatch: { user: null } };

/** Pass on the seats that stayed free in front of a waiting list. A failure is logged: what has to be deleted today still is. → how many people got one. */
async function settleWaitingLists() {
  let seated = 0;
  try {
    const due = await Tasting.find(lineIsDue()).select('_id').limit(BATCH).lean();
    for (const { _id } of due) {
      const { tasting, seated: rows } = await fillSeats(_id);
      if (tasting) notifyGuestSeated(tasting, rows);
      seated += rows.length;
    }
  } catch (err) {
    logger.warn({ err }, 'seating the waiting lists of the tastings failed');
  }
  return seated;
}

/** The filter for a tasting that has stood still for AUTO_CLOSE_IDLE_DAYS. */
function standsStill(now) {
  const idleSince = new Date(now - AUTO_CLOSE_IDLE_DAYS * DAY_MS);
  // And its date as long ago, where it has one: a date still ahead, or just past, keeps it as it is.
  return { updatedAt: { $lt: idleSince }, $or: [{ date: null }, { date: { $lt: idleSince } }] };
}

/** Close the tastings nobody closed. → how many. */
async function closeLeftOpen(now) {
  const isDue = {
    $or: [
      { status: 'revealed', revealedAt: { $lt: new Date(now - AUTO_CLOSE_REVEALED_DAYS * DAY_MS) } },
      { status: { $in: ['planned', 'running', 'revealed'] }, ...standsStill(now), $and: [{ $or: [{ tasters: HAS_GUEST }, keepsPriceOfGuestWhoLeft()] }] },
    ],
  };
  const due = await Tasting.find(isDue).select('_id').limit(BATCH).lean();
  let closed = 0;
  for (const { _id } of due) {
    try {
      // Its turn may come long after the list was read: one that somebody came back to meanwhile is left to them.
      if (await closeAsSystem(_id, isDue)) closed++;
    } catch (err) {
      logger.warn({ err, tasting: String(_id) }, 'closing a tasting left open failed');
    }
  }
  return closed;
}

/**
 * Take out of the tastings that stand still whoever never had a seat, and that
 * their host had taken somebody out (models/Tasting keptOut). Nothing else of
 * the tasting changes, and the time of its last change stands. Whoever answers
 * while the pass is at work has a seat by then, or keeps the tasting awake.
 * → how many people
 */
async function forgetWhoNeverSat(now) {
  const isDue = {
    status: { $in: LINK_STAGES },
    ...standsStill(now),
    $and: [{ $or: [{ tasters: { $elemMatch: { state: { $ne: 'joined' } } } }, { 'keptOut.0': { $exists: true } }] }],
  };
  const due = await Tasting.find(isDue).select('_id').limit(BATCH).lean();
  let unanswered = 0;
  for (const { _id } of due) {
    try {
      const before = await Tasting.findOneAndUpdate(
        { _id, ...isDue },
        { $pull: { tasters: { state: { $ne: 'joined' } } }, $set: { keptOut: [] }, $inc: { version: 1 } },
        { timestamps: false },
      ).lean();
      const rows = before ? before.tasters.filter((row) => row.state !== 'joined').length : 0;
      if (!rows) continue;
      unanswered += rows;
      logAudit(null, 'tasting.invitations.expire', { type: 'tasting', id: _id }, { rows, via: 'retention' });
    } catch (err) {
      logger.warn({ err, tasting: String(_id) }, 'taking the people who never sat at a tasting out of it failed');
    }
  }
  return unanswered;
}

/**
 * Delete the guests of tastings closed long enough ago. Each seat goes in an
 * update of its own that asks for it to be a guest's still: a guest who signs
 * in and takes the seat along while the pass is at work keeps it, entries and
 * all. → { tastings, guests }
 */
async function deleteOldGuests(now) {
  const due = await Tasting.find({
    status: 'closed',
    closedAt: { $lt: new Date(now - GUEST_RETENTION_DAYS * DAY_MS) },
    tasters: HAS_GUEST,
  }).limit(BATCH).lean();
  let tastings = 0;
  let guests = 0;
  for (const tasting of due) {
    try {
      // One that was closed without its figures gets them while the guests' scores are still there to count.
      await freezeResults(tasting);
      let deleted = 0;
      for (const seat of tasting.tasters.filter((t) => !t.user)) {
        const them = { $eq: ['$$row._id', seat._id] };
        const result = await Tasting.updateOne(
          { _id: tasting._id, status: 'closed', tasters: { $elemMatch: { _id: seat._id, user: null } } },
          [...sharesStay(them), ...withoutTasters(them)],
          { updatePipeline: true },
        );
        deleted += result.modifiedCount;
      }
      // Marked once no guest is left in it, by this pass or by a seat taken along.
      await Tasting.updateOne(
        { _id: tasting._id, status: 'closed', tasters: { $not: HAS_GUEST } },
        { $set: { guestsPurgedAt: new Date(now) } },
      );
      if (deleted) {
        tastings++;
        guests += deleted;
        logAudit(null, 'tasting.guests.delete', { type: 'tasting', id: tasting._id }, { guests: deleted, via: 'retention' });
      }
    } catch (err) {
      logger.warn({ err, tasting: String(tasting._id) }, 'deleting the guests of a closed tasting failed');
    }
  }
  return { tastings, guests };
}

/** Delete the old reports on write-ups. Where that fails, what the pass has done stands. → how many */
async function deleteOldReports(now) {
  try {
    return await deleteHandledWriteupReports(now);
  } catch (err) {
    logger.warn({ err }, 'deleting the old reports on write-ups failed');
    return 0;
  }
}

/** The whole daily pass. → { seated, closed, unanswered, tastings, guests, groupInvitations, groupsForgetting, groupPointers, writeupReports } */
async function runTastingRetention({ now = Date.now() } = {}) {
  const seated = await settleWaitingLists();
  const closed = await closeLeftOpen(now);
  const unanswered = await forgetWhoNeverSat(now);
  const { tastings, guests } = await deleteOldGuests(now);
  const groups = await runGroupRetention(now);
  const writeupReports = await deleteOldReports(now);
  if (closed || unanswered || guests || groups.groupInvitations || groups.groupPointers || writeupReports) {
    console.log(`[tasting-retention] closed ${closed} tasting(s) left open; took ${unanswered} people who never sat at one out of tastings that stand still; deleted ${guests} guest(s) from ${tastings} closed tasting(s); `
      + `deleted ${groups.groupInvitations} old group invitation(s); took ${groups.groupPointers} tasting(s) out of groups that are gone; deleted ${writeupReports} old report(s) on write-ups`);
  }
  return { seated, closed, unanswered, tastings, guests, ...groups, writeupReports };
}

module.exports = { runTastingRetention };
