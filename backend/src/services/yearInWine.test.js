/**
 * Your year in wine (services/yearInWine): the summary from loaded bottles,
 * the calendar in the member's time zone, and the year a member may ask for.
 */
const {
  summariseYear, defaultYear, zonedYearStart, isTimeZone, computeYearInWine, FULL_MIN_DRANK,
} = require('./yearInWine');
const { toNormalized } = require('../utils/ratingUtils');

let seq = 0;
const wine = (over = {}) => ({
  _id: `w${++seq}`, name: 'Barolo', producer: 'Vietti', type: 'red',
  grapes: [{ name: 'Nebbiolo' }], region: { name: 'Piedmont' }, country: { name: 'Italy', code: 'IT' }, ...over,
});
const opened = (over = {}) => ({
  _id: `b${++seq}`, cellar: 'c1', status: 'drank', consumedReason: 'drank',
  consumedAt: new Date('2026-06-01T12:00:00Z'), createdAt: new Date('2025-01-01T00:00:00Z'),
  vintage: '2016', bottleSize: '750ml', wineDefinition: wine(), ...over,
});
const summary = (over = {}) => summariseYear({
  year: 2026, complete: false, opened: [], purchased: [], added: { total: 0, stillInCellar: 0 },
  joinedThisYear: false, ratingScale: '5', currency: 'SEK',
  paidPrice: (b) => (b.price > 0 ? b.price : null), phaseOf: () => null, ...over,
});
const drankN = (n, over = {}) => Array.from({ length: n }, () => opened(over));

describe('summariseYear: how much of the year there is', () => {
  test('nothing opened or added is level none', () => {
    const y = summary();
    expect(y.level).toBe('none');
    expect(y.favourites).toBeNull();
    expect(y.money).toBeNull();
  });

  test(`a year with fewer than ${FULL_MIN_DRANK} bottles drunk is short, ${FULL_MIN_DRANK} or more is full`, () => {
    expect(summary({ added: { total: 3, stillInCellar: 3 } }).level).toBe('short');
    expect(summary({ opened: drankN(FULL_MIN_DRANK - 1) }).level).toBe('short');
    expect(summary({ opened: drankN(FULL_MIN_DRANK) }).level).toBe('full');
    // Bottles given away do not make a drinking year.
    expect(summary({ opened: drankN(FULL_MIN_DRANK, { consumedReason: 'gifted' }) }).level).toBe('short');
  });

  test('opened bottles are counted by reason; an unknown reason counts as other', () => {
    const y = summary({
      opened: [opened(), opened(), opened({ consumedReason: 'gifted' }), opened({ consumedReason: 'sold' }),
        opened({ consumedReason: 'broken' })],
      added: { total: 7, stillInCellar: 4 },
    });
    expect(y.opened).toEqual({ total: 5, drank: 2, gifted: 1, sold: 1, other: 1 });
    expect(y.added).toEqual({ total: 7, stillInCellar: 4, net: 2 });
  });
});

describe('summariseYear: favourites', () => {
  test('come from what was drunk, not what was given away', () => {
    const rioja = wine({ grapes: ['Tempranillo'], region: { name: 'Rioja' }, country: { name: 'Spain', code: 'ES' } });
    const y = summary({
      opened: [
        opened(), opened(),
        opened({ wineDefinition: rioja }),
        ...drankN(3, { consumedReason: 'gifted', wineDefinition: rioja }),
      ],
    });
    expect(y.favourites.grape).toEqual({ name: 'Nebbiolo', count: 2 });
    expect(y.favourites.region).toEqual({ name: 'Piedmont', count: 2 });
    expect(y.favourites.country).toEqual({ name: 'Italy', count: 2, code: 'IT' });
    expect(y.favourites.countries).toBe(2);
  });

  test('a tie goes to the name that sorts first, whatever order the bottles came in', () => {
    const a = opened({ wineDefinition: wine({ grapes: ['Syrah'], region: { name: 'Rhône' } }) });
    const b = opened({ wineDefinition: wine({ grapes: ['Grenache'], region: { name: 'Bandol' } }) });
    for (const order of [[a, b], [b, a]]) {
      const y = summary({ opened: order });
      expect(y.favourites.grape.name).toBe('Grenache');
      expect(y.favourites.region.name).toBe('Bandol');
    }
  });

  test('the top lists carry at most five names, most drunk first, ties by name', () => {
    const of = (grape, n) => drankN(n, { wineDefinition: wine({ grapes: [grape], country: { name: grape, code: 'XX' } }) });
    const y = summary({
      opened: [...of('Syrah', 1), ...of('Merlot', 3), ...of('Gamay', 2), ...of('Aligoté', 2), ...of('Pinot Noir', 4), ...of('Zweigelt', 1)],
    });
    expect(y.favourites.topGrapes).toEqual([
      { name: 'Pinot Noir', count: 4 }, { name: 'Merlot', count: 3 }, { name: 'Aligoté', count: 2 },
      { name: 'Gamay', count: 2 }, { name: 'Syrah', count: 1 },
    ]);
    expect(y.favourites.topCountries[0]).toEqual({ name: 'Pinot Noir', count: 4, code: 'XX' });
    expect(y.favourites.topRegions).toEqual([{ name: 'Piedmont', count: 13 }]);
    expect(y.favourites.grape).toEqual(y.favourites.topGrapes[0]);
  });
});

describe('summariseYear: what was drunk by type and by month', () => {
  test('counts the bottles drunk, not those given away; a wine without a type is unknown', () => {
    const y = summary({
      opened: [
        ...drankN(3),
        ...drankN(2, { wineDefinition: wine({ type: 'white' }) }),
        opened({ wineDefinition: wine({ type: 'sparkling' }) }),
        opened({ wineDefinition: wine({ type: undefined }) }),
        opened({ wineDefinition: wine({ type: 'red', nonWine: true }) }),
        ...drankN(4, { consumedReason: 'gifted', wineDefinition: wine({ type: 'dessert' }) }),
      ],
    });
    expect(y.drankByType).toEqual([
      { type: 'red', count: 3 }, { type: 'white', count: 2 },
      { type: 'other', count: 1 }, { type: 'sparkling', count: 1 }, { type: 'unknown', count: 1 },
    ]);
  });

  test('twelve months, January first, in the month the member was in', () => {
    const newYearsEve = opened({ consumedAt: new Date('2026-12-31T23:30:00Z') });
    const utc = summary({ opened: [...drankN(2), newYearsEve, opened({ consumedReason: 'gifted' })] });
    expect(utc.drankByMonth).toEqual([0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 1]);
    // Read in a zone ahead of UTC that instant is already January: the caller's
    // month reader decides, and a bottle with no date is in no month.
    const shifted = summary({
      opened: [newYearsEve, opened({ consumedAt: undefined })],
      monthOf: (d) => new Date(new Date(d).getTime() + 3600000).getUTCMonth() + 1,
    });
    expect(shifted.drankByMonth).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  test('an empty year has twelve zeros and no types', () => {
    const y = summary();
    expect(y.drankByMonth).toEqual(new Array(12).fill(0));
    expect(y.drankByType).toEqual([]);
  });
});

describe('summariseYear: the best bottle', () => {
  test('is the highest rating given when drinking, compared across rating scales', () => {
    const fiveScale = opened({ consumedRating: 4.5, consumedRatingScale: '5' });
    const hundredScale = opened({ consumedRating: 92, consumedRatingScale: '100' });
    expect(toNormalized(4.5, '5')).toBeGreaterThan(toNormalized(92, '100'));
    const y = summary({ opened: [hundredScale, fiveScale, opened()] });
    expect(y.best.bottle.id).toBe(fiveScale._id);
    expect(y.best.rating).toBe(4.5);
    expect(y.best.ratingScale).toBe('5');
  });

  test('a tie goes to the one with a note, then to the later one', () => {
    const plain = opened({ consumedRating: 5, consumedAt: new Date('2026-09-01') });
    const noted = opened({ consumedRating: 5, consumedAt: new Date('2026-02-01'), consumedNote: '  Silky, endless.  ' });
    let y = summary({ opened: [plain, noted] });
    expect(y.best.bottle.id).toBe(noted._id);
    expect(y.best.note).toBe('Silky, endless.');

    const early = opened({ consumedRating: 5, consumedAt: new Date('2026-02-01') });
    const late = opened({ consumedRating: 5, consumedAt: new Date('2026-11-01') });
    y = summary({ opened: [late, early] });
    expect(y.best.bottle.id).toBe(late._id);
    expect(y.best.note).toBeNull();
  });

  test('none without a rating', () => {
    expect(summary({ opened: drankN(3) }).best).toBeNull();
  });
});

describe('summariseYear: oldest and longest held', () => {
  test('the oldest vintage drunk, NV and later years left out', () => {
    const y = summary({
      opened: [opened({ vintage: '2001' }), opened({ vintage: 'NV' }), opened({ vintage: '1998' }), opened({ vintage: '2031' })],
    });
    expect(y.oldest.vintage).toBe(1998);
    expect(y.oldest.age).toBe(28);
  });

  test('held from the purchase, else from the day it was added; under 30 days is no wait', () => {
    const bought = opened({ purchaseDate: new Date('2020-06-01'), consumedAt: new Date('2026-06-01') });
    const added = opened({ purchaseDate: null, createdAt: new Date('2022-06-01'), consumedAt: new Date('2026-06-01') });
    const quick = opened({ purchaseDate: new Date('2026-05-20'), consumedAt: new Date('2026-06-01') });
    let y = summary({ opened: [added, bought, quick] });
    expect(y.longestHeld.bottle.id).toBe(bought._id);
    expect(y.longestHeld.days).toBe(2191);
    y = summary({ opened: [quick] });
    expect(y.longestHeld).toBeNull();
  });
});

describe('summariseYear: drunk in the window (counts only)', () => {
  test('each phase lands in its count; a bottle without a window is left out', () => {
    const phases = ['not-ready', 'early', 'peak', 'peak', 'late', 'declining', null];
    const bottles = phases.map((phase) => opened({ phase }));
    const y = summary({ opened: bottles, phaseOf: (b) => b.phase });
    expect(y.window).toEqual({ withWindow: 6, inWindow: 4, atPeak: 2, tooYoung: 1, past: 1 });
    // No years ever leave the server.
    expect(JSON.stringify(y.window)).not.toMatch(/20\d\d/);
  });

  test('is null when no bottle drunk had a window', () => {
    expect(summary({ opened: drankN(2) }).window).toBeNull();
  });
});

describe('summariseYear: money', () => {
  test('each figure says how many of its bottles had a price', () => {
    const y = summary({
      purchased: [{ price: 300 }, { price: 100 }, { price: 0 }],
      opened: [
        opened({ price: 200 }), opened({ price: 400, bottleSize: '1500ml' }), opened(),
        opened({ consumedReason: 'gifted', price: 150 }),
      ],
    });
    expect(y.money.spent).toEqual({ amount: 400, priced: 2, of: 3 });
    expect(y.money.drank).toEqual({ amount: 600, priced: 2, of: 3, perBottle: 300, perGlass: 33.33 });
    expect(y.money.gifted).toEqual({ amount: 150, priced: 1, of: 1 });
    expect(y.money.priciest.price).toBe(400);
  });

  test('a price that cannot be converted is not counted as priced', () => {
    const y = summary({
      opened: [opened({ price: 200 }), opened({ price: 90, currency: 'XYZ' })],
      paidPrice: (b) => (b.currency === 'XYZ' ? null : b.price),
    });
    expect(y.money.drank).toMatchObject({ amount: 200, priced: 1, of: 2 });
  });

  test('is null when no bottle had a price', () => {
    expect(summary({ opened: drankN(5), purchased: [{ price: 0 }] }).money).toBeNull();
  });
});

describe('the calendar', () => {
  test('1 January begins at local midnight in the member\'s zone', () => {
    expect(zonedYearStart(2026, 'UTC').toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(zonedYearStart(2026, 'Europe/Stockholm').toISOString()).toBe('2025-12-31T23:00:00.000Z');
    expect(zonedYearStart(2026, 'America/New_York').toISOString()).toBe('2026-01-01T05:00:00.000Z');
    expect(zonedYearStart(2026, 'Pacific/Kiritimati').toISOString()).toBe('2025-12-31T10:00:00.000Z');
  });

  test('the year asked for by default: this year from 1 December, else the year before', () => {
    expect(defaultYear(new Date('2026-12-08T12:00:00Z'), 'UTC')).toBe(2026);
    expect(defaultYear(new Date('2026-11-15T12:00:00Z'), 'UTC')).toBe(2025);
    expect(defaultYear(new Date('2027-01-03T12:00:00Z'), 'UTC')).toBe(2026);
    // 23:30 UTC on 30 November is already 1 December in Stockholm.
    expect(defaultYear(new Date('2026-11-30T23:30:00Z'), 'Europe/Stockholm')).toBe(2026);
    expect(defaultYear(new Date('2026-11-30T23:30:00Z'), 'UTC')).toBe(2025);
  });

  test('only a time zone this server knows is used', () => {
    expect(isTimeZone('Europe/Stockholm')).toBe(true);
    for (const tz of ['Mars/Olympus', '', null, 42, 'A'.repeat(65)]) expect(isTimeZone(tz)).toBe(false);
  });
});

describe('computeYearInWine: the year asked for', () => {
  const NOW = new Date('2026-12-08T12:00:00Z');
  test.each([[1999], [2027], [2026.5], [Number.NaN]])('%p is refused before anything is read', async (year) => {
    const res = await computeYearInWine({ userId: 'u1', year, now: NOW });
    expect(res).toEqual({ ok: false, code: 'invalid', message: 'year must be a whole year from 2000 to 2026' });
  });
});
