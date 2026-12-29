/**
 * statsService maturity coverage + forecast (BUG 5).
 *
 * WHY THIS TEST EXISTS:
 * classifyMaturity prefers a bottle's PERSONAL drink window (drinkFrom/drinkTo)
 * over the sommelier profile. Two knock-on bugs followed:
 *   1. maturityCoverage.sommSet ("N with sommelier profiles") was incremented for
 *      personal-window bottles that have NO reviewed profile — an overcount.
 *   2. the 10-year forecast used profile years even when a personal window
 *      governed the bucket, and excluded personal-only bottles entirely — so the
 *      forecast disagreed with the phase buckets.
 *
 * Chosen semantics (documented in statsService.js):
 *   - sommSet  = bottles that actually have a reviewed sommelier profile.
 *   - none     = bottles with NO signal at all (no personal window, no profile).
 *   - personal-only bottles count toward NEITHER coverage bucket but still land
 *     in a phase bucket and the forecast, using their personal years.
 *
 * Models / rate snapshot are mocked so no MongoDB is needed.
 */

jest.mock('../utils/exchangeRates', () => ({
  getOrCreateDailySnapshot: jest.fn().mockResolvedValue(null),
  convertCurrency: jest.fn((amt) => amt),
}));
jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn() }));

const { computeOverview } = require('./statsService');
const WineVintageProfile = require('../models/WineVintageProfile');
const { convertCurrency } = require('../utils/exchangeRates');

beforeAll(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-06-15T00:00:00Z'));
});
afterAll(() => jest.useRealTimers());

beforeEach(() => jest.clearAllMocks());

const runOverview = (activeBottles, profiles = []) => {
  // buildProfileMap issues one find({...}).lean(); return the given reviewed profiles.
  WineVintageProfile.find.mockReturnValue({ lean: () => Promise.resolve(profiles) });
  return computeOverview({
    activeBottles,
    consumedBottles: [],
    cellars: [{ _id: 'c1', name: 'Main' }],
    targetCurrency: 'USD',
    targetRatingScale: '100',
  });
};

describe('urgencyLadder image (HA "Drink soon" photos)', () => {
  const ladderImage = async (image) => {
    const stats = await runOverview([
      { _id: 'b1', cellar: 'c1', vintage: '2015', drinkFrom: 2016, drinkTo: 2020, wineDefinition: { _id: 'wd1', name: 'Old Red', image } },
    ]);
    return stats.urgencyLadder[0].image;
  };

  test('an uploaded registry photo gives its thumbnail path', async () => {
    expect(await ladderImage('/api/uploads/processed/abc-123.webp')).toBe('/api/uploads/thumbs/processed/abc-123.webp.webp');
  });

  test('a data: URI, another host\'s URL and a missing image give null', async () => {
    expect(await ladderImage('data:image/png;base64,AAAA')).toBeNull();
    expect(await ladderImage('https://elsewhere.example/api/uploads/processed/abc-123.webp')).toBeNull();
    expect(await ladderImage(undefined)).toBeNull();
  });
});

const forecastByYear = (stats) => Object.fromEntries(stats.maturityForecast.map((d) => [d.year, d.count]));

describe('maturityCoverage.sommSet (BUG 5)', () => {
  test('a personal-window bottle with NO profile is NOT counted as sommSet', async () => {
    const stats = await runOverview([
      { cellar: 'c1', vintage: '2018', drinkFrom: 2024, drinkTo: 2028, wineDefinition: { _id: 'wd1' } },
    ]);
    expect(stats.maturity.peak).toBe(1);        // classified via the personal window
    expect(stats.maturityCoverage.sommSet).toBe(0); // but NOT a sommelier profile
    expect(stats.maturityCoverage.none).toBe(0);    // and not "without data" either
  });

  test('a bottle with a reviewed profile IS counted as sommSet', async () => {
    const stats = await runOverview(
      [{ cellar: 'c1', vintage: '2019', wineDefinition: { _id: 'wd2' } }],
      [{ wineDefinition: 'wd2', vintage: '2019', status: 'reviewed', peakFrom: 2025, peakUntil: 2030 }],
    );
    expect(stats.maturity.peak).toBe(1);
    expect(stats.maturityCoverage.sommSet).toBe(1);
    expect(stats.maturityCoverage.none).toBe(0);
  });

  test('a bottle with neither a personal window nor a profile is "without data" (none)', async () => {
    const stats = await runOverview([
      { cellar: 'c1', vintage: '2019', wineDefinition: { _id: 'wd3' } },
    ]);
    expect(stats.maturity.noProfile).toBe(1);
    expect(stats.maturityCoverage.none).toBe(1);
    expect(stats.maturityCoverage.sommSet).toBe(0);
  });

  test('a reviewed-but-empty profile (no window boundaries) is NOT sommSet and lands in noProfile', async () => {
    // The bottle must not be counted "with a sommelier profile" while it shows in
    // the No Profile segment — that would be an internal contradiction.
    const stats = await runOverview(
      [{ cellar: 'c1', vintage: '2019', wineDefinition: { _id: 'wd4' } }],
      [{ wineDefinition: 'wd4', vintage: '2019', status: 'reviewed', sommNotes: 'reviewed but no window' }],
    );
    expect(stats.maturity.noProfile).toBe(1);
    expect(stats.maturityCoverage.sommSet).toBe(0);
    expect(stats.maturityCoverage.none).toBe(1);
  });
});

describe('urgencyLadder order: time first, as the cellar\'s "Drink Soon→Later"; the price decides within a year', () => {
  const own = (id, name, drinkTo, over = {}) => ({ _id: id, cellar: 'c1', vintage: '2010', drinkFrom: 2012, drinkTo, wineDefinition: { _id: `wd-${id}`, name }, ...over });

  test('past the window first, the one that ended longest ago on top; then late, the first to end on top', async () => {
    const { urgencyLadder } = await runOverview(
      [
        own('late-2029', 'Late B', 2029, { peakUntil: 2024, price: 900 }),
        own('ended-2025', 'Ended B', 2025, { price: 500 }),
        own('late-2027', 'Late A', 2027, { peakUntil: 2024, price: 5 }),
        own('ended-2019', 'Ended A', 2019, { price: 10 }),
        { _id: 'curated', cellar: 'c1', vintage: '2012', wineDefinition: { _id: 'wd9', name: 'Curated' } },
      ],
      [{ wineDefinition: 'wd9', vintage: '2012', status: 'reviewed', peakFrom: 2015, peakUntil: 2020, lateFrom: 2021, lateUntil: 2023 }],
    );
    expect(urgencyLadder.map((u) => [u.id, u.status, u.drinkUntil])).toEqual([
      ['ended-2019', 'declining', 2019],
      ['curated', 'declining', 2023],
      ['ended-2025', 'declining', 2025],
      ['late-2027', 'late', 2027],
      ['late-2029', 'late', 2029],
    ]);
  });

  test('windows that end the same year: the dearer bottle on top, one without a price last', async () => {
    const { urgencyLadder } = await runOverview([
      own('none', 'No price', 2024), own('cheap', 'Cheap', 2024, { price: 80 }), own('dear', 'Dear', 2024, { price: 900 }),
      own('older', 'Older and cheap', 2023, { price: 40 }),
    ]);
    expect(urgencyLadder.map((u) => u.id)).toEqual(['older', 'dear', 'cheap', 'none']);
  });

  test('by time it is the order the cellar list sorts the same bottles in', async () => {
    const { buildMaturitySortKeys, compareMaturitySortKeys } = require('../utils/maturityUtils');
    const bottles = [own('a', 'A', 2024, { price: 90 }), own('b', 'B', 2018), own('c', 'C', 2028, { peakUntil: 2020, price: 700 }), own('d', 'D', 2022, { price: 300 })];
    const keys = buildMaturitySortKeys(bottles, new Map());
    const cellar = [...bottles].sort((x, y) => compareMaturitySortKeys(keys.get(x._id), keys.get(y._id))).map((b) => b._id);
    expect((await runOverview(bottles)).urgencyLadder.map((u) => u.id)).toEqual(cellar);
  });

  test('a late stage with no last year has none, and comes after those that have one', async () => {
    const { urgencyLadder } = await runOverview([
      own('open', 'Open end', null, { peakUntil: 2024 }),
      own('ends', 'Ends', 2030, { peakUntil: 2024 }),
    ]);
    expect(urgencyLadder.map((u) => [u.id, u.drinkUntil])).toEqual([['ends', 2030], ['open', null]]);
  });
});

describe('urgencyLadder bottle id (HA consume support)', () => {
  test('urgency items carry the bottle id so API consumers can act on them', async () => {
    const stats = await runOverview([
      // drinkTo in the past → 'declining' → lands on the urgency ladder
      { _id: 'b1', cellar: 'c1', vintage: '2015', drinkFrom: 2016, drinkTo: 2020, wineDefinition: { _id: 'wd1', name: 'Old Red' } },
    ]);
    expect(stats.urgencyLadder).toHaveLength(1);
    expect(stats.urgencyLadder[0].id).toBe('b1');
    expect(stats.urgencyLadder[0].name).toBe('Old Red');
  });

  test('a bottle without _id omits the id field instead of crashing', async () => {
    const stats = await runOverview([
      { cellar: 'c1', vintage: '2015', drinkFrom: 2016, drinkTo: 2020, wineDefinition: { _id: 'wd1' } },
    ]);
    expect(stats.urgencyLadder).toHaveLength(1);
    expect(stats.urgencyLadder[0].id).toBeUndefined();
  });

  test('a price carries over in the target currency', async () => {
    const stats = await runOverview([
      { cellar: 'c1', vintage: '2015', price: 42.5, drinkFrom: 2016, drinkTo: 2020, wineDefinition: { _id: 'wd1' } },
    ]);
    expect(stats.urgencyLadder[0].price).toBe(42.5);
  });

  test('a price with no rate to the target currency is null, not 0', async () => {
    convertCurrency.mockImplementation(() => null);
    let stats;
    try {
      stats = await runOverview([
        { cellar: 'c1', vintage: '2015', price: 300, currency: 'NOK', drinkFrom: 2016, drinkTo: 2020, wineDefinition: { _id: 'wd1' } },
      ]);
    } finally {
      convertCurrency.mockImplementation((amt) => amt);
    }
    expect(stats.urgencyLadder[0].price).toBeNull();
  });
});

describe('maturityForecast personal-window consistency (BUG 5)', () => {
  test('a personal-only bottle is included in the forecast using its own years', async () => {
    const stats = await runOverview([
      { cellar: 'c1', vintage: '2018', drinkFrom: 2024, drinkTo: 2028, wineDefinition: { _id: 'wd1' } },
    ]);
    expect(stats.maturity.peak).toBe(1);
    const byYear = forecastByYear(stats);
    expect(byYear[2026]).toBe(1); // inside 2024–2028
    expect(byYear[2028]).toBe(1); // last in-window year
    expect(byYear[2029]).toBe(0); // past drinkTo
  });

  test('a personal override on a profiled wine uses the personal years, not the profile years', async () => {
    const stats = await runOverview(
      [{ cellar: 'c1', vintage: '2019', drinkFrom: 2031, drinkTo: 2033, wineDefinition: { _id: 'wd2' } }],
      [{ wineDefinition: 'wd2', vintage: '2019', status: 'reviewed', peakFrom: 2025, peakUntil: 2030 }],
    );
    // Personal window governs the bucket (not-ready in 2026) …
    expect(stats.maturity.notReady).toBe(1);
    // … the wine still HAS a reviewed profile, so it honestly counts as sommSet …
    expect(stats.maturityCoverage.sommSet).toBe(1);
    // … but the forecast uses the personal 2031–2033 window, not the profile 2025–2030.
    const byYear = forecastByYear(stats);
    expect(byYear[2026]).toBe(0);
    expect(byYear[2031]).toBe(1);
    expect(byYear[2033]).toBe(1);
    expect(byYear[2034]).toBe(0);
  });

  test('a profile-only bottle still forecasts from its profile window', async () => {
    const stats = await runOverview(
      [{ cellar: 'c1', vintage: '2019', wineDefinition: { _id: 'wd2' } }],
      [{ wineDefinition: 'wd2', vintage: '2019', status: 'reviewed', peakFrom: 2027, peakUntil: 2029 }],
    );
    const byYear = forecastByYear(stats);
    expect(byYear[2026]).toBe(0);
    expect(byYear[2027]).toBe(1);
    expect(byYear[2029]).toBe(1);
    expect(byYear[2030]).toBe(0);
  });
});

/**
 * The rating distribution three ways: someone who rates only when drinking
 * would see zero in every band if only the ratings on bottles still in the
 * cellar were counted. Each drunk bottle counts
 * with the rating given when drinking (else the one on the bottle), and "all"
 * counts every bottle once.
 */
describe('ratingViews', () => {
  const run = (activeBottles, consumedBottles) => {
    WineVintageProfile.find.mockReturnValue({ lean: () => Promise.resolve([]) });
    return computeOverview({
      activeBottles, consumedBottles, cellars: [{ _id: 'c1', name: 'Main' }], targetCurrency: 'USD', targetRatingScale: '100',
    });
  };
  const wd = { _id: 'wd1', type: 'red' };

  test('ratings given when drinking count, in the history view and in all', async () => {
    const stats = await run(
      [{ cellar: 'c1', vintage: '2018', wineDefinition: wd }], // no rating
      [
        { cellar: 'c1', status: 'drank', consumedAt: new Date('2026-01-01'), consumedRating: 92, consumedRatingScale: '100', wineDefinition: wd },
        { cellar: 'c1', status: 'drank', consumedAt: new Date('2026-02-01'), consumedRating: 3, consumedRatingScale: '5', wineDefinition: wd },
      ],
    );
    const v = stats.ratingViews;
    expect(v.cellar.count).toBe(0);
    expect(v.history.count).toBe(2);
    // 92/100 → 77.5 and 3 stars → 50 on the shared 0–100 scale.
    expect(v.history.byRating['61-80']).toBe(1);
    expect(v.history.byRating['41-60']).toBe(1);
    expect(Object.values(v.history.byRating).reduce((a, b) => a + b, 0)).toBe(2);
    expect(v.all.byRating).toEqual(v.history.byRating);
    expect(v.all.avg).toBe(v.history.avg);
    // The old fields are unchanged: the in-cellar distribution.
    expect(Object.values(stats.byRating).reduce((a, b) => a + b, 0)).toBe(0);
  });

  test('a drunk bottle rated before AND when drinking counts once, with the rating given when drinking', async () => {
    const stats = await run([], [
      { cellar: 'c1', status: 'drank', consumedAt: new Date('2026-01-01'), rating: 2, ratingScale: '5', consumedRating: 95, consumedRatingScale: '100', wineDefinition: wd },
    ]);
    expect(stats.ratingViews.history.count).toBe(1);
    expect(stats.ratingViews.history.byRating['81-100']).toBe(1);
  });

  test('a drunk bottle with only its earlier rating counts with that one; all = cellar + drunk', async () => {
    const stats = await run(
      // 4.5 stars → 87.5; 4 stars → 75.
      [{ cellar: 'c1', vintage: '2018', rating: 4.5, ratingScale: '5', wineDefinition: wd }],
      [{ cellar: 'c1', status: 'gifted', consumedAt: new Date('2026-01-01'), rating: 4, ratingScale: '5', wineDefinition: wd }],
    );
    const v = stats.ratingViews;
    expect(v.cellar.byRating['81-100']).toBe(1);
    expect(v.history.byRating['61-80']).toBe(1);
    expect(v.all.count).toBe(2);
    expect(v.all.byRating).toEqual({ '0-20': 0, '21-40': 0, '41-60': 0, '61-80': 1, '81-100': 1 });
    expect(v.all.avg).toBe(81.3);
  });

  test('no ratings anywhere: every view is empty with no average', async () => {
    const stats = await run([{ cellar: 'c1', vintage: '2018', wineDefinition: wd }], []);
    for (const view of ['all', 'cellar', 'history']) {
      expect(stats.ratingViews[view].count).toBe(0);
      expect(stats.ratingViews[view].avg).toBeNull();
    }
  });
});
