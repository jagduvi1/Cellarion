/**
 * What may stand in the name of an add-on, and when two names count as the
 * same one. Members read the name when they decide whom to trust, so a name
 * may not look like Cellarion's, like another add-on's, or like something it
 * is not. Read by services/addOnOps, for the name and for who runs the add-on.
 *
 * This catches what looks alike in ordinary fonts. It is not a table of every
 * character that resembles another: a person looks at an add-on as well before
 * it is called checked.
 *
 * The key is stored (`nameKey` in models/AddOn): a change to how it is made
 * needs every stored key made again. normalizeString (utils/normalize) is no
 * use here: it keeps ASCII only, so every name in another alphabet would get
 * the same empty key.
 */

// Letters that are drawn as a plain one and that NFKC leaves as they are:
// small capitals, the round a and g, and letters with a stroke through them.
const DRAWN_AS = new Map([
  ...[...'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢ'].map((letter, i) => [letter, 'abcdefghijklmnoprstuvwyz'[i]]),
  ...[...'ɑɡđħŧøɵ'].map((letter, i) => [letter, 'agdhtoo'[i]]),
]);
// The first of 26 letters in a box or a circle, and of the letters flags are
// made of.
const ENCLOSED_A = [0x1f150, 0x1f170, 0x1f1e6];

// Upright strokes: small L, i (a capital I is one by then), one, bar,
// exclamation mark, dotless i, iota, l with a stroke, palochka, the click
// letters, and the bars used in formulas and tables.
const LINE = /[il1|!¦ıɩłƚɫɬɭ\u04cf\u01c0\u01c3\u2223\u2502\u2503\u2758\u2759]/g;
const TWO_LINES = /[\u01c1\u2016\u2225\u2551]/g;
const NOT_IN_A_WORD = /[^\p{L}\p{N}\p{M}]+/u;

// Control, zero-width, direction and unassigned characters, fillers that show
// as nothing (the empty braille cell is one), and every kind of line break.
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;

const LATIN = /\p{Script=Latin}/u;
// Alphabets that hold twins of Latin letters. A name wholly in one is fine.
const LOOKS_LATIN = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}]/u;
// Drawn as Latin capitals, nearly all of them, so also a whole name in one.
const DRAWN_LATIN = /[\p{Script=Cherokee}\p{Script=Lisu}]/u;
// What a word with a Latin letter in it may be made of. Chinese, Japanese and
// Korean are written together with Latin letters, and look like none.
const LATIN_WORD = /^[\p{Script=Latin}0-9\p{M}\p{Lm}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u;

// Where a mark on a letter is an accent or a reading aid. Elsewhere (Hindi,
// Thai, Japanese) it is a vowel or another sound, and part of the word.
const TAKES_ACCENTS = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Hebrew}\p{Script=Arabic}]/u;

const MIN_LETTERS = 2;

const dropAccents = (text) => text.replace(/(\p{L}?)(\p{M}+)/gu, (_, letter, marks) => (
  letter && !TAKES_ACCENTS.test(letter) ? letter + marks.replace(/[\u0300-\u036f]/g, '') : letter));

function plainLetter(character) {
  const code = character.codePointAt(0);
  // Letters by name, apostrophes and small signs to the eye.
  if (code >= 0x2b0 && code <= 0x2ff) return '';
  const first = ENCLOSED_A.find((a) => code >= a && code < a + 26);
  return first ? String.fromCharCode(97 + code - first) : DRAWN_AS.get(character) || character;
}

/** One width, lower case, no accents, and the plain letter for one drawn like it. */
const plain = (text) => [...dropAccents(text.normalize('NFKC').toLowerCase().normalize('NFD'))].map(plainLetter).join('');
const lettersOf = (text) => text.split(NOT_IN_A_WORD).join('');

/**
 * The key of a name: equal for two names that look the same. Letters and
 * digits only, whatever the alphabet. The strokes are folded before the
 * punctuation goes, because some of them are punctuation, and after the
 * accents, because an accent would hide the letter under it.
 */
const nameKey = (text) => lettersOf(plain(text).replace(LINE, 'i').replace(TWO_LINES, 'ii').replace(/0/g, 'o'));

const RESERVED_KEY = nameKey('Cellarion');

/** Whether a text holds a character nobody sees, or a line break. */
const hasHiddenCharacters = (text) => HIDDEN.test(text);

function mixesAlphabets(text) {
  const wide = text.normalize('NFKC');
  if (DRAWN_LATIN.test(wide)) return true;
  if (LATIN.test(wide) && LOOKS_LATIN.test(wide)) return true;
  return wide.split(NOT_IN_A_WORD).some((word) => LATIN.test(word) && !LATIN_WORD.test(word));
}

/**
 * What is wrong with a name, or null: 'characters' (hidden ones, or alphabets
 * that look alike mixed), 'short' (fewer than two letters or digits: "!!"
 * names nobody) or 'reserved' (reads as Cellarion).
 */
function nameProblem(text) {
  if (hasHiddenCharacters(text) || mixesAlphabets(text)) return 'characters';
  if ([...lettersOf(plain(text))].length < MIN_LETTERS) return 'short';
  return nameKey(text).includes(RESERVED_KEY) ? 'reserved' : null;
}

module.exports = { nameKey, nameProblem, hasHiddenCharacters };
