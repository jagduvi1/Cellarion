/**
 * The tasting grid (services/tastingGrid): reading what a taster and a host
 * sent, the reference a wine is compared with, and what the group's steps add
 * up to. Who may read what of it is covered in services/tastingGridView.test.js,
 * the writes in services/tastingGrid.mongo.test.js.
 */
const {
  levelsAsked, parseGridFields, readGridPatch, mergeGrid, isEmptyGrid, sameGrid, gridOut, gridFilled,
  referenceFrom, parseReference, referenceOut, countLevels, levelCounts, levelFigures, levelsOut, distance, calibrationOf,
} = require('./tastingGrid');
const { isDone } = require('./tastingGuess');
const { GRID_FIELDS, GRID_LEVELS, GRID_STEPS, LIMITS } = require('../config/tastings');
const { AXES, LEVEL_AXES } = require('../config/profileLevels');

const EMPTY = { appearance: '', nose: '', sweetness: null, acidity: null, tannin: null, alcohol: null, body: null, intensity: null, finish: null };
const PROFILE = { description: 'Tar and roses.', source: 'ai', body: 'full', bodyLevel: 4, tannin: 'high', tanninLevel: 5, acidity: 'high', acidityLevel: null, sweetness: 'dry', sweetnessLevel: null };

test('every level has a name for each of its five steps: the registry\'s for its four, our own for the rest', () => {
  expect(GRID_LEVELS).toEqual(['sweetness', 'acidity', 'tannin', 'alcohol', 'body', 'intensity', 'finish']);
  for (const field of GRID_LEVELS) expect([field, (LEVEL_AXES.includes(field) ? AXES[field].steps : GRID_STEPS[field]).length]).toEqual([field, 5]);
  expect(Object.keys(GRID_STEPS).filter((field) => LEVEL_AXES.includes(field))).toEqual([]);
});

test('the fields are kept once each, in the fixed order; an unknown field is refused', () => {
  expect(parseGridFields(['finish', 'nose', 'acidity', 'nose'])).toEqual({ gridFields: ['nose', 'acidity', 'finish'] });
  expect(parseGridFields([])).toEqual({ gridFields: [] });
  expect(parseGridFields([...GRID_FIELDS].reverse())).toEqual({ gridFields: [...GRID_FIELDS] });
  for (const raw of [['acidity', 'quality'], ['__proto__'], [null], [['acidity']], 'acidity', null, undefined, { 0: 'acidity', length: 1 }]) {
    expect([raw, parseGridFields(raw).error]).toEqual([raw, expect.stringMatching(/^gridFields/)]);
  }
});

test('a level is a whole number from 1 to 5; a line is stripped of HTML and refused when too long', () => {
  for (const level of [1, 2, 3, 4, 5]) expect(readGridPatch({ acidity: level }, GRID_FIELDS)).toEqual({ patch: { acidity: level } });
  for (const level of [0, 6, 2.5, -1, NaN, '3', true, '', [3], { $gt: 1 }]) {
    expect([level, readGridPatch({ acidity: level }, GRID_FIELDS)]).toEqual([level, { error: 'grid: acidity must be a whole number from 1 to 5' }]);
  }
  expect(readGridPatch({ appearance: ' <b>garnet</b>, clear ', nose: 'x'.repeat(LIMITS.gridNose) }, GRID_FIELDS)).toEqual({ patch: { appearance: 'garnet, clear', nose: 'x'.repeat(160) } });
  expect(readGridPatch({ appearance: 'x'.repeat(81) }, GRID_FIELDS)).toEqual({ error: 'grid: appearance too long (max 80 characters)' });
  expect(readGridPatch({ nose: 'x'.repeat(161) }, GRID_FIELDS)).toEqual({ error: 'grid: nose too long (max 160 characters)' });
  for (const text of [7, true, ['rose'], { length: 1e12 }]) expect(readGridPatch({ nose: text }, GRID_FIELDS)).toEqual({ error: 'grid: nose must be text' });
  for (const raw of ['high', 4, [], [4], true, undefined]) expect([raw, readGridPatch(raw, GRID_FIELDS)]).toEqual([raw, { error: 'grid must be an object' }]);
  expect(readGridPatch({ quality: 4 }, GRID_FIELDS).error).toMatch(/^grid: each field must be one of/);
  expect(readGridPatch(JSON.parse('{"__proto__": 4}'), GRID_FIELDS).error).toMatch(/^grid: each field must be one of/);
});

test('only the fields sent change; null clears one, null for the grid clears it all', () => {
  const before = { ...EMPTY, nose: 'roses', acidity: 4, tannin: 2 };
  const sent = (raw) => mergeGrid(before, readGridPatch(raw, GRID_FIELDS).patch, GRID_FIELDS);
  expect(sent({ tannin: 5 })).toEqual({ ...before, tannin: 5 });
  expect(sent({ tannin: null, nose: null })).toEqual({ ...EMPTY, acidity: 4 });
  expect(sent({ nose: '  ' })).toEqual({ ...before, nose: '' });
  expect(sent({})).toEqual(before);
  expect(sent(null)).toBeNull();
  // The last one cleared leaves no grid at all.
  expect(sent({ tannin: null, nose: '', acidity: null })).toBeNull();
  expect(Object.keys(sent({ tannin: 5 }))).toEqual([...GRID_FIELDS]);
});

test('a field the tasting does not ask for is not kept', () => {
  const asked = ['nose', 'acidity'];
  expect(readGridPatch({ acidity: 4, tannin: 5, appearance: 'garnet' }, asked)).toEqual({ patch: { acidity: 4 } });
  // Not where it would be wrong either: a value that is none is still refused.
  expect(readGridPatch({ tannin: 9 }, asked).error).toMatch(/tannin/);
  expect(mergeGrid({ ...EMPTY, tannin: 3 }, { acidity: 4 }, asked)).toEqual({ ...EMPTY, acidity: 4 });
  expect(gridOut({ ...EMPTY, acidity: 4 }, asked)).toEqual({ nose: '', acidity: 4 });
  expect(gridOut(EMPTY, asked)).toBeNull();
  expect(gridFilled({ ...EMPTY, acidity: 4, nose: 'roses' })).toEqual({ nose: 'roses', acidity: 4 });
  expect([gridFilled(EMPTY), gridFilled(null), gridFilled(undefined)]).toEqual([null, null, null]);
});

test('two grids are the same whatever order their keys came in', () => {
  expect(sameGrid({ acidity: 4, nose: 'roses' }, { nose: 'roses', tannin: null, acidity: 4, appearance: '' })).toBe(true);
  expect(sameGrid(null, EMPTY)).toBe(true);
  expect(sameGrid(undefined, null)).toBe(true);
  expect(sameGrid({ acidity: 4 }, { acidity: 5 })).toBe(false);
  expect(sameGrid({ nose: 'roses' }, null)).toBe(false);
  expect([isEmptyGrid(null), isEmptyGrid(EMPTY), isEmptyGrid({ ...EMPTY, finish: 1 }), isEmptyGrid({ nose: 'x' })]).toEqual([true, true, false, false]);
});

test('of the fields asked, the levels are the ones that are counted', () => {
  expect(levelsAsked(['nose', 'acidity', 'tannin'])).toEqual(['acidity', 'tannin']);
  expect([levelsAsked(['nose']), levelsAsked(undefined)]).toEqual([[], []]);
});

test('with a grid a glass is done once it has its score, which is entered last: a full grid and a guess do not end it', () => {
  const entry = (over) => ({ score: null, note: '', guess: null, grid: null, ...over });
  const full = { ...EMPTY, nose: 'roses', acidity: 4, tannin: 1 };
  const guess = { vintage: '2016' };
  // A reveal that did not wait for the score would lose it.
  for (const over of [{ grid: full }, { grid: full, guess }, { guess }, { grid: full, guess, note: 'x' }]) expect([over, isDone(entry(over), { grid: true })]).toEqual([over, false]);
  expect(isDone(entry({ score: 90 }), { grid: true })).toBe(true);
  // Who is ranking still has the order to give.
  expect(isDone(entry({ grid: full, guess }), { grid: true, ranked: true })).toBe(false);
  expect(isDone(entry({ rank: 2 }), { grid: true, ranked: true })).toBe(true);
  // Without one the guess comes after the score, and is an answer as it was.
  expect(isDone(entry({ guess }))).toBe(true);
});

test('the reference from a profile: the word\'s range, and the step where one is stored and fits', () => {
  expect(referenceFrom(PROFILE)).toEqual({
    source: 'ai', sweetness: { level: null, from: 1, to: 1 }, acidity: { level: null, from: 4, to: 5 }, tannin: { level: 5, from: 4, to: 5 }, alcohol: null,
    body: { level: 4, from: 4, to: 5 }, intensity: null, finish: null,
  });
  expect(referenceFrom({ ...PROFILE, source: 'curator' }).source).toBe('curator');
  // A step beside a word it does not fit is not taken for one, and neither is a word that is none.
  expect(referenceFrom({ ...PROFILE, bodyLevel: 1 }).body).toEqual({ level: null, from: 4, to: 5 });
  expect(referenceFrom({ ...PROFILE, body: 'medium+' }).body).toBeNull();
  expect(referenceFrom({ ...PROFILE, body: 'constructor' }).body).toBeNull();
});

test('a profile without a description gives no reference', () => {
  for (const description of [null, undefined, '', '  ', 7]) expect(referenceFrom({ ...PROFILE, description })).toBeNull();
  for (const profile of [null, undefined, {}, { description: 'Nice.' }]) expect(referenceFrom(profile)).toBeNull();
});

test('the host\'s step replaces one field and is marked as the host\'s, the others stay the profile\'s; null clears that field and makes nothing theirs', () => {
  const registry = referenceFrom(PROFILE);
  const five = { level: 5, from: 5, to: 5, host: true };
  expect(parseReference({ acidity: 5 }, registry).structure).toEqual({ ...registry, acidity: five });
  expect(parseReference({ alcohol: 4, body: null }, registry).structure).toEqual({ ...registry, alcohol: { level: 4, from: 4, to: 4, host: true }, body: null });
  // Set and taken away again: what is left is the profile's, and says so.
  expect(parseReference({ alcohol: null }, parseReference({ alcohol: 4 }, registry).structure).structure).toEqual(registry);
  // A wine that was typed in has none to begin with.
  expect(parseReference({ finish: 5 }, null).structure).toEqual({ source: null, sweetness: null, acidity: null, tannin: null, alcohol: null, body: null, intensity: null, finish: five });
  expect(parseReference({ finish: null }, parseReference({ finish: 5 }, null).structure).structure).toBeNull();
  // With the last level gone there is none, whoever wrote the profile.
  expect(parseReference({ sweetness: null, acidity: null, tannin: null, body: null }, registry).structure).toBeNull();
  // The step the profile gives, said by the host, is the host's word for it from then on; said twice it is no change.
  const tannin = parseReference({ tannin: 5 }, registry).structure;
  expect(tannin.tannin).toEqual(five);
  expect(parseReference({ tannin: 5 }, tannin).structure).toBe(tannin);
  // What it says already is not made the host's by being said again.
  expect(parseReference({ alcohol: null }, registry).structure).toBe(registry);
  for (const raw of [{ acidity: 6 }, { acidity: '4' }, { acidity: undefined }, { nose: 'x' }, { source: 'curator' }, null, [], 'high', 5]) {
    expect([raw, parseReference(raw, registry).error]).toEqual([raw, expect.stringMatching(/^structure/)]);
  }
});

test('a reader who is not a member gets the word\'s range, never the step; a host\'s own step reads the same for everyone', () => {
  const asked = ['body', 'acidity', 'alcohol'];
  const { structure } = parseReference({ alcohol: 4 }, referenceFrom(PROFILE));
  const levels = { acidity: { from: 4, to: 5, source: 'ai' }, alcohol: { from: 4, to: 4, source: 'host' } };
  expect(referenceOut(structure, asked, true)).toEqual({ levels: { ...levels, body: { from: 4, to: 4, source: 'ai' } } });
  expect(referenceOut(structure, asked, false)).toEqual({ levels: { ...levels, body: { from: 4, to: 5, source: 'ai' } } });
  // Nobody is told a step by default.
  expect(referenceOut(structure, asked)).toEqual(referenceOut(structure, asked, false));
  expect(JSON.stringify(referenceOut(structure, asked, false))).not.toContain('level":');
  // Only what is asked, and nothing where none of it is known.
  expect(referenceOut(structure, ['finish', 'body'], true)).toEqual({ levels: { finish: null, body: { from: 4, to: 4, source: 'ai' } } });
  expect(referenceOut(structure, ['finish'], true)).toBeNull();
  expect(referenceOut(null, asked, true)).toBeNull();
});

test('each level says who gave it: one the host set does not make the host the source of what a model or a curator wrote', () => {
  for (const source of ['ai', 'curator']) {
    const { structure } = parseReference({ alcohol: 4, tannin: null }, referenceFrom({ ...PROFILE, source }));
    const { levels } = referenceOut(structure, GRID_LEVELS, true);
    expect(Object.fromEntries(Object.entries(levels).map(([field, known]) => [field, known && known.source]))).toEqual({
      sweetness: source, acidity: source, tannin: null, alcohol: 'host', body: source, intensity: null, finish: null,
    });
  }
});

test('frozen counts win over the entries; a result frozen without counts falls back to the entries', () => {
  const entries = [{ grid: { ...EMPTY, acidity: 4 } }, { grid: { ...EMPTY, acidity: 4, tannin: 1 } }, { grid: null }, {}];
  const asked = ['acidity', 'tannin'];
  const counted = { acidity: [0, 0, 0, 2, 0], tannin: [1, 0, 0, 0, 0] };
  expect(countLevels(entries, asked)).toEqual(counted);
  expect(levelCounts({ result: null }, entries, asked)).toEqual(counted);
  expect(levelCounts({ result: { average: 90 } }, entries, asked)).toEqual(counted);
  const levels = { acidity: [1, 0, 0, 2, 0], tannin: [1, 0, 2, 0, 0] };
  expect(levelCounts({ result: { average: 90, levels } }, entries, asked)).toEqual(levels);
  // As Mongoose hands back a level nothing was frozen for.
  expect(levelCounts({ result: { levels: { acidity: levels.acidity, tannin: [] } } }, entries, asked)).toEqual({ acidity: levels.acidity, tannin: counted.tannin });
  expect(levelsOut({ result: { levels } }, entries, entries[1], asked)).toEqual({
    acidity: { counts: [1, 0, 0, 2, 0], answers: 3, average: 3, mine: 4 }, tannin: { counts: [1, 0, 2, 0, 0], answers: 3, average: 2.33, mine: 1 },
  });
  expect(levelFigures([0, 0, 0, 0, 0])).toEqual({ answers: 0, average: null });
});

test('inside the range is no distance; outside, the steps to its nearer end', () => {
  expect([1, 2, 3, 4, 5].map((level) => distance(level, 2, 4))).toEqual([-1, 0, 0, 0, 1]);
  expect([1, 5].map((level) => distance(level, 4, 4))).toEqual([-3, 1]);
});

test('how a taster compares: against the others without their own answer, from three wines on', () => {
  // [mine, what everyone placed (mine among them), the reference]
  const glass = ([mine, all, known]) => ({
    levels: { acidity: { ...levelFigures(countLevels(all.map((level) => ({ grid: { acidity: level } })), ['acidity']).acidity), counts: countLevels(all.map((level) => ({ grid: { acidity: level } })), ['acidity']).acidity, mine } },
    reference: known ? { levels: { acidity: known } } : null,
  });
  const compare = (rows) => calibrationOf(rows.map(glass), ['acidity'])[0];
  const range = { from: 4, to: 5 };
  // At a table of two the whole difference counts, not half of it.
  expect(compare([[2, [2, 4], range], [3, [3, 4], range], [5, [5, 4], range]])).toEqual({
    field: 'acidity', group: { wines: 3, bias: -0.67, off: 1.33 }, profile: { wines: 3, bias: -1, off: 1 },
  });
  // Two wines are too few, and are said to be two.
  expect(compare([[2, [2, 4], range], [3, [3, 4], range]])).toEqual({ field: 'acidity', group: { wines: 2, bias: null, off: null }, profile: { wines: 2, bias: null, off: null } });
  // Alone at the table there is nobody to compare with; a wine they left out, or one without a reference, is not counted.
  expect(compare([[2, [2], range], [3, [3], range], [4, [4], range], [null, [5, 5], range], [5, [5], null]])).toEqual({
    field: 'acidity', group: { wines: 0, bias: null, off: null }, profile: { wines: 3, bias: -1, off: 1 },
  });
});
