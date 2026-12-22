/**
 * services/importCountry — the country of an import row whose file states
 * none.
 *
 * WHY THIS TEST EXISTS:
 * A wine cannot be stored without a country, so a row with none can only
 * become a wine request. The registry often knows the answer, and may supply
 * it only when it is sure: one country for the appellation, else for the
 * region, else for the producer's published wines. A name two countries share
 * settles nothing, a region only a member's own add created is not evidence,
 * and a failed look-up leaves the row as it was.
 */
jest.mock('../models/Appellation', () => ({ find: jest.fn() }));
jest.mock('../models/Region', () => ({ find: jest.fn(), findById: jest.fn() }));
jest.mock('../models/Country', () => ({ findById: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ distinct: jest.fn(), countDocuments: jest.fn() }));
jest.mock('./audit', () => ({ logger: { warn: jest.fn() } }));

const Appellation = require('../models/Appellation');
const Region = require('../models/Region');
const Country = require('../models/Country');
const WineDefinition = require('../models/WineDefinition');
const { logger } = require('./audit');
const { deriveCountryName, withDerivedCountry, readCountryColumns } = require('./importCountry');

const NAMES = { it: 'Italy', de: 'Germany', es: 'Spain', pt: 'Portugal', fr: 'France' };
const docs = (list) => ({ select: () => ({ limit: () => ({ lean: async () => list }) }) });

beforeEach(() => {
  jest.clearAllMocks();
  Appellation.find.mockReturnValue(docs([]));
  Region.find.mockReturnValue(docs([]));
  WineDefinition.distinct.mockResolvedValue([]);
  WineDefinition.countDocuments.mockResolvedValue(2);
  Country.findById.mockImplementation((id) => ({ select: () => ({ lean: async () => (NAMES[id] ? { name: NAMES[id] } : null) }) }));
});

test('the appellation settles it, matched by name or synonym', async () => {
  Appellation.find.mockReturnValue(docs([{ country: 'it' }]));
  expect(await deriveCountryName({ appellation: 'Barolo DOCG', region: 'Mosel', producer: 'Anyone' })).toBe('Italy');
  const [filter] = Appellation.find.mock.calls[0];
  expect(filter.$or).toEqual([{ normalizedName: expect.any(String) }, { normalizedSynonyms: expect.any(String) }]);
  // The first source that answers wins: nothing else is asked.
  expect(Region.find).not.toHaveBeenCalled();
  expect(WineDefinition.distinct).not.toHaveBeenCalled();
});

test('an appellation name two countries share settles nothing; the region is asked next', async () => {
  Appellation.find.mockReturnValue(docs([{ country: 'es' }, { country: 'pt' }]));
  Region.find.mockReturnValue(docs([{ country: 'de' }]));
  expect(await deriveCountryName({ appellation: 'Monterrei', region: 'Mosel' })).toBe('Germany');
});

test('only a region a curator seeded or reviewed is asked: a member\'s own add is not evidence', async () => {
  Region.find.mockReturnValue(docs([{ country: 'de' }]));
  await deriveCountryName({ region: 'Mosel' });
  const [filter] = Region.find.mock.calls[0];
  expect(filter.$and[1]).toEqual({ $or: [{ createdByUser: { $ne: true } }, { reviewedAt: { $ne: null } }] });
});

test('last, the producer: every published wine of that producer is in one country', async () => {
  WineDefinition.distinct.mockResolvedValue(['it']);
  expect(await deriveCountryName({ producer: 'Cantina Esempio' })).toBe('Italy');
  const [field, filter] = WineDefinition.distinct.mock.calls[0];
  expect(field).toBe('country');
  expect(filter.normalizedKey.source).toBe('^cantina esempio:');
  expect(filter).toMatchObject({ nonWine: { $ne: true }, pendingIdentity: { $ne: true } });
});

test('one published wine of the producer is not proof: it may be one earlier file\'s word', async () => {
  WineDefinition.distinct.mockResolvedValue(['it']);
  WineDefinition.countDocuments.mockResolvedValue(1);
  expect(await deriveCountryName({ producer: 'Cantina Esempio' })).toBeNull();
  expect(WineDefinition.countDocuments).toHaveBeenCalledWith(expect.any(Object), { limit: 2 });
});

test('a producer with wines in two countries settles nothing, and a placeholder producer is not asked', async () => {
  WineDefinition.distinct.mockResolvedValue(['es', 'pt']);
  expect(await deriveCountryName({ producer: 'Bodegas Dos' })).toBeNull();
  WineDefinition.distinct.mockClear();
  expect(await deriveCountryName({ producer: 'Unknown' })).toBeNull();
  expect(WineDefinition.distinct).not.toHaveBeenCalled();
});

test('a row that states nothing to go on derives nothing', async () => {
  expect(await deriveCountryName({})).toBeNull();
  expect(await deriveCountryName()).toBeNull();
});

test('a failed look-up derives nothing and is logged, never thrown', async () => {
  Appellation.find.mockImplementation(() => { throw new Error('db down'); });
  expect(await deriveCountryName({ appellation: 'Barolo' })).toBeNull();
  expect(logger.warn).toHaveBeenCalledTimes(1);
});

describe('withDerivedCountry', () => {
  test('fills in the country of an identity that has none', async () => {
    Appellation.find.mockReturnValue(docs([{ country: 'it' }]));
    const identity = { name: 'Barolo Bussia', producer: 'Cantina Esempio', country: null, appellation: 'Barolo' };
    expect(await withDerivedCountry(identity)).toEqual({ ...identity, country: 'Italy' });
  });

  test('leaves alone an identity that states its country, one nothing settles, and none at all', async () => {
    const stated = { name: 'X', producer: 'Y', country: 'France', appellation: 'Barolo' };
    expect(await withDerivedCountry(stated)).toBe(stated);
    expect(Appellation.find).not.toHaveBeenCalled();

    const unknown = { name: 'X', producer: 'Y', country: null };
    expect(await withDerivedCountry(unknown)).toBe(unknown);
    expect(await withDerivedCountry(null)).toBeNull();
  });
});

/**
 * WHY THESE TESTS EXIST:
 * A list kept by hand often has one origin column that mixes countries with
 * regions. Mapped to the country column, "BORDEAUX" is not a country, and a
 * row with no country cannot become a wine. The taxonomy knows where Bordeaux
 * is.
 */
describe('readCountryColumns', () => {
  const byId = (doc) => ({ select: () => ({ lean: async () => doc }) });

  test('a region in the country column gives the row its country and, when the row states none, its region', async () => {
    Region.find.mockReturnValue(docs([{ name: 'Bordeaux', country: 'fr' }]));
    const items = [
      { wineName: 'A', country: 'BORDEAUX' },
      { wineName: 'B', country: 'Bordeaux', region: 'Médoc' },
    ];
    await readCountryColumns(items);
    expect(items[0]).toMatchObject({ country: 'France', region: 'Bordeaux' });
    // What the row itself says about its region is kept.
    expect(items[1]).toMatchObject({ country: 'France', region: 'Médoc' });
  });

  test('one look-up per distinct value, however many rows carry it', async () => {
    Region.find.mockReturnValue(docs([{ name: 'Bordeaux', country: 'fr' }]));
    const items = Array.from({ length: 40 }, (_, i) => ({ wineName: `W${i}`, country: i % 2 ? 'BORDEAUX' : 'bordeaux ' }));
    await readCountryColumns(items);
    expect(Region.find).toHaveBeenCalledTimes(1);
    expect(items.every((item) => item.country === 'France')).toBe(true);
  });

  test('a file of different junk values costs at most 200 look-ups; the rest stay as they came', async () => {
    Region.find.mockReturnValue(docs([]));
    Appellation.find.mockReturnValue(docs([]));
    const items = Array.from({ length: 450 }, (_, i) => ({ wineName: `W${i}`, country: `Nowhere ${i}` }));
    await readCountryColumns(items);
    expect(Region.find).toHaveBeenCalledTimes(200);
    expect(items[449].country).toBe('Nowhere 449');
  });

  test('the region is found under the name another language shows it by', async () => {
    Region.find.mockReturnValue(docs([{ name: 'Sicily', country: 'it' }]));
    const items = [{ wineName: 'A', country: 'SIZILIEN' }];
    await readCountryColumns(items);
    expect(items[0]).toMatchObject({ country: 'Italy', region: 'Sicily' });
    const [filter] = Region.find.mock.calls[0];
    expect(filter.$and[0].$or[0]).toEqual({ normalizedName: { $in: ['sizilien', 'sicily'] } });
    // Only a seeded or reviewed region answers, as for the region column.
    expect(filter.$and[1]).toEqual({ $or: [{ createdByUser: { $ne: true } }, { reviewedAt: { $ne: null } }] });
  });

  test('a country, in English or not, is left to the country resolver: nothing is looked up', async () => {
    const items = [
      { wineName: 'A', country: 'France' },
      { wineName: 'B', country: 'OESTERREICH' },
      { wineName: 'C', country: 'AMERIKA' },
      { wineName: 'D', country: 'de' },
    ];
    await readCountryColumns(items);
    expect(items.map((item) => item.country)).toEqual(['France', 'OESTERREICH', 'AMERIKA', 'de']);
    expect(Region.find).not.toHaveBeenCalled();
    expect(Appellation.find).not.toHaveBeenCalled();
  });

  test('an appellation in the country column gives its country and the region it lies in, never the appellation', async () => {
    Appellation.find.mockReturnValue(docs([{ country: 'it', region: 'r-piedmont' }]));
    Region.findById.mockReturnValue(byId({ name: 'Piedmont' }));
    const items = [{ wineName: 'A', country: 'Barolo' }];
    await readCountryColumns(items);
    expect(items[0]).toEqual({ wineName: 'A', country: 'Italy', region: 'Piedmont' });
    expect(Region.findById).toHaveBeenCalledWith('r-piedmont');
  });

  test('an appellation with no region, or with two, gives the country alone', async () => {
    Appellation.find.mockReturnValue(docs([{ country: 'it', region: null }]));
    const none = [{ wineName: 'A', country: 'Somewhere DOC' }];
    await readCountryColumns(none);
    expect(none[0]).toEqual({ wineName: 'A', country: 'Italy' });

    Appellation.find.mockReturnValue(docs([{ country: 'it', region: 'r1' }, { country: 'it', region: 'r2' }]));
    const two = [{ wineName: 'B', country: 'Elsewhere DOC' }];
    await readCountryColumns(two);
    expect(two[0]).toEqual({ wineName: 'B', country: 'Italy' });
    expect(Region.findById).not.toHaveBeenCalled();
  });

  test('a name two countries share is left as it came, and the appellations are not asked instead', async () => {
    Region.find.mockReturnValue(docs([{ name: 'Monterrei', country: 'es' }, { name: 'Monterrei', country: 'pt' }]));
    const items = [{ wineName: 'A', country: 'Monterrei' }];
    await readCountryColumns(items);
    expect(items[0]).toEqual({ wineName: 'A', country: 'Monterrei' });
    expect(Appellation.find).not.toHaveBeenCalled();
  });

  test('two regions of one country under one name settle the country, not the region', async () => {
    Region.find.mockReturnValue(docs([{ name: 'Rhône', country: 'fr' }, { name: 'Rhône Valley', country: 'fr' }]));
    const items = [{ wineName: 'A', country: 'RHONE' }];
    await readCountryColumns(items);
    expect(items[0]).toEqual({ wineName: 'A', country: 'France' });
  });

  test('a misspelling, a placeholder, an empty cell and a non-text value are left as they came', async () => {
    const items = [
      { wineName: 'A', country: 'BORDAUX' },
      { wineName: 'B', country: 'Unknown' },
      { wineName: 'C', country: '  ' },
      { wineName: 'D' },
      { wineName: 'E', country: 42 },
      { wineName: 'F', country: 'x'.repeat(500) },
    ];
    const before = JSON.parse(JSON.stringify(items));
    await readCountryColumns(items);
    expect(items).toEqual(before);
    // Only the misspelling was worth a look-up, and nothing answered it.
    expect(Region.find).toHaveBeenCalledTimes(1);
  });

  test('a failed look-up leaves every row untouched and is logged, never thrown', async () => {
    Region.find.mockImplementation(() => { throw new Error('db down'); });
    const items = [{ wineName: 'A', country: 'BORDEAUX' }];
    await expect(readCountryColumns(items)).resolves.toBeUndefined();
    expect(items[0].country).toBe('BORDEAUX');
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

test('the region column is read under the name another language shows the region by', async () => {
  Region.find.mockReturnValue(docs([{ name: 'Tuscany', country: 'it' }]));
  expect(await deriveCountryName({ region: 'Toskana' })).toBe('Italy');
  const [filter] = Region.find.mock.calls[0];
  expect(filter.$and[0].$or[1]).toEqual({ normalizedSynonyms: { $in: ['toskana', 'tuscany'] } });
});
