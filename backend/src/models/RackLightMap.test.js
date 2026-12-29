/**
 * A light map's own limits (models/RackLightMap).
 *
 * The service builds a map from the rack and checks it with the mapping
 * sums before saving; the model is the last word on what may be stored: LED
 * numbers and outputs inside the lights protocol, 1 to 4 LEDs for each
 * place (or none set), nudges within their range, and a shape whose `type`
 * field is a plain field, not the Mongoose keyword. Validation only; nothing
 * here touches a database.
 */
const mongoose = require('mongoose');
const RackLightMap = require('./RackLightMap');

const oid = () => new mongoose.Types.ObjectId();
const build = (over = {}) => new RackLightMap({
  rack: oid(), cellar: oid(), controller: oid(), user: oid(),
  shape: { type: 'grid', rows: 7, cols: 7, isModular: false, renumberedAt: null, config: '{"doubleHeightRows":[]}' },
  runs: [{ output: 0, ledFirst: 125, ledLast: 143, places: [[1], [2], [3], [4], [5], [6], [7]] }],
  ledsPerPlace: 1,
  nudges: [{ place: 3, by: -1 }],
  ...over,
});
const problems = (doc) => Object.keys(doc.validateSync()?.errors || {});

test('a sound map passes, and keeps its places as stored', () => {
  const map = build();
  expect(problems(map)).toEqual([]);
  expect(map.shape.type).toBe('grid');
  expect(map.runs[0].places.map((entry) => [...entry])).toEqual([[1], [2], [3], [4], [5], [6], [7]]);
  expect(map.runs[0].shares).toBeUndefined();
});

test('LEDs for each place: 1 to 4, or none set', () => {
  for (const ok of [1, 2, 3, 4, null]) expect(problems(build({ ledsPerPlace: ok }))).toEqual([]);
  expect(build({ ledsPerPlace: undefined }).ledsPerPlace).toBeNull();
  for (const bad of [0, 5, 0.6]) expect(problems(build({ ledsPerPlace: bad }))).toContain('ledsPerPlace');
});

test('LED numbers and outputs stay inside the protocol', () => {
  expect(problems(build({ runs: [{ output: 8, ledFirst: 0, ledLast: 9, places: [[1], [2]] }] }))).toContain('runs.0.output');
  expect(problems(build({ runs: [{ output: 0, ledFirst: 0, ledLast: 2048, places: [[1], [2]] }] }))).toContain('runs.0.ledLast');
  expect(problems(build({ runs: [{ output: 0, ledFirst: -1, ledLast: 9, places: [[1], [2]] }] }))).toContain('runs.0.ledFirst');
});

test('a map has at least one run, and a run at least one place', () => {
  expect(problems(build({ runs: [] }))).toContain('runs');
  expect(problems(build({ runs: [{ output: 0, ledFirst: 0, ledLast: 9, places: [] }] }))).toContain('runs.0.places');
});

test('a nudge widens or narrows by at most three LEDs', () => {
  expect(problems(build({ nudges: [{ place: 3, by: 0, size: 3 }, { place: 4, by: 1, size: -3 }] }))).toEqual([]);
  expect(problems(build({ nudges: [{ place: 3, by: 0, size: 4 }] }))).toContain('nudges.0.size');
});

test('a nudge stays within twenty LEDs', () => {
  expect(problems(build({ nudges: [{ place: 3, by: 21 }] }))).toContain('nudges.0.by');
  expect(problems(build({ nudges: [{ place: 0, by: 1 }] }))).toContain('nudges.0.place');
});

test('who made it, which rack, cellar and controller, and the shape are required', () => {
  const map = build({ rack: undefined, cellar: undefined, controller: undefined, user: undefined, shape: undefined });
  expect(problems(map)).toEqual(expect.arrayContaining(['rack', 'cellar', 'controller', 'user', 'shape']));
});
