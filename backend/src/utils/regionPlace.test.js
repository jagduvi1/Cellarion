/**
 * The place of a region decides where its dot is on the map of the statistics. It comes from
 * a list that was checked by hand, so what is pinned here is that a region finds its own row
 * and no other, and that a server's start corrects what the list corrects.
 */
const mongoose = require('mongoose');
const LIST = require('../data/regionPlaces.json');
const Country = require('../models/Country');
const Region = require('../models/Region');
const { backfillRegionPlaces } = require('../services/regionPlaceBackfill');
const { normalizeString } = require('./normalize');
const { placeOf } = require('./regionPlace');

afterEach(() => jest.restoreAllMocks());
const pointOf = (place) => place && [Math.round(place.lat), Math.round(place.lng)];

test('a region is found by its name, by another name of it, and only in its own country', () => {
  expect(pointOf(placeOf('IT', ['Piedmont']))).toEqual([45, 8]);
  expect(placeOf('IT', ['Piemonte'])).toEqual(placeOf('IT', ['Piedmont']));
  expect(placeOf('IT', ['Some old name', 'Piedmont'])).toEqual(placeOf('IT', ['Piedmont']));
  // One name, two countries.
  expect(pointOf(placeOf('GR', ['Thrace']))).toEqual([41, 26]);
  expect(pointOf(placeOf('TR', ['Thrace']))).toEqual([41, 27]);
  expect(placeOf('FR', ['Piedmont'])).toBeNull();
});

test('a region nobody has placed has none, nor has one of a country without a code', () => {
  for (const [code, names] of [['IT', ['Unknown valley']], [undefined, ['Piedmont']], [null, ['Isle of Islay']], ['IT', []], ['IT', [null]]]) expect(placeOf(code, names)).toBeNull();
});

test('each row of the list is whole, and no two rows of a country answer to one name', () => {
  const seen = new Set();
  for (const { code, name, aliases = [], lat, lng, ref } of LIST) {
    expect([name, /^[A-Z]{2}$/.test(code), Math.abs(lat) <= 90, Math.abs(lng) <= 180, ref === undefined || /^Q\d+$/.test(ref)]).toEqual([name, true, true, true, true]);
    for (const one of [name, ...aliases]) {
      const key = `${code}|${normalizeString(one)}`;
      if (one === name) expect([key, seen.has(key)]).toEqual([key, false]);
      seen.add(key);
    }
  }
});

test('the start of the server places what has no place, corrects what the list says otherwise, and leaves the rest', async () => {
  const lean = (rows) => ({ select: () => ({ lean: async () => rows }) });
  const piedmont = placeOf('IT', ['Piedmont']);
  jest.spyOn(Country, 'find').mockReturnValue(lean([{ _id: 'it', code: 'IT' }, { _id: 'sc' }]));
  jest.spyOn(Region, 'find').mockReturnValue(lean([
    { _id: 1, name: 'Piemonte', country: 'it' },
    { _id: 2, name: 'Piedmont', country: 'it', place: { ...piedmont, lat: 1 } },
    { _id: 3, name: 'Piedmont', country: 'it', place: piedmont },
    { _id: 4, name: 'Unknown valley', country: 'it', place: { lat: 1, lng: 2 } },
    { _id: 5, name: 'Isle of Islay', country: 'sc' },
  ]));
  const write = jest.spyOn(Region, 'bulkWrite').mockResolvedValue({});
  // Those an admin decided are not even read.
  expect(await backfillRegionPlaces()).toBe(2);
  expect(Region.find).toHaveBeenCalledWith({ placeByHand: { $ne: true } });
  expect(write.mock.calls[0][0].map(({ updateOne }) => [updateOne.filter._id, updateOne.update])).toEqual([1, 2].map((id) => [id, { $set: { place: piedmont } }]));
});

test('a place is a point on the globe, and nothing else is stored', async () => {
  const region = (place) => new Region({ name: 'X', normalizedName: 'x', country: new mongoose.Types.ObjectId(), createdBy: new mongoose.Types.ObjectId(), place });
  await expect(region({ lat: 95, lng: 8 }).validate()).rejects.toThrow();
  await expect(region({ lat: 45 }).validate()).rejects.toThrow();
  const fine = region({ lat: 45, lng: 8, ref: 'Q1216', note: 'x' });
  await fine.validate();
  expect(fine.toObject().place).toEqual({ lat: 45, lng: 8, ref: 'Q1216' });
  expect(region(undefined).toObject().place).toBeUndefined();
});
