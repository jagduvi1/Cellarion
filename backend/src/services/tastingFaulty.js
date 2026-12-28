/**
 * A faulty bottle — the ONE implementation behind REST /api/tastings and the
 * MCP tasting tools. A bottle that is corked, or has something else wrong with
 * it, says nothing of its wine; counted, it would be the worst of the evening
 * and cost everyone their guess at it. So the host marks its glass, and the wine
 * has no place (services/tastingTally), is in none of the statistics
 * (tastingStats) nor in how a taster's steps compare with the others'
 * (tastingView), earns nobody points nor counts in what could be earned
 * (tastingGuess), and is never a group's best wine (tastingView closedRecordOf);
 * a write-up says of it that the bottle was faulty and no figure
 * (tastingWriteup); and of what a member entered for it only the note goes into
 * their journal and onto their bottle (tastingEntryOps saveNotes, answerDrunk).
 *
 * The tasters may still score it, note it and guess at it, and what they gave it
 * stays as they gave it. Where the wines are ranked an order still has to place
 * it, and the places of the others are then counted among the sound wines alone
 * (tastingTally soundPlaces). So a mark taken away gives everything back.
 *
 * A glass is marked by its LETTER, which is what the table calls it, and all
 * that a host who does not hold the key can say of it. They learn nothing by it:
 * the mark stands on the glass, and on the row of the flight that names the wine
 * only where that row has the letter too (services/tastingView).
 *
 * While the tasting runs or is revealed: before the start nothing is poured,
 * and in a closed one the figures are frozen, the mark with them.
 */
const Tasting = require('../models/Tasting');
const { logAudit } = require('./audit');
const { LIMITS, byLetter } = require('../config/tastings');
const { REFUSE, invalid, loadForHost, auditDetail, wineByLetter } = require('./tastingShared');

const MARKABLE = Object.freeze(['running', 'revealed']);
const inOrder = (letters) => letters.map((letter) => ({ letter })).sort(byLetter).map(({ letter }) => letter);

/**
 * The one write behind the two functions below. `letters` are the glasses that
 * were named; `wantedOf(before, named)` says which are to hold the mark, from
 * the ones that do and the ones named. The marks have to be as they were read
 * when it lands: a glass marked on another screen in the same moment is read,
 * and the write made again on top of it.
 * → { tasting, marked, cleared } | { error }: the letters that hold the mark
 * now and did not before, and the ones it was taken from, both by letter: in the
 * order of the flight they would tell the host how the bags are numbered
 */
async function writeMarks({ req, via }, id, letters, wantedOf) {
  // As many rounds as there are glasses: each miss means that one was marked, or its mark taken away, meanwhile.
  for (let round = 0; round <= LIMITS.wines; round++) {
    const loaded = await loadForHost(req.user.id, id);
    if (loaded.error) return loaded;
    const { tasting } = loaded;
    if (tasting.status === 'closed') return REFUSE.closed();
    if (!MARKABLE.includes(tasting.status)) return REFUSE.notRunning();
    const named = [];
    for (const letter of letters) {
      const wine = wineByLetter(tasting, letter);
      if (!wine) return REFUSE.noSuchGlass(letter);
      named.push(wine.letter);
    }
    const before = inOrder(tasting.wines.filter((w) => w.faulty).map((w) => w.letter));
    const wanted = new Set(wantedOf(before, named));
    const marked = inOrder([...wanted].filter((letter) => !before.includes(letter)));
    const cleared = before.filter((letter) => !wanted.has(letter));
    if (!marked.length && !cleared.length) return { tasting, marked, cleared };

    const updated = await Tasting.findOneAndUpdate(
      {
        _id: tasting._id,
        host: req.user.id,
        status: { $in: MARKABLE },
        // The marks there were, no more and no fewer, and the glasses to mark still in the flight.
        $and: [
          ...before.map((letter) => ({ wines: { $elemMatch: { letter, faulty: true } } })),
          { wines: { $not: { $elemMatch: { letter: { $nin: before }, faulty: true } } } },
          ...marked.map((letter) => ({ 'wines.letter': letter })),
        ],
      },
      {
        $set: {
          ...(marked.length ? { 'wines.$[on].faulty': true } : {}),
          ...(cleared.length ? { 'wines.$[off].faulty': false } : {}),
        },
        $inc: { version: 1 },
      },
      {
        returnDocument: 'after',
        arrayFilters: [
          ...(marked.length ? [{ 'on.letter': { $in: marked } }] : []),
          ...(cleared.length ? [{ 'off.letter': { $in: cleared } }] : []),
        ],
      },
    ).lean();
    if (updated) {
      for (const letter of [...marked, ...cleared]) {
        logAudit(req, 'tasting.glass.faulty', { type: 'tasting', id: updated._id }, auditDetail(via, { letter, faulty: marked.includes(letter) }));
      }
      return { tasting: updated, marked, cleared };
    }
  }
  return REFUSE.changed();
}

/**
 * Mark one glass as poured from a faulty bottle, or take the mark away. Host
 * only, while the tasting runs or is revealed.
 * REST PATCH /api/tastings/:id/glasses/:letter.
 * → { tasting } | { error }, with `already: true` where it was so before
 */
async function setFaulty(ctx, id, letter, faulty) {
  if (typeof faulty !== 'boolean') return invalid('faulty must be true or false');
  const { tasting, marked, cleared, error } = await writeMarks(ctx, id, [letter], (before, named) => (
    faulty ? [...before, ...named] : before.filter((one) => !named.includes(one))));
  if (error) return { error };
  return { tasting, ...(marked.length || cleared.length ? {} : { already: true }) };
}

/**
 * Say which glasses were poured from a faulty bottle, all of them at once: a
 * marked one the list leaves out loses its mark, and an empty list clears
 * them all. Under the same rules as setFaulty. MCP update_tasting.
 * → { tasting, marked: [letters], cleared: [letters] } | { error }; with both
 * empty nothing changed
 */
async function setFaultyGlasses(ctx, id, letters) {
  if (!Array.isArray(letters)) return invalid('Name the faulty glasses by their letters, or none');
  return writeMarks(ctx, id, letters, (before, named) => named);
}

module.exports = { setFaulty, setFaultyGlasses };
