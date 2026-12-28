/**
 * Gives every region the place the checked list has for it (utils/regionPlace): one that
 * has none yet, and one whose place was corrected in the list since. A region the list does
 * not know keeps what it has, and so does one whose place an admin decided. Called on every start (server.js); a second run finds nothing
 * to do. Returns how many regions were written.
 */
const Country = require('../models/Country');
const Region = require('../models/Region');
const { placeOf } = require('../utils/regionPlace');

const isSame = (a, b) => !!a && a.lat === b.lat && a.lng === b.lng && (a.ref || null) === (b.ref || null);

async function backfillRegionPlaces() {
  const [countries, regions] = await Promise.all([
    Country.find({}).select('code').lean(),
    Region.find({ placeByHand: { $ne: true } }).select('name synonyms country place').lean(),
  ]);
  const codeOf = new Map(countries.map(({ _id, code }) => [String(_id), code]));
  const changed = regions
    .map((region) => ({ region, place: placeOf(codeOf.get(String(region.country)), [region.name, ...(region.synonyms || [])]) }))
    .filter(({ region, place }) => place && !isSame(region.place, place));
  if (changed.length) await Region.bulkWrite(changed.map(({ region, place }) => ({ updateOne: { filter: { _id: region._id }, update: { $set: { place } } } })));
  return changed.length;
}

module.exports = { backfillRegionPlaces };
