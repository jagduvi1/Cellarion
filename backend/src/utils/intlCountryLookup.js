/**
 * A country's name in another language, read back to the country: the reverse
 * of utils/intlCountryName, from the same ICU data that ships with Node
 * (Intl.DisplayNames). That module shows a Norwegian reader "Østerrike" for
 * Austria; this one lets "Østerrike" in a country field mean Austria.
 *
 * It only widens what a COUNTRY FIELD accepts (a file's country column, a
 * label scan's country): several names are ordinary words elsewhere ("Viro",
 * "Chili", "Indie"). Never run free text, a producer or a region through it;
 * utils/normalize resolveCountryName has `intl: false` for those.
 *
 * The hand-kept aliases in utils/normalize stay the first answer; this index
 * is asked only for what they do not hold. A name is left out when
 *   - it is already an English name the mint gate knows, or one of the aliases;
 *   - two countries share it across these languages;
 *   - it folds to fewer than four letters ("Čad" becomes "cad");
 *   - it is in WINE_REGION_FIRST below.
 */

// A country's name in one language that a wine list means as a region.
// Spanish "Granada" is Grenada, and a DOP in Andalusia: in a file's origin
// column it is the DOP, which services/importCountry then places in Spain.
// Checked against the regions the taxonomy describes by the test beside this
// file. (Italian "Moldavia" stays Moldova: both readings are wine countries'
// own, and a country column names a country first.)
const WINE_REGION_FIRST = ['Granada'];

// The languages the app is read in, their neighbours, and the languages of
// the European wine countries. Latin script only: normalizeString drops every
// other script, which would leave an empty key.
const LANGUAGES = [
  'sv', 'nb', 'da', 'fi', 'et',
  'de', 'nl', 'fr', 'es', 'it', 'pt', 'ca',
  'pl', 'cs', 'sk', 'sl', 'hr', 'hu', 'ro',
];

const MIN_KEY_LENGTH = 4;

// How a name is typed on a keyboard without the letter. normalizeString
// strips an accent but deletes a letter that has none to strip (ß, ø, ł),
// and German and the Nordic languages also spell their vowels out in two
// letters: "Oesterreich", "Suedafrika".
const PLAIN_LETTERS = { 'ß': 'ss', 'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'ł': 'l', 'đ': 'd', 'ı': 'i' };
const TWO_LETTER_VOWELS = { 'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'ß': 'ss', 'å': 'aa', 'ø': 'oe', 'æ': 'ae' };

function respell(name, table) {
  return Array.from(name.toLowerCase(), (ch) => (table[ch] !== undefined ? table[ch] : ch)).join('');
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Build the index: normalized name in another language -> canonical English
 * country name. utils/normalize passes its own fold and tables in, so this
 * module needs nothing from it (normalize.js requires this file).
 *
 * @param {object} deps
 * @param {(s: string) => string} deps.normalizeString
 * @param {string[]} deps.countryNames  the English names the mint gate knows
 * @param {Object<string,string>} deps.aliases  normalized alias -> canonical name
 * @returns {Map<string, string>}
 */
function buildIntlCountryIndex({ normalizeString, countryNames, aliases }) {
  const known = new Map(countryNames.map((name) => [normalizeString(name), name]));
  const regionFirst = new Set(WINE_REGION_FIRST.map(normalizeString));
  const isTaken = (key) => known.has(key) || Object.hasOwn(aliases, key) || regionFirst.has(key);
  // Our name for the country ICU's English name stands for ("Czechia" is our
  // "Czech Republic"), or null for one the mint gate does not know.
  const canonicalFor = (englishName) => {
    const key = normalizeString(englishName);
    return (Object.hasOwn(aliases, key) ? aliases[key] : known.get(key)) || null;
  };

  const english = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const countries = []; // [code, canonical name]
  for (const a of LETTERS) {
    for (const b of LETTERS) {
      const name = english.of(a + b);
      const canonical = name ? canonicalFor(name) : null;
      if (canonical) countries.push([a + b, canonical]);
    }
  }

  const candidates = new Map(); // key -> Set of canonical names
  for (const lang of LANGUAGES) {
    // supportedLocalesOf stops a language this build of ICU lacks from
    // falling back to the machine's own language.
    if (Intl.DisplayNames.supportedLocalesOf([lang]).length === 0) continue;
    const names = new Intl.DisplayNames([lang], { type: 'region', fallback: 'none' });
    for (const [code, canonical] of countries) {
      const name = names.of(code);
      if (typeof name !== 'string' || !name.trim()) continue;
      for (const spelling of [name, respell(name, PLAIN_LETTERS), respell(name, TWO_LETTER_VOWELS)]) {
        const key = normalizeString(spelling);
        if (key.length < MIN_KEY_LENGTH || isTaken(key)) continue;
        if (!candidates.has(key)) candidates.set(key, new Set());
        candidates.get(key).add(canonical);
      }
    }
  }

  const index = new Map();
  for (const [key, owners] of candidates) {
    if (owners.size === 1) index.set(key, [...owners][0]);
  }
  return index;
}

/**
 * The look-up utils/normalize resolveCountryName asks after its aliases. The
 * index is built on the first question, not at load: it reads a few thousand
 * names out of ICU.
 *
 * @param {object} deps as buildIntlCountryIndex
 * @returns {(key: string) => string|undefined} normalized name -> canonical
 *   English country name
 */
function intlCountryLookup(deps) {
  let index = null;
  return (key) => {
    if (!index) {
      // A Node built without Intl reads no country name in another language;
      // the English names and the aliases still resolve before this look-up.
      try { index = buildIntlCountryIndex(deps); } catch { index = new Map(); }
    }
    return index.get(key);
  };
}

module.exports = { intlCountryLookup, buildIntlCountryIndex, LANGUAGES, MIN_KEY_LENGTH };
