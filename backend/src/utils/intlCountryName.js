/**
 * A country's name in the reader's language, from the ICU data that ships
 * with Node (Intl.DisplayNames), looked up by its ISO 3166-1 alpha-2 code.
 *
 * Only for a country whose canonical name IS the country the code stands
 * for. England carries GB, whose name is "United Kingdom", so a lookup by
 * code would rename it "Storbritannia" or "Royaume-Uni". The check is the
 * English name: ICU's English name for the code must equal ours, or be one
 * of the older English names listed below for the same country.
 *
 * A stored translation always wins over this; the caller only asks when
 * there is none.
 */

// Our canonical name -> the code it stands for, where ICU's English name
// for that code is a newer one. Same country, different spelling.
const OLDER_ENGLISH_NAMES = {
  'Czech Republic': 'CZ',
  Turkey: 'TR',
};

// One formatter per language asked for. The language comes from a query
// string, so at the cap the map starts over rather than growing.
const namesFor = new Map(); // lang -> Intl.DisplayNames | null
const MAX_LANGUAGES = 32;

function displayNames(lang) {
  if (!namesFor.has(lang)) {
    if (namesFor.size >= MAX_LANGUAGES) namesFor.clear();
    // supportedLocalesOf stops a language ICU does not know from falling
    // back to the machine's own language, which would differ per server.
    const ok = Intl.DisplayNames.supportedLocalesOf([lang]).length > 0;
    namesFor.set(lang, ok ? new Intl.DisplayNames([lang], { type: 'region', fallback: 'none' }) : null);
  }
  return namesFor.get(lang);
}

/**
 * @param {{name?: string, code?: string}} country
 * @param {string} lang bare language tag, e.g. "nb"
 * @returns {string|null} the name, or null when ICU has none we can trust
 */
function intlCountryName(country, lang) {
  const code = country && typeof country.code === 'string' ? country.code.trim().toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(code) || !country.name || !lang || lang === 'en') return null;

  const english = displayNames('en');
  const sameCountry = english.of(code) === country.name || OLDER_ENGLISH_NAMES[country.name] === code;
  if (!sameCountry) return null;

  const names = displayNames(lang);
  const value = names ? names.of(code) : undefined;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

module.exports = { intlCountryName, MAX_LANGUAGES, _cachedLanguagesForTests: () => namesFor.size };
