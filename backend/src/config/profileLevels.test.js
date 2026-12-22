/**
 * config/profileLevels — a tasting profile's structure on five steps.
 *
 * WHY THIS TEST EXISTS:
 * The level and the word are stored side by side, and every reader that still
 * reads the word (the embedding text, the serving default, a pairing) must
 * never see one that disagrees with the level. That holds only while the
 * table gives each step a word of the profile's own vocabulary, in order, and
 * each word a step of its own name: the step a wine with no level reads as.
 */
const {
  LEVEL_MIN, LEVEL_MAX, AXES, LEVEL_AXES, LEVEL_FIELDS,
  levelField, isLevel, wordOfLevel, stepName, stepsLine, levelParam, levelsForTools, consistentLevels,
} = require('./profileLevels');
const { PROFILE_ENUMS } = require('../services/wineProfileOps');

test('four axes, each with its own level field, on steps 1 to 5', () => {
  expect(LEVEL_AXES).toEqual(['body', 'tannin', 'acidity', 'sweetness']);
  expect(LEVEL_FIELDS).toEqual(['bodyLevel', 'tanninLevel', 'acidityLevel', 'sweetnessLevel']);
  expect([LEVEL_MIN, LEVEL_MAX]).toEqual([1, 5]);
  for (const axis of LEVEL_AXES) {
    expect(levelField(axis)).toBe(`${axis}Level`);
    expect(AXES[axis].steps).toHaveLength(5);
    expect(AXES[axis].words).toHaveLength(5);
    expect(new Set(AXES[axis].steps).size).toBe(5);
  }
});

describe.each(LEVEL_AXES)('%s', (axis) => {
  const words = PROFILE_ENUMS[axis];

  test('every step reads as a word of the profile vocabulary, and the words keep their order', () => {
    const read = AXES[axis].words;
    for (const word of read) expect(words).toContain(word);
    const order = read.map((word) => words.indexOf(word));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(read[0]).toBe(words[0]);
    expect(read[4]).toBe(words[words.length - 1]);
  });

  test('every word has a step of its own name, which reads as that word', () => {
    for (const word of words) {
      const level = AXES[axis].steps.indexOf(word) + 1;
      expect(level).toBeGreaterThan(0);
      expect(wordOfLevel(axis, level)).toBe(word);
    }
  });
});

test('the steps by name: medium is 3, off-dry is 2, and the top step is full, high or sweet', () => {
  expect(stepName('body', 1)).toBe('light');
  expect(stepName('tannin', 2)).toBe('medium-');
  expect(stepName('acidity', 3)).toBe('medium');
  expect(stepName('tannin', 4)).toBe('medium+');
  expect(stepName('body', 5)).toBe('full');
  expect(AXES.sweetness.steps).toEqual(['dry', 'off-dry', 'medium-dry', 'medium-sweet', 'sweet']);
  expect(stepsLine('sweetness')).toBe('1 dry, 2 off-dry, 3 medium-dry, 4 medium-sweet, 5 sweet');
});

test('a level reads as a word: medium- and medium+ are medium, medium-dry is off-dry, medium-sweet is sweet', () => {
  expect([1, 2, 3, 4, 5].map((n) => wordOfLevel('tannin', n))).toEqual(['low', 'medium', 'medium', 'medium', 'high']);
  expect([1, 2, 3, 4, 5].map((n) => wordOfLevel('body', n))).toEqual(['light', 'medium', 'medium', 'medium', 'full']);
  expect([1, 2, 3, 4, 5].map((n) => wordOfLevel('sweetness', n))).toEqual(['dry', 'off-dry', 'off-dry', 'sweet', 'sweet']);
});

test.each([
  [1, true], [5, true], [3, true],
  [0, false], [6, false], [2.5, false], ['3', false], [null, false], [undefined, false], [NaN, false],
])('isLevel(%p) is %p', (value, expected) => {
  expect(isLevel(value)).toBe(expected);
});

test('levelsForTools: the stored levels under the tools\' names, null where none is set', () => {
  expect(levelParam('tannin')).toBe('tannin_level');
  expect(levelsForTools({ bodyLevel: 4, tanninLevel: null, acidityLevel: 9, sweetness: 'dry' }))
    .toEqual({ body_level: 4, tannin_level: null, acidity_level: null, sweetness_level: null });
  expect(levelsForTools(null)).toEqual({ body_level: null, tannin_level: null, acidity_level: null, sweetness_level: null });
});

describe('consistentLevels: what a profile from outside may bring', () => {
  test('a level that reads as the word beside it is kept', () => {
    expect(consistentLevels({ body: 'medium', bodyLevel: 4, sweetness: 'dry', sweetnessLevel: 1 }))
      .toEqual({ bodyLevel: 4, sweetnessLevel: 1 });
  });

  test('a level that reads as another word, has no word, or is no level is left out', () => {
    expect(consistentLevels({
      body: 'full', bodyLevel: 4, // medium+ beside "full"
      tanninLevel: 3, // no word
      acidity: 'high', acidityLevel: 7,
      sweetness: 'dry', sweetnessLevel: '1',
    })).toEqual({});
  });

  test('nothing to read gives nothing', () => {
    expect(consistentLevels(null)).toEqual({});
    expect(consistentLevels('x')).toEqual({});
    expect(consistentLevels({ body: 'full' })).toEqual({});
  });
});
