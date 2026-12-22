/**
 * The tally of a tasting: what the group thought of each wine.
 *
 * The figures are on the tasting's own scale, and they are the ones a host
 * would work out by hand: where everyone scores on that scale, the average
 * is the plain average of their scores. A taster who scores on another scale
 * (where the host allows it) is converted to the tasting's scale first
 * (utils/ratingUtils), so a 100-point taster and a five-star taster land in
 * one table.
 *
 * Pure functions over plain objects: no model, no request. Read by
 * services/tastingView (every screen and MCP result that shows results) and
 * by services/tastingOps, which freezes the figures when a tasting closes.
 */
const { fromNormalized } = require('../utils/ratingUtils');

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

/**
 * Give each row its rank by average, best first. Rows with the same average
 * share a rank and the next rank is skipped (1, 2, 2, 4); a row nobody scored
 * has no rank. Returns new rows.
 */
function rank(rows) {
  const scored = rows.filter((r) => r.average !== null).sort((a, b) => b.average - a.average);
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
  let rows = (wines || []).map((w) => {
    const id = String(w._id);
    if (w.result) {
      const { average, count, spread, low, high } = w.result;
      return { id, average, count, spread, low, high, rank: w.result.rank };
    }
    return { id, ...statsFor(scoresOf.get(id) || []) };
  });
  // Frozen ranks are part of the record; live ones are worked out each time.
  if (!frozen) rows = rank(rows);
  // The wine the group agreed least on. A tie has no single answer, so none is named.
  const spreads = rows.filter((r) => r.spread !== null && r.spread > 0).map((r) => r.spread);
  const widest = spreads.length ? Math.max(...spreads) : null;
  const divisive = widest === null ? [] : rows.filter((r) => r.spread === widest);
  const out = new Map();
  for (const r of rows) {
    const { id, ...figures } = r;
    out.set(id, { ...figures, mostDivisive: divisive.length === 1 && divisive[0] === r });
  }
  return out;
}

module.exports = { scoreOn, statsFor, rank, tallyWines };
