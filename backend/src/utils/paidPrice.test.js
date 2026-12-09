/**
 * What was paid converts at the rate of its price day: the purchase date,
 * else the day the price was set, else today's rate. A day whose rates lack
 * the currency converts at today's too.
 */
jest.mock('./exchangeRates', () => ({
  getRatesForDays: jest.fn(),
  convertCurrency: jest.requireActual('./exchangeRates').convertCurrency,
}));

const { getRatesForDays } = require('./exchangeRates');
const { paidPriceConverter, convertPaidPrice } = require('./paidPrice');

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

test("a day whose rates lack the currency converts at today's rate", async () => {
  // An ECB day carries about 30 currencies; this one has no NOK.
  getRatesForDays.mockResolvedValue(new Map([['1998-06-01', { USD: 1, SEK: 8 }]]));
  const bottle = { price: 100, currency: 'SEK', purchaseDate: new Date('1998-06-01T00:00:00Z') };
  const paidIn = await paidPriceConverter([bottle], 'NOK', TODAY);
  expect(paidIn(bottle)).toBe(110);
});

describe('convertPaidPrice', () => {
  const DAY = { USD: 1, SEK: 8 };

  test("converts at the day's rates when they hold both currencies", () => {
    expect(convertPaidPrice(80, 'SEK', 'USD', DAY, TODAY)).toBe(10);
  });

  test("converts at today's rates when the day lacks one, or there is no day", () => {
    expect(convertPaidPrice(100, 'SEK', 'NOK', DAY, TODAY)).toBe(110);
    expect(convertPaidPrice(100, 'SEK', 'NOK', null, TODAY)).toBe(110);
  });

  test('null when neither rate set converts it', () => {
    expect(convertPaidPrice(100, 'SEK', 'JPY', DAY, TODAY)).toBeNull();
    expect(convertPaidPrice(100, 'SEK', 'NOK', DAY, null)).toBeNull();
  });
});
