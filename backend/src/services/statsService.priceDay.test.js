/**
 * Statistics converts each price at the rate of its day (utils/priceDay):
 * the purchase date, else the day the price was set, else today's rate.
 * The cellar overview uses the same rule, so both give the same total.
 */
jest.mock('../utils/exchangeRates', () => ({
  getOrCreateDailySnapshot: jest.fn(),
  getRatesForDays: jest.fn(),
  convertCurrency: jest.requireActual('../utils/exchangeRates').convertCurrency,
}));
jest.mock('../utils/maturityUtils', () => ({
  buildProfileMap: jest.fn().mockResolvedValue(new Map()),
  classifyMaturity: jest.fn(() => null),
  classifyPersonalWindow: jest.fn(() => null),
  resolveWindowForBottle: jest.fn(() => null),
}));

const { getOrCreateDailySnapshot, getRatesForDays } = require('../utils/exchangeRates');
const { computeOverview } = require('./statsService');

const CELLAR = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const bottle = (over) => ({
  _id: { toString: () => over.id },
  cellar: { toString: () => CELLAR },
  wineDefinition: { _id: { toString: () => over.id }, name: 'W', type: 'red' },
  vintage: '2018',
  ...over,
});

const run = (activeBottles) => computeOverview({
  activeBottles,
  consumedBottles: [],
  cellars: [{ _id: CELLAR, name: 'Main' }],
  targetCurrency: 'NOK',
  targetRatingScale: '5',
});

beforeEach(() => {
  jest.clearAllMocks();
  getOrCreateDailySnapshot.mockResolvedValue({ rates: { USD: 1, SEK: 10, NOK: 11 } });
  getRatesForDays.mockResolvedValue(new Map([
    ['2025-03-04', { USD: 1, SEK: 10, NOK: 10 }],
    ['2026-01-15', { USD: 1, SEK: 10, NOK: 12 }],
  ]));
});

test('the purchase date, else the day the price was set, else today', async () => {
  const stats = await run([
    bottle({ id: 'a', price: 100, currency: 'SEK', purchaseDate: new Date('2025-03-04T00:00:00Z'), priceSetAt: new Date('2026-01-15T00:00:00Z') }),
    bottle({ id: 'b', price: 100, currency: 'SEK', priceSetAt: new Date('2026-01-15T09:00:00Z') }),
    bottle({ id: 'c', price: 100, currency: 'SEK' }),
  ]);
  expect(getRatesForDays).toHaveBeenCalledWith(['2025-03-04', '2026-01-15']);
  // 100 SEK at 2025-03-04 (100) + at 2026-01-15 (120) + today (110)
  expect(stats.overview.totalValue).toBe(330);
  expect(stats.topValueBottles.map((b) => b.price)).toEqual([120, 110, 100]);
});

test('prices already in the target currency ask for no rates', async () => {
  const stats = await run([
    bottle({ id: 'a', price: 250, currency: 'NOK', purchaseDate: new Date('2025-03-04T00:00:00Z') }),
  ]);
  expect(getRatesForDays).not.toHaveBeenCalled();
  expect(stats.overview.totalValue).toBe(250);
});
