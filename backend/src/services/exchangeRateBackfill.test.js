/**
 * services/exchangeRateBackfill — the ECB reference rates for the days before
 * the first daily snapshot: read as USD-based rates, added once, never over a
 * stored day, and tried again the next day when the file cannot be used.
 */
jest.mock('../models/ExchangeRateSnapshot', () => ({ findOne: jest.fn(), bulkWrite: jest.fn() }));
jest.mock('../models/SiteConfig', () => ({ exists: jest.fn(), updateOne: jest.fn() }));
jest.mock('../utils/exchangeRates', () => ({
  forgetStoredRateDays: jest.fn(),
  convertCurrency: jest.requireActual('../utils/exchangeRates').convertCurrency,
}));
jest.mock('./audit', () => ({ logger: { info: jest.fn(), warn: jest.fn() } }));

const ExchangeRateSnapshot = require('../models/ExchangeRateSnapshot');
const SiteConfig = require('../models/SiteConfig');
const { forgetStoredRateDays, convertCurrency } = require('../utils/exchangeRates');
const { logger } = require('./audit');
const { backfillExchangeRates, parseEcbHistory, DONE_KEY } = require('./exchangeRateBackfill');

const day = (date, rates) =>
  `<Cube time="${date}">${Object.entries(rates).map(([c, r]) => `<Cube currency="${c}" rate="${r}"/>`).join('')}</Cube>`;

// Newest first, as the ECB writes it.
const HISTORY = '<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope><Cube>'
  + day('2026-03-02', { USD: '1.25', SEK: '11.5', GBP: '0.85' })
  + day('2026-02-27', { USD: '1.2', SEK: '11.4', GBP: '0.84' })
  + day('2026-02-26', { SEK: '11.3' })
  + day('2026-02-25', { USD: '1.1', SEK: 'n/a', GBP: '0.83' })
  + day('1999-01-04', { USD: '1.1789', SEK: '9.4696', GBP: '0.7111' })
  + '</Cube></gesmes:Envelope>';

const NOW = new Date('2026-12-09T03:19:00Z');

function storedFirstDaily(date) {
  ExchangeRateSnapshot.findOne.mockReturnValue({ sort: () => ({ lean: async () => (date ? { date } : null) }) });
}
const addedDays = () => ExchangeRateSnapshot.bulkWrite.mock.calls.flatMap(([ops]) => ops.map((op) => op.updateOne.filter.date));

beforeEach(() => {
  jest.clearAllMocks();
  SiteConfig.exists.mockResolvedValue(null);
  SiteConfig.updateOne.mockResolvedValue({});
  ExchangeRateSnapshot.bulkWrite.mockImplementation(async (ops) => ({ upsertedCount: ops.length }));
  storedFirstDaily('2026-02-27');
});

describe('parseEcbHistory', () => {
  test('euro rates become USD-based rates, oldest day first', () => {
    const days = parseEcbHistory(HISTORY);
    expect(days.map((d) => d.date)).toEqual(['1999-01-04', '2026-02-25', '2026-02-27', '2026-03-02']);
    const { rates } = days.find((d) => d.date === '2026-02-27');
    expect(rates.USD).toBe(1);
    expect(rates.EUR).toBeCloseTo(1 / 1.2, 10);
    expect(rates.SEK).toBeCloseTo(11.4 / 1.2, 10);
    expect(rates.GBP).toBeCloseTo(0.84 / 1.2, 10);
  });

  test('a price converts at the ECB\'s own cross rate', () => {
    const { rates } = parseEcbHistory(HISTORY).find((d) => d.date === '2026-02-27');
    expect(convertCurrency(100, 'EUR', 'SEK', rates)).toBeCloseTo(1140, 8);
    expect(convertCurrency(100, 'GBP', 'SEK', rates)).toBeCloseTo((100 / 0.84) * 11.4, 8);
  });

  test('a day without a dollar rate is left out, and so is a rate that is not a number', () => {
    const days = parseEcbHistory(HISTORY);
    expect(days.find((d) => d.date === '2026-02-26')).toBeUndefined();
    const { rates } = days.find((d) => d.date === '2026-02-25');
    expect(rates).not.toHaveProperty('SEK');
    expect(rates.GBP).toBeCloseTo(0.83 / 1.1, 10);
  });

  test('anything else reads as no days', () => {
    expect(parseEcbHistory('<html>ECB Data Portal: HTTP status code 503</html>')).toEqual([]);
    expect(parseEcbHistory(null)).toEqual([]);
  });
});

describe('backfillExchangeRates', () => {
  test('adds the days before the first daily snapshot, never over a stored day, and marks the run', async () => {
    const result = await backfillExchangeRates({ fetchHistory: async () => ({ text: HISTORY }), now: NOW });

    expect(result).toEqual({ added: 2, before: '2026-02-27' });
    expect(addedDays()).toEqual(['1999-01-04', '2026-02-25']);
    // The first daily snapshot is found among the days the daily fetch stored.
    expect(ExchangeRateSnapshot.findOne.mock.calls[0][0]).toEqual({ source: { $ne: 'ecb' } });
    const [op] = ExchangeRateSnapshot.bulkWrite.mock.calls[0][0];
    expect(op.updateOne.upsert).toBe(true);
    expect(op.updateOne.update).toEqual({
      $setOnInsert: expect.objectContaining({ date: '1999-01-04', source: 'ecb', rates: expect.objectContaining({ USD: 1 }) }),
    });
    expect(ExchangeRateSnapshot.bulkWrite.mock.calls[0][1]).toEqual({ ordered: false });
    expect(forgetStoredRateDays).toHaveBeenCalledTimes(1);
    expect(SiteConfig.updateOne).toHaveBeenCalledWith(
      { key: DONE_KEY },
      { $set: { value: expect.objectContaining({ source: 'ecb', added: 2, before: '2026-02-27' }), updatedAt: expect.any(Date) } },
      { upsert: true }
    );
  });

  test('an install with no snapshot gets every day before today', async () => {
    storedFirstDaily(null);
    const result = await backfillExchangeRates({ fetchHistory: async () => ({ text: HISTORY }), now: new Date('2026-03-02T03:19:00Z') });
    expect(result.before).toBe('2026-03-02');
    expect(addedDays()).toEqual(['1999-01-04', '2026-02-25', '2026-02-27']);
  });

  test('once marked, it neither fetches nor writes', async () => {
    SiteConfig.exists.mockResolvedValue({ _id: 'x' });
    const fetchHistory = jest.fn();
    await expect(backfillExchangeRates({ fetchHistory, now: NOW })).resolves.toEqual({ skipped: 'done' });
    expect(fetchHistory).not.toHaveBeenCalled();
    expect(ExchangeRateSnapshot.bulkWrite).not.toHaveBeenCalled();
  });

  test('a failed fetch writes nothing and leaves the run for tomorrow', async () => {
    const result = await backfillExchangeRates({ fetchHistory: async () => ({ error: 'HTTP 503' }), now: NOW });
    expect(result).toEqual({ failed: 'fetch' });
    expect(ExchangeRateSnapshot.bulkWrite).not.toHaveBeenCalled();
    expect(SiteConfig.updateOne).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith({ error: 'HTTP 503' }, expect.any(String));
  });

  test('a file cut short (no 1999) writes nothing and leaves the run for tomorrow', async () => {
    const cut = HISTORY.slice(0, HISTORY.indexOf('<Cube time="1999-01-04">'));
    const result = await backfillExchangeRates({ fetchHistory: async () => ({ text: cut }), now: NOW });
    expect(result).toEqual({ failed: 'incomplete' });
    expect(ExchangeRateSnapshot.bulkWrite).not.toHaveBeenCalled();
    expect(SiteConfig.updateOne).not.toHaveBeenCalled();
  });

  test('the days are written in batches of 500', async () => {
    storedFirstDaily(null);
    let many = '';
    const start = Date.UTC(1999, 0, 4);
    for (let i = 0; i < 1203; i++) {
      many += day(new Date(start + i * 86400000).toISOString().slice(0, 10), { USD: '1.1', SEK: '9.4' });
    }
    const result = await backfillExchangeRates({ fetchHistory: async () => ({ text: `<Cube>${many}</Cube>` }), now: NOW });
    expect(result.added).toBe(1203);
    expect(ExchangeRateSnapshot.bulkWrite.mock.calls.map(([ops]) => ops.length)).toEqual([500, 500, 203]);
  });
});
