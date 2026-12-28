/**
 * The words of the tasting grid (config/tastings gridFieldText, gridStepText).
 *
 * Most of them are strings the app had already, read through keys that are put
 * together at run time, where nothing else would notice that one is missing. And
 * the feature is a grid of its own: no text of it names another organisation or
 * the framework of one.
 */
import en from './en/translation.json';
import { get, flatten } from './coverage.js';
import { GRID_FIELDS, GRID_LEVELS, LEVEL_STEPS, gridFieldText, gridStepText } from '../config/tastings';

// What a key says in English, with what the code would fall back to beside it.
const asked = [];
const t = (key, fallback) => {
  asked.push([key, fallback]);
  return get(en, key);
};

test('every grid field and every step of every level has an English string', () => {
  for (const field of GRID_FIELDS) expect([field, gridFieldText(t, field)]).toEqual([field, expect.stringMatching(/\S/)]);
  for (const field of GRID_LEVELS) {
    const words = LEVEL_STEPS.map((step) => gridStepText(t, field, step));
    expect([field, words]).toEqual([field, Array(5).fill(expect.stringMatching(/\S/))]);
    expect(new Set(words).size).toBe(5);
  }
  expect(asked.filter(([key]) => typeof get(en, key) !== 'string')).toEqual([]);
  expect(LEVEL_STEPS.map((step) => gridStepText(t, 'sweetness', step))).toEqual(['Dry', 'Off-dry', 'Medium-dry', 'Medium-sweet', 'Sweet']);
  expect(LEVEL_STEPS.map((step) => gridStepText(t, 'finish', step))).toEqual(['Short', 'Medium(−)', 'Medium', 'Medium(+)', 'Long']);
});

test('tastings.grid holds at most 11 strings', () => {
  expect(flatten(en.tastings.grid).length).toBeLessThanOrEqual(11);
});

test('the tastings strings name no other organisation or its framework', () => {
  // Each with a letter in brackets, so that they stand nowhere in the code: the
  // abbreviations as they are written, the phrases however they are.
  const names = /\bW[S]ET\b|\bC[M]S\b|\bS[A]T\b/;
  const phrases = /court of m[a]ster|m[a]ster sommelier|systematic a[p]proach|deductive t[a]sting|education t[r]ust/i;
  const texts = flatten(en.tastings).map((key) => [key, get(en.tastings, key)]);
  expect(texts.length).toBeGreaterThan(200);
  expect(texts.filter(([, text]) => names.test(text) || phrases.test(text))).toEqual([]);
});
