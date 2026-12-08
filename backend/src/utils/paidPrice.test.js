/**
 * What was paid converts at the rate of its price day: the purchase date,
 * else the day the price was set, else today's rate.
 */
jest.mock('./exchangeRates', () => ({
  getRatesForDays: jest.fn(),
  convertCurrency: jest.requireActual('./exchangeRates').convertCurrency,
}));

const { getRatesForDays } = require('./exchangeRates');
const { paidPriceConverter } = require('./paidPrice');

const TODAY = { USD: 1, SEK: 10, NOK: 11 };

beforeEach(() => {
  jest.clearAllMocks();
  getRatesForDays.mockResolvedValue(new Map([
    ['2025-03-04', { USD: 1, SEK: 10, NOK: 10 }],
    ['2026-01-15', { USD: 1, SEK: 10, NOK: 12 }],
  ]));
});

test('the purchase date, else the day the price was set, else today', async () => {
  const bought = { price: 100, currency: 'SEK', purchaseDate: new Date('2025-03-04T00:00:00Z'), priceSetAt: new Date('2026-01-15T00:00:00Z') };
  const priced = { price: 100, currency: 'SEK', priceSetAt: new Date('2026-01-15T09:00:00Z') };
  const undated = { price: 100, currency: 'SEK' };

  const paidIn = await paidPriceConverter([bought, priced, undated], 'NOK', TODAY);

  expect(getRatesForDays).toHaveBeenCalledTimes(1);
  expect(getRatesForDays).toHaveBeenCalledWith(['2025-03-04', '2026-01-15']);
  expect(paidIn(bought)).toBe(100);
  expect(paidIn(priced)).toBe(120);
  expect(paidIn(undated)).toBe(110);
});

test('a price already in the target currency asks for no rates and stays as it is', async () => {
  const bottle = { price: 250, currency: 'NOK', purchaseDate: new Date('2025-03-04T00:00:00Z') };
  const paidIn = await paidPriceConverter([bottle], 'NOK', TODAY);
  expect(getRatesForDays).not.toHaveBeenCalled();
  expect(paidIn(bottle)).toBe(250);
});

test('a failed rate lookup converts at today\'s rate', async () => {
  getRatesForDays.mockRejectedValue(new Error('database away'));
  const bottle = { price: 100, currency: 'SEK', purchaseDate: new Date('2025-03-04T00:00:00Z') };
  const paidIn = await paidPriceConverter([bottle], 'NOK', TODAY);
  expect(paidIn(bottle)).toBe(110);
});

test('a bottle without a price gives null', async () => {
  const paidIn = await paidPriceConverter([{ currency: 'SEK' }], 'NOK', TODAY);
  expect(paidIn({ currency: 'SEK' })).toBeNull();
  expect(getRatesForDays).not.toHaveBeenCalled();
});
