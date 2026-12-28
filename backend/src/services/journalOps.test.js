/**
 * What services/journalOps.sanitizeEntry keeps of a pairing's tasting grid,
 * whichever way it comes in: with a tasting's saved notes
 * (services/tastingEntryOps.saveNotes) or sent back by an edit of the entry.
 */
jest.mock('../models/JournalEntry', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/User', () => ({}));
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('./audit', () => ({ logAudit: jest.fn() }));
jest.mock('./notifications', () => ({ createNotification: jest.fn() }));

const { sanitizeEntry } = require('./journalOps');

const EMPTY = { appearance: '', nose: '', sweetness: null, acidity: null, tannin: null, alcohol: null, body: null, intensity: null, finish: null };
const gridOf = (grid) => sanitizeEntry({ pairings: [{ wineName: 'Barolo', grid }] }).pairings[0].grid;

test('a pairing keeps a valid grid and drops one that is not', () => {
  expect(gridOf({ nose: '<b>roses</b>', acidity: 4 })).toEqual({ ...EMPTY, nose: 'roses', acidity: 4 });
  // As it comes back from the server, every field in it.
  expect(gridOf({ ...EMPTY, body: 2 })).toEqual({ ...EMPTY, body: 2 });
  for (const none of [undefined, null, EMPTY, {}, 'high', [4], { acidity: 6 }, { acidity: '4' }, { mood: 3 }, { nose: 'x'.repeat(161) }]) {
    expect([none, gridOf(none)]).toEqual([none, null]);
  }
  // The rest of the pairing is there all the same.
  expect(sanitizeEntry({ pairings: [{ wineName: 'Barolo', notes: 'fine', grid: { acidity: 9 } }] }).pairings[0]).toMatchObject({ wineName: 'Barolo', notes: 'fine', grid: null });
});
