/**
 * getRatesForDays — the rates a price converts at for its day: that day's
 * snapshot, else the newest one before it, else the oldest one stored. The
 * stored days are read once and kept until a day is stored.
 */
jest.mock('../models/ExchangeRateSnapshot', () => ({ find: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('https', () => ({ get: jest.fn() }));

const https = require('https');
const { EventEmitter } = require('events');
const ExchangeRateSnapshot = require('../models/ExchangeRateSnapshot');
const { getRatesForDays, forgetStoredRateDays, getOrCreateDailySnapshot } = require('./exchangeRates');

const STORED = {
  '2026-02-20': { USD: 1, SEK: 10.0 },
  '2026-03-01': { USD: 1, SEK: 10.5 },
  '2026-06-10': { USD: 1, SEK: 9.5 },
};

beforeEach(() => {
  forgetStoredRateDays();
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

test('the stored days are read once, and again after a day is stored', async () => {
  await getRatesForDays(['2026-03-02']);
  await getRatesForDays(['2026-06-11']);
  const storedDayReads = () => ExchangeRateSnapshot.find.mock.calls.filter(([filter]) => !filter.date).length;
  expect(storedDayReads()).toBe(1);

  STORED['2026-06-11'] = { USD: 1, SEK: 9.0 };
  try {
    forgetStoredRateDays();
    const map = await getRatesForDays(['2026-06-11']);
    expect(storedDayReads()).toBe(2);
    expect(map.get('2026-06-11')).toBe(STORED['2026-06-11']);
  } finally {
    delete STORED['2026-06-11'];
  }
});

test("storing today's snapshot makes the next lookup read the stored days again", async () => {
  const storedDayReads = () => ExchangeRateSnapshot.find.mock.calls.filter(([filter]) => !filter.date).length;
  await getRatesForDays(['2026-03-02']);
  expect(storedDayReads()).toBe(1);

  // No snapshot today yet: the rate service answers and the day is stored.
  ExchangeRateSnapshot.findOne.mockReturnValue({ lean: async () => null });
  ExchangeRateSnapshot.findOneAndUpdate.mockResolvedValue({ date: 'today', rates: { USD: 1, SEK: 9 } });
  https.get.mockImplementation((url, onResponse) => {
    const res = new EventEmitter();
    process.nextTick(() => {
      onResponse(res);
      res.emit('data', JSON.stringify({ result: 'success', rates: { USD: 1, SEK: 9 } }));
      res.emit('end');
    });
    return { on: jest.fn(), setTimeout: jest.fn() };
  });
  await getOrCreateDailySnapshot();
  expect(ExchangeRateSnapshot.findOneAndUpdate).toHaveBeenCalledTimes(1);

  await getRatesForDays(['2026-03-02']);
  expect(storedDayReads()).toBe(2);
});
