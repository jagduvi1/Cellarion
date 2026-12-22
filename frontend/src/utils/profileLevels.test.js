import { storedLevel, shownLevel, stepKey, AXES, LEVEL_AXES } from './profileLevels';

describe('storedLevel: the level a wine was assessed at', () => {
  test('a level beside a word it fits, also at a step two words share', () => {
    expect(storedLevel({ tannin: 'medium', tanninLevel: 4 }, 'tannin')).toBe(4);
    expect(storedLevel({ tannin: 'high', tanninLevel: 4 }, 'tannin')).toBe(4);
    expect(storedLevel({ body: 'light', bodyLevel: 2 }, 'body')).toBe(2);
    expect(storedLevel({ sweetness: 'dry', sweetnessLevel: 1 }, 'sweetness')).toBe(1);
  });

  test('none stored, or a value that is no level', () => {
    expect(storedLevel({ tannin: 'high' }, 'tannin')).toBeNull();
    expect(storedLevel({ tannin: 'high', tanninLevel: null }, 'tannin')).toBeNull();
    expect(storedLevel({ tannin: 'high', tanninLevel: 7 }, 'tannin')).toBeNull();
    expect(storedLevel({ tannin: 'high', tanninLevel: '5' }, 'tannin')).toBeNull();
    expect(storedLevel(null, 'tannin')).toBeNull();
  });

  test('a level that does not fit the word beside it is not shown', () => {
    expect(storedLevel({ tannin: 'high', tanninLevel: 3 }, 'tannin')).toBeNull();
    expect(storedLevel({ body: 'light', bodyLevel: 4 }, 'body')).toBeNull();
    expect(storedLevel({ sweetness: 'dry', sweetnessLevel: 2 }, 'sweetness')).toBeNull();
  });
});

describe('shownLevel: the step an axis shows', () => {
  test('the stored level first', () => {
    expect(shownLevel({ body: 'medium', bodyLevel: 2 }, 'body')).toBe(2);
    expect(shownLevel({ body: 'full', bodyLevel: 4 }, 'body')).toBe(4);
  });

  test('else the step named like the word: medium 3, off-dry 2, full, high and sweet 5', () => {
    expect(shownLevel({ body: 'light' }, 'body')).toBe(1);
    expect(shownLevel({ body: 'medium' }, 'body')).toBe(3);
    expect(shownLevel({ body: 'full' }, 'body')).toBe(5);
    expect(shownLevel({ tannin: ' High ' }, 'tannin')).toBe(5);
    expect(shownLevel({ acidity: 'low' }, 'acidity')).toBe(1);
    expect(shownLevel({ sweetness: 'dry' }, 'sweetness')).toBe(1);
    expect(shownLevel({ sweetness: 'off-dry' }, 'sweetness')).toBe(2);
    expect(shownLevel({ sweetness: 'sweet' }, 'sweetness')).toBe(5);
  });

  test('nothing for an axis that is not set, or a word outside the scale', () => {
    expect(shownLevel({}, 'tannin')).toBeNull();
    expect(shownLevel(null, 'tannin')).toBeNull();
    expect(shownLevel({ tannin: 'firm' }, 'tannin')).toBeNull();
  });

  test('a step\'s name stored as the word is not one of the profile\'s words: nothing', () => {
    // The server would refuse it, so a picker must not start on it as if it were stored.
    expect(shownLevel({ tannin: 'medium+' }, 'tannin')).toBeNull();
    expect(shownLevel({ body: 'medium-' }, 'body')).toBeNull();
    expect(shownLevel({ sweetness: 'medium-sweet' }, 'sweetness')).toBeNull();
  });
});

test('every step has a translation key of its own on its axis', () => {
  expect(stepKey('medium-')).toBe('mediumMinus');
  expect(stepKey('medium+')).toBe('mediumPlus');
  expect(stepKey('off-dry')).toBe('offdry');
  expect(stepKey('medium-dry')).toBe('mediumdry');
  expect(stepKey('medium-sweet')).toBe('mediumsweet');
  expect(stepKey('full')).toBe('full');
  for (const axis of LEVEL_AXES) {
    expect(new Set(AXES[axis].steps.map(stepKey)).size).toBe(5);
  }
});
