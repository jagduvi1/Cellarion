/**
 * The seats of a tasting and the waiting list for them.
 *
 * A host can say how many people taste (models/Tasting `seats`). A seat is a
 * taster row in the state 'joined': the host's, a member's, a guest's and one
 * on paper alike. An invitation holds none. Whoever says yes when every seat
 * is taken waits in one line, in the order of the yes (`waitingSince`),
 * whichever way they came: by invitation, by the link or through the tasting's
 * group, with an account or without.
 *
 * What always holds, each written into the filters below:
 *   - somebody waits only in a tasting that is planned or running and has a
 *     limit; clearing it seats everyone, and the results empty the line
 *   - a newcomer never passes the line, also not to a seat that is free
 *   - until something is entered for a glass, a seat that comes free passes to
 *     the first in line by itself; from then on the free seat waits for the
 *     host, who knows who is in the room, also when the one who entered it has
 *     left and taken it along (models/Tasting `scoringBegun`)
 *   - who waits has no role, no entry, no bottle and no key
 * There can be more people seated than seats by the host's own hand: a limit
 * lowered below the number at the table, a seat given (seatTaster), a taster
 * added on paper. Nobody else gets past either: a member of the tasting's group
 * who comes in through the group (services/tastingGroupSeat) says yes like
 * somebody with an invitation or the link.
 *
 * The line and the seats are one array of one document, so "is a seat free"
 * and "take it" are one guarded update. Every filter is an $and list of whole
 * clauses: two of them may ask about the same field.
 */
const Tasting = require('../models/Tasting');
const { logAudit, logger } = require('./audit');
const { notifySeated, notifyGuestSeated, saidYesAfterAll } = require('./tastingNotify');
const { LIMITS } = require('../config/tastings');
const { REFUSE, invalid, loadForHost, rowById, auditDetail, LINK_STAGES, pastJoining } = require('./tastingShared');

const isOpen = (tasting) => LINK_STAGES.includes(tasting.status);
const sameId = (a, b) => String(a) === String(b);

// ── What a tasting in hand says ─────────────────────────────────────────────

/** Everybody the most people a tasting holds is counted by: seated, waiting, or invited and still to answer. */
const peopleIn = (tasting) => (tasting.tasters || []).filter((t) => t.state !== 'declined').length;

/** How many seats are taken. */
const seatedIn = (tasting) => (tasting.tasters || []).filter((t) => t.state === 'joined').length;

/** The rows on the waiting list, the first in line first. */
const waitingIn = (tasting) => (tasting.tasters || []).filter((t) => t.state === 'waiting')
  .sort((a, b) => new Date(a.waitingSince || 0) - new Date(b.waitingSince || 0));

/** Where this row stands in the line, from 1; null when it does not wait. */
function placeOf(tasting, row) {
  const at = waitingIn(tasting).findIndex((t) => sameId(t._id, row._id));
  return at === -1 ? null : at + 1;
}

const hasLimit = (tasting) => tasting.seats !== null && tasting.seats !== undefined;
/** Is there a seat for the first in line? */
const seatFreeIn = (tasting) => !hasLimit(tasting) || seatedIn(tasting) < tasting.seats;
/** And for somebody who has not waited: only where nobody does. */
const seatOpenIn = (tasting) => !hasLimit(tasting) || (seatFreeIn(tasting) && !waitingIn(tasting).length);

/**
 * What a yes gets now: 'seat', 'waiting' (a place at the end of the line) or
 * 'none', as it always is once every wine is revealed. A `newcomer` holds only
 * the join link: they need room among the people of the tasting, and a line that
 * is not full for the link (LIMITS.waiting). For the view, the join page and the
 * refusals.
 */
function offerIn(tasting, { newcomer = false } = {}) {
  if (!isOpen(tasting) || (newcomer && peopleIn(tasting) >= LIMITS.tasters)) return 'none';
  if (seatOpenIn(tasting)) return 'seat';
  return newcomer && waitingIn(tasting).length >= LIMITS.waiting ? 'none' : 'waiting';
}

/**
 * The same for a member of the tasting's group who comes in through it: `row` is
 * theirs in the tasting, or null. An invitation that waits for an answer counts
 * among its people already; one that was declined does not, and needs room.
 */
const offerTo = (tasting, row) => (row?.state === 'declined' && peopleIn(tasting) >= LIMITS.tasters ? 'none' : offerIn(tasting, { newcomer: !row }));

/** Do these seats let more people in than those: a higher number, or no limit where there was one? */
const moreSeats = (seats, than) => hasLimit({ seats: than }) && (!hasLimit({ seats }) || seats > than);
/**
 * The people on the waiting list whom another number of seats gives one, the
 * first in line first: nobody where it is not more than there are. The host's
 * screen (frontend components/tastings/TastingSeats) and MCP update_tasting
 * count the same way when they ask before it.
 */
function seatedBy(tasting, seats) {
  if (!moreSeats(seats, tasting.seats)) return [];
  const line = waitingIn(tasting);
  return hasLimit({ seats }) ? line.slice(0, Math.max(0, seats - seatedIn(tasting))) : line;
}

/** Why a yes got neither a seat nor a place in the line, read off the tasting as it is after the write missed. */
function noPlaceRefusal(tasting, { newcomer = false } = {}) {
  if (!isOpen(tasting)) return pastJoining(tasting);
  return offerIn(tasting, { newcomer }) === 'none' ? REFUSE.full() : REFUSE.changed();
}

// ── The same, asked by the write ────────────────────────────────────────────
// Made anew for each query, since Mongoose casts what it is given in place.

const countOf = (state) => ({ $size: { $filter: { input: { $ifNull: ['$tasters', []] }, as: 'row', cond: { $eq: ['$$row.state', state] } } } });
const stillOpen = () => ({ status: { $in: [...LINK_STAGES] } });
const noLimit = () => ({ seats: null });
const hasRoom = () => ({ $expr: { $lt: [countOf('joined'), '$seats'] } });
const somebodyWaits = () => ({ tasters: { $elemMatch: { state: 'waiting' } } });
const nobodyWaits = () => ({ tasters: { $not: { $elemMatch: { state: 'waiting' } } } });
const seatFree = () => ({ $or: [noLimit(), hasRoom()] });
const seatOpen = () => ({ $or: [noLimit(), { $and: [hasRoom(), nobodyWaits()] }] });
const lineHasRoom = () => ({ $expr: { $lt: [countOf('waiting'), LIMITS.waiting] } });
// The line moves without the host: nothing was entered yet, or there is no limit to wait for.
const movesByItself = () => ({ $or: [noLimit(), { scoringBegun: { $ne: true } }] });
const rowIs = (rowId, state) => ({ tasters: { $elemMatch: { _id: rowId, state } } });
/**
 * As many seats are taken as when this was read, and the same people wait: more
 * seats give one to the same of them (seatedBy). For
 * services/tastingOps.updateTasting.
 */
const lineAsRead = (tasting) => {
  const line = waitingIn(tasting).map((t) => t._id);
  return { $and: [
    { $expr: { $eq: [countOf('joined'), seatedIn(tasting)] } },
    { $expr: { $eq: [countOf('waiting'), line.length] } },
    { tasters: { $not: { $elemMatch: { state: 'waiting', _id: { $nin: line } } } } },
  ] };
};
/** Has any of it moved between these two reads: the limit, who has a seat, who waits? */
const lineMoved = (before, now) => {
  const said = (t) => JSON.stringify([t.seats ?? null, seatedIn(t), waitingIn(t).map((row) => row._id)]);
  return said(before) !== said(now);
};
/**
 * What becomes of `tasters` when the results come out or the tasting closes, as
 * an expression for a pipeline update: the rows for which `stays` (a Mongo
 * expression on '$$row') holds, and on none of them since when they had
 * waited: the line is over, and nobody asks any more who came from it.
 */
const afterTheLine = (stays) => ({
  $map: { input: { $filter: { input: '$tasters', as: 'row', cond: stays } }, as: 'row', in: { $mergeObjects: ['$$row', { waitingSince: null }] } },
});

/**
 * The filter for the tastings in which the first in line should have a seat
 * and does not, for the daily pass (services/tastingRetentionJob).
 */
const lineIsDue = () => ({ $and: [stillOpen(), somebodyWaits(), seatFree(), movesByItself()] });

// ── The writes ──────────────────────────────────────────────────────────────

const auditSeat = (req, via, tasting, row, by) => logAudit(
  req, 'tasting.seat', { type: 'tasting', id: tasting._id }, auditDetail(via, { taster: String(row._id), guest: !row.user, by }),
);

/** Seat one waiting row where all of `clauses` hold. → the tasting, or null */
const seatRow = (tastingId, row, clauses) => Tasting.findOneAndUpdate(
  { _id: tastingId, $and: [stillOpen(), rowIs(row._id, 'waiting'), ...clauses] },
  { $set: { 'tasters.$[me].state': 'joined', 'tasters.$[me].joinedAt': new Date() }, $inc: { version: 1 } },
  { returnDocument: 'after', arrayFilters: [{ 'me._id': row._id }] },
).lean();

/**
 * Seat the people on the waiting list, the first in line first, for as long as
 * there is a seat for them, and tell each member. Run after everything that can
 * leave a seat free; with nothing to do it does nothing, and two at once seat
 * the first two in order. `by` 'line' is the line moving by itself, which it
 * does until something is entered; 'host' is the host's own hand, which moves
 * it at any time (services/tastingOps.updateTasting). A guest among them hears
 * of it from nobody but the host: whoever calls this tells the host, unless it
 * is the host's own doing (services/tastingNotify).
 * What fails here is logged and does not fail what freed the seat; the daily
 * pass (services/tastingRetentionJob) seats whoever was left standing.
 * → { tasting, seated }: the tasting as last read (null when it could not
 *   be), and the rows that got a seat
 */
async function fillSeats(tastingId, { by = 'line', req = null, via, quietFor } = {}) {
  const seated = [];
  let tasting = null;
  try {
    tasting = await Tasting.findById(tastingId).lean();
    // One row a turn. A turn that misses found another pass, or the host, there first.
    for (let turn = 0; tasting && turn < LIMITS.tasters; turn++) {
      const [next] = waitingIn(tasting);
      if (!next || !isOpen(tasting) || !seatFreeIn(tasting)) break;
      if (by === 'line' && hasLimit(tasting) && tasting.scoringBegun) break;
      const updated = await seatRow(tastingId, next, [seatFree(), ...(by === 'line' ? [movesByItself()] : [])]);
      if (updated) {
        seated.push(rowById(updated.tasters, String(next._id)));
        auditSeat(by === 'host' ? req : null, via, updated, next, by);
      }
      tasting = updated || await Tasting.findById(tastingId).lean();
    }
  } catch (err) {
    logger.warn({ err, tasting: String(tastingId) }, 'seating the waiting list of a tasting failed');
  }
  // A tasting that was deleted meanwhile has no seat to tell anybody of.
  if (seated.length && tasting) notifySeated(tasting, seated, { quietFor });
  return { tasting, seated };
}

/**
 * A yes: a seat where one is open, else a place at the end of the line, each in
 * one guarded write. `row` is the taster row it is for: one that is in the
 * tasting and has not said yes, as it was read, or for a `newcomer` a new one
 * with its _id. `clauses` are what else has to hold, for either.
 * Whoever lands in the line has no role there: a helper the host had chosen
 * before they answered is a taster again. That a member had said no before, or
 * was taken out, counts no more (tastingNotify.saidYesAfterAll).
 * services/tastingPeopleOps: respondToInvitation, joinAsMember, joinAsGuest; and
 * services/tastingGroupSeat.
 * → { tasting, waiting }, or null when neither write found its place; with
 *   `gone: true` where they had a place in the line and were taken off it before
 *   this could be answered: the results came out, or the host removed them
 */
async function takePlace(tasting, row, { clauses = [], newcomer = false } = {}) {
  const write = (also, fields) => Tasting.findOneAndUpdate(
    { _id: tasting._id, $and: [...clauses, ...(newcomer ? [] : [rowIs(row._id, row.state)]), ...also] },
    {
      ...(newcomer
        ? { $push: { tasters: { ...row, ...fields } } }
        : { $set: Object.fromEntries(Object.entries(fields).map(([key, value]) => [`tasters.$[me].${key}`, value])) }),
      $inc: { version: 1 },
    },
    { returnDocument: 'after', ...(newcomer ? {} : { arrayFilters: [{ 'me._id': row._id }] }) },
  ).lean();

  const seated = await write([seatOpen()], { state: 'joined', joinedAt: new Date() });
  if (seated) {
    saidYesAfterAll(seated, row.user);
    return { tasting: seated, waiting: false };
  }
  const lined = await write(
    [stillOpen(), { seats: { $ne: null } }, ...(newcomer ? [lineHasRoom()] : [])],
    { state: 'waiting', waitingSince: new Date(), role: 'taster' },
  );
  if (!lined) return null;
  // Before they can be taken off the line again, which is noted then.
  saidYesAfterAll(lined, row.user);
  // A seat may have come free between the two, or stand free since a server stopped before it was passed on.
  const { tasting: read, seated: others } = await fillSeats(tasting._id, { quietFor: row._id });
  const after = read || lined;
  notifyGuestSeated(after, others.filter((one) => !sameId(one._id, row._id)));
  const mine = after.tasters.find((one) => sameId(one._id, row._id));
  return mine ? { tasting: after, waiting: mine.state === 'waiting' } : { tasting: after, waiting: true, gone: true };
}

/**
 * The host gives a seat to somebody on the waiting list, first in line or not,
 * whether or not a seat is free: the one at the door while the first in line is
 * at home, or one more chair at the table.
 * REST PUT /api/tastings/:id/tasters/:tasterId/seat and MCP update_tasting.
 * → { tasting } | { error }, with `already: true` where they had a seat
 */
async function seatTaster({ req, via }, id, tasterId) {
  const read = async () => {
    const loaded = await loadForHost(req.user.id, id);
    if (loaded.error) return loaded;
    const { tasting } = loaded;
    const target = rowById(tasting.tasters, tasterId);
    if (!target) return REFUSE.changed();
    if (target.state === 'joined') return { tasting, already: true };
    if (target.state !== 'waiting') return invalid('Only somebody on the waiting list can be given a seat: this member has not said yes.');
    return { tasting, target };
  };
  const found = await read();
  if (!found.target) return found;
  const { target } = found;
  const updated = await seatRow(found.tasting._id, target, []);
  if (!updated) {
    // The guard said no: they were seated in the same moment, or are gone.
    const again = await read();
    return again.target ? REFUSE.changed() : again;
  }
  auditSeat(req, via, updated, target, 'host');
  notifySeated(updated, [target]);
  return { tasting: updated };
}

module.exports = {
  peopleIn, seatedIn, waitingIn, placeOf, seatFreeIn, seatOpenIn, offerIn, offerTo, moreSeats, seatedBy, noPlaceRefusal,
  lineIsDue, lineAsRead, lineMoved, afterTheLine,
  fillSeats, takePlace, seatTaster,
};
