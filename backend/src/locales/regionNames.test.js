/**
 * src/locales/<lang>/regions.json, checked as data.
 *
 * Weblate reads the English file as the template and writes the others. A
 * wrong name here is hard to see in review, so the properties that can be
 * checked mechanically are checked: the shape Weblate needs, and that every
 * name is one the admin endpoint would also accept.
 */
const fs = require('fs');
const path = require('path');
const { sanitizeTranslations } = require('../utils/localizedName');
const { namesFromFiles, canonicalNameFromFiles } = require('../utils/nameFiles');

const DIR = __dirname;
const read = (lang) => JSON.parse(fs.readFileSync(path.join(DIR, lang, 'regions.json'), 'utf8'));
const langs = fs.readdirSync(DIR).filter((d) => fs.existsSync(path.join(DIR, d, 'regions.json')));
const en = read('en');

describe('regions.json', () => {
  test('the English template maps every name to itself', () => {
    expect(Object.entries(en).filter(([k, v]) => k !== v)).toEqual([]);
  });

  test.each(langs.filter((l) => l !== 'en'))('%s has only names the template has', (lang) => {
    expect(Object.keys(read(lang)).filter((k) => !(k in en))).toEqual([]);
  });

  test.each(langs.filter((l) => l !== 'en'))('%s passes the admin endpoint validation', (lang) => {
    for (const value of Object.values(read(lang))) {
      const parsed = sanitizeTranslations({ [lang]: value });
      expect(parsed.ok ? null : `${lang}: ${parsed.error}`).toBeNull();
    }
  });

  test('every file is written the way Weblate writes it: two spaces and a newline', () => {
    for (const lang of langs) {
      const text = fs.readFileSync(path.join(DIR, lang, 'regions.json'), 'utf8');
      expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
    }
  });
});

describe('namesFromFiles', () => {
  test('gives the names of one language', () => {
    expect(namesFromFiles('regions', 'fr')['Rhône Valley']).toBe('Vallée du Rhône');
    expect(namesFromFiles('regions', 'sv').Burgundy).toBe('Bourgogne');
  });

  test('English, a language with no file and a kind with no file give nothing', () => {
    expect(namesFromFiles('regions', 'en')).toEqual({});
    expect(namesFromFiles('regions', 'qq')).toEqual({});
    expect(namesFromFiles('nothing-by-this-name', 'fr')).toEqual({});
  });
});

describe('canonicalNameFromFiles', () => {
  test('reads a name in any of the languages back to the canonical name', () => {
    expect(canonicalNameFromFiles('regions', 'Burgund')).toBe('Burgundy');
    expect(canonicalNameFromFiles('regions', 'Bourgogne')).toBe('Burgundy');
    expect(canonicalNameFromFiles('regions', 'Sizilien')).toBe('Sicily');
  });

  test('case and accents do not matter', () => {
    expect(canonicalNameFromFiles('regions', 'SIZILIEN')).toBe('Sicily');
    expect(canonicalNameFromFiles('regions', 'Sudliche Rhone')).toBe('Southern Rhône');
  });

  test('a canonical name, an unknown name and no name give nothing', () => {
    expect(canonicalNameFromFiles('regions', 'Bordeaux')).toBeNull();
    expect(canonicalNameFromFiles('regions', 'Nowhere')).toBeNull();
    expect(canonicalNameFromFiles('regions', '')).toBeNull();
    expect(canonicalNameFromFiles('regions', null)).toBeNull();
    expect(canonicalNameFromFiles('nothing-by-this-name', 'Burgund')).toBeNull();
  });

  test('no name in the files stands for two regions', () => {
    const owners = new Map();
    for (const lang of langs.filter((l) => l !== 'en')) {
      for (const [canonical, value] of Object.entries(namesFromFiles('regions', lang))) {
        const key = value.toLowerCase();
        owners.set(key, (owners.get(key) || new Set()).add(canonical));
      }
    }
    expect([...owners].filter(([, set]) => set.size > 1).map(([key]) => key)).toEqual([]);
  });
});
