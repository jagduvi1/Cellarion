/**
 * What the figures of an evening add up to, once every wine is revealed: was
 * there a clear winner, which wine gave the most for its money, and who
 * judged most alike. services/tastingView sends it as `stats`, and with it
 * every results screen and MCP tasting_results.
 *
 * A closed tasting loses entries (its guests are deleted, a member leaves):
 * its winner, with the votes, and what each wine scored are read as they were
 * frozen when it closed, while who judged alike compares the tasters who are
 * left. It can lose a price too, with the account of the one who paid it or with
 * a guest: which wine was the best for its money is frozen as well, and once that one has no
 * price left there is none to name.
 *
 * A wine whose bottle was faulty (services/tastingFaulty) is in none of it:
 * neither first nor second, no buy, good or bad, and no measure of whose palate
 * is like whose.
 *
 * Pure functions over plain objects. The caller answers for nothing being
 * hidden any more: what is said here compares wines by their letters.
 */
const { toNormalized } = require('../utils/ratingUtils');
const { isRanked, showsPrices, byLetter } = require('../config/tastings');
const { round2, scoreOn, soundPlaces, tallyFor } = require('./tastingTally');
const { sameCurrency } = require('./tastingGuess');

// Fewer who judged both wines cannot make a winner a clear one.
const JUDGES_FOR_A_CLEAR_WINNER = 3;
// Two people who agree about two or three wines may do so by chance.
const WINES_TO_COMPARE_PALATES = 4;

/**
 * Who judged what: Map(taster id → Map(wine id → their entry)), of the entries
 * for a wine whose bottle was sound that have a score or, where the wines are
 * ranked, a rank: there each with its place among the sound wines of its flight
 * (tastingTally soundPlaces, `places` from a caller that has it) as its `rank`.
 */
function judgementsOf(tasting, places) {
  const placeOf = isRanked(tasting) ? places || soundPlaces(tasting) : null;
  const faulty = new Set((tasting.wines || []).filter((wine) => wine.faulty).map((wine) => String(wine._id)));
  const byTaster = new Map();
  for (const e of tasting.entries || []) {
    const judged = placeOf ? placeOf(e) : e.score;
    if ((judged ?? null) === null || faulty.has(String(e.wine))) continue;
    const taster = String(e.taster);
    if (!byTaster.has(taster)) byTaster.set(taster, new Map());
    byTaster.get(taster).set(String(e.wine), placeOf ? { ...e, rank: judged } : e);
  }
  return byTaster;
}

/**
 * How much better this taster liked wine a than wine b; 0 is as much. Two
 * scores given on one scale are compared as they were given: converted to the
 * tasting's scale, a small step on a finer one could be rounded away.
 */
function leadOf(tasting, a, b) {
  if (isRanked(tasting)) return b.rank - a.rank;
  return a.scale === b.scale ? a.score - b.score : scoreOn(a, tasting.scale) - scoreOn(b, tasting.scale);
}

/**
 * Was the top wine really ahead of the second? The tasters who judged both,
 * by which of the two they preferred. It is a clear winner when at least two
 * thirds of those with a preference had the first one and three judged both;
 * two wines that share first place have no winner between them, whatever the
 * count. → { first, second (letters), forFirst, forSecond, undecided, clear }
 * or null where there are no two wines to compare: fewer than two have a
 * place, or the second and the third share theirs, so that only the alphabet
 * would choose between them. Where the wines are ranked a place is one in the
 * wine's own flight, so with several flights there is no first and second of
 * the evening.
 */
function winnerOf(tasting, wines, tally, judgements) {
  const placeOf = (wine) => tally.get(String(wine._id)).rank;
  const placed = wines.filter((wine) => placeOf(wine) !== null)
    .sort((a, b) => (placeOf(a) - placeOf(b)) || byLetter(a, b));
  if (placed.length < 2) return null;
  if (isRanked(tasting) && new Set(placed.map((wine) => wine.flight)).size > 1) return null;

  const [first, second, third] = placed;
  if (third && placeOf(third) === placeOf(second)) return null;
  let forFirst = 0;
  let forSecond = 0;
  let undecided = 0;
  for (const entries of judgements.values()) {
    const [a, b] = [entries.get(String(first._id)), entries.get(String(second._id))];
    if (!a || !b) continue;
    const lead = leadOf(tasting, a, b);
    if (lead > 0) forFirst++;
    else if (lead < 0) forSecond++;
    else undecided++;
  }
  const preferred = forFirst + forSecond;
  const clear = placeOf(first) < placeOf(second)
    && preferred > 0 && forFirst * 3 >= preferred * 2
    && preferred + undecided >= JUDGES_FOR_A_CLEAR_WINNER;
  return { first: first.letter, second: second.letter, forFirst, forSecond, undecided, clear };
}

/**
 * What each wine cost for what the group gave it: the price for each point of
 * its average on the 0–100 scale of utils/ratingUtils, the lowest first. Only
 * where the prices are shown (config/tastings showsPrices), at least
 * `atLeast` wines have one in the tasting's currency, and the wines are
 * scored: a rank is no amount of anything. A wine without an average, or at the
 * bottom of that scale, has no points to pay for and is left out.
 * → [{ letter, price, currency, perPoint }] | null
 */
function valueOf(tasting, wines, tally, atLeast = 2) {
  if (isRanked(tasting) || !showsPrices(tasting) || !tasting.currency) return null;
  const priced = wines.filter(({ answer }) => answer && answer.price > 0 && sameCurrency(answer.currency, tasting.currency));
  if (priced.length < atLeast) return null;
  const rows = priced
    .map((wine) => ({ wine, points: toNormalized(tally.get(String(wine._id)).average, tasting.scale) }))
    .filter(({ points }) => points > 0)
    .map((row) => ({ ...row, perPoint: row.wine.answer.price / row.points }))
    // Where two cost the same for a point, the better wine first.
    .sort((a, b) => (a.perPoint - b.perPoint) || (b.points - a.points) || byLetter(a.wine, b.wine));
  if (!rows.length) return null;
  return rows.map(({ wine, perPoint }) => ({
    letter: wine.letter, price: wine.answer.price, currency: tasting.currency, perPoint: round2(perPoint),
  }));
}

/**
 * The same for a closed evening, from the prices that are left: only while the
 * wine that was the best buy then still has one. Without it the next in line
 * would read as what the evening had said.
 */
function valueAsClosed(tasting, wines, tally) {
  const rows = valueOf(tasting, wines, tally, 1);
  return rows && rows[0].letter === tasting.bestValue ? rows : null;
}

/**
 * How far apart two tasters judged the wines they both judged: the mean of the
 * differences. Each is { judged: the places of their wines in the flight, at:
 * what each of these got, by that place }, on the tasting's scale or in ranks.
 */
function between(mine, theirs) {
  let sum = 0;
  let wines = 0;
  for (const place of mine.judged) {
    const other = theirs.at[place];
    if (other === undefined) continue;
    sum += Math.abs(mine.at[place] - other);
    wines++;
  }
  return { difference: round2(sum / (wines || 1)), wines };
}

/**
 * Who judged alike, over the pairs with enough wines in common. Of two pairs
 * equally close (or equally far apart) the one with more wines in common
 * counts, then the one that sat down first. Tasters go by their ids. The only
 * pair there is to compare is the closest and the furthest at once, however
 * far apart they were, so it is no closestPair; and where the asker has one
 * taster to be compared with, `mine` names that one twice.
 * → { mine: { closest, furthest: { taster, difference, wines } } | null,
 *     closestPair: { a, b, difference, wines } | null } | null
 */
function palatesOf(tasting, judgements, meId) {
  const tasters = (tasting.tasters || []).map((t) => String(t._id)).filter((id) => judgements.has(id));
  // Laid out by wine first: at a full table everybody is compared with everybody over the whole flight.
  const placeOf = new Map((tasting.wines || []).map((wine, i) => [String(wine._id), i]));
  const given = new Map(tasters.map((id) => {
    const at = new Array(placeOf.size).fill(undefined);
    const judged = [...judgements.get(id)].filter(([wine]) => placeOf.has(wine)).map(([wine, entry]) => {
      at[placeOf.get(wine)] = isRanked(tasting) ? entry.rank : scoreOn(entry, tasting.scale);
      return placeOf.get(wine);
    });
    return [id, { judged, at }];
  }));
  const pairs = tasters.flatMap((a, i) => tasters.slice(i + 1).map((b) => ({ a, b, ...between(given.get(a), given.get(b)) })))
    .filter((pair) => pair.wines >= WINES_TO_COMPARE_PALATES);
  if (!pairs.length) return null;

  const closestOf = (list) => list.reduce((best, one) => (
    one.difference < best.difference || (one.difference === best.difference && one.wines > best.wines) ? one : best));
  const furthestOf = (list) => list.reduce((worst, one) => (
    one.difference > worst.difference || (one.difference === worst.difference && one.wines > worst.wines) ? one : worst));
  const me = String(meId);
  const mine = pairs.filter((pair) => pair.a === me || pair.b === me)
    .map(({ a, b, difference, wines }) => ({ taster: a === me ? b : a, difference, wines }));
  return {
    mine: mine.length ? { closest: closestOf(mine), furthest: furthestOf(mine) } : null,
    closestPair: pairs.length > 1 ? closestOf(pairs) : null,
  };
}

// The wines there are to compare: the ones that were poured, from a sound bottle.
const comparable = (tasting) => (tasting.wines || []).filter((wine) => wine.letter && !wine.faulty);

/**
 * How the first two wines stand against each other by the entries there are
 * now. services/tastingOps freezes it beside the wines' figures when the
 * tasting closes (REST POST /api/tastings/:id/close, MCP update_tasting, the
 * retention job). → { first, second, forFirst, forSecond, undecided, clear } | null
 */
function headToHead(tasting) {
  const wines = comparable(tasting);
  return winnerOf(tasting, wines, tallyFor(tasting, wines), judgementsOf(tasting));
}

/**
 * The letter of the best wine for its money, by the scores and prices there
 * are now. Frozen beside headToHead when the tasting closes, for the same
 * callers. → a letter | null
 */
function bestValue(tasting) {
  const wines = comparable(tasting);
  const rows = valueOf(tasting, wines, tallyFor(tasting, wines));
  return rows ? rows[0].letter : null;
}

/**
 * The three of them for a tasting whose wines are all revealed, as the taster
 * `meId` reads them. `places` is what soundPlaces made of a tasting that is
 * ranked, where the caller has it. Read by services/tastingView (REST GET
 * /api/tastings/:id and /api/tasting-guest/:id, MCP tasting_results).
 * → { winner, value, palates }, each null where there is nothing to say
 */
function tastingStats(tasting, meId, places) {
  const wines = comparable(tasting);
  // Frozen figures come with their votes. The entries that are left are not
  // the ones the figures were made of, so they are not counted in their place.
  const frozen = wines.length > 0 && wines.every((wine) => wine.result);
  const tally = tallyFor(tasting, wines, places);
  const judgements = judgementsOf(tasting, places);
  return {
    winner: frozen ? tasting.headToHead || null : winnerOf(tasting, wines, tally, judgements),
    value: frozen ? valueAsClosed(tasting, wines, tally) : valueOf(tasting, wines, tally),
    palates: palatesOf(tasting, judgements, meId),
  };
}

module.exports = { tastingStats, headToHead, bestValue };
