/**
 * The ISO 3166-1 alpha-2 code of a country, from its name, out of the ICU data that
 * ships with Node (Intl.DisplayNames). A country without a code is left out of the
 * world map (frontend WorldMapChart, YearWorldMap) and has no name in the reader's
 * language (utils/intlCountryName), so models/Country fills the code in on every save
 * and services/countryCodeBackfill for the rows that are there.
 *
 * The registry's own names decide, through utils/normalize resolveCountryName:
 * "Czechia" is our "Czech Republic", and GB is our "England". Scotland and Wales have
 * no code of their own and get none, because the map has one shape for the four.
 */
const { normalizeString, resolveCountryName } = require('./normalize');

// Where ICU's English name is another one than ours, beyond "&" for "and" and "St." for "Saint".
const OTHER_NAMES = Object.freeze({
  Burma: 'MM', 'Cabo Verde': 'CV', Congo: 'CG', 'Democratic Republic of the Congo': 'CD', 'East Timor': 'TL', 'Hong Kong': 'HK',
  'Ivory Coast': 'CI', Macau: 'MO', Myanmar: 'MM', Palestine: 'PS', 'Republic of the Congo': 'CG',
  'Saint Vincent and the Grenadines': 'VC', Swaziland: 'SZ',
});

const LETTERS = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
const keyOf = (name) => normalizeString(resolveCountryName(name));

// ICU also answers for codes that were withdrawn or stand for another one ("UK").
const isCurrent = (code) => new Intl.Locale('und', { region: code }).region === code;

function buildIndex() {
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const index = new Map(Object.entries(OTHER_NAMES).map(([name, code]) => [keyOf(name), code]));
  for (const code of LETTERS.flatMap((a) => LETTERS.map((b) => a + b))) {
    const name = isCurrent(code) ? names.of(code) : undefined;
    if (name) index.set(keyOf(name.replace(' & ', ' and ').replace(/^St\. /, 'Saint ')), code);
  }
  return index;
}

let index = null;

/** The code, or null for a name that stands for no country with one. */
function countryCodeOf(name) {
  if (typeof name !== 'string' || !name.trim()) return null;
  // A Node built without Intl knows no code; the country is stored without one.
  if (!index) try { index = buildIndex(); } catch { index = new Map(); }
  return index.get(keyOf(name)) || null;
}

module.exports = { countryCodeOf };
