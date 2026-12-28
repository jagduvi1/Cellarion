/**
 * Finding a tasting again: does the text a member searches for stand in one
 * of theirs, in its name, its place, or a wine it names to them, written as
 * the screens write one: "Brovia — Barolo Cannubi 2016"?
 *
 * Which wines those are is read from that member's own view of the tasting
 * (services/tastingView.buildView) and from nowhere else. What the view keeps
 * from them the search does not know either, so searching tells a blind taster
 * nothing about the flight, nor a host what they have not been told of the
 * others' bottles.
 *
 * Pure: services/tastingView.listTastings reads the rows and builds the views.
 */
const { normalizeString } = require('../utils/normalize');
const { LIMITS } = require('../config/tastings');

const asWritten = (text) => String(text || '').toLowerCase();
// A dash is a space here: "saint emilion" finds "Saint-Émilion".
const spaced = (text) => asWritten(text).replace(/[-–—]/g, ' ');
const folded = (text) => normalizeString(spaced(text));
// The same without losing what normalizeString drops: a letter that is not
// a to z under its accent ("токай", "Ærø"). The signs stay too.
const unaccented = (text) => spaced(text)
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\s+/g, ' ').trim();
const lettersIn = (text) => (text.match(/[\p{L}\p{N}]/gu) || []).length;

/**
 * What a member typed, as a test for one text: does it stand in there,
 * whatever the case, the accents and the punctuation? At most LIMITS.search
 * characters of it are read. Made for one search: a text it has seen before is
 * answered from memory, since a wine stands in two lists of its host's view and
 * may come back evening after evening.
 * → (text) => boolean, or null when nothing was typed.
 */
function textMatcher(query) {
  const typed = (typeof query === 'string' ? query : '').trim().slice(0, LIMITS.search);
  if (!typed) return null;
  // Where the folding loses letters, what is left finds other things: "токай
  // 2016" every wine of 2016, "токай" everything. So does a text of signs alone.
  const letters = lettersIn(unaccented(typed));
  let read = folded;
  if (!letters) read = asWritten;
  else if (lettersIn(folded(typed)) !== letters) read = unaccented;
  const wanted = read(typed);
  const answers = new Map();
  return (text) => {
    if (!answers.has(text)) answers.set(text, read(text).includes(wanted));
    return answers.get(text);
  };
}

/** Every wine this view of a tasting names to its reader, wherever it does. → [{ name, producer, … }] */
const winesNamedIn = (view) => [...(view.flight || []), ...(view.lineup || []), ...(view.glasses || []), ...(view.myWines || [])]
  .map((row) => row.wine).filter(Boolean);

module.exports = { textMatcher, winesNamedIn };
