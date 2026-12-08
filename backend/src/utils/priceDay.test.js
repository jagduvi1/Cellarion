const { priceDayOf } = require('./priceDay');

describe('priceDayOf', () => {
  test('the purchase date comes first', () => {
    expect(priceDayOf({ purchaseDate: new Date('2025-03-04T00:00:00Z'), priceSetAt: new Date('2026-01-15T10:00:00Z') }))
      .toBe('2025-03-04');
  });

  test('without a purchase date, the day the price was set', () => {
    expect(priceDayOf({ priceSetAt: '2026-01-15T10:00:00Z' })).toBe('2026-01-15');
  });

  test('neither, or a date that does not parse, is null', () => {
    expect(priceDayOf({})).toBeNull();
    expect(priceDayOf(null)).toBeNull();
    expect(priceDayOf({ purchaseDate: 'not a date' })).toBeNull();
  });

  test('a year outside 0000–9999 gives no day, like the statistics grouping', () => {
    const year = (y) => { const d = new Date(0); d.setUTCFullYear(y, 2, 1); return d; };
    expect(priceDayOf({ purchaseDate: year(20244), priceSetAt: new Date('2026-01-15T10:00:00Z') })).toBeNull();
    expect(priceDayOf({ purchaseDate: year(-1) })).toBeNull();
    expect(priceDayOf({ purchaseDate: year(9999) })).toBe('9999-03-01');
    expect(priceDayOf({ purchaseDate: year(0) })).toBe('0000-03-01');
  });
});
