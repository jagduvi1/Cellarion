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
});
