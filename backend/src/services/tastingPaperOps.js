/**
 * People without a phone — the ONE implementation behind REST /api/tastings
 * and the MCP tasting tools.
 *
 * Some tables do not want phones. The host adds such a taster by name, prints
 * a scoring sheet, and types in afterwards what they wrote. In a tasting they
 * are a guest like any other (they take a seat, count towards the guests'
 * cap, can be removed, and are deleted with the guests after the tasting
 * closed), only without a key: nobody reads or scores the tasting as them.
 * Their entries go through services/tastingEntryOps.saveEntry, and where the
 * wines are ranked their orders through services/tastingRanking.saveRanking.
 *
 * Audit rows name the taster rows, never the names typed in.
 */
const mongoose = require('mongoose');
const Tasting = require('../models/Tasting');
const { logAudit } = require('./audit');
const { LIMITS } = require('../config/tastings');
const { roomForGuests, guestNameOf, freeGuestName } = require('./tastingPeopleOps');
const { peopleIn } = require('./tastingSeats');
const { REFUSE, invalid, loadForHost, auditDetail } = require('./tastingShared');

/**
 * Add people without a phone, by name, until the tasting is closed: all of
 * the names or none. A name another guest has already gets a number, as when
 * a guest joins by link. Each has a seat at once, whether or not one is free:
 * they are the host's own guests, and do not wait. Host only.
 * REST POST /api/tastings/:id/paper-tasters and MCP update_tasting.
 * → { tasting, added } | { error }
 */
async function addPaperTasters({ req, via }, id, rawNames) {
  if (!Array.isArray(rawNames) || !rawNames.length || rawNames.length > LIMITS.guests) {
    return invalid(`names must be a list of 1 to ${LIMITS.guests} names`);
  }
  const names = rawNames.map(guestNameOf);
  if (names.some((name) => !name)) return REFUSE.guestNameNeeded();
  // Twice at most: a guest who joins between the read and the write makes the
  // guarded push miss, and the second pass counts and names again.
  for (let attempt = 0; attempt < 2; attempt++) {
    const loaded = await loadForHost(req.user.id, id);
    if (loaded.error) return loaded;
    const { tasting } = loaded;
    if (tasting.status === 'closed') return REFUSE.closed();
    const guests = tasting.tasters.filter((t) => !t.user).length;
    if (guests + names.length > LIMITS.guests || peopleIn(tasting) + names.length > LIMITS.tasters) return REFUSE.full();
    const rows = [];
    for (const name of names) {
      rows.push({
        _id: new mongoose.Types.ObjectId(),
        user: null,
        // Free among the guests there are and the names before it in this list.
        guestName: freeGuestName({ tasters: [...tasting.tasters, ...rows] }, name),
        guestKeyHash: null,
        paper: true,
        role: 'taster',
        state: 'joined',
        joinedAt: new Date(),
      });
    }
    const updated = await Tasting.findOneAndUpdate(
      // Still theirs and open, with room for all of them.
      { _id: tasting._id, host: req.user.id, status: { $ne: 'closed' }, ...roomForGuests(tasting, names.length) },
      { $push: { tasters: { $each: rows } }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    ).lean();
    if (updated) {
      logAudit(req, 'tasting.paper.add', { type: 'tasting', id: updated._id }, auditDetail(via, { tasters: rows.map((row) => String(row._id)) }));
      return { tasting: updated, added: rows.length };
    }
  }
  return REFUSE.changed();
}

module.exports = { addPaperTasters };
