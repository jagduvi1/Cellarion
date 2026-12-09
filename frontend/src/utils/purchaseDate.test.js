import { PURCHASE_DATE_MIN, purchaseDateMax, purchaseDateInputProps, purchaseDateInRange } from './purchaseDate';

const NOW = new Date('2026-12-08T12:00:00Z');

describe('purchase date range', () => {
  test('runs from 1900 to the end of next year', () => {
    expect(PURCHASE_DATE_MIN).toBe('1900-01-01');
    expect(purchaseDateMax(NOW)).toBe('2027-12-31');
    expect(purchaseDateInputProps('', NOW)).toEqual({ min: '1900-01-01', max: '2027-12-31' });
  });

  test('counts the year in UTC, as the server does', () => {
    // 00:30 on 1 January in Stockholm is still the old year in UTC.
    expect(purchaseDateMax(new Date('2026-12-31T23:30:00Z'))).toBe('2027-12-31');
  });

  test('a date inside the range leaves it as it is', () => {
    expect(purchaseDateInputProps('2024-03-01', NOW)).toEqual({ min: '1900-01-01', max: '2027-12-31' });
  });

  test('a stored date outside the range widens it, so the form can still be saved', () => {
    expect(purchaseDateInputProps('1850-05-01', NOW)).toEqual({ min: '1850-05-01', max: '2027-12-31' });
    expect(purchaseDateInputProps('2031-01-02', NOW)).toEqual({ min: '1900-01-01', max: '2031-01-02' });
  });

  test('something that is not a YYYY-MM-DD day does not move the range', () => {
    for (const stored of ['+020244-03', 'yesterday', null, undefined, 20240301]) {
      expect(purchaseDateInputProps(stored, NOW)).toEqual({ min: '1900-01-01', max: '2027-12-31' });
    }
  });
});

describe('a purchase date the server takes on a new bottle', () => {
  test('is from 1900 to the end of next year, by its UTC year', () => {
    for (const day of ['1900-01-01T00:00:00.000Z', '2024-03-01T00:00:00.000Z', '2027-12-31T00:00:00.000Z', '2026-05-01']) {
      expect([day, purchaseDateInRange(day, NOW)]).toEqual([day, true]);
    }
    for (const day of ['1899-12-31T00:00:00.000Z', '1850-05-01T00:00:00.000Z', '2028-01-01T00:00:00.000Z', '+020244-03-01T00:00:00.000Z']) {
      expect([day, purchaseDateInRange(day, NOW)]).toEqual([day, false]);
    }
  });

  test('something that is not a date is not in range', () => {
    for (const value of ['yesterday', '', undefined, {}]) expect(purchaseDateInRange(value, NOW)).toBe(false);
  });
});
