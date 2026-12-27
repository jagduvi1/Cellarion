/**
 * Fills in the ISO code of every country that has none and whose name stands for one
 * (utils/countryCode). A country is created from what a member typed, scanned or
 * imported, and a row can be older than the code its model fills in on a save. Called
 * on every start (server.js); a second run finds nothing to do. Returns how many
 * countries got a code.
 */
const Country = require('../models/Country');
const { countryCodeOf } = require('../utils/countryCode');

async function backfillCountryCodes() {
  const without = await Country.find({ code: { $in: [null, ''] } }).select('name').lean();
  const known = without.map(({ _id, name }) => ({ _id, code: countryCodeOf(name) })).filter(({ code }) => code);
  if (known.length) await Country.bulkWrite(known.map(({ _id, code }) => ({ updateOne: { filter: { _id }, update: { $set: { code } } } })));
  return known.length;
}

module.exports = { backfillCountryCodes };
