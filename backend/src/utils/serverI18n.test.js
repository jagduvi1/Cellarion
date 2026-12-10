/**
 * utils/serverI18n: the texts the server writes for a member, in the member's
 * language.
 *
 * WHY THIS TEST EXISTS:
 * Notifications are written once on the server and shown as stored by the
 * bell, push, the token API and MCP. A wrong language, a bare key or an
 * HTML-escaped wine name would reach all four at once, and the notification
 * keeps it until it expires.
 */
const fs = require('fs');
const path = require('path');
const { createServerI18n, loadResources, LOCALES_DIR, tFor } = require('./serverI18n');
const { formatArrivalMonth } = require('./onOrder');

const en = loadResources().en;
// A test language with ONE key translated: the rest must come from English.
const nb = { server: { notifications: { drinkWindow: { peak: { title: 'På topp (test)' } } } } };
const { tFor: tTest, resolve, localeFor } = createServerI18n({ en, nb });

describe('language of the recipient', () => {
  test('a translated key comes in that language', () => {
    expect(tTest('nb')('notifications.drinkWindow.peak.title')).toBe('På topp (test)');
  });

  test('a key the language has not translated falls back to English, not to the key', () => {
    expect(tTest('nb')('notifications.drinkWindow.peak.message', { wine: 'Barolo 2015' }))
      .toBe('Barolo 2015 has entered its peak drinking window — time to enjoy it!');
  });

  test('an empty string, as Weblate writes for a form nobody translated, is never the text', () => {
    const fr = { server: { notifications: { drinkWindow: { peakGroup: {
      title_one: '{{count}} vin à son apogée', title_many: '', title_other: '{{count}} vins à leur apogée',
    }, peak: { title: '' } } } } };
    const { tFor: tFr } = createServerI18n({ en, fr });
    // An empty string takes the English.
    expect(tFr('fr')('notifications.drinkWindow.peak.title')).toBe('At peak maturity');
    // An empty plural form (French "many" covers 1 000 000) takes the language's own _other.
    expect(tFr('fr')('notifications.drinkWindow.peakGroup.title', { count: 1000000 })).toBe('1000000 vins à leur apogée');
    expect(tFr('fr')('notifications.drinkWindow.peakGroup.title', { count: 4 })).toBe('4 vins à leur apogée');
  });

  test.each([
    ['nb-NO', 'nb'],
    ['nb_NO', 'nb'],
    ['no', 'nb'],
    ['nn', 'nb'],
    ['fi', 'en'],
    ['', 'en'],
    [undefined, 'en'],
    [null, 'en'],
  ])('%p is written in %p', (language, code) => {
    expect(resolve(language)).toBe(code);
  });
});

describe('the locale for dates in the text', () => {
  const TRANSLATED = 'notifications.drinkWindow.peak.title';
  const UNTRANSLATED = 'notifications.arrival.single.message';

  test.each([
    ['nb', TRANSLATED, 'nb'],
    ['nb-NO', TRANSLATED, 'nb'],
    ['en', TRANSLATED, 'en-GB'],
    ['fi', TRANSLATED, 'en-GB'],
  ])('%p, %p: %p, the language the text is written in', (language, key, locale) => {
    expect(localeFor(language, key)).toBe(locale);
  });

  test('a key the language has not translated: English text, so an English month', () => {
    expect(localeFor('nb', UNTRANSLATED)).toBe('en-GB');
    expect(tTest('nb')(UNTRANSLATED, { wine: 'Rioja 2020', month: formatArrivalMonth('2026-03-01', localeFor('nb', UNTRANSLATED)) }))
      .toMatch(/^Rioja 2020 was expected in March 2026\./);
  });
});

describe('the text', () => {
  test('plurals follow the count', () => {
    const t = tFor('en');
    expect(t('notifications.drinkWindow.peakGroup.title', { count: 1 })).toBe('1 wine at peak maturity');
    expect(t('notifications.drinkWindow.peakGroup.title', { count: 4 })).toBe('4 wines at peak maturity');
  });

  test('a wine name is stored as written, not HTML-escaped', () => {
    expect(tFor('en')('notifications.drinkWindow.past.message', { wine: "Château d'Yquem & Co <1> 2001" }))
      .toBe("Château d'Yquem & Co <1> 2001 has passed its drinking window — drink soon if at all.");
  });
});

describe('the string files', () => {
  const flatten = (obj, prefix = '') => Object.entries(obj).flatMap(([k, v]) =>
    (v && typeof v === 'object' ? flatten(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
  // A plural key is the same string in every language, whatever forms it has
  // (English _one/_other, Polish _few/_many …).
  const base = (key) => key.replace(/_(zero|one|two|few|many|other)$/, '');
  const enKeys = new Set(flatten(en.server).map(base));

  const languages = fs.readdirSync(LOCALES_DIR)
    .filter((code) => fs.existsSync(path.join(LOCALES_DIR, code, 'server.json')));

  test('English is there', () => {
    expect(languages).toContain('en');
  });

  // Weblate adds a language with English's keys; a key English lost would
  // never be shown and only cost translators work.
  test('no other language has a key English lacks', () => {
    const orphans = languages.filter((code) => code !== 'en').flatMap((code) =>
      flatten(JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, code, 'server.json'), 'utf8')))
        .filter((k) => !enKeys.has(base(k)))
        .map((k) => `${code}: ${k}`));
    expect(orphans).toEqual([]);
  });

  test('every English value is a non-empty string', () => {
    const values = (obj) => Object.values(obj).flatMap((v) => (v && typeof v === 'object' ? values(v) : [v]));
    for (const v of values(en.server)) expect(typeof v === 'string' && v.trim().length > 0).toBe(true);
  });
});
