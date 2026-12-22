/**
 * The retention of tastings, run daily by services/scheduler.
 *
 * A guest is a person without an account: a display name and their scores
 * and notes in one tasting. They are deleted GUEST_RETENTION_DAYS after the
 * tasting closed (the Privacy Policy says so), unless the guest signed in
 * and took the seat along (services/tastingPeopleOps.claimGuestSeat). For
 * that clock to start, a tasting has to close even when its host never does:
 *   - one whose wines are all revealed closes AUTO_CLOSE_REVEALED_DAYS later
 *   - one that holds guests and has not changed for AUTO_CLOSE_IDLE_DAYS
 *     closes too, whatever stage it stopped at
 * A tasting of members only that was left unfinished stays as its host left it.
 *
 * The group's figures are frozen when a tasting closes, so the record of the
 * evening reads the same after its guests are gone.
 */
const Tasting = require('../models/Tasting');
const { logAudit, logger } = require('./audit');
const { closeAsSystem, freezeResults } = require('./tastingOps');
const { GUEST_RETENTION_DAYS, AUTO_CLOSE_REVEALED_DAYS, AUTO_CLOSE_IDLE_DAYS } = require('../config/tastings');

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 500;
const HAS_GUEST = { $elemMatch: { user: null } };

/** Close the tastings nobody closed. → how many. */
async function closeLeftOpen(now) {
  const due = await Tasting.find({
    $or: [
      { status: 'revealed', revealedAt: { $lt: new Date(now - AUTO_CLOSE_REVEALED_DAYS * DAY_MS) } },
      { status: { $in: ['planned', 'running', 'revealed'] }, updatedAt: { $lt: new Date(now - AUTO_CLOSE_IDLE_DAYS * DAY_MS) }, tasters: HAS_GUEST },
    ],
  }).select('_id').limit(BATCH).lean();
  let closed = 0;
  for (const { _id } of due) {
    try {
      if (await closeAsSystem(_id)) closed++;
    } catch (err) {
      logger.warn({ err, tasting: String(_id) }, 'closing a tasting left open failed');
    }
  }
  return closed;
}

/** Delete the guests of tastings closed long enough ago. → { tastings, guests } */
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
      // A close that was cut short left no frozen figures: freeze them
      // while the guests' scores are still there to count.
      await freezeResults(tasting);
      const guestIds = tasting.tasters.filter((t) => !t.user).map((t) => t._id);
      const result = await Tasting.updateOne(
        { _id: tasting._id, status: 'closed' },
        {
          $pull: { tasters: { user: null }, entries: { taster: { $in: guestIds } } },
          $set: { guestsPurgedAt: new Date(now) },
          $inc: { version: 1 },
        },
      );
      if (result.modifiedCount) {
        tastings++;
        guests += guestIds.length;
        logAudit(null, 'tasting.guests.delete', { type: 'tasting', id: tasting._id }, { guests: guestIds.length, via: 'retention' });
      }
    } catch (err) {
      logger.warn({ err, tasting: String(tasting._id) }, 'deleting the guests of a closed tasting failed');
    }
  }
  return { tastings, guests };
}

/** The whole daily pass. → { closed, tastings, guests } */
async function runTastingRetention({ now = Date.now() } = {}) {
  const closed = await closeLeftOpen(now);
  const { tastings, guests } = await deleteOldGuests(now);
  if (closed || guests) {
    console.log(`[tasting-retention] closed ${closed} tasting(s) left open; deleted ${guests} guest(s) from ${tastings} closed tasting(s)`);
  }
  return { closed, tastings, guests };
}

module.exports = { runTastingRetention };
