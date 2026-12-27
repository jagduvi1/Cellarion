/**
 * The code decides whether a country is on the world map of the statistics. A
 * self-hosted server creates its countries from what is typed, scanned or imported, by
 * name alone, so the code has to come from the name.
 */
const mongoose = require('mongoose');
const { countryCodeOf } = require('./countryCode');
const { RECOGNIZED_COUNTRY_NAMES } = require('../data/countryNames');
const Country = require('../models/Country');
const { backfillCountryCodes } = require('../services/countryCodeBackfill');

afterEach(() => jest.restoreAllMocks());

test.each([
  ['Germany', 'DE'], ['Italy', 'IT'], ['France', 'FR'], ['Austria', 'AT'], ['United States', 'US'], ['South Korea', 'KR'],
  ['Czech Republic', 'CZ'], ['Czechia', 'CZ'], ['Turkey', 'TR'], ['Russian Federation', 'RU'], ['Kosovo', 'XK'], ['England', 'GB'],
  ['Myanmar', 'MM'], ['Trinidad and Tobago', 'TT'], ['Saint Lucia', 'LC'], ['Deutschland', 'DE'],
])('%s is %s', (name, code) => expect(countryCodeOf(name)).toBe(code));

test.each([['Scotland'], ['Unknown'], ['Espalda'], [''], [null]])('%p has none', (name) => expect(countryCodeOf(name)).toBeNull());

test('every country a member can add has a code, but for the parts of the United Kingdom beside England', () => {
  expect(RECOGNIZED_COUNTRY_NAMES.filter((name) => !countryCodeOf(name))).toEqual(['Northern Ireland', 'Scotland', 'Wales']);
});

test('a new country gets its code by itself, and one that was set stays', async () => {
  const saved = async (fields) => {
    const country = new Country({ normalizedName: 'x', createdBy: new mongoose.Types.ObjectId(), ...fields });
    await country.validate();
    return country.code;
  };
  expect(await saved({ name: 'Italy' })).toBe('IT');
  expect(await saved({ name: 'Italy', code: 'XX' })).toBe('XX');
  expect(await saved({ name: 'Scotland' })).toBeUndefined();
});

test('the start of the server fills in the ones that are missing, and writes nothing else', async () => {
  const rows = (list) => jest.spyOn(Country, 'find').mockReturnValue({ select: () => ({ lean: async () => list }) });
  const write = jest.spyOn(Country, 'bulkWrite').mockResolvedValue({});

  rows([{ _id: 1, name: 'Italy' }, { _id: 2, name: 'Scotland' }]);
  expect(await backfillCountryCodes()).toBe(1);
  expect(write).toHaveBeenCalledWith([{ updateOne: { filter: { _id: 1 }, update: { $set: { code: 'IT' } } } }]);

  write.mockClear();
  rows([{ _id: 2, name: 'Scotland' }]);
  expect(await backfillCountryCodes()).toBe(0);
  expect(write).not.toHaveBeenCalled();
});
