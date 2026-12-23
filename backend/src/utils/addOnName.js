/**
 * What may stand in the name of an add-on, and when two names count as the
 * same one. Members read the name when they decide whom to trust, so a name
 * may not look like Cellarion's, like another add-on's, or like something it
 * is not. Read by services/addOnOps, for the name and for who runs the add-on.
 *
 * normalizeString (utils/normalize) is no use here: it keeps ASCII only, so
 * every name in another alphabet would get the same empty key.
 */

// Characters that look alike in most fonts: small L, i (a capital I is one by
// then), one, bar, exclamation mark, dotless i, l with stroke, palochka, and
// the click letter that is a plain bar.
const LINES = /[il1|!\u0131\u0142\u04cf\u01c0]/g;
const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]/gu;

// Control, zero-width, direction and unassigned characters, fillers that show
// as nothing, and every kind of line break.
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

const LATIN = /\p{Script=Latin}/u;
// The alphabets that hold twins of Latin letters. A name wholly in one of
// them is fine.
const LOOKS_LATIN = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Cherokee}\p{Script=Armenian}\p{Script=Lisu}]/u;

const MIN_LETTERS = 2;

/** One width, lower case, no accents. */
const plain = (text) => text.normalize('NFKC').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/**
 * The key of a name: equal for two names that look the same. Letters and
 * digits only, whatever the alphabet. The look-alikes are folded before the
 * punctuation goes, because two of them are punctuation, and after the accents,
 * because an accent would hide the letter under it.
 */
const nameKey = (text) => plain(text).replace(LINES, 'i').replace(/0/g, 'o').replace(NOT_LETTER_OR_DIGIT, '');

const RESERVED_KEY = nameKey('Cellarion');

/** Whether a text holds a character nobody sees, or a line break. */
const hasHiddenCharacters = (text) => HIDDEN.test(text);

function mixesAlphabets(text) {
  const wide = text.normalize('NFKC');
  return LATIN.test(wide) && LOOKS_LATIN.test(wide);
}

/**
 * What is wrong with a name, or null: 'characters' (hidden ones, or alphabets
 * that look alike mixed), 'short' (fewer than two letters or digits: "!!"
 * names nobody) or 'reserved' (reads as Cellarion).
 */
function nameProblem(text) {
  if (hasHiddenCharacters(text) || mixesAlphabets(text)) return 'characters';
  if ([...plain(text).replace(NOT_LETTER_OR_DIGIT, '')].length < MIN_LETTERS) return 'short';
  return nameKey(text).includes(RESERVED_KEY) ? 'reserved' : null;
}

module.exports = { nameKey, nameProblem, hasHiddenCharacters };
