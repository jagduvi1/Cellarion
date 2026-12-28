/**
 * Ranking instead of scores: a tasting whose `method` is 'rank'
 * (config/tastings METHODS). Each taster puts the wines of a flight in
 * order, best first, and the group's result is a wine's average rank
 * (services/tastingTally tallyRanks).
 *
 * A rank says where a wine stands among the wines beside it, so everything
 * here goes by whole flights. A taster sends the order of a whole flight at
 * once; the host reveals a flight's wines together, since the ranks of some
 * of them would tell what is left for the others; and a flight that is
 * revealed takes no late bottle, which would be ranked against nothing.
 *
 * services/tastingOps reads the rules for the host's side from here
 * (fitRevealStep, nextFlight, wholeFlights, openFlights), and
 * services/tastingBringOps where a taster's bottle goes (lateFlight);
 * saveRanking is what a taster does, or the host for a taster on paper.
 */
const Tasting = require('../models/Tasting');
const { logAudit } = require('./audit');
const { LIMITS, isRanked } = require('../config/tastings');
const { scoringRefusal, writtenFor } = require('./tastingEntryOps');
const { REFUSE, invalid, seatRefusal, loadFor, auditDetail, wineByLetter } = require('./tastingShared');

const sameId = (a, b) => String(a) === String(b);

// ── The host's side ─────────────────────────────────────────────────────────

/**
 * The reveal step has to fit the method: a tasting that is ranked is not
 * revealed a wine at a time. Asked for in one it is an error; left over when
 * the method changes it becomes the step beside it.
 * → { revealStep? } to save along | { error }
 */
function fitRevealStep(settings, current = {}) {
  const ranked = isRanked({ method: settings.method ?? current.method });
  if (!ranked || (settings.revealStep ?? current.revealStep) !== 'wine') return {};
  if (settings.revealStep !== undefined) return invalid('revealStep "wine" needs a scored tasting: wines that are ranked are revealed a flight at a time.');
  return { revealStep: 'flight' };
}

/** Of the wines still hidden, those of the next flight to reveal: the first that has any. */
function nextFlight(hidden) {
  const flight = Math.min(...hidden.map((w) => w.flight));
  return hidden.filter((w) => w.flight === flight);
}

/**
 * Are these hidden wines whole flights: with each of them every other wine of
 * its flight that is hidden? Asked before a reveal and, by the filter it
 * hands back, once more by the write itself: a late bottle that joined the
 * flight meanwhile must not be left behind hidden.
 * → { filter } | { error }
 */
function wholeFlights(tasting, wines) {
  const left = { flight: { $in: [...new Set(wines.map((w) => w.flight))] }, revealedAt: null, _id: { $nin: wines.map((w) => w._id) } };
  const behind = tasting.wines.find((w) => !w.revealedAt && left.flight.$in.includes(w.flight) && !wines.some((one) => sameId(one._id, w._id)));
  if (behind) {
    return invalid(`Wines that are ranked are revealed a flight at a time: flight ${behind.flight} also has wine ${behind.letter}. Nothing was revealed.`);
  }
  return { filter: { $not: { $elemMatch: left } } };
}

/**
 * May wines join these flights of a running tasting? Not one that has been
 * revealed: its ranks are given. Asked like wholeFlights, before the write
 * and by it. → { filter } | { error }
 */
function openFlights(tasting, flights) {
  if (tasting.wines.some((w) => w.revealedAt && flights.includes(w.flight))) return REFUSE.flightRevealed();
  return { filter: { $not: { $elemMatch: { flight: { $in: flights }, revealedAt: { $ne: null } } } } };
}

/**
 * The flight a bottle joins when nobody says which: the last there is, and
 * where the wines are ranked the last that is still hidden, since a flight
 * that is revealed takes none. → the flight, or null when every one is revealed
 */
function lateFlight(tasting) {
  const joinable = isRanked(tasting) ? tasting.wines.filter((w) => !w.revealedAt) : tasting.wines;
  if (tasting.wines.length && !joinable.length) return null;
  return Math.max(1, ...joinable.map((w) => w.flight));
}

// ── The taster's side ───────────────────────────────────────────────────────

/**
 * The order a taster sent for one flight, read against the tasting: every
 * wine of that flight that is still hidden, once each, and no other. None at
 * all clears the ranking.
 * → { wines (best first), hidden (all that can be ranked) } | { error }
 */
function readOrder(tasting, flight, order) {
  if (!Number.isInteger(flight) || flight < 1 || flight > LIMITS.flights) {
    return invalid(`flight must be a whole number from 1 to ${LIMITS.flights}`);
  }
  if (!Array.isArray(order) || order.some((letter) => typeof letter !== 'string')) {
    return invalid('order must be the letters of the flight, best first');
  }
  const inFlight = tasting.wines.filter((w) => w.letter && w.flight === flight);
  const hidden = inFlight.filter((w) => !w.revealedAt);
  const wines = [];
  for (const letter of order) {
    const wine = wineByLetter(tasting, letter);
    if (!wine) return REFUSE.noSuchGlass(letter);
    if (wine.flight !== flight) return invalid(`Wine ${wine.letter} is not in flight ${flight}: a ranking orders the wines of one flight.`);
    if (wine.revealedAt) return REFUSE.wineRevealed();
    if (wines.includes(wine)) return invalid(`Wine ${wine.letter} is in the order more than once.`);
    wines.push(wine);
  }
  if (!wines.length && inFlight.length && !hidden.length) return REFUSE.wineRevealed();
  // An order that leaves a wine out comes from a screen that is behind: a
  // bottle joined the flight since it was drawn.
  if (wines.length && wines.length !== hidden.length) return REFUSE.changed();
  return { wines, hidden };
}

const EMPTY = { $and: [
  { $eq: [{ $ifNull: ['$$e.score', null] }, null] },
  { $eq: [{ $ifNull: ['$$e.guess', null] }, null] },
  { $eq: [{ $ifNull: ['$$e.grid', null] }, null] },
  { $eq: [{ $ifNull: ['$$e.note', ''] }, ''] },
  { $eq: [{ $size: { $ifNull: ['$$e.flavours', []] } }, 0] },
] };

/**
 * The update that gives a taster's entries of one flight their ranks, as an
 * aggregation pipeline because it reads the entries it rewrites: an entry
 * that is there keeps its note, guess, grid and flavours and gets its rank, one that
 * is not there is made. Without an order the ranks go, and with them an entry that
 * held nothing else.
 *
 * The version moves every time, also when nobody is more or less done with a
 * glass than before: a taster's other screen sends its order whole, so one
 * that is not told of a new order would write the old one back. It tells the
 * others nothing: before the reveal nobody's view has another taster's rank.
 */
function rankingUpdate(tasting, me, { wines, hidden }) {
  const now = new Date();
  const ids = (wines.length ? wines : hidden).map((w) => w._id);
  const mine = (entry) => ({ $and: [{ $eq: [`${entry}.taster`, me._id] }, { $in: [`${entry}.wine`, ids] }] });
  const place = (wine) => ({ $add: [{ $indexOfArray: [ids, wine] }, 1] });
  const ranked = {
    $map: {
      input: '$entries',
      as: 'e',
      in: { $cond: [mine('$$e'), { $mergeObjects: ['$$e', { rank: wines.length ? place('$$e.wine') : null, updatedAt: now }] }, '$$e'] },
    },
  };
  const entered = { $map: { input: { $filter: { input: '$entries', as: 'e', cond: mine('$$e') } }, as: 'e', in: '$$e.wine' } };
  const added = {
    $map: {
      input: { $setDifference: [ids, entered] },
      as: 'wine',
      in: { taster: me._id, wine: '$$wine', score: null, scale: tasting.scale, normalized: null, rank: place('$$wine'), note: '', guess: null, grid: null, flavours: [], updatedAt: now },
    },
  };
  return [{
    $set: {
      entries: wines.length
        ? { $concatArrays: [ranked, added] }
        : { $filter: { input: ranked, as: 'e', cond: { $not: [{ $and: [mine('$$e'), EMPTY] }] } } },
      scoringBegun: true,
      version: { $add: ['$version', 1] },
    },
  }];
}

/**
 * Save the asker's ranking of one flight: `order` is the letters of every
 * wine of it that is not revealed, best first; an empty one clears it. The
 * whole order lands in one update or not at all, on exactly the wines it
 * names: still hidden, and still all there are in that flight. Notes, guesses,
 * grids and flavours are left as they are. `forTaster` is the id of a taster on paper:
 * the host saves that taster's ranking instead of their own.
 * REST PUT /api/tastings/:id/ranking[?for=], PUT /api/tasting-guest/:id/ranking
 * (one's own only) and MCP rank_wines.
 * → { ranking: { flight, order: [letters] }, version } | { error }, with
 * `already: true` where that was their ranking before
 */
async function saveRanking({ req, via }, who, id, { flight, order } = {}, { forTaster } = {}) {
  const loaded = await loadFor(who, id);
  if (loaded.error) return loaded;
  const { tasting } = loaded;
  const written = writtenFor(loaded, who, req, forTaster);
  if (written.error) return written;
  const { me, seated, auditReq, whose } = written;
  const noSeat = seatRefusal(me);
  if (noSeat) return noSeat;
  if (!isRanked(tasting)) return invalid('This tasting is scored, not ranked: score each wine instead.');
  const refusal = scoringRefusal(tasting);
  if (refusal) return refusal;
  const read = readOrder(tasting, flight, order);
  if (read.error) return read;
  const { wines, hidden } = read;
  const saved = { flight, order: wines.map((w) => w.letter) };

  const entryOf = (wine) => (tasting.entries || []).find((e) => sameId(e.taster, me._id) && sameId(e.wine, wine._id)) || null;
  const rankOf = (wine) => (wines.length ? wines.indexOf(wine) + 1 : null);
  if (hidden.every((wine) => (entryOf(wine)?.rank ?? null) === rankOf(wine))) return { ranking: saved, version: tasting.version, already: true };

  const ids = hidden.map((w) => w._id);
  const updated = await Tasting.findOneAndUpdate(
    {
      _id: tasting._id,
      status: 'running',
      ...seated,
      // The flight as it was read: each of these wines still hidden, and no other hidden wine beside them.
      $and: [
        ...ids.map((wineId) => ({ wines: { $elemMatch: { _id: wineId, revealedAt: null } } })),
        { wines: { $not: { $elemMatch: { flight, revealedAt: null, _id: { $nin: ids } } } } },
      ],
    },
    rankingUpdate(tasting, me, read),
    { returnDocument: 'after', updatePipeline: true },
  ).lean();
  if (!updated) {
    // The guard said no: read once more and say which part of it.
    const again = await loadFor(who, id);
    if (again.error) return again;
    const why = scoringRefusal(again.tasting) || readOrder(again.tasting, flight, order);
    return why.error ? why : REFUSE.changed();
  }
  logAudit(auditReq, 'tasting.rank', { type: 'tasting', id: updated._id }, auditDetail(via, { ...whose, flight, wines: wines.length }));
  return { ranking: saved, version: updated.version };
}

module.exports = { fitRevealStep, nextFlight, wholeFlights, openFlights, lateFlight, saveRanking };
