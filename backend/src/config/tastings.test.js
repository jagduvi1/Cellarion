const { letterAt, MODES, KEY_HOLDERS, KEY_HOLDERS_BY_MODE, keyHoldersFor, LIMITS, GROUP, COPIED_SETTINGS, RATE } = require('./tastings');
const Tasting = require('../models/Tasting');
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

  test('where the host fills the flight, only a double-blind tasting takes the key from them', () => {
    expect(KEY_HOLDERS_BY_MODE.double_blind).not.toContain('host');
    for (const mode of ['open', 'semi_blind', 'blind']) expect(KEY_HOLDERS_BY_MODE[mode]).toEqual(['host']);
    for (const mode of MODES) expect(keyHoldersFor(mode)).toEqual(KEY_HOLDERS_BY_MODE[mode]);
  });

  test('where each taster brings a bottle nobody holds the key, whatever the mode, unless the wines are open', () => {
    for (const mode of ['semi_blind', 'blind', 'double_blind']) expect(keyHoldersFor(mode, true)).toEqual(['bringers']);
    expect(keyHoldersFor('open', true)).toEqual(['host']);
    expect(KEY_HOLDERS).toContain('bringers');
    for (const mode of MODES) expect(keyHoldersFor(mode, false)).not.toContain('bringers');
  });
});

describe('limits', () => {
  test('a note with its score in front fits a journal pairing, and a full flight fits two journal entries', () => {
    // services/tastingEntryOps.saveNotes writes "<score>/<scale> — <note>" into a pairing's 500 characters.
    expect('100/100 — '.length + LIMITS.note).toBeLessThanOrEqual(500);
    expect(LIMITS.wines).toBeLessThanOrEqual(2 * MAX_PAIRINGS);
  });
});

describe('groups', () => {
  test('the whole of the largest group fits at a table, with room for guests beside it, and one day\'s invitations fill it', () => {
    expect(LIMITS.groupMembers).toBeLessThanOrEqual(LIMITS.tasters * 2 / 3);
    expect(LIMITS.invitesPerDay).toBeGreaterThanOrEqual(LIMITS.groupMembers - 1);
    expect(GROUP.statTastings).toBeLessThanOrEqual(GROUP.maxTastings);
  });

  test('a tasting takes over how another one runs: settings it has, and never what the evening was, when, where or with whom', () => {
    for (const key of COPIED_SETTINGS) expect([key, Boolean(Tasting.schema.path(key))]).toEqual([key, true]);
    for (const key of ['name', 'date', 'place', 'theme', 'host', 'group', 'wines', 'tasters', 'entries', 'joinCode', 'joinOpen', 'status']) expect(COPIED_SETTINGS).not.toContain(key);
  });
});

describe('the request ceilings', () => {
  // A screen on a running tasting asks every four seconds (frontend hooks/useTasting POLL_MS.running).
  const POLLS = RATE.windowMs / 4000;

  test('the largest table there can be, all on one address, stays under the address ceiling', () => {
    // Everybody polling for the whole window and spending their whole write
    // budget, and the host typing in what the tasters on paper wrote.
    expect(RATE.perAddress).toBeGreaterThanOrEqual(LIMITS.tasters * (POLLS + RATE.writesPerPerson) + RATE.paperWritesPerHost);
    // One taster alone is never stopped by the address before their own budgets.
    expect(RATE.readsPerPerson).toBeGreaterThanOrEqual(POLLS);
    expect(RATE.perAddress).toBeGreaterThan(RATE.readsPerPerson + RATE.writesPerPerson);
  });

  test('a full table gets in through one address: every seat may look at the link and join, twice over', () => {
    expect(RATE.joinsPerAddress).toBeGreaterThanOrEqual(2 * 2 * LIMITS.tasters);
  });

  test('a day\'s invitations are 60: enough to fill the largest table once', () => {
    expect(LIMITS.invitesPerDay).toBe(60);
    expect(LIMITS.invitesPerDay).toBeGreaterThanOrEqual(LIMITS.tasters - 1);
  });
});
