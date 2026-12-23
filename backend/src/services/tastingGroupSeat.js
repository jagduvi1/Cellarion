/**
 * A member of a group takes a seat of their own in one of its tastings: the way
 * in for somebody who joined the group after the tasting was made, who said no
 * and can come after all, or whom the host cannot find to invite.
 *
 * The seat is a taster's like one taken by the join link (services/
 * tastingPeopleOps.joinAsMember), and so is what it shows: letters until a
 * reveal. It is there while the tasting is planned or running, as an invitation
 * is and a join link: once every wine is revealed nobody comes in by any way, so
 * no one reads the table's notes who has not sat at it. Being in the group opens
 * nothing else.
 *
 * It is the host's table still. A member the host has taken out of the tasting
 * cannot sit down again like this, and nobody can once the host is not in the
 * group any more (tastingShared.seatOpenTo).
 */
const mongoose = require('mongoose');
const Tasting = require('../models/Tasting');
const { isValidId } = require('../utils/validation');
const { logAudit } = require('./audit');
const { LIMITS } = require('../config/tastings');
const { seatsIn, roomFor, pastJoining } = require('./tastingPeopleOps');
const { REFUSE, loadJoinedGroup, seatOpenTo, LINK_STAGES, auditDetail } = require('./tastingShared');

/**
 * The tasting, for a member who has joined its group, with their row in it;
 * not found for anyone else, as a missing one is, and for a member it holds no
 * seat for (seatOpenTo), unless they have one.
 */
async function loadForGroupMember(userId, id) {
  if (!isValidId(id)) return REFUSE.notFound();
  const tasting = await Tasting.findById(id).lean();
  if (!tasting || !tasting.group) return REFUSE.notFound();
  const { group, error } = await loadJoinedGroup(userId, String(tasting.group));
  if (error) return REFUSE.notFound();
  const row = tasting.tasters.find((taster) => taster.user && String(taster.user) === String(userId)) || null;
  if (row?.state !== 'joined' && !seatOpenTo(group, tasting, userId)) return REFUSE.notFound();
  return { tasting, row };
}

/**
 * Take the seat. An invitation the member had, answered with no or not at all,
 * becomes it. REST POST /api/tastings/:id/seat and MCP respond_to_tasting
 * (action join). → { tasting } | { error }, with `already: true` where they had
 * joined before
 */
async function takeGroupSeat({ req, via }, id) {
  const user = new mongoose.Types.ObjectId(String(req.user.id));
  const read = async () => {
    const loaded = await loadForGroupMember(req.user.id, id);
    if (loaded.error) return loaded;
    const { tasting, row } = loaded;
    if (row && row.state === 'joined') return { tasting, row, already: true };
    if (!LINK_STAGES.includes(tasting.status)) return pastJoining(tasting);
    // An invitation still to answer holds its seat already.
    const needsSeat = !row || row.state === 'declined';
    if (needsSeat && seatsIn(tasting) >= LIMITS.tasters) return REFUSE.full();
    return { tasting, row, needsSeat };
  };
  const found = await read();
  if (found.error) return found;
  const { tasting, row, needsSeat } = found;
  if (found.already) return { tasting, already: true };

  const now = new Date();
  const admitted = { _id: tasting._id, group: tasting.group, status: { $in: LINK_STAGES }, keptOut: { $ne: user }, ...(needsSeat ? roomFor(1) : {}) };
  const updated = await Tasting.findOneAndUpdate(
    row
      ? { ...admitted, tasters: { $elemMatch: { _id: row._id, state: row.state } } }
      : { ...admitted, 'tasters.user': { $ne: user } },
    {
      ...(row
        ? { $set: { 'tasters.$.state': 'joined', 'tasters.$.joinedAt': now } }
        : { $push: { tasters: { user, role: 'taster', state: 'joined', joinedAt: now } } }),
      $inc: { version: 1 },
    },
    { new: true },
  ).lean();
  if (!updated) {
    // The guard said no: read once more and say which part of it. A second tap
    // that found the first one's seat is in, like the first.
    const again = await read();
    if (again.error) return again;
    return again.already ? { tasting: again.tasting, already: true } : REFUSE.changed();
  }
  logAudit(req, 'tasting.join', { type: 'tasting', id: updated._id }, auditDetail(via, { by: 'group' }));
  return { tasting: updated };
}

module.exports = { takeGroupSeat };
