import {
  latestYear, bannerYear, teaserYear, inviteYear, invitedKey, cardsFor, waitUnit, inWindowPercent, monthPeak, wallPlan, glassLayers, glassHalfWidth,
  lengthOf, weightOf, bubblesOf, timeTravel, mapCountries, GLASS,
} from './yearInWine';

const local = (y, m, d) => new Date(y, m - 1, d, 12);

describe('a year opens when it is over', () => {
  test('the page opens on the last year that is over: the running year waits for 1 January', () => {
    expect(latestYear(local(2026, 12, 31))).toBe(2025);
    expect(latestYear(local(2027, 1, 1))).toBe(2026);
    expect(latestYear(local(2027, 11, 30))).toBe(2026);
  });

  test('January has the banner for the year that just ended', () => {
    expect(bannerYear(local(2027, 1, 1))).toBe(2026);
    expect(bannerYear(local(2027, 1, 31))).toBe(2026);
    expect(bannerYear(local(2027, 2, 1))).toBeNull();
    expect(bannerYear(local(2026, 12, 31))).toBeNull();
  });

  test('the app invites to the year that just ended from 1 January to 31 March', () => {
    expect(inviteYear(local(2027, 1, 1))).toBe(2026);
    expect(inviteYear(local(2027, 3, 31))).toBe(2026);
    expect(inviteYear(local(2027, 4, 1))).toBeNull();
    expect(inviteYear(local(2026, 12, 31))).toBeNull();
    expect(invitedKey(2026)).toBe('yearInWine.invited.2026');
  });

  test('December announces the running year', () => {
    expect(teaserYear(local(2026, 12, 15))).toBe(2026);
    expect(teaserYear(local(2026, 12, 31))).toBe(2026);
    expect(teaserYear(local(2026, 12, 14))).toBeNull();
    expect(teaserYear(local(2026, 11, 30))).toBeNull();
    expect(teaserYear(local(2027, 1, 1))).toBeNull();
  });
});

describe('cardsFor', () => {
  const full = {
    year: 2026,
    level: 'full',
    added: { total: 3 },
    favourites: { grape: { name: 'Nebbiolo', count: 3 }, region: null, country: null, countries: 1 },
    drankByType: [{ type: 'red', count: 5 }],
    drankByMonth: [0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    best: {}, oldest: {}, longestHeld: {}, window: { withWindow: 2 }, money: {},
  };
  // The same year with something for every odd comparison.
  const rich = {
    ...full,
    added: { total: 40 },
    drankByType: [{ type: 'red', count: 5 }, { type: 'sparkling', count: 2 }],
    drankByCountry: [{ name: 'Italy', code: 'IT', count: 5 }, { name: 'France', code: 'FR', count: 2 }],
    vintageYears: { total: 120, bottles: 7 },
  };

  test('a full year has every card that has something to say, in order', () => {
    expect(cardsFor(full))
      .toEqual(['intro', 'opened', 'length', 'colours', 'months', 'favourites', 'best', 'patience', 'window', 'money', 'outro']);
    expect(cardsFor({ ...full, best: null, window: null, money: null }))
      .toEqual(['intro', 'opened', 'length', 'colours', 'months', 'favourites', 'patience', 'outro']);
  });

  test('the odd comparisons sit between the plain cards, each only with something to compare', () => {
    expect(cardsFor(rich)).toEqual([
      'intro', 'opened', 'length', 'colours', 'bubbles', 'months', 'favourites', 'world', 'best', 'patience', 'timeTravel',
      'window', 'weight', 'money', 'outro',
    ]);
    // No sparkling wine, one country, young bottles, a few added.
    expect(cardsFor({ ...rich, drankByType: full.drankByType })).not.toContain('bubbles');
    expect(cardsFor({ ...rich, drankByCountry: rich.drankByCountry.slice(0, 1) })).not.toContain('world');
    expect(cardsFor({ ...rich, vintageYears: { total: 12, bottles: 7 } })).not.toContain('timeTravel');
    expect(cardsFor({ ...rich, added: { total: 6 } })).not.toContain('weight');
  });

  test('the wait card is there for the oldest vintage or the longest wait alone', () => {
    expect(cardsFor({ ...full, oldest: null })).toContain('patience');
    expect(cardsFor({ ...full, longestHeld: null })).toContain('patience');
    expect(cardsFor({ ...full, oldest: null, longestHeld: null })).not.toContain('patience');
  });

  test('a year without the counts per type and per month has no card for them', () => {
    expect(cardsFor({ ...full, drankByType: [], drankByMonth: new Array(12).fill(0) }))
      .toEqual(['intro', 'opened', 'length', 'favourites', 'best', 'patience', 'window', 'money', 'outro']);
    expect(cardsFor({ ...full, drankByType: undefined, drankByMonth: undefined })).not.toContain('months');
  });

  test('a short year tells what came in and went out, and the money when there is any', () => {
    expect(cardsFor({ ...full, level: 'short' })).toEqual(['intro', 'opened', 'money', 'outro']);
    expect(cardsFor({ ...full, level: 'short', money: null })).toEqual(['intro', 'opened', 'outro']);
  });

  test('a short year that filled the cellar still gets the weight of what came in', () => {
    expect(cardsFor({ ...rich, level: 'short' })).toEqual(['intro', 'opened', 'weight', 'money', 'outro']);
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

describe('the odd comparisons', () => {
  test('bottles end to end are compared with the longest thing they are longer than', () => {
    expect(lengthOf(5)).toEqual({ metres: 1.5, than: null });
    expect(lengthOf(6).than).toBe('bicycle');
    expect(lengthOf(64).than).toBe('bowlingLane');
    expect(lengthOf(64).metres).toBeCloseTo(19.2, 5);
    expect(lengthOf(84).than).toBe('blueWhale');
    expect(lengthOf(2000).than).toBe('footballPitch');
    expect(lengthOf(undefined)).toEqual({ metres: 0, than: null });
  });

  test('the bottles added are compared with the heaviest thing they outweigh', () => {
    expect(weightOf(6)).toEqual({ kg: 7.5, than: null });
    expect(weightOf(7).than).toBe('watermelon');
    expect(weightOf(152)).toEqual({ kg: 190, than: 'panda' });
    expect(weightOf(160).than).toBe('piano');
    expect(weightOf(5000).than).toBe('car');
  });

  test('bubbles are counted from the sparkling bottles alone', () => {
    expect(bubblesOf([{ type: 'red', count: 30 }, { type: 'sparkling', count: 11 }])).toEqual({ bottles: 11, bubbles: 82.5e6 });
    expect(bubblesOf([{ type: 'red', count: 30 }])).toBeNull();
    expect(bubblesOf(undefined)).toBeNull();
  });

  test('the ages added up are counted back from the year, into the years BC when they reach that far', () => {
    expect(timeTravel({ total: 412, bottles: 60 }, 2026)).toEqual({ years: 412, to: 1614, bc: false });
    expect(timeTravel({ total: 2025, bottles: 300 }, 2026)).toEqual({ years: 2025, to: 1, bc: false });
    // There is no year 0: one year further back than the year 1 is 1 BC.
    expect(timeTravel({ total: 2026, bottles: 300 }, 2026)).toEqual({ years: 2026, to: 1, bc: true });
    expect(timeTravel({ total: 2500, bottles: 300 }, 2026)).toEqual({ years: 2500, to: 475, bc: true });
  });

  test('a few years added up are no journey', () => {
    expect(timeTravel({ total: 49, bottles: 20 }, 2026)).toBeNull();
    expect(timeTravel({ total: 50, bottles: 20 }, 2026)).not.toBeNull();
    expect(timeTravel(null, 2026)).toBeNull();
  });

  test('the map shows the countries it has a code for', () => {
    expect(mapCountries([{ name: 'Italy', code: 'IT', count: 3 }, { name: 'Elsewhere', code: null, count: 1 }]))
      .toEqual([{ name: 'Italy', code: 'IT', count: 3 }]);
    expect(mapCountries(undefined)).toEqual([]);
  });
});

describe('waitUnit and inWindowPercent', () => {
  test('a wait reads in years from two, months from two, else days', () => {
    expect(waitUnit(2191)).toEqual({ unit: 'years', count: 5 });
    expect(waitUnit(729)).toEqual({ unit: 'months', count: 23 });
    expect(waitUnit(61)).toEqual({ unit: 'months', count: 2 });
    expect(waitUnit(45)).toEqual({ unit: 'days', count: 45 });
    // At the edges the unit follows the count it shows: never "1 year" or "1 month".
    expect(waitUnit(730)).toEqual({ unit: 'months', count: 23 });
    expect(waitUnit(731)).toEqual({ unit: 'years', count: 2 });
    expect(waitUnit(60)).toEqual({ unit: 'days', count: 60 });
  });

  test('the in-window share is a whole percent of the bottles that had a window', () => {
    expect(inWindowPercent({ withWindow: 3, inWindow: 2 })).toBe(67);
    expect(inWindowPercent({ withWindow: 0, inWindow: 0 })).toBeNull();
    expect(inWindowPercent(null)).toBeNull();
  });
});
