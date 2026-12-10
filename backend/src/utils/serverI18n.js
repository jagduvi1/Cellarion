/**
 * Texts the server writes for a member: notifications (bell, push, the token
 * API and MCP all show the same stored title and message), later emails.
 *
 * Written once, when the notification is made, in the RECIPIENT's
 * preferences.language, so every surface shows the same words from one set of
 * strings. The strings live in src/locales/<code>/server.json, i18next JSON
 * with _one/_other plurals, translated in Weblate like the frontend's
 * translation.json. The backend image is built from ./backend alone, so these
 * files cannot be shared with the frontend.
 *
 * English is the fallback per key: a half-translated language still gives a
 * whole sentence for every notification. Admin-only texts stay English and do
 * not go through here.
 */
const fs = require('fs');
const path = require('path');
const i18next = require('i18next');

const LOCALES_DIR = path.join(__dirname, '..', 'locales');
const FALLBACK = 'en';

// Many Norwegian phones and browsers send the macrolanguage `no`, and Nynorsk
// readers read Bokmål far more easily than English (the frontend's
// LANGUAGE_ALIASES). Only a fallback: a directory of their own wins.
const LANGUAGE_ALIASES = { no: 'nb', nn: 'nb' };

const baseOf = (lng) => String(lng || '').split(/[-_]/)[0];

// Discovered, not listed: a language is served the moment Weblate adds its
// folder, with no code change.
function loadResources(dir = LOCALES_DIR) {
  const resources = {};
  for (const code of fs.readdirSync(dir)) {
    const file = path.join(dir, code, 'server.json');
    if (!fs.existsSync(file)) continue;
    resources[code] = { server: JSON.parse(fs.readFileSync(file, 'utf8')) };
  }
  return resources;
}

function createServerI18n(resources = loadResources()) {
  const instance = i18next.createInstance();
  instance.init({
    resources,
    ns: ['server'],
    defaultNS: 'server',
    fallbackLng: FALLBACK,
    // Synchronous: the resources are in memory, and a notification made in
    // the first tick after start must not come out as bare keys.
    initAsync: false,
    // Stored as plain text and shown as text by the app, push and API: HTML
    // escaping would store "Château d&#39;Yquem".
    interpolation: { escapeValue: false },
    returnNull: false,
    // Weblate can write "" for a string or a plural form nobody has
    // translated yet (a French _many, say). An empty title is never right:
    // "" reads as "not translated", so a plural form takes the language's own
    // _other and anything else the English.
    returnEmptyString: false,
  });
  const codes = Object.keys(resources);

  // The locale directory that answers for a language tag: exact, then the
  // base subtag (nb-NO → nb), then an alias, else English.
  function resolve(language) {
    const tag = String(language || '');
    if (codes.includes(tag)) return tag;
    const base = baseOf(tag);
    if (codes.includes(base)) return base;
    const alias = LANGUAGE_ALIASES[base.toLowerCase()];
    if (alias && codes.includes(alias)) return alias;
    return FALLBACK;
  }

  return {
    resolve,
    /** A t() for one recipient's preferences.language. */
    tFor: (language) => instance.getFixedT(resolve(language), 'server'),
    // The locale for dates and numbers inside the text of one key: the
    // language that text is written in. A key the language has not
    // translated comes out in English (fallback per key), so its date is
    // English too, and an English sentence never carries a Norwegian month.
    // Pass the exact stored key (with _one/_other for a plural). English
    // keeps en-GB, as the server wrote before ("March 2027").
    localeFor: (language, key) => {
      const code = resolve(language);
      if (code === FALLBACK) return 'en-GB';
      const own = instance.getResource(code, 'server', key);
      return typeof own === 'string' && own !== '' ? code : 'en-GB';
    },
  };
}

const shared = createServerI18n();

module.exports = {
  tFor: shared.tFor,
  localeFor: shared.localeFor,
  createServerI18n,
  loadResources,
  LOCALES_DIR,
};
