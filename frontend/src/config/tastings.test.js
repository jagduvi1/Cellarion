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
import { MODES, KEY_HOLDERS_BY_MODE, SCALES, REVEAL_STEPS, LIMITS, SCORE_STEP } from './tastings';
import { SCALE_META } from '../utils/ratingUtils';

test('the same modes, each with the same choice of key holder', () => {
  expect(MODES).toEqual([...backend.MODES]);
  expect(KEY_HOLDERS_BY_MODE).toEqual(JSON.parse(JSON.stringify(backend.KEY_HOLDERS_BY_MODE)));
});

test('the same scales and reveal steps', () => {
  expect([...SCALES].sort()).toEqual([...backend.SCALES].sort());
  expect(REVEAL_STEPS).toEqual([...backend.REVEAL_STEPS]);
});

test('no field on a screen is longer than the server stores', () => {
  for (const [field, max] of Object.entries(LIMITS)) expect(max).toBe(backend.LIMITS[field]);
});

test('a score moves in steps its scale can hold', () => {
  for (const scale of SCALES) {
    const { min, max, step } = SCALE_META[scale];
    expect(SCORE_STEP[scale]).toBeGreaterThanOrEqual(step);
    // The ends of the scale can be reached by stepping.
    expect(((max - min) / SCORE_STEP[scale]) % 1).toBe(0);
  }
});
