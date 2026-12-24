/**
 * One flavour as a taster types it ("våt ull"): what may be one, and when two
 * of them are the same word. What it answers hangs on the text alone, and it has
 * no require: the screens clean what is typed with a copy of it
 * (frontend/src/utils/flavourText.js), and that copy's test runs both files over
 * the same words. So a word a screen accepts is one the server stores, letter for
 * letter.
 */

// As long as a flavour of a registry profile may be (services/wineProfileOps),
// so any of those can be chosen.
const FLAVOUR_TEXT = Object.freeze({ min: 2, max: 40, words: 4 });

// Letters, with a space, a hyphen or an apostrophe between them, and no figure or
// sign: so a word can hold no address, no number and no link, and no markup either.
const SHAPE = /^\p{L}[\p{L}\p{M}]*(?:[ '’-]\p{L}[\p{L}\p{M}]*)*$/u;
// Some of what counts as a letter or a mark draws nothing: a word of it would be
// an empty chip, and a word with it inside a second one that looks like the first.
const UNSEEN = /\p{Default_Ignorable_Code_Point}/u;

/** What was typed, as it is stored. → { name } | { error } */
function cleanFlavour(raw) {
  if (typeof raw !== 'string') return { error: 'a flavour must be text' };
  const name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (name.length < FLAVOUR_TEXT.min || name.length > FLAVOUR_TEXT.max) {
    return { error: `a flavour is ${FLAVOUR_TEXT.min} to ${FLAVOUR_TEXT.max} characters long` };
  }
  if (!SHAPE.test(name) || UNSEEN.test(name) || name.split(' ').length > FLAVOUR_TEXT.words) {
    return { error: `a flavour is a word or a few, up to ${FLAVOUR_TEXT.words}, of letters only` };
  }
  return { name };
}

/**
 * The text without what two people may write differently: case, accents, and
 * what stands between the words. Of a Latin or a Cyrillic letter only the marks
 * above and below it go; ø, æ and ß are letters, and stay.
 */
const foldFlavour = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^\p{L}\p{M}]+/gu, ' ').trim();

// "cherries" and "cherry", "red fruits" and "red fruit", "épices" and "épice"
// come out alike. Shorter words are left alone: "ros" and "gas" are no plurals.
const STEMMED_FROM = 4;
function stem(part) {
  if (part.length < STEMMED_FROM) return part;
  const one = part.endsWith('s') && !part.endsWith('ss') ? part.slice(0, -1) : part;
  return one.length >= STEMMED_FROM && one.endsWith('y') ? `${one.slice(0, -1)}ie` : one;
}

// A table goes by a few dozen words, and every screen at it asks for all of them
// again each time the tasting moves: what was made of a word is remembered, by its
// text alone, and the one remembered longest goes when there are too many.
const REMEMBERED = 5000;
const remembered = new Map();
function madeOf(text) {
  const known = remembered.get(text);
  if (known) return known;
  const parts = Object.freeze(foldFlavour(text).split(' ').filter(Boolean).map(stem));
  const made = { parts, id: `n:${parts.join(' ')}` };
  if (remembered.size >= REMEMBERED) remembered.delete(remembered.keys().next().value);
  remembered.set(text, made);
  return made;
}

/** The words of a flavour, folded and without their plurals. */
const flavourParts = (text) => madeOf(text).parts;

/**
 * Two flavours with the same id are one word. Worked out when it is asked for
 * and never stored, so the rule can change without touching what is. `key` is
 * the word's name in a fixed list, and decides where there is one.
 */
const flavourId = ({ key, name }) => (key ? `k:${key}` : madeOf(name).id);

/** Does one say the other, more or less closely: "cherry" and "dark cherry"? For a comparison with a registry profile, never for counting. */
function overlaps(a, b) {
  const [one, other] = [flavourParts(a), flavourParts(b)];
  if (!one.length || !other.length) return false;
  return one.every((part) => other.includes(part)) || other.every((part) => one.includes(part));
}

module.exports = { FLAVOUR_TEXT, cleanFlavour, foldFlavour, flavourParts, flavourId, overlaps };
