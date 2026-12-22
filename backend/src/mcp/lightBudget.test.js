/**
 * The lights budget of the MCP lights tools: for each person, as many calls
 * in one window as the REST scene route allows (config/lightLimits), counted
 * apart from the write budget.
 */
const { takeLightSlot } = require('./lightBudget');
const { SCENE_WINDOW_MS, SCENES_PER_PERSON } = require('../config/lightLimits');

test('the same room as the REST scene route: 300 calls a person in 15 minutes', () => {
  expect([SCENES_PER_PERSON, SCENE_WINDOW_MS]).toEqual([300, 15 * 60 * 1000]);
});

test('a person gets the whole window, then is refused until it has passed', () => {
  const t0 = 1_000_000;
  let taken = 0;
  for (let i = 0; i < SCENES_PER_PERSON + 5; i += 1) if (takeLightSlot('person-a', t0 + i)) taken += 1;
  expect(taken).toBe(SCENES_PER_PERSON);
  expect(takeLightSlot('person-a', t0 + SCENE_WINDOW_MS - 1)).toBe(false);
  expect(takeLightSlot('person-a', t0 + SCENE_WINDOW_MS)).toBe(true);
});

test('one person using their window up leaves the next person theirs', () => {
  const t0 = 5_000_000;
  for (let i = 0; i < SCENES_PER_PERSON; i += 1) takeLightSlot('person-b', t0);
  expect(takeLightSlot('person-b', t0)).toBe(false);
  expect(takeLightSlot('person-c', t0)).toBe(true);
});

test('an id given as an object counts with the same id given as text', () => {
  const t0 = 9_000_000;
  const id = { toString: () => 'person-d' };
  for (let i = 0; i < SCENES_PER_PERSON; i += 1) takeLightSlot(id, t0);
  expect(takeLightSlot('person-d', t0)).toBe(false);
});
