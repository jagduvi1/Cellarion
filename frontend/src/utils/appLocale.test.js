import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import i18n from 'i18next';
import { appLocale, formatDate, formatTime, formatDateTime, formatDayTime, formatNumber, formatPrice } from './appLocale';

const MARCH_14 = new Date(Date.UTC(2024, 2, 14, 15, 7, 9));
const UTC = { timeZone: 'UTC' };

describe('appLocale', () => {
  test.each([
    ['nb', 'en-US', 'nb-US'],
    ['en', 'sv-SE', 'en-SE'],
    ['en', 'de-DE', 'en-DE'],
    ['en', 'en-US', 'en-US'],
    ['sv', 'sv', 'sv'],
    ['pt-BR', 'en-GB', 'pt-BR'],
    ['pt_BR', 'en-GB', 'pt-BR'],
    ['en', '', 'en'],
    ['en', 'not a locale', 'en'],
    [undefined, 'en-GB', 'en-GB'],
    ['not a locale', 'en-GB', 'en'],
  ])('language %s in browser "%s" gives %s', (language, browser, expected) => {
    expect(appLocale(language, browser)).toBe(expected);
  });

  // Johan's table in the discussion: what a member sees for each pair.
  test.each([
    ['nb', 'en-US', '14.3.2024', '1 234,5'],
    ['en', 'sv-SE', '2024-03-14', '1 234,5'],
    ['en', 'de-DE', '14/03/2024', '1.234,5'],
    ['en', 'en-US', '3/14/2024', '1,234.5'],
  ])('%s in a %s browser writes %s and %s', (language, browser, date, number) => {
    const locale = appLocale(language, browser);
    // Intl separates groups with a no-break space.
    expect(formatDate(MARCH_14, UTC, locale)).toBe(date);
    expect(formatNumber(1234.5, {}, locale).replace(/\s/g, ' ')).toBe(number);
  });

  test('English in a Swedish browser keeps English month names', () => {
    expect(formatDate(MARCH_14, { month: 'long', ...UTC }, appLocale('en', 'sv-SE'))).toBe('March');
  });

  describe('without arguments', () => {
    let language;
    beforeEach(() => { language = i18n.language; });
    afterEach(() => { i18n.language = language; vi.unstubAllGlobals(); });

    test('reads the app language and the browser region', () => {
      i18n.language = 'nb';
      vi.stubGlobal('navigator', { language: 'en-US' });
      expect(appLocale()).toBe('nb-US');
      expect(formatDate(MARCH_14, UTC)).toBe('14.3.2024');
    });
  });
});

describe('formatDate', () => {
  test('fills in day, month and year as toLocaleDateString() does', () => {
    expect(formatDate(MARCH_14, UTC, 'en-GB')).toBe(MARCH_14.toLocaleDateString('en-GB', UTC));
  });

  test('keeps the options a call names', () => {
    expect(formatDate(MARCH_14, { year: 'numeric', month: 'short', ...UTC }, 'nb')).toBe(
      MARCH_14.toLocaleDateString('nb', { year: 'numeric', month: 'short', ...UTC }),
    );
    expect(formatDate(MARCH_14, { dateStyle: 'long', ...UTC }, 'nb')).toBe('14. mars 2024');
  });

  test('takes ISO strings and timestamps', () => {
    expect(formatDate('2024-03-14T15:07:09Z', UTC, 'nb')).toBe('14.3.2024');
    expect(formatDate(MARCH_14.getTime(), UTC, 'nb')).toBe('14.3.2024');
  });

  test('writes nothing for a missing or invalid date', () => {
    expect(formatDate(null)).toBe('');
    expect(formatDate(undefined)).toBe('');
    expect(formatDate('')).toBe('');
    expect(formatDate('not a date')).toBe('');
  });

  test('a locale Intl rejects falls back to English', () => {
    expect(formatDate(MARCH_14, UTC, 'x')).toBe(MARCH_14.toLocaleDateString('en', UTC));
  });
});

describe('formatTime and formatDateTime', () => {
  test('match toLocaleTimeString() and toLocaleString()', () => {
    expect(formatTime(MARCH_14, UTC, 'nb')).toBe(MARCH_14.toLocaleTimeString('nb', UTC));
    expect(formatDateTime(MARCH_14, UTC, 'nb')).toBe(MARCH_14.toLocaleString('nb', UTC));
    expect(formatDateTime(MARCH_14, UTC, 'en-US')).toBe(MARCH_14.toLocaleString('en-US', UTC));
  });

  test('keep the options a call names', () => {
    expect(formatTime(MARCH_14, { hour: '2-digit', minute: '2-digit', ...UTC }, 'nb')).toBe('15:07');
    expect(formatDateTime(MARCH_14, { dateStyle: 'medium', timeStyle: 'short', ...UTC }, 'nb')).toBe(
      MARCH_14.toLocaleString('nb', { dateStyle: 'medium', timeStyle: 'short', ...UTC }),
    );
  });
});

test('formatDayTime writes the day and the time of an evening, without its seconds', () => {
  const evening = new Date(2027, 0, 2, 20, 0, 0);
  expect(formatDayTime(evening)).toBe(evening.toLocaleString(appLocale(), { dateStyle: 'medium', timeStyle: 'short' }));
  expect(formatDayTime(evening)).not.toMatch(/00:00/);
  expect(formatDayTime(null)).toBe('');
});

describe('formatNumber', () => {
  test('matches toLocaleString() with the same options', () => {
    expect(formatNumber(1234.567, { maximumFractionDigits: 2 }, 'nb')).toBe((1234.567).toLocaleString('nb', { maximumFractionDigits: 2 }));
    expect(formatNumber(1500, { style: 'currency', currency: 'EUR' }, 'de')).toBe((1500).toLocaleString('de', { style: 'currency', currency: 'EUR' }));
  });

  test('writes nothing for null or undefined, and zero as zero', () => {
    expect(formatNumber(null)).toBe('');
    expect(formatNumber(undefined)).toBe('');
    expect(formatNumber(0, {}, 'nb')).toBe('0');
  });
});

describe('formatPrice', () => {
  test.each([
    [1234.5, '1 234,50'],
    [850, '850'],
    [25.9, '25,90'],
    [1234.567, '1 234,57'],
    ['149.00', '149'],
  ])('%s is written as %s', (value, written) => {
    expect(formatPrice(value, {}, 'nb').replace(/\s/g, ' ')).toBe(written);
  });

  test('follows the locale', () => {
    expect(formatPrice(1234.5, {}, 'en-US')).toBe('1,234.50');
  });
});
