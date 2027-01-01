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
 * A wine whose bottle was faulty (services/tastingFaulty) has no place: it
 * comes after the wines that have one, the others stand as if that bottle had
 * never been opened, and it is never the wine the group agreed least on. A score
 * is given to one wine alone, so there it keeps the figures it was scored. A
 * rank is a place among other wines, so where the wines are ranked it has none
 * at all, and what each taster gave the others counts among the sound wines
 * (soundPlaces).
 *
 * Pure functions over plain objects: no model, no request. Read by
 * services/tastingView (every screen and MCP result that shows results), by
 * services/tastingWriteup (the page of a write-up), by services/tastingStats, by
 * services/tastingEntryOps (the line a ranked wine gets in a journal) and by
 * services/tastingOps, which freezes the figures when a tasting closes.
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
  // The wine the group agreed least on. A tie has no single answer, so none is named, and
  // neither has one wine alone: there has to be another that two or more people judged.
  const judged = rows.filter((r) => r.spread !== null && !faulty.has(r.id));
  const apart = judged.length > 1 ? judged.filter((r) => r.spread > 0) : [];
  const widest = Math.max(...apart.map((r) => r.spread));
  const divisive = apart.filter((r) => r.spread === widest);
  const out = new Map();
  for (const r of rows) {
    const { id, ...figures } = r;
    out.set(id, { ...figures, mostDivisive: divisive.length === 1 && divisive[0] === r });
  }
  return out;
}

const hasRank = (entry) => entry?.rank !== null && entry?.rank !== undefined;

/**
 * Where the wines are ranked: the place each taster gave a wine among the SOUND
 * wines of its flight, which is the rank they gave it less the wines from faulty
 * bottles they put before it. An order places every glass and is stored as it
 * was given; whatever is told of it once the flight is revealed (the group's
 * figures, the statistics, one taster's own place, a journal line) counts by
 * this, so a mark the host takes away gives all of it back.
 * `wines` are all of the tasting's: which of them are faulty decides.
 * → (entry) => the place, from 1; null for a wine they did not rank, and for a faulty one
 */
function soundPlaces({ wines, entries }) {
  const wineOf = new Map((wines || []).map((wine) => [String(wine._id), wine]));
  const orderOf = (entry, wine) => `${entry.taster}/${wine.flight}`;
  // The ranks of the faulty wines, by who gave them and in which flight.
  const faulty = new Map();
  for (const entry of entries || []) {
    const wine = wineOf.get(String(entry.wine));
    if (!wine?.faulty || !hasRank(entry)) continue;
    const key = orderOf(entry, wine);
    faulty.set(key, [...(faulty.get(key) || []), entry.rank]);
  }
  const placeOf = (entry) => {
    if (!hasRank(entry)) return null;
    const wine = wineOf.get(String(entry.wine));
    if (!wine || wine.faulty) return null;
    // Most flights have no faulty bottle, and then a place is the rank that was given.
    return faulty.size ? entry.rank - (faulty.get(orderOf(entry, wine)) || []).filter((rank) => rank < entry.rank).length : entry.rank;
  };
  // Every reader asks for the same places again: each is worked out once.
  const places = new Map();
  return (entry) => {
    if (!places.has(entry)) places.set(entry, placeOf(entry));
    return places.get(entry);
  };
}

// The "scale" of a rank, for the arithmetic it shares with a score.
const RANKS = 'rank';

/**
 * The tally of the given wines of a tasting that is ranked: the same figures,
 * worked out from each taster's places (`placeOf`, soundPlaces over the whole
 * tasting). `average` is the average rank, `low` the best rank a wine got, `high`
 * the worst, and `rank` its place by average rank, lowest first (a tie shares a
 * place, the next one is skipped). A wine whose bottle was faulty has none of
 * them, like one nobody ranked.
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
 * put it. `count` tells how many ranked a wine.
 * → the Map of tallyWines
 */
function tallyRanks(wines, entries, placeOf = soundPlaces({ wines, entries })) {
  const list = wines || [];
  const ranks = (entries || []).map((e) => ({ wine: String(e.wine), score: placeOf(e), scale: RANKS }));
  const out = new Map();
  for (const flight of new Set(list.map((w) => w.flight))) {
    const inFlight = list.filter((w) => w.flight === flight);
    const figures = tallyWines(inFlight, ranks, RANKS);
    // Frozen places are part of the record, like frozen figures.
    if (!inFlight.every((w) => w.result)) {
      // Turned around, because `rank` puts the highest first.
      const rows = [...figures].map(([id, { average }]) => ({ id, average: average === null ? null : -average }));
      for (const row of rank(rows)) figures.get(row.id).rank = row.rank;
    }
    for (const [id, figure] of figures) out.set(id, figure);
  }
  return out;
}

/**
 * The tally of the given wines of a tasting, by scores or by ranks as the
 * tasting is judged. `placeOf` is soundPlaces(tasting), from a caller that has
 * it. → the Map of tallyWines
 */
const tallyFor = (tasting, wines, placeOf) => (isRanked(tasting)
  ? tallyRanks(wines, tasting.entries, placeOf || soundPlaces(tasting))
  : tallyWines(wines, tasting.entries, tasting.scale));

/**
 * The tally of the given wines for a page that people read who were not at the
 * table: a group's (services/tastingView closedRecordOf) or a write-up's
 * (services/tastingWriteup pageOf). The average of one taster is that taster's
 * own score, so a wine only one of them judged comes without it, and where the
 * wines are ranked without its place too, which is the rank they gave it. There
 * the others stand in places of their own: a gap would say where that one taster
 * had put it, and a late bottle one person put first would leave a flight without
 * a winner.
 * → the Map of tallyFor
 */
function tallyForOthers(tasting, wines) {
  const tally = tallyFor(tasting, wines);
  if (!isRanked(tasting)) return new Map([...tally].map(([id, figures]) => [id, figures.count > 1 ? figures : { ...figures, average: null }]));
  const flightOf = new Map(wines.map((wine) => [String(wine._id), wine.flight]));
  const told = [...tally].filter(([, { count, rank: place }]) => count > 1 && place !== null);
  const placeAmongTold = (id, { rank: place }) => 1 + told.filter(([other, figures]) => flightOf.get(other) === flightOf.get(id) && figures.rank < place).length;
  const placed = new Map(told.map(([id, figures]) => [id, { ...figures, rank: placeAmongTold(id, figures) }]));
  return new Map([...tally].map(([id, figures]) => [id, placed.get(id) || { ...figures, average: null, rank: null }]));
}

module.exports = { round2, scoreOn, statsFor, rank, tallyWines, soundPlaces, tallyRanks, tallyFor, tallyForOthers };
