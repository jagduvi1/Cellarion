/**
 * Display names kept as one JSON file per language, for Weblate.
 *
 *   src/locales/<lang>/<kind>.json   { "<canonical English name>": "<name>" }
 *
 * The English file is the template: every key maps to itself. Weblate reads
 * it as a monolingual "JSON file" component (flat, so a dot in a name is not
 * read as nesting) and writes the other languages beside it. A key that is
 * missing or empty in a language means "no name in this language", and the
 * reader sees the canonical name, as today.
 *
 * The files are read once, when this module is first required. They change
 * only with a release, the same as the app's own translations.
 */
const fs = require('fs');
const path = require('path');
const { baseLanguage } = require('./localizedName');
const { normalizeString } = require('./normalize');

const LOCALES = path.join(__dirname, '..', 'locales');
const loaded = new Map(); // kind -> { lang: { name: value } }
const canonicalByKey = new Map(); // kind -> Map(folded name -> canonical name, or null when two share it)

function readKind(kind) {
  const byLang = {};
  let langs = [];
  try { langs = fs.readdirSync(LOCALES); } catch { return byLang; }
  for (const lang of langs) {
    if (lang === 'en' || baseLanguage(lang) !== lang) continue;
    const file = path.join(LOCALES, lang, `${kind}.json`);
    if (!fs.existsSync(file)) continue;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const names = {};
    for (const [name, value] of Object.entries(raw)) {
      if (typeof value !== 'string') continue;
      const trimmed = value.trim();
      // An empty value is how Weblate writes "not translated yet", and a
      // value equal to the name says nothing a reader would not see anyway.
      if (trimmed && trimmed !== name) names[name] = trimmed;
    }
    byLang[lang] = names;
  }
  return byLang;
}

/**
 * Every name the files hold for one kind in one language.
 *
 * @param {string} kind e.g. "regions"
 * @param {string} lang bare language tag, e.g. "nb"
 * @returns {Object<string,string>} canonical name -> name in this language
 */
function namesFromFiles(kind, lang) {
  if (!loaded.has(kind)) loaded.set(kind, readKind(kind));
  return loaded.get(kind)[lang] || {};
}

/**
 * The other direction: the canonical name behind a name in any of the files'
 * languages. A reader who is shown "Sizilien" may type "Sizilien", so what
 * the files give out is also accepted on the way in (services/importCountry).
 * Case and accents do not matter. A name two canonical names share in
 * different languages answers nothing.
 *
 * @param {string} kind e.g. "regions"
 * @param {string} name as typed, e.g. "SIZILIEN"
 * @returns {string|null} the canonical name, e.g. "Sicily"
 */
function canonicalNameFromFiles(kind, name) {
  if (!canonicalByKey.has(kind)) {
    if (!loaded.has(kind)) loaded.set(kind, readKind(kind));
    const index = new Map();
    for (const names of Object.values(loaded.get(kind))) {
      for (const [canonical, value] of Object.entries(names)) {
        const key = normalizeString(value);
        if (!key) continue;
        index.set(key, index.has(key) && index.get(key) !== canonical ? null : canonical);
      }
    }
    canonicalByKey.set(kind, index);
  }
  const key = typeof name === 'string' ? normalizeString(name) : '';
  return (key && canonicalByKey.get(kind).get(key)) || null;
}

module.exports = { namesFromFiles, canonicalNameFromFiles };
