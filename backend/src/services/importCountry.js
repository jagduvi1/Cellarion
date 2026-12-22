/**
 * The country of an import row whose file states none, read from what the
 * registry already knows. A wine cannot be stored without a country
 * (models/WineDefinition), so without this such a row can only become a wine
 * request. Never a guess: each source answers only when it names exactly ONE
 * country, and the first source that answers wins.
 *
 *   1. the appellation taxonomy   "Barolo" is in Italy;
 *   2. the region taxonomy        "Mosel" is in Germany. Only regions a
 *                                 curator reviewed or seeded: one a member's
 *                                 own add created is that member's reading;
 *   3. the registry's own wines   every published wine of this producer is in
 *                                 one country, and there are at least two:
 *                                 one wine is one earlier file's word.
 *
 * A name two countries share (a "Monterrei" in each of two countries, a
 * producer bottling on two continents) derives nothing.
 *
 * And the country of a row whose COUNTRY column names a place inside one: a
 * list kept by hand often has a single origin column that mixes countries
 * with regions ("Bordeaux", "Burgund", "Österreich"). The region and the
 * appellation taxonomy read that value under the same rule — see
 * readCountryColumns.
 */
const Appellation = require('../models/Appellation');
const Region = require('../models/Region');
const Country = require('../models/Country');
const WineDefinition = require('../models/WineDefinition');
const { normalizeString, normalizeAppellationKey, isIdentitySentinel, isRecognizedCountry, isUnknownName } = require('../utils/normalize');
const { canonicalNameFromFiles } = require('../utils/nameFiles');
const { logger } = require('./audit');

// Longer than any place name; a longer cell is not looked up.
const MAX_PLACE_LENGTH = 120;
// Distinct values looked up for one file. A real file names a handful of
// places in its country column; the ceiling bounds the queries a file full
// of different junk values can cost, and the values past it stay as they came.
const MAX_PLACE_LOOKUPS = 200;

// A producer's country is read from its published wines only when there are
// this many: a single wine may itself have come from one member's file.
const MIN_PRODUCER_WINES = 2;

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The one country these docs agree on, as an id string, or null. */
function soleCountry(docs) {
  const ids = new Set(docs.map((d) => (d.country ? String(d.country) : '')).filter(Boolean));
  return ids.size === 1 ? [...ids][0] : null;
}

async function fromAppellation(appellation) {
  const key = normalizeAppellationKey(appellation || '');
  if (!key) return null;
  const docs = await Appellation.find({ $or: [{ normalizedName: key }, { normalizedSynonyms: key }] })
    .select('country').limit(5).lean();
  return soleCountry(docs);
}

/**
 * The seeded or reviewed regions a name answers to: by its own spelling, a
 * synonym, or the name the region is shown under in another language
 * ("Sizilien" is Sicily — utils/nameFiles).
 */
async function reviewedRegions(name) {
  const key = normalizeString(name || '');
  if (!key) return [];
  const shownAs = normalizeString(canonicalNameFromFiles('regions', name) || '');
  const keys = shownAs && shownAs !== key ? [key, shownAs] : [key];
  return Region.find({
    $and: [
      { $or: [{ normalizedName: { $in: keys } }, { normalizedSynonyms: { $in: keys } }] },
      { $or: [{ createdByUser: { $ne: true } }, { reviewedAt: { $ne: null } }] },
    ],
  }).select('name country').limit(5).lean();
}

async function fromRegion(region) {
  return soleCountry(await reviewedRegions(region));
}

async function fromProducer(producer) {
  if (!producer || isIdentitySentinel(producer)) return null;
  const key = normalizeString(producer);
  if (!key) return null;
  // An anchored prefix on the unique normalizedKey index, as
  // services/importMatching.splitKnownProducerPrefix reads it. The pending,
  // draft and unchecked namespaces never start with a producer, so only
  // published wines answer.
  const filter = {
    normalizedKey: new RegExp(`^${escapeRegex(key)}:`),
    nonWine: { $ne: true },
    pendingIdentity: { $ne: true },
  };
  const ids = await WineDefinition.distinct('country', filter);
  if (ids.length !== 1) return null;
  const wines = await WineDefinition.countDocuments(filter, { limit: MIN_PRODUCER_WINES });
  return wines >= MIN_PRODUCER_WINES ? String(ids[0]) : null;
}

/**
 * Derive the country NAME for a row from its appellation, its region or its
 * producer, in that order; null when none of them settles it. Never throws: a
 * lookup failure derives nothing, and the row takes the path a countryless
 * row always took. Called by routes/import.js /validate for a row identified
 * from the file alone.
 *
 * @param {{appellation?: string, region?: string, producer?: string}} row
 * @returns {Promise<string|null>}
 */
async function deriveCountryName({ appellation, region, producer } = {}) {
  try {
    const id = await fromAppellation(appellation) || await fromRegion(region) || await fromProducer(producer);
    if (!id) return null;
    const country = await Country.findById(id).select('name').lean();
    return country?.name || null;
  } catch (err) {
    logger.warn({ err: err.message }, '[importCountry] lookup failed, no country derived');
    return null;
  }
}

/**
 * Fill in the country of a file-stated identity (services/importIdentity
 * fileStatedIdentity) that has none. The identity is returned as it came when
 * it has a country, when it is null, or when nothing settles one. Called by
 * routes/import.js /validate, once per distinct wine of the file.
 *
 * @param {object|null} identity
 * @returns {Promise<object|null>}
 */
async function withDerivedCountry(identity) {
  if (!identity || identity.country) return identity;
  const country = await deriveCountryName(identity);
  return country ? { ...identity, country } : identity;
}

/**
 * The place a COUNTRY-column value names when it is not a country: a region,
 * else an appellation. A region gives its country and its own canonical name.
 * An appellation gives its country and the region it lies in; the appellation
 * itself is never written, because it is part of a wine's identity and
 * "Languedoc" in an origin column means the area, not the AOC.
 *
 * @param {string} value
 * @returns {Promise<{country: string, region: string|null}|null>}
 */
async function placeNamed(value) {
  let region = null;
  const regions = await reviewedRegions(value);
  let countryId = soleCountry(regions);
  if (countryId) {
    // Two regions of one country under one name is a duplicate in the
    // taxonomy: the country is certain, which of the two is not.
    region = regions.length === 1 ? regions[0].name : null;
  } else if (regions.length === 0) {
    const key = normalizeAppellationKey(value);
    if (!key) return null;
    const appellations = await Appellation.find({ $or: [{ normalizedName: key }, { normalizedSynonyms: key }] })
      .select('country region').limit(5).lean();
    countryId = soleCountry(appellations);
    const regionIds = new Set(appellations.map((a) => (a.region ? String(a.region) : '')));
    if (countryId && regionIds.size === 1 && !regionIds.has('')) {
      const doc = await Region.findById([...regionIds][0]).select('name').lean();
      region = doc?.name || null;
    }
  }
  if (!countryId) return null;
  const country = await Country.findById(countryId).select('name').lean();
  return country?.name ? { country: country.name, region } : null;
}

/**
 * Settle the COUNTRY column of import rows where it names a place inside a
 * country instead of the country. Such a row gets the place's country, and
 * its region when the row states none; a region the row states is kept. A
 * value that is a country (in any language utils/normalize reads), a
 * placeholder, or a name the taxonomy cannot place in exactly one country is
 * left as it is. The items are changed in place, with one look-up per
 * distinct value. Never throws: a failed look-up leaves the rows untouched.
 * Called by routes/import.js /validate before any row is matched.
 *
 * @param {Array<{country?: string, region?: string}>} items
 * @returns {Promise<void>}
 */
async function readCountryColumns(items) {
  const places = new Map(); // folded value -> place | null
  try {
    for (const item of items) {
      const value = typeof item?.country === 'string' ? item.country.trim() : '';
      if (!value || value.length > MAX_PLACE_LENGTH || isUnknownName(value) || isRecognizedCountry(value)) continue;
      const key = normalizeString(value);
      if (!key) continue;
      if (!places.has(key)) {
        if (places.size >= MAX_PLACE_LOOKUPS) continue;
        places.set(key, await placeNamed(value));
      }
      const place = places.get(key);
      if (!place) continue;
      item.country = place.country;
      const statesRegion = typeof item.region === 'string' && item.region.trim();
      if (place.region && !statesRegion) item.region = place.region;
    }
  } catch (err) {
    logger.warn({ err: err.message }, '[importCountry] country column look-up failed, rows left as they came');
  }
}

module.exports = { deriveCountryName, withDerivedCountry, readCountryColumns };
