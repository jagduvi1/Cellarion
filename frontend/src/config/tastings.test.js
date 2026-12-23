/**
 * The words and limits of a tasting are the same on the screen and on the
 * server.
 *
 * WHY THIS TEST EXISTS:
 * The server decides what a tasting may be (backend/src/config/tastings.js);
 * the screens offer the choices from a copy (config/tastings). A mode the
 * setup screen offers and the server refuses, or a note field longer than
 * the server stores, would only show at a table. This reads the backend
 * file as it is and fails when the two differ. It lives on this side because
 * Vite reads the backend's CommonJS file without help, while Jest on the
 * backend cannot load this ES module.
 */
import backend from '../../../backend/src/config/tastings.js';
import { MODES, KEY_HOLDERS_BY_MODE, keyHoldersFor, METHODS, SCALES, REVEAL_STEPS, LIMITS, SCORE_STEP, GUESS_FIELDS, GUESS_POINTS, GRID_FIELDS, GRID_TEXTS, GRID_LEVELS, GRID_STEPS, entryDone, letterAt } from './tastings';
import { SCALE_META } from '../utils/ratingUtils';

test('the same modes, each with the same choice of key holder', () => {
  expect(MODES).toEqual([...backend.MODES]);
  expect(KEY_HOLDERS_BY_MODE).toEqual(JSON.parse(JSON.stringify(backend.KEY_HOLDERS_BY_MODE)));
  // And where each taster brings a bottle, the same lack of one.
  for (const mode of MODES) for (const bring of [false, true]) expect(keyHoldersFor(mode, bring)).toEqual([...backend.keyHoldersFor(mode, bring)]);
});

test('the same scales and reveal steps', () => {
  expect([...SCALES].sort()).toEqual([...backend.SCALES].sort());
  expect(REVEAL_STEPS).toEqual([...backend.REVEAL_STEPS]);
});

test('the same ways to judge the wines', () => {
  expect(METHODS).toEqual([...backend.METHODS]);
});

test('the same things to guess, for the same points', () => {
  expect(GUESS_FIELDS).toEqual([...backend.GUESS_FIELDS]);
  expect(GUESS_POINTS).toEqual({ ...backend.GUESS_POINTS });
});

test('the same grid fields, step names and limits', () => {
  expect([GRID_FIELDS, GRID_TEXTS, GRID_LEVELS]).toEqual([[...backend.GRID_FIELDS], [...backend.GRID_TEXTS], [...backend.GRID_LEVELS]]);
  expect(GRID_STEPS).toEqual(JSON.parse(JSON.stringify(backend.GRID_STEPS)));
  expect([LIMITS.gridAppearance, LIMITS.gridNose]).toEqual([backend.GRID_TEXT_MAX.appearance, backend.GRID_TEXT_MAX.nose]);
});

test('a glass is done with its score or its place, or with every level placed: not with the first tap, nor with words alone', () => {
  const scored = { method: 'score', gridFields: ['nose', 'acidity', 'body'] };
  const ranked = { ...scored, method: 'rank' };
  const full = { score: null, rank: null, grid: { nose: '', acidity: 4, body: 1 } };
  for (const tasting of [scored, ranked]) {
    expect(entryDone(full, tasting)).toBe(true);
    expect(entryDone({ ...full, grid: { nose: 'roses', acidity: 4, body: null } }, tasting)).toBe(false);
    expect(entryDone(null, tasting)).toBe(false);
    expect(entryDone({ ...full, grid: { nose: 'roses' } }, { ...tasting, gridFields: ['nose'] })).toBe(false);
  }
  expect([entryDone({ score: 0, grid: null }, scored), entryDone({ score: 90, rank: null }, ranked), entryDone({ rank: 2 }, ranked)]).toEqual([true, false, true]);
  expect([entryDone({ score: 90 }, { method: 'score' }), entryDone({ score: null, grid: full.grid }, { method: 'score', gridFields: [] })]).toEqual([true, false]);
});

test('no field on a screen is longer than the server stores', () => {
  for (const [field, max] of Object.entries(LIMITS)) expect(max).toBe(backend.LIMITS[field]);
});

test('the same letters, so a sheet printed before the start has the letters the start deals', () => {
  const upTo = Array.from({ length: 800 }, (_, i) => i);
  expect(upTo.map(letterAt)).toEqual(upTo.map(backend.letterAt));
});

test('a score moves in steps its scale can hold', () => {
  for (const scale of SCALES) {
    const { min, max, step } = SCALE_META[scale];
    expect(SCORE_STEP[scale]).toBeGreaterThanOrEqual(step);
    // The ends of the scale can be reached by stepping.
    expect(((max - min) / SCORE_STEP[scale]) % 1).toBe(0);
  }
});
