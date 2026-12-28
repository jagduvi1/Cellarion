const { isValidId, coerceStringQuery, scalarOf, isValidEmail, parseAndValidateVintage } = require('./validation');
const { escapeRegex } = require('./sanitize');

describe('coerceStringQuery', () => {
  it('returns the string unchanged', () => {
    expect(coerceStringQuery('hello')).toBe('hello');
    expect(coerceStringQuery('')).toBe('');
  });
  it('returns "" for the object/array shapes Express produces for ?x[$gt]=', () => {
    expect(coerceStringQuery({ $gt: '' })).toBe('');
    expect(coerceStringQuery(['a', 'b'])).toBe('');
    expect(coerceStringQuery(undefined)).toBe('');
    expect(coerceStringQuery(null)).toBe('');
    expect(coerceStringQuery(123)).toBe('');
  });
});

describe('escapeRegex (total)', () => {
  it('escapes regex metacharacters', () => {
    expect(escapeRegex('a.b*c')).toBe('a\\.b\\*c');
    expect(escapeRegex('(x)[y]')).toBe('\\(x\\)\\[y\\]');
  });
  it('never throws on non-string input (coerces to "")', () => {
    expect(escapeRegex(undefined)).toBe('');
    expect(escapeRegex(null)).toBe('');
    // String({...}) is '[object Object]' — the [ and ] get escaped like any literal.
    expect(escapeRegex({ $gt: '' })).toBe('\\[object Object\\]');
    expect(() => escapeRegex(['a'])).not.toThrow();
  });
});

describe('isValidId', () => {
  it('accepts a valid 24-char hex string', () => {
    expect(isValidId('507f1f77bcf86cd799439011')).toBe(true);
  });

  it('rejects non-string values', () => {
    expect(isValidId(123)).toBe(false);
    expect(isValidId(null)).toBe(false);
    expect(isValidId(undefined)).toBe(false);
    expect(isValidId({ $gt: '' })).toBe(false);
    expect(isValidId(['507f1f77bcf86cd799439011'])).toBe(false);
  });

  it('rejects invalid strings', () => {
    expect(isValidId('')).toBe(false);
    expect(isValidId('not-an-id')).toBe(false);
    expect(isValidId('507f1f77bcf86cd79943901')).toBe(false); // 23 chars
  });
});

describe('parseAndValidateVintage', () => {
  // Fix "now" so tests don't drift as years pass
  const now = new Date('2026-05-03T00:00:00Z');

  it('treats blank, null, undefined as NV', () => {
    expect(parseAndValidateVintage(undefined, { now })).toEqual({ ok: true, value: 'NV' });
    expect(parseAndValidateVintage(null, { now })).toEqual({ ok: true, value: 'NV' });
    expect(parseAndValidateVintage('', { now })).toEqual({ ok: true, value: 'NV' });
    expect(parseAndValidateVintage('   ', { now })).toEqual({ ok: true, value: 'NV' });
  });

  it('accepts the literal "NV" in any case', () => {
    expect(parseAndValidateVintage('NV', { now })).toEqual({ ok: true, value: 'NV' });
    expect(parseAndValidateVintage('nv', { now })).toEqual({ ok: true, value: 'NV' });
    expect(parseAndValidateVintage(' Nv ', { now })).toEqual({ ok: true, value: 'NV' });
  });

  it('accepts the literal "Unknown" in any case', () => {
    expect(parseAndValidateVintage('Unknown', { now })).toEqual({ ok: true, value: 'Unknown' });
    expect(parseAndValidateVintage('unknown', { now })).toEqual({ ok: true, value: 'Unknown' });
    expect(parseAndValidateVintage(' UNKNOWN ', { now })).toEqual({ ok: true, value: 'Unknown' });
  });

  it('accepts plausible vintage years and returns canonical string', () => {
    expect(parseAndValidateVintage('2018', { now })).toEqual({ ok: true, value: '2018' });
    expect(parseAndValidateVintage(2018, { now })).toEqual({ ok: true, value: '2018' });
    expect(parseAndValidateVintage(' 2018 ', { now })).toEqual({ ok: true, value: '2018' });
    expect(parseAndValidateVintage('1900', { now })).toEqual({ ok: true, value: '1900' });
  });

  it('rejects the typo case (1001) that triggered this rule', () => {
    const result = parseAndValidateVintage('1001', { now });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/out of range/i);
  });

  it('rejects years before 1900', () => {
    expect(parseAndValidateVintage('1899', { now }).ok).toBe(false);
    expect(parseAndValidateVintage('0', { now }).ok).toBe(false);
    expect(parseAndValidateVintage('-2018', { now }).ok).toBe(false);
  });

  it('rejects any year after the current one — a vintage cannot exist before its harvest', () => {
    // currentYear = 2026: this year's harvest may be recorded, next year's cannot.
    expect(parseAndValidateVintage('2026', { now }).ok).toBe(true);
    expect(parseAndValidateVintage('2025', { now }).ok).toBe(true); // en primeur of a past harvest
    expect(parseAndValidateVintage('2027', { now }).ok).toBe(false);
    expect(parseAndValidateVintage('2031', { now }).ok).toBe(false);
    expect(parseAndValidateVintage('9999', { now }).ok).toBe(false);
  });

  it('rejects non-integer strings', () => {
    expect(parseAndValidateVintage('2018.5', { now }).ok).toBe(false);
    expect(parseAndValidateVintage('20a1', { now }).ok).toBe(false);
    expect(parseAndValidateVintage('2018 abc', { now }).ok).toBe(false);
    expect(parseAndValidateVintage('two thousand', { now }).ok).toBe(false);
  });
});

describe('parseDrinkYear', () => {
  const { parseDrinkYear } = require('./validation');

  it('treats undefined/null/empty as "not provided"', () => {
    expect(parseDrinkYear(undefined)).toEqual({ ok: true, value: undefined });
    expect(parseDrinkYear(null)).toEqual({ ok: true, value: undefined });
    expect(parseDrinkYear('')).toEqual({ ok: true, value: undefined });
  });

  it('accepts integer years in 1900-2200, incl. numeric strings', () => {
    expect(parseDrinkYear(2035)).toEqual({ ok: true, value: 2035 });
    expect(parseDrinkYear('2035')).toEqual({ ok: true, value: 2035 });
    expect(parseDrinkYear(1900)).toEqual({ ok: true, value: 1900 });
    expect(parseDrinkYear(2200)).toEqual({ ok: true, value: 2200 });
  });

  it('rejects out-of-range years, incl. the CellarTracker sentinels 1001/9999', () => {
    expect(parseDrinkYear(1001).ok).toBe(false);
    expect(parseDrinkYear(9999).ok).toBe(false);
    expect(parseDrinkYear(1899).ok).toBe(false);
    expect(parseDrinkYear(2201).ok).toBe(false);
  });

  it('rejects non-integer values', () => {
    expect(parseDrinkYear(2020.5).ok).toBe(false);
    expect(parseDrinkYear('soonish').ok).toBe(false);
    expect(parseDrinkYear({ evil: true }).ok).toBe(false);
    expect(parseDrinkYear([2020]).ok).toBe(false);
  });

  it('labels the error with the field name', () => {
    expect(parseDrinkYear(9999, 'drinkTo').error).toMatch(/drinkTo/);
  });
});

describe('parseSlotPosition', () => {
  const { parseSlotPosition } = require('./validation');

  it('reads a whole number, as a number or as a string of digits', () => {
    expect(parseSlotPosition(7)).toBe(7);
    expect(parseSlotPosition('7')).toBe(7);
    expect(parseSlotPosition('007')).toBe(7);
    expect(parseSlotPosition(0)).toBe(0); // the rack's range is the caller's to check
  });

  it('refuses what parseInt would have read as some other slot', () => {
    // parseInt reads '5abc' as 5, and 1e21 (printed "1e+21") as 1.
    for (const raw of ['5abc', '1.5', 1.5, '-1', '', ' 7', '1e3', 1e21, '1000000000000000000000', NaN, Infinity]) {
      expect([raw, parseSlotPosition(raw)]).toEqual([raw, null]);
    }
  });

  it('refuses anything that is not a number or a string', () => {
    for (const raw of [null, undefined, {}, [7], true]) {
      expect(parseSlotPosition(raw)).toBeNull();
    }
  });
});

describe('importablePurchaseDate', () => {
  const { importablePurchaseDate } = require('./validation');
  const NOW = new Date('2026-12-08T12:00:00Z');
  const keep = (raw) => importablePurchaseDate(raw, { now: NOW });

  it('keeps a date the rule takes, as it came', () => {
    for (const raw of ['2026-11-20', '2026-11-20T10:00:00Z', '2027-12-31']) expect(keep(raw)).toBe(raw);
  });

  it('gives undefined for no date and for one the rule refuses', () => {
    for (const raw of [undefined, null, '', '20244-03-01', '1899-12-31', '2028-01-01', '2026-02-31', 45000, {}]) {
      expect([raw, keep(raw)]).toEqual([raw, undefined]);
    }
  });
});

describe('parsePurchaseDate', () => {
  const { parsePurchaseDate } = require('./validation');
  const NOW = new Date('2026-12-08T12:00:00Z');
  const parse = (raw) => parsePurchaseDate(raw, { now: NOW });

  it('takes no date at all', () => {
    for (const raw of [undefined, null, '']) expect(parse(raw)).toEqual({ ok: true });
  });

  it('takes a real day, with or without a time, and a Date', () => {
    for (const raw of ['2026-11-20', '2026-11-20T10:00:00Z', '1900-01-01', '2027-12-31', new Date('2024-03-01')]) {
      expect([raw, parse(raw)]).toEqual([raw, { ok: true }]);
    }
  });

  it('refuses a year before 1900 or after next year', () => {
    expect(parse('1899-12-31')).toEqual({ ok: false, error: 'purchaseDate 1899 is out of range (1900–2027)' });
    expect(parse('2028-01-01')).toEqual({ ok: false, error: 'purchaseDate 2028 is out of range (1900–2027)' });
    expect(parse(new Date('2203-01-01')).ok).toBe(false);
  });

  it('refuses a five-digit year, which MongoDB cannot even format', () => {
    for (const raw of ['20244-03-01', '+020244-03-01']) {
      expect([raw, parse(raw)]).toEqual([raw, { ok: false, error: 'purchaseDate 20244 is out of range (1900–2027)' }]);
    }
  });

  it('refuses a day that does not exist, a bare number and other shapes', () => {
    for (const raw of ['2026-02-31', '2026-02-31T10:00:00Z', 'yesterday', 20261120, {}, [], new Date('nope')]) {
      expect([raw, parse(raw)]).toEqual([raw, { ok: false, error: 'purchaseDate is not a valid date' }]);
    }
  });
});

describe('scalarOf', () => {
  test('a string or a finite number is itself', () => {
    expect(['', ' 2016 ', 'NV', 0, 2016, 12.5].map(scalarOf)).toEqual(['', ' 2016 ', 'NV', 0, 2016, 12.5]);
  });

  test('anything else is undefined, also what String() would throw on or read as its only element', () => {
    for (const value of [undefined, null, true, NaN, Infinity, [2020], ['a'], {}, { toString: 1 }, { valueOf: () => 7 }, () => 1]) {
      expect(scalarOf(value)).toBeUndefined();
    }
    expect(() => String({ toString: 1 })).toThrow();
  });
});

describe('isValidEmail', () => {
  test.each(['anna@example.com', 'Anna.O\'Neil+wine@mail.example.co.uk', 'a@b.se', '1@1.io'])('takes %s', (address) => {
    expect(isValidEmail(address)).toBe(true);
  });

  test('takes 254 characters and not one more', () => {
    const host = `${'a'.repeat(60)}.${'b'.repeat(60)}.com`;
    const ofLength = (n) => `${'x'.repeat(n - host.length - 1)}@${host}`;
    expect(isValidEmail(ofLength(254))).toBe(true);
    expect(isValidEmail(ofLength(255))).toBe(false);
  });

  // The last ones would add a header or a second address to a mail.
  test.each([
    '', 'anna', 'anna@', '@example.com', 'anna@localhost', 'anna@example..com', 'anna@.com', 'anna@-a.com', 'an na@example.com',
    'anna@exämple.com', 'anna\u200b@example.com', 'anna@example.com\n', 'anna@example.com\r\nBcc: x@example.com',
    'anna@example.com,bo@example.com', '<anna@example.com>', 'a,b@example.com',
  ])('refuses %j', (address) => {
    expect(isValidEmail(address)).toBe(false);
  });

  test('refuses everything but a string', () => {
    for (const value of [undefined, null, 1, {}, { $ne: null }, ['anna@example.com']]) expect(isValidEmail(value)).toBe(false);
  });
});
