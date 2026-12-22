/**
 * utils/intlCountryLookup — a country's name in another language, read back
 * to the country.
 *
 * WHY THIS TEST EXISTS:
 * A file kept in German or Norwegian names its countries in that language,
 * and a country field that only reads English and a hand-kept alias list
 * refuses the row. ICU holds the names; this pins what is taken from it and
 * what is deliberately left out. Only names that have been stable in ICU for
 * years are asserted, so a newer Node does not turn the suite red.
 */
const { buildIntlCountryIndex, intlCountryLookup, LANGUAGES, MIN_KEY_LENGTH } = require('./intlCountryLookup');
const { normalizeString, resolveCountryName, isRecognizedCountry } = require('./normalize');
const { RECOGNIZED_COUNTRY_NAMES } = require('../data/countryNames');

const ALIASES = { czechia: 'Czech Republic', 'united kingdom': 'England', usa: 'United States' };
const build = (over = {}) => buildIntlCountryIndex({
  normalizeString, countryNames: RECOGNIZED_COUNTRY_NAMES, aliases: ALIASES, ...over,
});

describe('buildIntlCountryIndex', () => {
  const index = build();

  test('reads a country\'s name in the languages it covers', () => {
    expect(index.get('osterrike')).toBe('Austria');        // sv Österrike
    expect(index.get('allemagne')).toBe('Germany');        // fr
    expect(index.get('stati uniti')).toBe('United States'); // it
    expect(index.get('saksamaa')).toBe('Germany');         // et
    expect(index.get('hiszpania')).toBe('Spain');          // pl
  });

  test('a letter the keyboard lacks may be typed plain or spelled out in two', () => {
    expect(index.get('oesterreich')).toBe('Austria');      // de Österreich
    expect(index.get('suedafrika')).toBe('South Africa');  // de Südafrika
    expect(index.get('osterrike')).toBe(index.get('oesterrike'));
    expect(index.get('wlochy')).toBe('Italy');             // pl Włochy
  });

  test('the name is ours, not ICU\'s: an alias decides what a code stands for', () => {
    expect(index.get('tschechien')).toBe('Czech Republic');
    expect(index.get('royaumeuni')).toBe('England');
  });

  test('an English name or an alias is not repeated here: those are answered before', () => {
    expect(index.has('france')).toBe(false);
    expect(index.has('cabo verde')).toBe(false);
    expect(index.has('usa')).toBe(false);
  });

  test('a country the mint gate does not know is not offered under any name', () => {
    expect([...index.values()].every((name) => RECOGNIZED_COUNTRY_NAMES.includes(name))).toBe(true);
    expect(index.has('martinique')).toBe(false);
  });

  test('a name that folds to fewer than four letters is left out', () => {
    expect([...index.keys()].every((key) => key.length >= MIN_KEY_LENGTH)).toBe(true);
    expect(index.has('cad')).toBe(false); // cs/sk/sl/hr Čad
  });

  test('a name two countries share answers for neither', () => {
    // Every name folded to one key: all countries now share it.
    const shared = build({ normalizeString: (s) => (RECOGNIZED_COUNTRY_NAMES.includes(s) ? normalizeString(s) : 'samename') });
    expect(shared.size).toBe(0);
  });

  test('the Node this runs on ships every language in the list', () => {
    // A build with English-only ICU would leave the index empty and the
    // look-up silently off.
    expect(LANGUAGES.filter((lang) => Intl.DisplayNames.supportedLocalesOf([lang]).length === 0)).toEqual([]);
    expect(index.size).toBeGreaterThan(1000);
  });
});

describe('intlCountryLookup', () => {
  test('builds the index on the first question and keeps it', () => {
    const fold = jest.fn(normalizeString);
    const lookup = intlCountryLookup({ normalizeString: fold, countryNames: RECOGNIZED_COUNTRY_NAMES, aliases: ALIASES });
    expect(fold).not.toHaveBeenCalled();
    expect(lookup('allemagne')).toBe('Germany');
    const calls = fold.mock.calls.length;
    expect(lookup('nothing by this name')).toBeUndefined();
    expect(fold.mock.calls.length).toBe(calls);
  });

  test('on a Node without Intl.DisplayNames it reads no name in another language, and does not throw', () => {
    const real = Intl.DisplayNames;
    Intl.DisplayNames = undefined;
    try {
      const lookup = intlCountryLookup({ normalizeString, countryNames: RECOGNIZED_COUNTRY_NAMES, aliases: ALIASES });
      expect(lookup('allemagne')).toBeUndefined();
      expect(lookup('italia')).toBeUndefined();
    } finally {
      Intl.DisplayNames = real;
    }
  });
});

describe('resolveCountryName with the names ICU holds', () => {
  test.each([
    ['OESTERREICH', 'Austria'],
    ['Østerrike', 'Austria'],
    ['Stati Uniti', 'United States'],
    ['Bosnien und Herzegowina', 'Bosnia and Herzegovina'],
    ['Włochy', 'Italy'],
  ])('%s is %s', (typed, country) => {
    expect(resolveCountryName(typed)).toBe(country);
    expect(isRecognizedCountry(typed)).toBe(true);
  });

  test('an alias still answers first, and an English name is returned as typed', () => {
    expect(resolveCountryName('Tyskland')).toBe('Germany');
    expect(resolveCountryName('Cabo Verde')).toBe('Cabo Verde');
    expect(resolveCountryName(' Georgia ')).toBe('Georgia');
  });

  test('a region, a misread and a label word are still not countries', () => {
    for (const notACountry of ['BORDEAUX', 'Burgund', 'Espalda', 'Back label', 'Red']) {
      expect(isRecognizedCountry(notACountry)).toBe(false);
      expect(resolveCountryName(notACountry)).toBe(notACountry);
    }
  });

  test('"Granada" is the wine region, not the Spanish name for Grenada', () => {
    expect(isRecognizedCountry('Granada')).toBe(false);
    expect(isRecognizedCountry('Grenada')).toBe(true);
  });

  test('no region the taxonomy describes is read as a country', () => {
    // A hit here is a name to add to WINE_REGION_FIRST, or a region that
    // really is named after a country and belongs in this list of exceptions.
    const described = require('../data/taxonomy-descriptions/regions.json').map((region) => region.name);
    expect(described.length).toBeGreaterThan(100);
    expect(described.filter((name) => isRecognizedCountry(name))).toEqual([]);
  });
});

describe('intl: false — a value that is not in a country field', () => {
  test('keeps to the hand-kept names', () => {
    expect(resolveCountryName('Østerrike', { intl: false })).toBe('Østerrike');
    expect(isRecognizedCountry('Østerrike', { intl: false })).toBe(false);
    expect(isRecognizedCountry('Moldavia', { intl: false })).toBe(false);
    // In a country field the same value is Moldova.
    expect(resolveCountryName('Moldavia')).toBe('Moldova');
  });

  test('an alias and an English name answer either way', () => {
    expect(resolveCountryName('Tyskland', { intl: false })).toBe('Germany');
    expect(isRecognizedCountry('Spain', { intl: false })).toBe(true);
    expect(isRecognizedCountry('USA', { intl: false })).toBe(true);
  });
});
