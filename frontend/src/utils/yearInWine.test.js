import { defaultYear, bannerYear, cardsFor, waitUnit, inWindowPercent, CARD_MS } from './yearInWine';

const local = (y, m, d) => new Date(y, m - 1, d, 12);

describe('defaultYear and bannerYear', () => {
  test('the page opens on this year from 1 December, else on the year before', () => {
    expect(defaultYear(local(2026, 12, 1))).toBe(2026);
    expect(defaultYear(local(2026, 11, 30))).toBe(2025);
    expect(defaultYear(local(2027, 1, 5))).toBe(2026);
  });

  test('the Statistics banner shows in December and January only', () => {
    expect(bannerYear(local(2026, 12, 8))).toBe(2026);
    expect(bannerYear(local(2027, 1, 31))).toBe(2026);
    expect(bannerYear(local(2027, 2, 1))).toBeNull();
    expect(bannerYear(local(2026, 11, 30))).toBeNull();
  });
});

describe('cardsFor', () => {
  const full = {
    level: 'full',
    favourites: { grape: { name: 'Nebbiolo', count: 3 }, region: null, country: null, countries: 1 },
    best: {}, oldest: {}, longestHeld: {}, window: { withWindow: 2 }, money: {},
  };

  test('a full year has every card that has something to say, in order', () => {
    expect(cardsFor(full)).toEqual(['intro', 'opened', 'favourites', 'best', 'oldest', 'longest', 'window', 'money', 'outro']);
    expect(cardsFor({ ...full, best: null, window: null, money: null }))
      .toEqual(['intro', 'opened', 'favourites', 'oldest', 'longest', 'outro']);
    expect(cardsFor(full).length * CARD_MS).toBeLessThanOrEqual(20000);
  });

  test('a short year tells what came in and went out, and the money when there is any', () => {
    expect(cardsFor({ ...full, level: 'short' })).toEqual(['intro', 'opened', 'money', 'outro']);
    expect(cardsFor({ ...full, level: 'short', money: null })).toEqual(['intro', 'opened', 'outro']);
  });

  test('an empty year has no cards', () => {
    expect(cardsFor({ level: 'none' })).toEqual([]);
    expect(cardsFor(null)).toEqual([]);
  });
});

describe('waitUnit and inWindowPercent', () => {
  test('a wait reads in years from two, months from two, else days', () => {
    expect(waitUnit(2191)).toEqual({ unit: 'years', count: 5 });
    expect(waitUnit(729)).toEqual({ unit: 'months', count: 23 });
    expect(waitUnit(61)).toEqual({ unit: 'months', count: 2 });
    expect(waitUnit(45)).toEqual({ unit: 'days', count: 45 });
  });

  test('the in-window share is a whole percent of the bottles that had a window', () => {
    expect(inWindowPercent({ withWindow: 3, inWindow: 2 })).toBe(67);
    expect(inWindowPercent({ withWindow: 0, inWindow: 0 })).toBeNull();
    expect(inWindowPercent(null)).toBeNull();
  });
});
