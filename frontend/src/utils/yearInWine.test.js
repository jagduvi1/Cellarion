import {
  defaultYear, bannerYear, cardsFor, waitUnit, inWindowPercent, monthPeak, wallPlan, glassLayers, glassHalfWidth, GLASS, CARD_MS,
} from './yearInWine';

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
    drankByType: [{ type: 'red', count: 5 }],
    drankByMonth: [0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    best: {}, oldest: {}, longestHeld: {}, window: { withWindow: 2 }, money: {},
  };

  test('a full year has every card that has something to say, in order', () => {
    expect(cardsFor(full))
      .toEqual(['intro', 'opened', 'colours', 'months', 'favourites', 'best', 'patience', 'window', 'money', 'outro']);
    expect(cardsFor({ ...full, best: null, window: null, money: null }))
      .toEqual(['intro', 'opened', 'colours', 'months', 'favourites', 'patience', 'outro']);
    expect(cardsFor(full).length * CARD_MS).toBeLessThanOrEqual(22000);
  });

  test('the wait card is there for the oldest vintage or the longest wait alone', () => {
    expect(cardsFor({ ...full, oldest: null })).toContain('patience');
    expect(cardsFor({ ...full, longestHeld: null })).toContain('patience');
    expect(cardsFor({ ...full, oldest: null, longestHeld: null })).not.toContain('patience');
  });

  test('a year without the counts per type and per month has no card for them', () => {
    expect(cardsFor({ ...full, drankByType: [], drankByMonth: new Array(12).fill(0) }))
      .toEqual(['intro', 'opened', 'favourites', 'best', 'patience', 'window', 'money', 'outro']);
    expect(cardsFor({ ...full, drankByType: undefined, drankByMonth: undefined })).not.toContain('months');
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

describe('the figures behind the drawings', () => {
  test('the biggest month is the one with the most bottles, the earliest on a tie', () => {
    expect(monthPeak([0, 2, 0, 5, 1, 5, 0, 0, 0, 0, 0, 0])).toBe(3);
    expect(monthPeak(new Array(12).fill(0))).toBeNull();
    expect(monthPeak(undefined)).toBeNull();
  });

  test('the wall draws one bottle per bottle, drunk first', () => {
    expect(wallPlan({ drank: 3, gifted: 1, sold: 1, other: 0 }))
      .toEqual({ each: 1, bottles: ['drank', 'drank', 'drank', 'gifted', 'sold'] });
    expect(wallPlan(null)).toEqual({ each: 1, bottles: [] });
  });

  test('in a big year one drawn bottle stands for several, and a kind with any bottle keeps one', () => {
    const plan = wallPlan({ drank: 300, gifted: 2, sold: 0, other: 0 });
    expect(plan.each).toBe(5);
    expect(plan.bottles.filter((kind) => kind === 'drank')).toHaveLength(60);
    expect(plan.bottles.filter((kind) => kind === 'gifted')).toHaveLength(1);
    expect(plan.bottles.length).toBeLessThanOrEqual(72 + 3);
  });

  // The wine between two heights of the glass, by the same profile the layers are cut with.
  const wine = (top, bottom) => {
    let area = 0;
    for (let y = top; y < bottom; y += 0.01) area += glassHalfWidth(y + 0.005) * 0.01;
    return area;
  };

  test('the glass is filled from the bottom up, the most drunk type lowest, to the fill line', () => {
    const layers = glassLayers([{ type: 'red', count: 3 }, { type: 'white', count: 1 }, { type: 'dessert', count: 0 }]);
    expect(layers.map((layer) => layer.type)).toEqual(['red', 'white']);
    expect(layers[0].bottom).toBe(GLASS.bottomY);
    expect(layers[1].bottom).toBe(layers[0].top);
    expect(layers[1].top).toBe(GLASS.fillTopY);
    expect(layers.map((layer) => layer.share)).toEqual([0.75, 0.25]);
  });

  test('a layer is as large as its share of the bottles: by area, not by height', () => {
    const [red] = glassLayers([{ type: 'red', count: 3 }, { type: 'white', count: 1 }]);
    const share = wine(red.top, red.bottom) / wine(GLASS.fillTopY, GLASS.bottomY);
    expect(share).toBeCloseTo(0.75, 2);
    // The glass is narrow at the bottom: three quarters of the wine stands higher than three quarters of the way up.
    const height = (red.bottom - red.top) / (GLASS.bottomY - GLASS.fillTopY);
    expect(height).toBeGreaterThan(0.75);
  });

  test('one type fills the glass, and no bottles drunk leaves it empty', () => {
    expect(glassLayers([{ type: 'white', count: 4 }])).toEqual([
      { type: 'white', count: 4, share: 1, top: GLASS.fillTopY, bottom: GLASS.bottomY },
    ]);
    expect(glassLayers([])).toEqual([]);
    expect(glassLayers(undefined)).toEqual([]);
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
