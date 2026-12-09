/**
 * The weekly cellar value snapshot stores every cellar's cost basis and
 * replacement value in every supported currency (paidIn, estimatedIn) and in
 * USD (totalValue, replacementValue, for snapshots read the old way;
 * models/CellarValueSnapshot). Every amount must really be in the currency it
 * is stored under:
 *  - what was paid converts at the rate of its price day (the purchase date,
 *    else the day the price was set), else at the run's rates; the estimate at
 *    the run's rates (rounded to cents);
 *  - when today's rates cannot be had, the newest stored rates of the last 7
 *    days stand in, so one failed fetch does not cost every member the week;
 *  - with no rates from that week either, the run is skipped — a missing
 *    weekly point beats one that sums SEK as if it were dollars;
 *  - an amount whose currency is not in the rates map is left out and
 *    counted, never added as if it were USD;
 *  - a bottle with no market estimate counts at what was paid for it, in both
 *    figures alike;
 *  - the run first makes sure the rate history is stored
 *    (services/exchangeRateBackfill), and goes on when that fails.
 */
jest.mock('../models/User', () => ({}));
jest.mock('../models/Cellar', () => ({ distinct: jest.fn(), find: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn() }));
jest.mock('../models/CellarValueSnapshot', () => ({ bulkWrite: jest.fn() }));
jest.mock('./valuation', () => ({ resolveReplacementForBottles: jest.fn() }));
jest.mock('./exchangeRateBackfill', () => ({ backfillExchangeRates: jest.fn() }));
jest.mock('./audit', () => ({ logger: { warn: jest.fn() } }));
jest.mock('../utils/exchangeRates', () => ({
  ...jest.requireActual('../utils/exchangeRates'),
  getOrCreateDailySnapshot: jest.fn(),
  getRecentSnapshot: jest.fn(),
  getRatesForDays: jest.fn(),
}));

const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const CellarValueSnapshot = require('../models/CellarValueSnapshot');
const { resolveReplacementForBottles } = require('./valuation');
const { backfillExchangeRates } = require('./exchangeRateBackfill');
const { logger } = require('./audit');
const { getOrCreateDailySnapshot, getRecentSnapshot, getRatesForDays } = require('../utils/exchangeRates');
const { runCellarValueSnapshots } = require('./cellarValueSnapshotJob');

const USER = 'u'.repeat(24);
const CELLAR = 'c'.repeat(24);
const RATES = { USD: 1, SEK: 10.5, EUR: 0.92 };

const chain = (docs) => ({
  select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(docs) }),
});

function setup({ bottles = [], replacements = new Map(), rates = RATES, recent = null, dayRates = new Map() } = {}) {
  getOrCreateDailySnapshot.mockResolvedValue(rates ? { date: '2026-10-25', rates } : null);
  getRatesForDays.mockResolvedValue(dayRates);
  getRecentSnapshot.mockResolvedValue(recent);
  Cellar.distinct.mockResolvedValue([USER]);
  Cellar.find.mockReturnValue(chain([{ _id: CELLAR }]));
  Bottle.find.mockReturnValue(chain(bottles));
  resolveReplacementForBottles.mockResolvedValue(replacements);
  CellarValueSnapshot.bulkWrite.mockResolvedValue({});
  backfillExchangeRates.mockResolvedValue({ skipped: 'done' });
}

const storedSet = () => CellarValueSnapshot.bulkWrite.mock.calls[0][0][0].updateOne.update.$set;

let logSpy;
let warnSpy;
let errorSpy;

beforeEach(() => {
  jest.clearAllMocks();
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  logSpy.mockRestore();
  warnSpy.mockRestore();
  errorSpy.mockRestore();
});

describe('runCellarValueSnapshots — currencies', () => {
  test('a SEK bottle is stored converted to USD, rounded to cents', async () => {
    setup({
      bottles: [{ _id: 'b1', cellar: CELLAR, price: 100, currency: 'SEK' }],
      replacements: new Map([['b1', { amount: 250, currency: 'SEK', source: 'currentRelease' }]]),
    });

    await runCellarValueSnapshots();

    expect(CellarValueSnapshot.bulkWrite).toHaveBeenCalledTimes(1);
    const set = storedSet();
    expect(set.totalValue).toBe(9.52); // 100 / 10.5
    expect(set.replacementValue).toBe(23.81); // 250 / 10.5
    expect(set.bottleCount).toBe(1);
    expect(getRecentSnapshot).not.toHaveBeenCalled();
  });

  test('without today\'s rates the newest stored rates of the last 7 days are used', async () => {
    setup({
      bottles: [{ _id: 'b1', cellar: CELLAR, price: 100, currency: 'SEK' }],
      rates: null,
      recent: { date: '2026-10-21', rates: { USD: 1, SEK: 10 } },
    });

    await runCellarValueSnapshots();

    expect(getRecentSnapshot).toHaveBeenCalledWith(7);
    expect(CellarValueSnapshot.bulkWrite).toHaveBeenCalledTimes(1);
    expect(storedSet().totalValue).toBe(10); // 100 / 10, the stored day's rate
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0].join(' ')).toMatch(/2026-10-21/);
  });

  test('a failing rates lookup falls back to the stored rates the same way', async () => {
    setup({
      bottles: [{ _id: 'b1', cellar: CELLAR, price: 100, currency: 'SEK' }],
      recent: { date: '2026-10-20', rates: { USD: 1, SEK: 10 } },
    });
    getOrCreateDailySnapshot.mockRejectedValue(new Error('upstream down'));

    await runCellarValueSnapshots();

    expect(CellarValueSnapshot.bulkWrite).toHaveBeenCalledTimes(1);
    expect(storedSet().totalValue).toBe(10);
  });

  test('with no rates today nor from the last 7 days the run is skipped with one warning and nothing is stored', async () => {
    setup({
      bottles: [{ _id: 'b1', cellar: CELLAR, price: 100, currency: 'SEK' }],
      rates: null,
    });

    await expect(runCellarValueSnapshots()).resolves.toBeUndefined();

    expect(getRecentSnapshot).toHaveBeenCalledWith(7);
    expect(CellarValueSnapshot.bulkWrite).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  test('a failing rates lookup with no stored rates to fall back on skips the run the same way', async () => {
    setup({ bottles: [{ _id: 'b1', cellar: CELLAR, price: 100, currency: 'SEK' }] });
    getOrCreateDailySnapshot.mockRejectedValue(new Error('upstream down'));
    getRecentSnapshot.mockRejectedValue(new Error('db down'));

    await expect(runCellarValueSnapshots()).resolves.toBeUndefined();

    expect(CellarValueSnapshot.bulkWrite).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  test('an amount in a currency the rates lack is skipped and counted; USD amounts still sum', async () => {
    setup({
      bottles: [
        { _id: 'b1', cellar: CELLAR, price: 40, currency: 'USD' },
        { _id: 'b2', cellar: CELLAR, price: 5000, currency: 'XYZ' },
      ],
      replacements: new Map([
        ['b1', { amount: 60, currency: 'USD', source: 'currentRelease' }],
        ['b2', { amount: 5000, currency: 'XYZ', source: 'paid' }],
      ]),
    });

    await runCellarValueSnapshots();

    const set = storedSet();
    expect(set.totalValue).toBe(40);
    expect(set.replacementValue).toBe(60);
    expect(set.bottleCount).toBe(2);
    const summary = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(summary).toMatch(/2 amount\(s\) skipped/);
  });
});

describe('runCellarValueSnapshots — every currency, what was paid at its price day', () => {
  // The day the bottle was bought had other rates than the run.
  const BOUGHT = { USD: 1, SEK: 8, EUR: 0.8, NOK: 9 };
  const RUN = { USD: 1, SEK: 10, EUR: 0.9, NOK: 10 };

  test("what was paid is stored in every currency at the purchase day's rates; the estimate at the run's", async () => {
    setup({
      rates: RUN,
      bottles: [{ _id: 'b1', cellar: CELLAR, price: 400, currency: 'SEK', purchaseDate: new Date('2019-06-14T00:00:00Z') }],
      replacements: new Map([['b1', { amount: 600, currency: 'SEK', source: 'secondary' }]]),
      dayRates: new Map([['2019-06-14', BOUGHT]]),
    });

    await runCellarValueSnapshots();

    expect(getRatesForDays).toHaveBeenCalledWith(['2019-06-14']);
    const set = storedSet();
    expect(set.paidIn.SEK).toBe(400);
    expect(set.paidIn.USD).toBe(50); // 400 / 8
    expect(set.paidIn.EUR).toBe(40); // 400 / 8 * 0.8
    expect(set.paidIn.NOK).toBe(450); // 400 / 8 * 9
    expect(set.estimatedIn.SEK).toBe(600);
    expect(set.estimatedIn.USD).toBe(60); // 600 / 10
    expect(set.estimatedIn.NOK).toBe(600); // 600 / 10 * 10
    // The USD figures are the same numbers, for snapshots read the old way.
    expect(set.totalValue).toBe(50);
    expect(set.replacementValue).toBe(60);
  });

  test('a bottle with no market estimate is valued at what was paid for it: no gain or loss from the exchange rate alone', async () => {
    setup({
      rates: RUN,
      bottles: [{ _id: 'b1', cellar: CELLAR, price: 400, currency: 'SEK', purchaseDate: new Date('2019-06-14T00:00:00Z') }],
      replacements: new Map([['b1', { amount: 400, currency: 'SEK', source: 'paid' }]]),
      dayRates: new Map([['2019-06-14', BOUGHT]]),
    });

    await runCellarValueSnapshots();

    const set = storedSet();
    expect(set.estimatedIn).toEqual(set.paidIn);
    expect(set.estimatedIn.USD).toBe(50); // 400 / 8, not 400 / 10
    expect(set.estimatedIn.NOK).toBe(450);
    expect(set.replacementValue).toBe(set.totalValue);
  });

  test('a currency neither rate set has is left out of that currency only', async () => {
    setup({
      rates: RUN,
      bottles: [{ _id: 'b1', cellar: CELLAR, price: 400, currency: 'SEK', purchaseDate: new Date('2019-06-14T00:00:00Z') }],
      dayRates: new Map([['2019-06-14', BOUGHT]]),
    });

    await runCellarValueSnapshots();

    const set = storedSet();
    expect(set.paidIn.JPY).toBe(0);
    expect(set.paidIn.USD).toBe(50);
    expect(Object.keys(set.paidIn).sort()).toEqual(
      ['AUD', 'CAD', 'CHF', 'DKK', 'EUR', 'GBP', 'HKD', 'JPY', 'NOK', 'NZD', 'SEK', 'SGD', 'USD', 'ZAR'],
    );
  });

  test("when the price-day rates cannot be read, what was paid converts at the run's rates", async () => {
    setup({
      rates: RUN,
      bottles: [{ _id: 'b1', cellar: CELLAR, price: 400, currency: 'SEK', purchaseDate: new Date('2019-06-14T00:00:00Z') }],
    });
    getRatesForDays.mockRejectedValue(new Error('db away'));

    await runCellarValueSnapshots();

    expect(storedSet().paidIn.USD).toBe(40); // 400 / 10
    expect(CellarValueSnapshot.bulkWrite).toHaveBeenCalledTimes(1);
  });
});

describe('runCellarValueSnapshots — the rate history', () => {
  const BOTTLE = { _id: 'b1', cellar: CELLAR, price: 100, currency: 'SEK' };

  test('the run makes sure the rate history is stored before it reads a bottle', async () => {
    setup({ bottles: [BOTTLE] });

    await runCellarValueSnapshots();

    expect(backfillExchangeRates).toHaveBeenCalledTimes(1);
    expect(backfillExchangeRates.mock.invocationCallOrder[0]).toBeLessThan(Bottle.find.mock.invocationCallOrder[0]);
  });

  test('a history that cannot be checked is logged and the week\'s point is still stored', async () => {
    setup({ bottles: [BOTTLE] });
    backfillExchangeRates.mockRejectedValue(new Error('db down'));

    await runCellarValueSnapshots();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(CellarValueSnapshot.bulkWrite).toHaveBeenCalledTimes(1);
    expect(storedSet().totalValue).toBe(9.52);
  });
});
