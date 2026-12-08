const { intlCountryName, MAX_LANGUAGES, _cachedLanguagesForTests } = require('./intlCountryName');

const icu = (lang, code) => new Intl.DisplayNames([lang], { type: 'region' }).of(code);

describe('intlCountryName', () => {
  test.each(['nb', 'nl', 'et', 'es', 'fr', 'de', 'sv'])('names France in %s', (lang) => {
    expect(intlCountryName({ name: 'France', code: 'FR' }, lang)).toBe(icu(lang, 'FR'));
  });

  test('Node has full ICU: Norwegian, Dutch and Estonian are real names', () => {
    expect(intlCountryName({ name: 'Germany', code: 'DE' }, 'nb')).toBe('Tyskland');
    expect(intlCountryName({ name: 'Germany', code: 'DE' }, 'nl')).toBe('Duitsland');
    expect(intlCountryName({ name: 'Germany', code: 'DE' }, 'et')).toBe('Saksamaa');
  });

  test.each(['England', 'Scotland', 'Wales'])('%s keeps its own name: GB is the United Kingdom', (name) => {
    expect(intlCountryName({ name, code: 'GB' }, 'nb')).toBeNull();
    expect(intlCountryName({ name, code: 'GB' }, 'fr')).toBeNull();
  });

  test('the United Kingdom itself does take its name from GB', () => {
    expect(intlCountryName({ name: 'United Kingdom', code: 'GB' }, 'nb')).toBe(icu('nb', 'GB'));
  });

  test('an English name ICU does not use is not guessed at', () => {
    expect(intlCountryName({ name: 'Macedonia', code: 'MK' }, 'nb')).toBeNull();
    expect(intlCountryName({ name: 'Ivory Coast', code: 'CI' }, 'nb')).toBeNull();
  });

  test('an older English name of the same country is accepted', () => {
    expect(intlCountryName({ name: 'Czech Republic', code: 'CZ' }, 'nb')).toBe(icu('nb', 'CZ'));
    expect(intlCountryName({ name: 'Turkey', code: 'TR' }, 'de')).toBe(icu('de', 'TR'));
  });

  test.each([
    [{ name: 'Unknown' }, 'no code'],
    [{ name: 'France', code: '' }, 'an empty code'],
    [{ name: 'France', code: 'FRA' }, 'a three-letter code'],
    [{ name: 'France', code: 'FR' }, 'English, the canonical language', 'en'],
  ])('%p gives null (%s)', (country, _why, lang = 'nb') => {
    expect(intlCountryName(country, lang)).toBeNull();
  });

  test('a language ICU does not know gives null, not the machine language', () => {
    expect(intlCountryName({ name: 'France', code: 'FR' }, 'qq')).toBeNull();
  });

  test('however many languages are asked for, at most MAX_LANGUAGES formatters are kept', () => {
    const tags = Array.from({ length: MAX_LANGUAGES * 3 }, (_, i) => `q${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`);
    for (const lang of tags) {
      intlCountryName({ name: 'France', code: 'FR' }, lang);
      expect(_cachedLanguagesForTests()).toBeLessThanOrEqual(MAX_LANGUAGES);
    }
    // Starting over loses nothing: a known language still gets its name.
    expect(intlCountryName({ name: 'France', code: 'FR' }, 'nb')).toBe(icu('nb', 'FR'));
  });
});
