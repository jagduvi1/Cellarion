/**
 * The tally of a tasting: what the group thought of each wine.
 *
 * The figures are on the tasting's own scale, and they are the ones a host
 * would work out by hand: where everyone scores on that scale, the average
 * is the plain average of their scores. A taster who scores on another scale
 * (where the host allows it) is converted to the tasting's scale first
 * (utils/ratingUtils), so a 100-point taster and a five-star taster land in
 * one table. Where the wines are ranked the figures are ranks, and lower is
 * better (tallyRanks).
 *
 * A wine whose bottle was faulty (services/tastingFaulty) has its figures like
 * any other and no place: it comes after the wines that have one, the others
 * are placed without it, and it is never the wine the group agreed least on. A
 * score is given to one wine alone, so by scores the others stand as if that
 * bottle had never been opened. A rank is not: the average ranks of the others
 * stay as they were given, with it in the order, so where the tasters put it
 * still counts for the wines around it (tallyRanks).
 *
 * Pure functions over plain objects: no model, no request. Read by
 * services/tastingView (every screen and MCP result that shows results) and
 * by services/tastingOps, which freezes the figures when a tasting closes.
 */
const { fromNormalized } = require('../utils/ratingUtils');
const { isRanked } = require('../config/tastings');

const round2 = (n) => Math.round(n * 100) / 100;

/** An entry's score on the given scale, or null when it has none. */
function scoreOn(entry, scale) {
  if (!entry || entry.score === null || entry.score === undefined) return null;
  return entry.scale === scale ? entry.score : fromNormalized(entry.normalized, scale);
}

/**
 * The figures for one list of scores.
 * → { average, count, spread, low, high }; spread is the standard deviation
 * and needs two scores, average/low/high need one.
 */
function statsFor(values) {
  const scores = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  const count = scores.length;
  if (!count) return { average: null, count: 0, spread: null, low: null, high: null };
  const mean = scores.reduce((sum, v) => sum + v, 0) / count;
  const variance = scores.reduce((sum, v) => sum + (v - mean) ** 2, 0) / count;
  return {
    average: round2(mean),
    count,
    spread: count >= 2 ? round2(Math.sqrt(variance)) : null,
    low: Math.min(...scores),
    high: Math.max(...scores),
  };
}

// The ids of the wines whose bottle was faulty.
const faultyAmong = (wines) => new Set((wines || []).filter((w) => w.faulty).map((w) => String(w._id)));

/**
 * Give each row its rank by average, best first. Rows with the same average
 * share a rank and the next rank is skipped (1, 2, 2, 4); a row nobody scored
 * has no rank, nor has one whose id is in `leftOut`, and neither takes one.
 * Returns new rows.
 */
function rank(rows, leftOut = new Set()) {
  const scored = rows.filter((r) => r.average !== null && !leftOut.has(r.id)).sort((a, b) => b.average - a.average);
  const rankOf = new Map();
  scored.forEach((row, i) => {
    const prev = scored[i - 1];
    rankOf.set(row, prev && prev.average === row.average ? rankOf.get(prev) : i + 1);
  });
  return rows.map((r) => ({ ...r, rank: rankOf.has(r) ? rankOf.get(r) : null }));
}

/**
 * The tally of the given wines (pass only the wines whose results are out),
 * on `scale`, the tasting's scale. `entries` are the tasting's entries; a
 * wine's frozen `result` wins over its entries, so a closed tasting reads the
 * same after entries are deleted.
 * → Map(wineId string → { average, count, spread, low, high, rank, mostDivisive })
 */
function tallyWines(wines, entries, scale) {
  const scoresOf = new Map();
  for (const e of entries || []) {
    const value = scoreOn(e, scale);
    if (value === null) continue;
    const key = String(e.wine);
    if (!scoresOf.has(key)) scoresOf.set(key, []);
    scoresOf.get(key).push(value);
  }
  const frozen = (wines || []).length > 0 && wines.every((w) => w.result);
  const faulty = faultyAmong(wines);
  let rows = (wines || []).map((w) => {
    const id = String(w._id);
    if (w.result) {
      const { average, count, spread, low, high } = w.result;
      return { id, average, count, spread, low, high, rank: w.result.rank };
    }
    return { id, ...statsFor(scoresOf.get(id) || []) };
  });
  // Frozen ranks are part of the record; live ones are worked out each time.
  if (!frozen) rows = rank(rows, faulty);
  // The wine the group agreed least on. A tie has no single answer, so none is named.
  const apart = rows.filter((r) => r.spread !== null && r.spread > 0 && !faulty.has(r.id));
  const widest = Math.max(...apart.map((r) => r.spread));
  const divisive = apart.filter((r) => r.spread === widest);
  const out = new Map();
  for (const r of rows) {
    const { id, ...figures } = r;
    out.set(id, { ...figures, mostDivisive: divisive.length === 1 && divisive[0] === r });
  }
  return out;
}

// The "scale" of a rank, for the arithmetic it shares with a score.
const RANKS = 'rank';

/**
 * The tally of the given wines of a tasting that is ranked: the same figures,
 * worked out from each taster's rank. `average` is the average rank, `low`
 * the best rank a wine got, `high` the worst, and `rank` its place by average
 * rank, lowest first (a tie shares a place, the next one is skipped).
 *
 * Each flight is tallied by itself. A taster ranks one flight at a time, so a
 * rank says where a wine stood among the wines beside it: second of two and
 * second of eight are the same number and not the same result. So `rank` is a
 * place in the wine's own flight, and `mostDivisive` the wine that flight
 * agreed least on: how far ranks can lie apart grows with the flight.
 *
 * A bottle that joins a flight late has no rank from a taster who did not
 * place it, and the ranks they gave the others were given among fewer wines.
 * They count as they were given: nobody works out where the taster would have
 * put it. `count` tells how many ranked a wine. The ranks given beside a wine
 * whose bottle was faulty count as they were given too: that one has no place,
 * and the average ranks of the others are not worked out anew without it. So
 * whoever put it between two wines moved those apart, and that can decide which
 * of them comes first.
 * → the Map of tallyWines
 */
function tallyRanks(wines, entries) {
  const list = wines || [];
  const ranks = (entries || []).map((e) => ({ wine: e.wine, score: e.rank ?? null, scale: RANKS }));
  const out = new Map();
  for (const flight of new Set(list.map((w) => w.flight))) {
    const inFlight = list.filter((w) => w.flight === flight);
    const figures = tallyWines(inFlight, ranks, RANKS);
    // Frozen places are part of the record, like frozen figures.
    if (!inFlight.every((w) => w.result)) {
      // Turned around, because `rank` puts the highest first.
      const rows = [...figures].map(([id, { average }]) => ({ id, average: average === null ? null : -average }));
      for (const row of rank(rows, faultyAmong(inFlight))) figures.get(row.id).rank = row.rank;
    }
    for (const [id, figure] of figures) out.set(id, figure);
  }
  return out;
}

/** The tally of the given wines of a tasting, by scores or by ranks as the tasting is judged. → the Map of tallyWines */
const tallyFor = (tasting, wines) => (isRanked(tasting)
  ? tallyRanks(wines, tasting.entries)
  : tallyWines(wines, tasting.entries, tasting.scale));

/**
 * A wine's figures (a value of tallyFor's Map) for a page that people read who
 * were not at the table: a group's (services/tastingView closedRecordOf) or a
 * write-up's (services/tastingWriteup pageOf). The average of one taster is that
 * taster's own score, so a wine only one of them judged comes without it, and
 * where the wines are ranked without its place too, which is the rank they gave it.
 */
const withoutALoneJudge = (tasting, figures) => (figures.count > 1
  ? figures
  : { ...figures, average: null, ...(isRanked(tasting) ? { rank: null } : {}) });

module.exports = { round2, scoreOn, statsFor, rank, tallyWines, tallyRanks, tallyFor, withoutALoneJudge };
