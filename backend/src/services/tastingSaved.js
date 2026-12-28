/**
 * What a yes to "Save your notes to your cellar?" saves of a wine, as one rule:
 * services/tastingView asks the question only of somebody it saves something
 * for, and services/tastingEntryOps saveNotes writes these wines down and no
 * other. The words of the question are the screen's (frontend utils/tastingSaved).
 *
 * A guess is part of the game and stays with the tasting. Of a wine whose bottle
 * was faulty (services/tastingFaulty) the note goes along and nothing else.
 *
 * Pure.
 */
const { isEmptyGrid } = require('./tastingGrid');
const { flavoursOf } = require('./tastingFlavours');

const given = (value) => value !== null && value !== undefined;

/** Is there anything in this taster's entry for this wine that is saved with their notes? */
function isSaved(entry, wine) {
  if (!entry) return false;
  if (entry.note) return true;
  return !wine.faulty && (given(entry.score) || given(entry.rank) || !isEmptyGrid(entry.grid) || flavoursOf(entry).length > 0);
}

module.exports = { isSaved };
