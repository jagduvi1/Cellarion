/**
 * The five steps of a tasting profile are the same on the screen and on the
 * server.
 *
 * WHY THIS TEST EXISTS:
 * The server keeps a level and its word in step by one table
 * (backend/src/config/profileLevels.js); the screens name the steps and pick
 * the step a wine shows from a copy of it (utils/profileLevels). A step that
 * moved on one side only would show a wine as "medium(+)" where the server
 * stored "high". This test reads the backend file as it is and fails the
 * moment the two tables differ. It lives on this side because Vite reads the
 * backend's CommonJS file without help (as utils/rackLens.lightPalette.test.js
 * does), while Jest on the backend cannot load this ES module.
 */
import backend from '../../../backend/src/config/profileLevels.js';
import { AXES, LEVEL_AXES, LEVEL_MIN, LEVEL_MAX, isLevel, stepName, wordOfLevel, levelFitsWord, wordBesideLevel } from './profileLevels';

test('the same axes, steps, words and ranges', () => {
  expect(LEVEL_AXES).toEqual(backend.LEVEL_AXES);
  expect(AXES).toEqual(backend.AXES);
  expect([LEVEL_MIN, LEVEL_MAX]).toEqual([backend.LEVEL_MIN, backend.LEVEL_MAX]);
});

test('the same reading of a level', () => {
  for (const axis of LEVEL_AXES) {
    for (let level = LEVEL_MIN; level <= LEVEL_MAX; level += 1) {
      expect(stepName(axis, level)).toBe(backend.stepName(axis, level));
      expect(wordOfLevel(axis, level)).toBe(backend.wordOfLevel(axis, level));
    }
  }
  for (const v of [0, 1, 5, 6, 2.5, '3', null, undefined]) expect(isLevel(v)).toBe(backend.isLevel(v));
});

test('the same word beside a level', () => {
  for (const axis of LEVEL_AXES) {
    const words = [...Object.keys(backend.AXES[axis].ranges), null, undefined, 'Medium', 'medium+', 'constructor'];
    for (let level = LEVEL_MIN; level <= LEVEL_MAX; level += 1) {
      for (const word of words) {
        expect(levelFitsWord(axis, level, word)).toBe(backend.levelFitsWord(axis, level, word));
        expect(wordBesideLevel(axis, level, word)).toBe(backend.wordBesideLevel(axis, level, word));
      }
    }
  }
});
