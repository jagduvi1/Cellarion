/**
 * getRatesForDays — the rates a price converts at for its day: that day's
 * snapshot, else the newest one before it, else the oldest one stored.
 */
jest.mock('../models/ExchangeRateSnapshot', () => ({ find: jest.fn() }));

const ExchangeRateSnapshot = require('../models/ExchangeRateSnapshot');
const { getRatesForDays } = require('./exchangeRates');

const STORED = {
  '2026-02-20': { USD: 1, SEK: 10.0 },
  '2026-03-01': { USD: 1, SEK: 10.5 },
  '2026-06-10': { USD: 1, SEK: 9.5 },
};

beforeEach(() => {
  ExchangeRateSnapshot.find.mockReset();
  ExchangeRateSnapshot.find.mockImplementation((filter) => {
    const docs = filter.date?.$in
      ? filter.date.$in.filter((d) => STORED[d]).map((d) => ({ date: d, rates: STORED[d] }))
      : Object.keys(STORED).sort().map((date) => ({ date }));
    const chain = { sort: () => chain, lean: async () => docs };
    return chain;
  });
});

test('a day with its own snapshot uses it', async () => {
  const map = await getRatesForDays(['2026-03-01']);
  expect(map.get('2026-03-01')).toBe(STORED['2026-03-01']);
});

test('a day without one uses the newest snapshot before it', async () => {
  const map = await getRatesForDays(['2026-05-17', '2026-12-07']);
  expect(map.get('2026-05-17')).toBe(STORED['2026-03-01']);
  expect(map.get('2026-12-07')).toBe(STORED['2026-06-10']);
});

test('a day before the first snapshot uses the oldest one', async () => {
  const map = await getRatesForDays(['2019-08-01']);
  expect(map.get('2019-08-01')).toBe(STORED['2026-02-20']);
});

test('the rates are read once for each snapshot picked', async () => {
  await getRatesForDays(['2026-03-02', '2026-03-03', null, '2026-03-02']);
  expect(ExchangeRateSnapshot.find).toHaveBeenCalledTimes(2);
  // The stored days come from the date index alone: no _id, no rates.
  expect(ExchangeRateSnapshot.find.mock.calls[0][1]).toEqual({ _id: 0, date: 1 });
  expect(ExchangeRateSnapshot.find.mock.calls[1][0]).toEqual({ date: { $in: ['2026-03-01'] } });
});

test('no days, or no snapshot stored, is an empty map', async () => {
  await expect(getRatesForDays([])).resolves.toEqual(new Map());
  expect(ExchangeRateSnapshot.find).not.toHaveBeenCalled();
  ExchangeRateSnapshot.find.mockImplementation(() => {
    const chain = { sort: () => chain, lean: async () => [] };
    return chain;
  });
  await expect(getRatesForDays(['2026-03-01'])).resolves.toEqual(new Map());
});
