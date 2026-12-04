const { SYNONYM_GROUPS, meiliSynonyms } = require('./searchSynonyms');

describe('search synonym groups', () => {
  test('every word is lower case, and no word belongs to two groups', () => {
    const seen = new Map();
    for (const group of SYNONYM_GROUPS) {
      expect(group.length).toBeGreaterThan(1);
      for (const word of group) {
        expect(word).toBe(word.toLowerCase().trim());
        // A word in two groups would join them through the back door.
        expect(seen.has(word)).toBe(false);
        seen.set(word, group);
      }
    }
  });

  test('the Meilisearch setting maps every word to the rest of its group, both ways', () => {
    const synonyms = meiliSynonyms([['saint', 'st'], ['tuscany', 'toscana', 'toskana']]);
    expect(synonyms).toEqual({
      saint: ['st'],
      st: ['saint'],
      tuscany: ['toscana', 'toskana'],
      toscana: ['tuscany', 'toskana'],
      toskana: ['tuscany', 'toscana'],
    });
  });

  test('the label abbreviations are there', () => {
    const synonyms = meiliSynonyms();
    expect(synonyms.ch).toContain('château');
    expect(synonyms.st).toContain('saint');
    expect(synonyms.piemonte).toContain('piedmont');
  });
});
