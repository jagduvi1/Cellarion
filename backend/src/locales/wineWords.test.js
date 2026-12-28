/**
 * src/locales/<lang>/flavours.json and pairings.json, checked as data: the words
 * of the registry's tasting profiles in other languages (services/wineTexts).
 *
 * Weblate reads the English file as the template and writes the others. What a
 * wrong file would do is not seen in review: a key that is not in lower case is
 * never found, one the template lacks is never offered to a translator.
 */
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const langs = fs.readdirSync(DIR).filter((d) => fs.existsSync(path.join(DIR, d, 'flavours.json')) || fs.existsSync(path.join(DIR, d, 'pairings.json')));

describe.each(['flavours', 'pairings'])('%s.json', (kind) => {
  const file = (lang) => path.join(DIR, lang, `${kind}.json`);
  const read = (lang) => (fs.existsSync(file(lang)) ? JSON.parse(fs.readFileSync(file(lang), 'utf8')) : {});
  const en = read('en');

  test('the English template maps every word to itself', () => {
    expect(Object.keys(en).length).toBeGreaterThan(300);
    expect(Object.entries(en).filter(([k, v]) => k !== v)).toEqual([]);
  });

  test('every word is written as it is looked up: lower case, trimmed, with a straight apostrophe', () => {
    expect(Object.keys(en).filter((k) => k !== k.trim().toLowerCase().replace(/’/g, "'"))).toEqual([]);
  });

  test.each(langs.filter((l) => l !== 'en'))('%s has only words the template has', (lang) => {
    expect(Object.keys(read(lang)).filter((k) => !(k in en))).toEqual([]);
  });

  test.each(langs.filter((l) => l !== 'en'))('%s: each is a short text that fits a chip', (lang) => {
    const odd = Object.entries(read(lang)).filter(([, v]) => typeof v !== 'string' || v.length > 60 || /[<>{}\n]|https?:/.test(v));
    expect(odd).toEqual([]);
  });

  test('every file is written the way Weblate writes it: two spaces and a newline', () => {
    for (const lang of langs.filter((l) => fs.existsSync(file(l)))) {
      const text = fs.readFileSync(file(lang), 'utf8');
      expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
    }
  });
});
