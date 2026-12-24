/**
 * What the guesses of a tasting earned: each guess at each wine, and the table of
 * the guessers. What earns points is services/tastingGuess.
 *
 * Pure functions over plain objects. Read by services/tastingView (every screen
 * and MCP result that shows points, and a group's record), and by
 * services/tastingOps, which freezes the table when a tasting closes.
 */
const { scoreGuess } = require('./tastingGuess');
const { rowsByWine } = require('./tastingLineup');
const { round2 } = require('./tastingTally');

/** Which wines a "which wine" guess takes for the same: only a semi-blind tasting has a line-up (tastingLineup.rowsByWine). */
const lineupRowsOf = (tasting) => rowsByWine(tasting.mode === 'semi_blind' ? tasting.wines : []);

/**
 * How a guess at a wine of this tasting is judged: (wine, guess) → what it
 * earns (scoreGuess), worked out once though the glass and the table of the
 * guessers both ask. `rowOf` is lineupRowsOf(tasting), from a caller that has it.
 */
function judgeOf(tasting, rowOf = lineupRowsOf(tasting)) {
  const judged = new Map();
  return (wine, guess) => {
    if (!judged.has(wine)) judged.set(wine, new Map());
    const known = judged.get(wine);
    if (!known.has(guess)) known.set(guess, scoreGuess(tasting.guessFields, wine, guess, tasting.currency, rowOf.get(String(wine._id))));
    return known.get(guess);
  };
}

/**
 * The guessing game's table: each taster's points over the revealed wines, out
 * of the same total for all of them (a glass nobody guessed at still counts, one
 * from a faulty bottle does not), for everyone who entered anything for one of
 * them. Whoever did so only for a glass that is still hidden is not in it: their
 * row would tell the table that they did.
 *
 * Of a closed tasting it is the one that was frozen (models/Tasting
 * tasters.guessed), of whoever is still in it: who won stays who won it when a
 * price goes with the account that paid it, though the glass itself can then no
 * longer say what a guess at that price was worth. `judge` is judgeOf(tasting),
 * from a caller that has it. → [{ taster, points, of }], the most points first
 */
function guessTable(tasting, judge) {
  const byPoints = (a, b) => b.points - a.points;
  const kept = tasting.status === 'closed' ? (tasting.tasters || []).filter((taster) => taster.guessed) : [];
  if (kept.length) return kept.map(({ _id, guessed }) => ({ taster: _id, points: guessed.points, of: guessed.of })).sort(byPoints);

  const pointsFor = judge || judgeOf(tasting);
  const revealed = new Map((tasting.wines || []).filter((wine) => wine.revealedAt).map((wine) => [String(wine._id), wine]));
  const total = round2([...revealed.values()].reduce((sum, wine) => sum + pointsFor(wine, null).of, 0));
  const rows = new Map();
  for (const entry of tasting.entries || []) {
    const wine = revealed.get(String(entry.wine));
    if (!wine) continue;
    const taster = String(entry.taster);
    if (!rows.has(taster)) rows.set(taster, { taster: entry.taster, points: 0, of: total });
    const row = rows.get(taster);
    row.points = round2(row.points + pointsFor(wine, entry.guess).points);
  }
  return [...rows.values()].sort(byPoints);
}

module.exports = { lineupRowsOf, judgeOf, guessTable };
