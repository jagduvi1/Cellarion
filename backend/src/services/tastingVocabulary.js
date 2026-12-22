/**
 * The words a taster picks a guess from: the countries, regions and grape
 * varieties of the taxonomy, in one answer.
 *
 * Served through the tasting routers (GET /api/tastings/vocabulary and its
 * guest twin) rather than read from /api/taxonomy: a table of guests shares
 * one address, and that router counts by address. One read here, kept in
 * memory for a while, answers the whole table.
 *
 * The same lists check what comes back: a guess names a country, a region or
 * a grape by id, and the name stored with it is the taxonomy's, never the
 * client's text. A variety can also be named by any of its synonyms.
 */
const Country = require('../models/Country');
const Region = require('../models/Region');
const Grape = require('../models/Grape');
const { normalizeString } = require('../utils/normalize');

const KEEP_MS = 10 * 60 * 1000;
let kept = null;

// A name a member's add minted and nobody has reviewed is where the typos
// sit; a picker must not offer them back. (The same rule as the grape picker
// of the correction form, without its "unless a wine uses it".)
const curated = { $or: [{ createdByUser: { $ne: true } }, { reviewedAt: { $ne: null } }] };

async function load() {
  const [countries, regions, grapes] = await Promise.all([
    Country.find({}).select('name code').sort({ name: 1 }).lean(),
    Region.find(curated).select('name country').sort({ name: 1 }).lean(),
    Grape.find(curated).select('name synonyms').sort({ name: 1 }).lean(),
  ]);
  const body = {
    countries: countries.map((c) => ({ id: String(c._id), name: c.name, code: c.code || null })),
    regions: regions.map((r) => ({ id: String(r._id), name: r.name, country: r.country ? String(r.country) : null })),
    grapes: grapes.map((g) => ({ id: String(g._id), name: g.name, synonyms: g.synonyms || [] })),
  };
  const byId = (rows) => new Map(rows.map((row) => [row.id, row]));
  const grapeByName = new Map();
  for (const grape of body.grapes) {
    for (const name of [grape.name, ...grape.synonyms]) {
      const key = normalizeString(name);
      if (key && !grapeByName.has(key)) grapeByName.set(key, grape);
    }
  }
  return {
    at: Date.now(),
    body,
    countryById: byId(body.countries),
    regionById: byId(body.regions),
    grapeById: byId(body.grapes),
    countryByName: new Map(body.countries.map((c) => [normalizeString(c.name), c])),
    regionByName: new Map(body.regions.map((r) => [normalizeString(r.name), r])),
    grapeByName,
  };
}

/** The lists with their look-ups, read at most every ten minutes. */
async function vocabulary() {
  if (!kept || Date.now() - kept.at > KEEP_MS) kept = await load();
  return kept;
}

/** Forget the kept lists (tests, and whoever changes the taxonomy under one). */
function clearVocabulary() {
  kept = null;
}

module.exports = { vocabulary, clearVocabulary };
