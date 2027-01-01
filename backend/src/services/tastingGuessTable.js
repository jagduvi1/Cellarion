/**
 * What the guesses of a tasting earned: each guess at each wine, and the table of
 * the guessers. What earns points is services/tastingGuess.
 *
 * Pure functions over plain objects. Read by services/tastingView (every screen
 * and MCP result that shows points, and a group's record), and by
 * services/tastingOps, which freezes the table when a tasting closes.
 */
const { holdsKey } = require('../config/tastings');
const { scoreGuess } = require('./tastingGuess');
const { isBringerOf } = require('./tastingBringers');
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
 * Is this taster outside the guessing? Whoever holds the key has read what is in
 * each glass, so they play no part in it while anybody else tastes. Alone they
 * do: that is somebody who practises, and nobody loses to them. Where the wines
 * are open there is no key, and everybody reads the same. Of a closed tasting
 * their frozen row says it: the others may have gone from it since.
 */
function sitsOut(tasting, taster) {
  if (tasting.mode === 'open' || !holdsKey(tasting, taster)) return false;
  if (tasting.status === 'closed') return !taster.guessed;
  return tasting.tasters.some((other) => other !== taster && other.state === 'joined');
}

/**
 * Who guesses at which wine: (taster's id, wine) → may a guess of theirs earn
 * points? Not where they sit out, and nobody at a bottle they brought. The page
 * shows no fields there and a guess that is sent all the same counts for nothing.
 */
function guessingIn(tasting) {
  const out = new Set((tasting.tasters || []).filter((taster) => sitsOut(tasting, taster)).map((taster) => String(taster._id)));
  return (taster, wine) => !(out.size && out.has(String(taster))) && !isBringerOf(tasting, wine, { _id: taster });
}

/**
 * The order of the guessers: the best share of what they could earn first, since
 * that is not the same for everybody (guessingIn). Of two with the same share the
 * one who had more to earn, and last whoever had nothing. One evening (guessTable)
 * and a group's record (tastingGroupView) are in this order, and the page gives the
 * places by the same share.
 */
const shareOf = (row) => (row.of > 0 ? row.points / row.of : -1);
const byShare = (a, b) => (shareOf(b) - shareOf(a)) || (b.of - a.of);

/**
 * The guessing game's table: each taster's points over the revealed wines they
 * guess at (guessingIn), out of what those were worth to them: a glass they made no
 * guess at still counts, one from a faulty bottle does not. Everyone is in it who
 * entered anything for one of them. Whoever did so only for a glass that is
 * still hidden is not: their row would tell the table that they did.
 *
 * Of a closed tasting it is the one that was frozen (models/Tasting
 * tasters.guessed), of whoever is still in it: who won stays who won it when a
 * price goes with the account that paid it, though the glass itself can then no
 * longer say what a guess at that price was worth. `judge` is judgeOf(tasting),
 * from a caller that has it. → [{ taster, points, of }], in the order of byShare
 */
function guessTable(tasting, judge) {
  const kept = tasting.status === 'closed' ? (tasting.tasters || []).filter((taster) => taster.guessed) : [];
  if (kept.length) return kept.map(({ _id, guessed }) => ({ taster: _id, points: guessed.points, of: guessed.of })).sort(byShare);

  const pointsFor = judge || judgeOf(tasting);
  const guessesAt = guessingIn(tasting);
  const revealed = new Map((tasting.wines || []).filter((wine) => wine.revealedAt).map((wine) => [String(wine._id), wine]));
  const worthTo = (taster) => round2([...revealed.values()].reduce((sum, wine) => sum + (guessesAt(taster, wine) ? pointsFor(wine, null).of : 0), 0));
  const rows = new Map();
  for (const entry of tasting.entries || []) {
    const wine = revealed.get(String(entry.wine));
    if (!wine || !guessesAt(entry.taster, wine)) continue;
    const taster = String(entry.taster);
    if (!rows.has(taster)) rows.set(taster, { taster: entry.taster, points: 0, of: worthTo(entry.taster) });
    const row = rows.get(taster);
    row.points = round2(row.points + pointsFor(wine, entry.guess).points);
  }
  return [...rows.values()].sort(byShare);
}

module.exports = { lineupRowsOf, judgeOf, guessingIn, byShare, guessTable };
