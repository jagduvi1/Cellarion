/**
 * MCP year_in_review — the app's year in wine (services/yearInWine) for an AI
 * client. The money sits behind a "do you dare?" cover in the app, so the tool
 * returns it only with include_cost:true.
 */
jest.mock('../services/yearInWine', () => ({ computeYearInWine: jest.fn() }));

const { computeYearInWine } = require('../services/yearInWine');
const { allTools } = require('./registry');
require('./tools/yearInReview');

const tool = allTools().find((t) => t.name === 'year_in_review');
const CTX = { user: { id: 'a'.repeat(24) }, scopes: ['read'] };
const parse = (res) => JSON.parse(res.content[0].text);

const bottle = { id: 'b1', cellarId: 'c1', name: 'Barolo', producer: 'Vietti', vintage: '2016', type: 'red' };
const YEAR = {
  year: 2026, level: 'full', joinedThisYear: false, currency: 'SEK', ratingScale: '5',
  opened: { total: 6, drank: 5, gifted: 1, sold: 0, other: 0 },
  added: { total: 9, stillInCellar: 7, net: 3 },
  drankByMonth: [0, 1, 0, 0, 0, 2, 0, 0, 1, 0, 1, 0],
  drankByType: [{ type: 'red', count: 4 }, { type: 'white', count: 1 }],
  drankByCountry: [{ name: 'Italy', count: 4, code: 'IT' }, { name: 'Germany', count: 1, code: 'DE' }],
  vintageYears: { total: 46, bottles: 5 },
  favourites: {
    grape: { name: 'Nebbiolo', count: 3 }, region: null, country: null, countries: 1,
    topGrapes: [{ name: 'Nebbiolo', count: 3 }, { name: 'Riesling', count: 1 }], topRegions: [], topCountries: [{ name: 'Italy', count: 4, code: 'IT' }],
  },
  best: { bottle, rating: 5, ratingScale: '5', note: 'Silky' },
  oldest: { bottle, vintage: 2016, age: 10 },
  longestHeld: { bottle, days: 400 },
  window: { withWindow: 4, inWindow: 3, atPeak: 1, tooYoung: 1, past: 0 },
  money: {
    spent: { amount: 1200, priced: 4, of: 5 },
    drank: { amount: 900, priced: 3, of: 5, perBottle: 300, perGlass: 50 },
    gifted: { amount: 150, priced: 1, of: 1 },
    priciest: { bottle, price: 400 },
  },
};

beforeEach(() => {
  jest.clearAllMocks();
  computeYearInWine.mockResolvedValue({ ok: true, year: YEAR });
});

test('is a read tool, annotated read-only', () => {
  expect(tool.scope).toBe('read');
  expect(tool.annotations.readOnlyHint).toBe(true);
});

test('leaves the money out unless it is asked for', async () => {
  const body = parse(await tool.handler({ year: 2026 }, CTX));
  expect(body.data.cost).toBeUndefined();
  expect(body.data.currency).toBeUndefined();
  expect(JSON.stringify(body.data)).not.toMatch(/1200|"price"/);
  expect(body.data.best_bottle).toMatchObject({ bottle_id: 'b1', rating: 5, note: 'Silky' });
  expect(body.data.drinking_window).toEqual({ with_window: 4, in_window: 3, at_peak: 1, too_young: 1, past: 0 });
});

test('carries the counts behind the graphics of the page: per month, per type, the top lists', async () => {
  const body = parse(await tool.handler({ year: 2026 }, CTX));
  expect(body.data.drunk_by_month).toEqual(YEAR.drankByMonth);
  expect(body.data.drunk_by_type).toEqual(YEAR.drankByType);
  expect(body.data.drunk_by_country).toEqual(YEAR.drankByCountry);
  expect(body.data.vintage_years).toEqual({ total: 46, bottles: 5 });
  expect(body.data.favourites.top_grapes).toEqual(YEAR.favourites.topGrapes);
  expect(body.data.favourites.top_regions).toEqual([]);
  expect(body.data.favourites.top_countries).toEqual(YEAR.favourites.topCountries);
});

test('include_cost adds the money, each figure with how many bottles had a price', async () => {
  const body = parse(await tool.handler({ year: 2026, include_cost: true }, CTX));
  expect(body.data.currency).toBe('SEK');
  expect(body.data.cost.spent).toEqual({ amount: 1200, priced: 4, of: 5 });
  expect(body.data.cost.drank).toEqual({ amount: 900, priced: 3, of: 5, per_bottle: 300, per_glass: 50 });
  expect(body.data.cost.priciest).toMatchObject({ bottle_id: 'b1', price: 400 });
});

test('passes the year and time zone through, and reports a year that is not one', async () => {
  await tool.handler({ year: 2025, time_zone: 'Europe/Stockholm' }, CTX);
  expect(computeYearInWine).toHaveBeenCalledWith({ userId: CTX.user.id, year: 2025, timeZone: 'Europe/Stockholm' });

  computeYearInWine.mockResolvedValue({ ok: false, code: 'invalid', message: 'year must be a whole year from 2000 to 2026' });
  const res = await tool.handler({ year: 1990 }, CTX);
  expect(res.isError).toBe(true);
  expect(res.content[0].text).toMatch(/2000 to 2026/);
});
