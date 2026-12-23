/**
 * Finding a tasting again: does the text a member searches for stand in one
 * of theirs, in its name, its place, or the name or producer of a wine it
 * names to them?
 *
 * Which wines those are is read from that member's own view of the tasting
 * (services/tastingView.buildView) and from nowhere else. What the view keeps
 * from them the search does not know either, so searching tells a blind taster
 * nothing about the flight, nor a host what the others brought.
 *
 * Pure: services/tastingView.listTastings reads the rows and builds the views.
 */
const { normalizeString } = require('../utils/normalize');
const { LIMITS } = require('../config/tastings');

// A dash is a space here: "saint emilion" finds "Saint-Émilion".
const folded = (text) => normalizeString(String(text || '').replace(/[-–—]/g, ' '));
const asWritten = (text) => String(text || '').toLowerCase();

/**
 * What a member typed, as a test for one text: does it stand in there,
 * whatever the case, the accents and the punctuation? At most LIMITS.search
 * characters of it are read. → (text) => boolean, or null when nothing was typed.
 */
function textMatcher(query) {
  const typed = (typeof query === 'string' ? query : '').trim().slice(0, LIMITS.search);
  if (!typed) return null;
  const wanted = folded(typed);
  // Of a word in another script the folding leaves nothing, and nothing would
  // be found everywhere: such a text is looked for as it was written.
  return wanted
    ? (text) => folded(text).includes(wanted)
    : (text) => asWritten(text).includes(asWritten(typed));
}

/** Every wine this view of a tasting names to its reader, wherever it does. → [{ name, producer, … }] */
const winesNamedIn = (view) => [...(view.flight || []), ...(view.glasses || []), ...(view.myWines || [])]
  .map((row) => row.wine).filter(Boolean);

module.exports = { textMatcher, winesNamedIn };
