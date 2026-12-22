const { letterAt, MODES, KEY_HOLDERS, KEY_HOLDERS_BY_MODE, LIMITS } = require('./tastings');
const { MAX_PAIRINGS } = require('../services/journalOps');

describe('letterAt', () => {
  test('A to Z, then AA, AB …', () => {
    expect([0, 1, 25, 26, 27, 51, 52].map(letterAt)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA']);
  });

  test('every wine a full tasting can hold gets a letter of its own', () => {
    const letters = Array.from({ length: LIMITS.wines }, (_, i) => letterAt(i));
    expect(new Set(letters).size).toBe(LIMITS.wines);
    expect(letters.every((letter) => /^[A-Z]{1,2}$/.test(letter))).toBe(true);
  });
});

describe('modes and key holders', () => {
  test('every mode names who may hold its key, from the known holders', () => {
    expect(Object.keys(KEY_HOLDERS_BY_MODE).sort()).toEqual([...MODES].sort());
    for (const holders of Object.values(KEY_HOLDERS_BY_MODE)) {
      expect(holders.length).toBeGreaterThan(0);
      expect(holders.every((holder) => KEY_HOLDERS.includes(holder))).toBe(true);
    }
  });

  test('only a double-blind tasting takes the key from the host', () => {
    expect(KEY_HOLDERS_BY_MODE.double_blind).not.toContain('host');
    for (const mode of ['open', 'semi_blind', 'blind']) expect(KEY_HOLDERS_BY_MODE[mode]).toEqual(['host']);
  });
});

describe('limits', () => {
  test('a note with its score in front fits a journal pairing, and a full flight fits two journal entries', () => {
    // services/tastingEntryOps.saveNotes writes "<score>/<scale> — <note>" into a pairing's 500 characters.
    expect('100/100 — '.length + LIMITS.note).toBeLessThanOrEqual(500);
    expect(LIMITS.wines).toBeLessThanOrEqual(2 * MAX_PAIRINGS);
  });
});
