/**
 * Each taster brings a bottle — the ONE implementation behind REST
 * /api/tastings, the guest router /api/tasting-guest and the MCP bring_wine
 * tool: a taster puts their own wine in the flight, says what it is for the
 * guessing, and takes it out again before the start.
 *
 * "Who" is a member or a guest, as in services/tastingEntryOps. What a member
 * may bring is what a host may add (a bottle in a cellar they can see, a
 * registry wine, a wine typed in); a guest has no account to see any with and
 * types it.
 *
 * A wine that is not the asker's gets the same answer as one that is not
 * there: who brought which is told by the reveal and by nothing before it.
 */
const Tasting = require('../models/Tasting');
const { logAudit } = require('./audit');
const { LIMITS } = require('../config/tastings');
const { resolveWineInputs, readShown, movedOnFrom, putInFlight, storeWineAnswer } = require('./tastingOps');
const { isBringerOf, knownBottles, countsFor, roomForTheirs } = require('./tastingBringers');
const { lateFlight } = require('./tastingRanking');
const { REFUSE, invalid, seatRefusal, loadFor, rowById, auditDetail, auditRequestOf } = require('./tastingShared');

// How often a bottle is tried again when the tasting moved in the meantime.
// Before the start others can add theirs in the same moment without crossing
// it. In a running tasting each takes the next letter, so of those that arrive
// together one gets in at a time: the others wait a moment, each its own.
const ATTEMPTS = 15;
const PAUSE_MS = 15;
const aMoment = (attempt) => new Promise((go) => { setTimeout(go, Math.random() * PAUSE_MS * attempt); });

const audit = (req, me, action, tasting, detail) => logAudit(auditRequestOf(req, me), action, { type: 'tasting', id: tasting._id }, detail);

/** Why this person cannot bring a wine now, or null when they can. */
function bringingRefusal(tasting, me) {
  const noSeat = seatRefusal(me);
  if (noSeat) return noSeat;
  if (tasting.status === 'closed') return REFUSE.closed();
  if (tasting.status !== 'planned' && tasting.status !== 'running') return REFUSE.notRunning();
  // A screen that still offers it is behind the host, who has turned it off.
  if (!tasting.bring) return REFUSE.changed();
  return null;
}

/**
 * Put the asker's own wines in the flight, while the tasting is planned or
 * running; in a running one each gets the next letter. At most
 * LIMITS.winesPerTaster for each taster (tastingBringers.countsFor). They go in
 * the last flight, and where the wines are ranked in the last that is still
 * hidden (tastingRanking.lateFlight); the host arranges the flight without
 * being told what is in it. What a bottle cost its owner is not taken along:
 * where the price is guessed, or the host shows the prices, the table is told
 * it at the reveal, so it is theirs to say (setMyWineAnswer).
 *
 * `shown` is the stage and the mode the person had before them when they sent
 * it (tastingOps.readShown). A bottle added to a running tasting stays, and an
 * opened one names it to the table, so one sent from a screen that is behind is
 * refused and its bringer looks again. Without `shown` it is what the first
 * read finds, so at the least nothing moves on while the bottle is on its way.
 * REST POST /api/tastings/:id/my-wines, POST /api/tasting-guest/:id/my-wines
 * and MCP bring_wine. → { tasting, added, skipped } | { error }
 */
async function bringWines({ req, via }, who, id, inputs, { shown } = {}) {
  const guest = !who.userId;
  if (guest && Array.isArray(inputs) && inputs.some((wine) => wine && (wine.bottleId !== undefined || wine.wineId !== undefined))) {
    return invalid('A guest types the wine in: its name, and its producer and vintage if they like');
  }
  const seen = readShown(shown);
  if (seen.error) return seen;
  let before = seen.shown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt) await aMoment(attempt);
    const loaded = await loadFor(who, id);
    if (loaded.error) return loaded;
    const { tasting, me } = loaded;
    const refusal = bringingRefusal(tasting, me);
    if (refusal) return refusal;
    // The host may have started, or opened the wines, since: whoever brings one sees that first.
    before = before || { status: tasting.status, mode: tasting.mode };
    if (movedOnFrom(tasting, before)) return REFUSE.changed();
    const resolved = await resolveWineInputs(guest ? { user: null } : req, inputs, knownBottles(tasting, me));
    if (resolved.error) return resolved;
    const { skipped } = resolved;
    if (!resolved.wines.length) return { tasting, added: 0, skipped };
    const mine = tasting.wines.filter((wine) => countsFor(wine, me)).length;
    if (mine + resolved.wines.length > LIMITS.winesPerTaster) return REFUSE.myWinesFull();
    if (tasting.wines.length + resolved.wines.length > LIMITS.wines) return REFUSE.winesFull();

    const flight = lateFlight(tasting);
    if (flight === null) return REFUSE.flightRevealed();
    const wines = resolved.wines.map((wine) => ({
      ...wine, flight, broughtBy: me._id, broughtIn: tasting.mode, byGuest: guest, answer: { ...wine.answer, price: null, currency: null },
    }));
    // Room in this taster's share, and they still at the table, when the write lands.
    const { tasting: updated, error } = await putInFlight(tasting, me, wines, [
      roomForTheirs(me, wines.length), { tasters: { $elemMatch: { _id: me._id, state: 'joined' } } },
    ]);
    if (error) return { error };
    if (updated) {
      audit(req, me, 'tasting.wines.add', updated, auditDetail(via, { wines: wines.length, taster: String(me._id), guest }));
      return { tasting: updated, added: wines.length, skipped };
    }
  }
  return REFUSE.changed();
}

/**
 * Take one of the asker's own wines out of the flight again, before the
 * start: once the letters are dealt it stays.
 * REST DELETE /api/tastings/:id/my-wines/:wineId, DELETE
 * /api/tasting-guest/:id/my-wines/:wineId and MCP bring_wine.
 * → { tasting } | { error }
 */
async function takeWineBack({ req, via }, who, id, wineId) {
  const loaded = await loadFor(who, id);
  if (loaded.error) return loaded;
  const { tasting, me } = loaded;
  const wine = rowById(tasting.wines, wineId);
  if (!wine || !isBringerOf(tasting, wine, me)) return REFUSE.changed();
  if (tasting.status !== 'planned') return REFUSE.notPlanned();
  const updated = await Tasting.findOneAndUpdate(
    { _id: tasting._id, status: 'planned', wines: { $elemMatch: { _id: wine._id, broughtBy: me._id } } },
    { $pull: { wines: { _id: wine._id } }, $inc: { version: 1 } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) return REFUSE.changed();
  audit(req, me, 'tasting.wines.remove', updated, auditDetail(via, { taster: String(me._id), guest: !me.user }));
  return { tasting: updated };
}

/**
 * Say what the asker's own wine is, for the guessing, and what it cost: the
 * host cannot, not knowing it. The same shape and rules as services/
 * tastingOps.setWineAnswer: until that wine is revealed, and a price nobody
 * guesses until the tasting is closed.
 * REST PATCH /api/tastings/:id/my-wines/:wineId, PATCH
 * /api/tasting-guest/:id/my-wines/:wineId and MCP bring_wine.
 * → { tasting, saved, cleared } | { error }, the two as storeWineAnswer has them
 */
async function setMyWineAnswer({ req, via }, who, id, wineId, rawAnswer) {
  const loaded = await loadFor(who, id);
  if (loaded.error) return loaded;
  const { tasting, me } = loaded;
  const wine = rowById(tasting.wines, wineId);
  if (!wine || !isBringerOf(tasting, wine, me)) return REFUSE.changed();
  const result = await storeWineAnswer(tasting, wine, rawAnswer);
  if (result.error) return result;
  const { fields, ...stored } = result;
  audit(req, me, 'tasting.wines.answer', stored.tasting, auditDetail(via, { fields, taster: String(me._id), guest: !me.user }));
  return stored;
}

module.exports = { bringWines, takeWineBack, setMyWineAnswer };
