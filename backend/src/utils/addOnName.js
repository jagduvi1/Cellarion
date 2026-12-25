/**
 * What may stand in the name of an add-on, and when two names count as the
 * same one. Members read the name when they decide whom to trust, so a name
 * may not look like Cellarion's or our own app's, like another add-on's, or like
 * something it is not. Read by services/addOnOps, for the name and for who runs
 * the add-on, and by routes/mcpOAuth for the name of an AI client.
 *
 * This catches what looks alike in ordinary fonts. It is not a table of every
 * character that resembles another.
 *
 * The key is stored (`nameKey` in models/AddOn): a change to how it is made
 * needs every stored key made again. normalizeString (utils/normalize) is no
 * use here: it keeps ASCII only, so every name in another alphabet would get
 * the same empty key.
 */
const { DEJA_BU } = require('../config/builtInAddOn');

// Letters that are drawn as a plain one and that NFKC leaves as they are:
// small capitals, the round a and g, letters with a stroke through them, the j
// without a dot, and letters with a hook, a curl or a bar.
const DRAWN_AS = new Map([
  ...[...'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢ'].map((letter, i) => [letter, 'abcdefghijklmnoprstuvwyz'[i]]),
  ...[...'ɑɡøɵđħŧⱥƀȼɇɉɍʉɏƶȷɓƃƅꞗɗɖƌ'].map((letter, i) => [letter, 'agoodhtabcejruyzjbbbbddd'[i]]),
  ...[...'ɾɽȴⱸƈꞓɦƞȵʋƫƭȶðȡꞵ'].map((letter, i) => [letter, 'rrlecchnnutttddb'[i]]),
]);
// The first of 26 letters in a circle, in a box, and of the letters flags are
// made of.
const [CIRCLED_A, BOXED_A, FLAG_A] = [0x1f150, 0x1f170, 0x1f1e6];

// Upright strokes: small L, i (a capital I is one by then), one, bar and
// exclamation mark; dotless i, the Latin and the Greek iota, i and l with a
// stroke; the Cyrillic i and palochka; the click letters; the bars used in
// formulas, tables and Hindi.
const LINE = /[il1|!¦ı\u0269\u03b9ɨłƚɫɬɭ\u2c61\ua749\u0456\u04cf\u01c0\u01c3\u0964\u2223\u2502\u2503\u2758\u2759\u275a]/g;
const TWO_LINES = /[\u01c1\u0965\u2016\u2225\u2551]/g;
// Zero, and the Cyrillic, Greek and Armenian o.
const ROUND = /[0\u043e\u03bf\u0585]/g;
// A Chinese or Korean stroke and circle that stand alone, not in a syllable.
const ASIAN_LINE = /[\u4e28\u1175]/g;
const ASIAN_ROUND = /[\u3007\u110b]/g;
const NOT_IN_A_WORD = /[^\p{L}\p{N}\p{M}]+/u;

// Control, zero-width, direction and unassigned characters, fillers that show
// as nothing (the empty braille cell is one), and every kind of line break.
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;

// Emoji and check marks: beside a name on the approve screen one reads as a
// sign from Cellarion that the add-on is checked. The copyright, registered and
// trade mark signs are pictographs in Unicode, but belong to names. Listed one
// by one: the check marks that are none there (some of them were, in older
// versions), and the root sign, which is typed for one.
const PICTOGRAPH = /(?![\u00a9\u00ae\u2122])[\p{Extended_Pictographic}\u2713\u{1f5f8}\u{1f5f9}\u{1fbb1}\u221a\u{10102}\u237b]/u;
// Signs that are typed for a check mark: the "or" of logic, and a Japanese letter that
// stands alone.
const LIKE_A_CHECK_MARK = /[\u2228\u22c1\u2335]|(?<![\p{L}\p{N}\p{M}])\u30ec(?![\p{L}\p{N}\p{M}])/u;
// More marks on one letter than any language writes: they run over the lines around it.
const PILED_MARKS = /\p{M}{4,}/u;

const LATIN = /\p{Script=Latin}/u;
// Alphabets that hold twins of Latin letters, and of one another's. A name wholly in one
// is fine.
const LOOK_LATIN = [/\p{Script=Cyrillic}/u, /\p{Script=Greek}/u, /\p{Script=Armenian}/u];
// Drawn as Latin capitals, nearly all of them, so also a whole name in one.
const DRAWN_LATIN = /[\p{Script=Cherokee}\p{Script=Lisu}\p{Script=Canadian_Aboriginal}]/u;
// What a word with a Latin letter in it may be made of. Chinese, Japanese and
// Korean are written together with Latin letters; what looks alike there is
// folded above.
const LATIN_WORD = /^[\p{Script=Latin}0-9\p{M}\p{Lm}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u;

// Where a mark on a letter is an accent or a reading aid. Elsewhere (Hindi,
// Thai, Japanese) it is a vowel or another sound, and part of the word.
const TAKES_ACCENTS = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Hebrew}\p{Script=Arabic}]/u;
// Marks that go on any letter, but for the two that make another sound in
// Japanese; and one mark typed more than once, which shows as one.
const ANY_LETTERS_MARK = /(?![\u3099\u309a])\p{Script=Inherited}/gu;
const REPEATED_MARK = /(\p{M})\1+/gu;

const MIN_LETTERS = 2;

const dropAccents = (text) => text.replace(/(\p{L}?)(\p{M}+)/gu, (_, letter, marks) => (
  letter && !TAKES_ACCENTS.test(letter) ? letter + marks.replace(ANY_LETTERS_MARK, '').replace(REPEATED_MARK, '$1') : letter));

const enclosed = (character, firsts) => {
  const code = character.codePointAt(0);
  const first = firsts.find((a) => code >= a && code < a + 26);
  return first && String.fromCharCode(97 + code - first);
};

function plainLetter(character) {
  // Letters by name, but apostrophes and small signs to the eye, and the line
  // that only stretches an Arabic word.
  if (/[\u02b0-\u02ff\u0640]/.test(character)) return '';
  return enclosed(character, [CIRCLED_A, BOXED_A, FLAG_A]) || DRAWN_AS.get(character) || character;
}

/** One width, lower case, no accents, and the plain letter for one drawn like it. */
function plain(text) {
  const wide = text.normalize('NFKC').replace(ASIAN_LINE, 'i').replace(ASIAN_ROUND, 'o');
  return [...dropAccents(wide.toLowerCase().normalize('NFD'))].map(plainLetter).join('');
}
const folded = (text) => plain(text).replace(LINE, 'i').replace(TWO_LINES, 'ii').replace(ROUND, 'o');
const lettersOf = (text) => text.split(NOT_IN_A_WORD).join('');

const pairs = (letters, plainOnes) => [...letters].map((letter, i) => [letter, plainOnes[i]]);
// Cyrillic and Greek letters that stand for a Latin one to the eye: the small and the
// capital ones, which are not always twins of the same letter.
const TWINS = new Map([...pairs('асерхуѕјԁгпвнкмтԛԝь', 'acepxysjdrnbhkmtqwb'), ...pairs('αενκρτυχηβγ', 'aevkptuxnby')]);
const CAPITAL_TWINS = new Map([
  ...pairs('\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0423\u0425\u0405\u0406\u0408\u051a\u051c\u04ae', 'abekmhopctyxsijqwy'),
  ...pairs('\u0391\u0392\u0395\u0396\u0397\u0399\u039a\u039c\u039d\u039f\u03a1\u03a4\u03a5\u03a7', 'abezhikmnoptyx'),
]);

/** A name wholly in Cyrillic or in Greek letters that all look like Latin ones, written in those. Any other name as it is. */
function inLatinLetters(text) {
  const bare = [...dropAccents(text.normalize('NFKC').normalize('NFD'))];
  const twins = bare.map((character) => {
    if (!/\p{L}/u.test(character)) return character;
    const twin = CAPITAL_TWINS.get(character) || TWINS.get(character) || folded(character);
    return /^[a-z]$/.test(twin) ? twin : null;
  });
  return LATIN.test(text) || twins.includes(null) ? text : twins.join('');
}

/**
 * The key of a name: equal for two names that look the same. Letters, digits
 * and the marks that are part of a word, whatever the alphabet. The strokes are
 * folded before the punctuation goes, because some of them are punctuation, and
 * after the accents, because an accent would hide the letter under it.
 */
const nameKey = (text) => lettersOf(folded(inLatinLetters(text)));

// What stands for a letter in our own names alone: Chinese and Japanese signs drawn like
// one, and the digits people write for one.
const FOR_A_LETTER = new Map([...pairs('口囗ロ工エ匚乚348', 'oooiicleab')]);
/** The text as a hurried eye reads it, for our own names alone. A Latin letter that is none of the 26 stands for any. */
const atAGlance = (text) => [...folded(text).replace(/ß/g, 'b')]
  .map((letter) => folded(TWINS.get(letter) || FOR_A_LETTER.get(letter) || letter))
  .map((letter) => (LATIN.test(letter) && !/^[a-z]+$/.test(letter) ? '?' : letter)).join('');

const OUR_APP = nameKey(DEJA_BU.name);
const RESERVED_KEYS = [nameKey('Cellarion'), OUR_APP];

// What joins words or stands around them, arrows too. Every other sign can stand for a
// letter: a star for an a.
const JOINS_WORDS = /[\p{Pd}\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Pc}&+=<>\u00d7\u2190-\u21ff/.,:;'"\u00b7\u2022\u00a9\u00ae\u2122]/gu;
const SIGN = /[^\p{L}\p{N}\p{M}?]/gu;
const SIGNS = /[^\p{L}\p{N}\p{M}?]+/gu;
const ANY = '*';
const WAYS_TO_READ_SIGNS = [(word) => word.replace(SIGNS, ''), (word) => word.replace(SIGN, ANY), (word) => word.replace(SIGNS, ANY)];

/**
 * Whether a name holds the one with this key, spaced out or not, also with signs for some
 * of its letters: a third of them at most, as more signs than that read as nothing. Not
 * when the letters only meet across a space from inside a word: Marcel Larionov is a
 * person. The German sharp s reads as a b here and nowhere else: in a key it would make
 * Weiß and Weib one name.
 */
function readsAs(text, key) {
  const isAt = (word, from) => {
    const part = [...word].slice(from, from + key.length);
    return part.length === key.length && part.filter((letter) => letter === ANY).length <= key.length / 3
      && part.every((letter, i) => letter === key[i] || letter === '?' || letter === ANY);
  };
  const words = atAGlance(text).split(/\s+/).map((word) => word.replace(JOINS_WORDS, ''));
  return WAYS_TO_READ_SIGNS.some((read) => {
    const asRead = words.map(read);
    return asRead.some((word, i) => [...word].some((_, from) => isAt(word, from)) || isAt(asRead.slice(i).join(''), 0));
  });
}

/** Whether a name reads as that of our own app. */
const readsAsOurApp = (text) => readsAs(text, OUR_APP);

/** Whether a text holds a character nobody sees, or a line break. */
const hasHiddenCharacters = (text) => HIDDEN.test(text);

function mixesAlphabets(text) {
  // A letter in a circle or a box belongs to no alphabet, but reads as Latin.
  const wide = [...text.normalize('NFKC')].map((c) => enclosed(c, [CIRCLED_A, BOXED_A]) || c).join('');
  if (DRAWN_LATIN.test(wide)) return true;
  if ([LATIN, ...LOOK_LATIN].filter((alphabet) => alphabet.test(wide)).length > 1) return true;
  return wide.split(NOT_IN_A_WORD).some((word) => LATIN.test(word) && !LATIN_WORD.test(word));
}

/**
 * What is wrong with a name, or null: 'characters' (hidden ones, an emoji or a
 * check mark, or alphabets mixed that look alike or stand in one word),
 * 'reserved' (reads as Cellarion or as our own app) or 'short' (fewer than two
 * letters or digits: "!!" and a flag name nobody).
 */
function nameProblem(text) {
  if (hasHiddenCharacters(text) || mixesAlphabets(text) || PILED_MARKS.test(text.normalize('NFD'))) return 'characters';
  // Before the emoji: some letters in a box are emoji, and they can spell it.
  if (RESERVED_KEYS.some((key) => readsAs(text, key))) return 'reserved';
  if (PICTOGRAPH.test(text) || LIKE_A_CHECK_MARK.test(text.normalize('NFKC'))) return 'characters';
  const letters = lettersOf(plain(text.replace(/\p{Regional_Indicator}/gu, '')));
  return [...letters].length < MIN_LETTERS ? 'short' : null;
}

module.exports = { nameKey, nameProblem, readsAsOurApp, hasHiddenCharacters };
