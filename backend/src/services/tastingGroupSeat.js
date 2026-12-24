/**
 * A member of a group comes into one of its tastings through the group: the way
 * in for somebody who joined the group after the tasting was made, who said no
 * and can come after all, or whom the host cannot find to invite.
 *
 * It is a yes like one by the join link (services/tastingPeopleOps.joinAsMember),
 * and gets what every yes does: a seat while there is one, else a place at the
 * end of the waiting list, and nobody passes the line (services/tastingSeats).
 * What a seat shows is a taster's, letters until a reveal. It is there while the
 * tasting is planned or running, as an invitation is and a join link: once every
 * wine is revealed nobody comes in by any way, so no one reads the table's notes
 * who has not sat at it. Being in the group opens nothing else.
 *
 * It is the host's table still. A member the host has taken out of the tasting,
 * from a seat or from the line, cannot come back like this, and nobody can once
 * the host is not in the group any more (tastingShared.seatOpenTo).
 */
const mongoose = require('mongoose');
const Tasting = require('../models/Tasting');
const { isValidId } = require('../utils/validation');
const { logAudit } = require('./audit');
const { LIMITS } = require('../config/tastings');
const { saidYes, roomFor } = require('./tastingPeopleOps');
const { peopleIn, noPlaceRefusal, takePlace } = require('./tastingSeats');
const { REFUSE, SAID_YES, loadJoinedGroup, seatOpenTo, LINK_STAGES, pastJoining, auditDetail } = require('./tastingShared');

/**
 * The tasting, for a member who has joined its group, with their row in it;
 * not found for anyone else, as a missing one is, and for a member it holds no
 * seat for (seatOpenTo), unless they have said yes to it already.
 */
async function loadForGroupMember(userId, id) {
  if (!isValidId(id)) return REFUSE.notFound();
  const tasting = await Tasting.findById(id).lean();
  if (!tasting || !tasting.group) return REFUSE.notFound();
  const { group, error } = await loadJoinedGroup(userId, String(tasting.group));
  if (error) return REFUSE.notFound();
  const row = tasting.tasters.find((taster) => taster.user && String(taster.user) === String(userId)) || null;
  if (!SAID_YES.includes(row?.state) && !seatOpenTo(group, tasting, userId)) return REFUSE.notFound();
  return { tasting, row };
}

/**
 * Say yes. An invitation the member had, answered with no or not at all, becomes
 * it; a member who waits for a seat already stays where they are in the line.
 * REST POST /api/tastings/:id/seat and MCP respond_to_tasting (action join).
 * → { tasting, waiting } | { error }, with `already: true` where they had said
 * yes before
 */
async function takeGroupSeat({ req, via }, id) {
  const user = new mongoose.Types.ObjectId(String(req.user.id));
  // An invitation still to answer counts among the people of the tasting already.
  const counted = (row) => row?.state === 'invited';
  const read = async () => {
    const loaded = await loadForGroupMember(req.user.id, id);
    if (loaded.error) return loaded;
    const { tasting, row } = loaded;
    if (row && SAID_YES.includes(row.state)) return saidYes(tasting, row);
    if (!LINK_STAGES.includes(tasting.status)) return pastJoining(tasting);
    if (!counted(row) && peopleIn(tasting) >= LIMITS.tasters) return REFUSE.full();
    return { tasting, row };
  };
  const found = await read();
  if (found.error || found.already) return found;
  const { tasting, row } = found;

  const place = await takePlace(tasting, row || { _id: new mongoose.Types.ObjectId(), user, role: 'taster' }, {
    clauses: [
      // Still an evening of the group, still open, and the host has not taken them out in the same moment.
      { group: tasting.group, status: { $in: LINK_STAGES }, keptOut: { $ne: user } },
      ...(row ? [] : [{ 'tasters.user': { $ne: user } }]),
      ...(counted(row) ? [] : [roomFor(1)]),
    ],
    newcomer: !row,
  });
  if (!place) {
    // The guard said no: read once more and say which part of it. A second tap
    // that found the first one's place is in, like the first.
    const again = await read();
    return again.error || again.already ? again : noPlaceRefusal(again.tasting, { newcomer: !again.row });
  }
  logAudit(req, 'tasting.join', { type: 'tasting', id: place.tasting._id }, auditDetail(via, { by: 'group', waiting: place.waiting }));
  // They had a place in the line and were taken off it before this could be answered.
  return place.gone ? REFUSE.changed() : place;
}

module.exports = { takeGroupSeat };
