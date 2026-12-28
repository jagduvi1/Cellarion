/**
 * `regionMap` of the statistics: the dots of the map by region. Counted by the region's id,
 * because two countries can have a region of one name, and with every bottle accounted for:
 * the page says how many are not on the map.
 */
jest.mock('../utils/exchangeRates', () => ({ getOrCreateDailySnapshot: jest.fn().mockResolvedValue({ rates: null }), convertCurrency: jest.fn((amount) => amount) }));
jest.mock('../utils/maturityUtils', () => ({
  buildProfileMap: jest.fn().mockResolvedValue(new Map()), classifyMaturity: jest.fn(() => null), classifyPersonalWindow: jest.fn(() => null), resolveWindowForBottle: jest.fn(() => null),
}));
const { computeOverview, buildEmptyStats } = require('./statsService');

const CELLAR = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const GREECE = { name: 'Greece', code: 'GR' };
const TURKEY = { name: 'Turkey', code: 'TR' };
const bottle = (country, region) => ({ _id: 'b', cellar: CELLAR, vintage: '2018', wineDefinition: { _id: 'w', name: 'X', producer: 'Y', type: 'red', country, region } });
const mapOf = async (bottles) => (await computeOverview({ activeBottles: bottles, consumedBottles: [], cellars: [{ _id: CELLAR, name: 'Home' }], targetCurrency: 'EUR', targetRatingScale: '5' })).regionMap;

test('a dot for each region with a place, the most bottles first, and how many bottles have none', async () => {
  const naoussa = { _id: 'n', name: 'Naoussa', place: { lat: 40.63, lng: 22.07, ref: 'Q1' } };
  const thrace = (id, lat) => ({ _id: id, name: 'Thrace', place: { lat, lng: 26 } });
  expect(await mapOf([
    bottle(GREECE, thrace('g', 41.1)), bottle(TURKEY, thrace('t', 41)), bottle(TURKEY, thrace('t', 41)), bottle(GREECE, naoussa),
    bottle(GREECE, { _id: 'x', name: 'Limnara' }), bottle(GREECE, null), { _id: 'b', cellar: CELLAR, vintage: 'NV' },
  ])).toEqual({
    places: [
      { id: 't', name: 'Thrace', country: 'Turkey', code: 'TR', lat: 41, lng: 26, count: 2 },
      { id: 'n', name: 'Naoussa', country: 'Greece', code: 'GR', lat: 40.63, lng: 22.07, count: 1 },
      { id: 'g', name: 'Thrace', country: 'Greece', code: 'GR', lat: 41.1, lng: 26, count: 1 },
    ],
    unplaced: [{ id: 'x', name: 'Limnara', country: 'Greece', code: 'GR', count: 1 }],
    notOnMap: 3,
  });
});

test('nothing in the cellar is an empty map, not a missing one', () => {
  expect(buildEmptyStats('EUR', '5').regionMap).toEqual({ places: [], unplaced: [], notOnMap: 0 });
});
