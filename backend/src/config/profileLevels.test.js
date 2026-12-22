/**
 * config/profileLevels — a tasting profile's structure on five steps.
 *
 * WHY THIS TEST EXISTS:
 * The level and the word are stored side by side, and every reader that still
 * reads the word (the embedding text, the serving default, a pairing) must
 * never see one that disagrees with the level. That holds only while the
 * table gives each step a word of the profile's own vocabulary, in order,
 * each word a step of its own name (the step a wine with no level reads as),
 * and each word an unbroken run of steps that holds every step reading as it.
 * The runs of two neighbouring words may share one step and no more: that
 * shared step is what lets "full" stand beside medium(+), and a wider overlap
 * would let "light" stand beside a wine placed at medium.
 */
const {
  LEVEL_MIN, LEVEL_MAX, AXES, LEVEL_AXES, LEVEL_FIELDS,
  levelField, isLevel, wordOfLevel, levelFitsWord, wordsOfLevel, wordBesideLevel,
  stepName, stepsLine, rangesLine, levelParam, levelsForTools, consistentLevels,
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

  test('every word covers a run of steps: the whole scale between them, neighbours sharing one step at most', () => {
    const { ranges } = AXES[axis];
    expect(Object.keys(ranges)).toEqual(words);
    const runs = words.map((word) => ranges[word]);
    expect(runs[0][0]).toBe(LEVEL_MIN);
    expect(runs[runs.length - 1][1]).toBe(LEVEL_MAX);
    for (const [first, last] of runs) expect(first).toBeLessThanOrEqual(last);
    for (let i = 1; i < runs.length; i += 1) {
      const gap = runs[i][0] - runs[i - 1][1];
      expect([0, 1]).toContain(gap); // 0 = one shared step, 1 = the next step
      expect(runs[i][1]).toBeGreaterThan(runs[i - 1][1]);
    }
  });

  test('every step fits the word it reads as, and a word\'s run holds the step of its own name', () => {
    for (let level = LEVEL_MIN; level <= LEVEL_MAX; level += 1) {
      expect(levelFitsWord(axis, level, wordOfLevel(axis, level))).toBe(true);
      expect(wordsOfLevel(axis, level)).toContain(wordOfLevel(axis, level));
    }
    for (const word of words) {
      expect(levelFitsWord(axis, AXES[axis].steps.indexOf(word) + 1, word)).toBe(true);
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

describe('levelFitsWord: which level may stand beside which word', () => {
  test('body, tannin and acidity share steps 2 and 4 between two words', () => {
    expect([1, 2, 3, 4, 5].map((n) => levelFitsWord('body', n, 'light'))).toEqual([true, true, false, false, false]);
    expect([1, 2, 3, 4, 5].map((n) => levelFitsWord('body', n, 'medium'))).toEqual([false, true, true, true, false]);
    expect([1, 2, 3, 4, 5].map((n) => levelFitsWord('body', n, 'full'))).toEqual([false, false, false, true, true]);
    expect([1, 2, 3, 4, 5].map((n) => wordsOfLevel('tannin', n)))
      .toEqual([['low'], ['low', 'medium'], ['medium'], ['medium', 'high'], ['high']]);
    expect(wordsOfLevel('acidity', 4)).toEqual(['medium', 'high']);
  });

  test('sweetness shares none: dry is step 1 alone', () => {
    expect([1, 2, 3, 4, 5].map((n) => wordsOfLevel('sweetness', n)))
      .toEqual([['dry'], ['off-dry'], ['off-dry'], ['sweet'], ['sweet']]);
    expect(levelFitsWord('sweetness', 2, 'dry')).toBe(false);
    expect(levelFitsWord('sweetness', 1, 'off-dry')).toBe(false);
  });

  test.each([[null], [undefined], [''], ['Full'], ['medium+'], ['constructor'], ['toString'], [4]])(
    'no level fits %p, which is no word of the axis',
    (word) => {
      for (let level = LEVEL_MIN; level <= LEVEL_MAX; level += 1) expect(levelFitsWord('body', level, word)).toBe(false);
    },
  );

  test('wordBesideLevel keeps a word the level fits, and otherwise gives the word the step reads as', () => {
    expect(wordBesideLevel('body', 4, 'full')).toBe('full');
    expect(wordBesideLevel('body', 4, 'medium')).toBe('medium');
    expect(wordBesideLevel('body', 2, 'light')).toBe('light');
    expect(wordBesideLevel('body', 4, 'light')).toBe('medium');
    expect(wordBesideLevel('body', 3, 'full')).toBe('medium');
    expect(wordBesideLevel('body', 4, null)).toBe('medium');
    expect(wordBesideLevel('body', 5, undefined)).toBe('full');
    expect(wordBesideLevel('sweetness', 2, 'dry')).toBe('off-dry');
  });

  test('rangesLine: the runs as one line for a description', () => {
    expect(rangesLine('tannin')).toBe('low 1 to 2, medium 2 to 4, high 4 to 5');
    expect(rangesLine('body')).toBe('light 1 to 2, medium 2 to 4, full 4 to 5');
    expect(rangesLine('sweetness')).toBe('dry 1, off-dry 2 to 3, sweet 4 to 5');
  });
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
  test('a level that fits the word beside it is kept, also at a step two words share', () => {
    expect(consistentLevels({
      body: 'medium', bodyLevel: 4,
      tannin: 'high', tanninLevel: 4, // medium+ beside "high"
      acidity: 'low', acidityLevel: 2, // medium- beside "low"
      sweetness: 'dry', sweetnessLevel: 1,
    })).toEqual({ bodyLevel: 4, tanninLevel: 4, acidityLevel: 2, sweetnessLevel: 1 });
  });

  test('a level that does not fit its word, has no word, or is no level is left out', () => {
    expect(consistentLevels({
      body: 'full', bodyLevel: 3, // medium beside "full"
      tanninLevel: 3, // no word
      acidity: 'high', acidityLevel: 7,
      sweetness: 'dry', sweetnessLevel: '1',
    })).toEqual({});
    expect(consistentLevels({ sweetness: 'dry', sweetnessLevel: 2, body: 'light', bodyLevel: 4 })).toEqual({});
  });

  test('nothing to read gives nothing', () => {
    expect(consistentLevels(null)).toEqual({});
    expect(consistentLevels('x')).toEqual({});
    expect(consistentLevels({ body: 'full' })).toEqual({});
  });
});
