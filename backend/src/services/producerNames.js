/**
 * Reading models/ProducerNames: which producer a name belongs to, and which other names it
 * has. Every lookup fails open: when it cannot be answered, a name stands for itself, so an
 * add never gets harder. The writes are in services/producerNamesOps.
 */
const Country = require('../models/Country');
const ProducerNames = require('../models/ProducerNames');
const { logger } = require('./audit');
const { isIdentitySentinel, normalizeString, resolveCountryName } = require('../utils/normalize');
const { isSameProducerName } = require('../utils/producerNames');
const { producerSegment } = require('../utils/wineIdentity');

const CONNECTED = 1; // mongoose readyState

/** The rows whose names hold this one, in any country. Mostly none: nearly every producer has one name. */
async function producersNamed(name) {
  const segment = producerSegment(name);
  // Without a connection a query would wait for one, and a wine is also checked where there is none.
  if (!segment || isIdentitySentinel(name) || ProducerNames.db.readyState !== CONNECTED) return [];
  const rows = await ProducerNames.find({ segments: segment }).lean();
  return rows.filter((row) => [row.name, ...row.others.map((other) => other.name)].some((known) => isSameProducerName(known, name)));
}

/** The one of them in this country, by its id, or null. Without a country, only when no other producer has the name. */
function theOneIn(rows, country) {
  const hits = country ? rows.filter((row) => String(row.country) === String(country)) : rows;
  return hits.length === 1 ? hits[0] : null;
}

/** The producer that has this name in this country, or null. */
const producerOf = async (name, country) => theOneIn(await producersNamed(name), country);

/**
 * The name this producer's wines are stored under: another one than was typed when that is a
 * former or a second name. Callers: whatever takes a wine in (services/findOrCreateWine,
 * services/importMatching, services/producerSpelling). `country`: an id; `countryName`: as
 * somebody typed it.
 */
async function currentProducerName(name, { country = null, countryName = null } = {}) {
  try {
    const rows = await producersNamed(name);
    if (!rows.length) return name;
    let fence = country;
    if (!fence && typeof countryName === 'string' && countryName.trim()) {
      const row = await Country.findOne({ normalizedName: normalizeString(resolveCountryName(countryName.trim())) }).select('_id').lean();
      if (!row) return name;
      fence = row._id;
    }
    const known = theOneIn(rows, fence);
    return known && !isSameProducerName(known.name, name) ? known.name : name;
  } catch (err) {
    logger.warn({ err }, 'The names of a producer could not be looked up');
    return name;
  }
}

/**
 * What a wine stored under `producer` carries in `otherProducers`: every other name, as
 * { name, kind, lastVintage }. `kind` is 'current' for the name in use today, on a wine that
 * is still stored under an older one. Called by the model when a wine is saved.
 */
async function otherNamesFor(producer, country) {
  const known = producer && country ? await producerOf(producer, country) : null;
  if (!known) return [];
  return [{ name: known.name, kind: 'current', lastVintage: null }, ...known.others]
    .filter((other) => !isSameProducerName(other.name, producer))
    .map(({ name, kind, lastVintage }) => ({ name, kind, lastVintage: lastVintage ?? null }));
}

module.exports = { producerOf, currentProducerName, otherNamesFor };
