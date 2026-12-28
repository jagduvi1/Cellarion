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
 *
 * And, on its own, the flavours offered while a taster types one (flavourWords):
 * a help and no more, since any word may be typed.
 */
const Country = require('../models/Country');
const Region = require('../models/Region');
const Grape = require('../models/Grape');
const WineDefinition = require('../models/WineDefinition');
const { normalizeString } = require('../utils/normalize');
const { cleanFlavour, flavourId } = require('../utils/flavourText');
const { FLAVOUR_WORDS } = require('../config/tastings');
const { logger } = require('./audit');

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

// The spellings read from the registry before they are made into words: far more than are kept.
const SPELLINGS_READ = 5000;
const READ_GIVEN_UP_MS = 10 * 1000;

/**
 * The flavours of the registry's published tasting profiles, most used first,
 * from every wine anyone may find: not one that waits for its identity, a drink
 * that is no wine, or a canary, whose profile is made up. Spellings that are one
 * word (utils/flavourText flavourId) are, under the one most wines have.
 */
async function readFlavourWords() {
  const spellings = await WineDefinition.aggregate([
    {
      $match: {
        nonWine: { $ne: true }, pendingIdentity: { $ne: true }, canary: { $ne: true },
        'aiProfile.heldAt': null, 'aiProfile.description': { $nin: [null, ''] }, 'aiProfile.flavors.0': { $exists: true },
      },
    },
    { $project: { flavour: '$aiProfile.flavors' } },
    { $unwind: '$flavour' },
    { $group: { _id: '$flavour', wines: { $sum: 1 } } },
    { $sort: { wines: -1, _id: 1 } },
    { $limit: SPELLINGS_READ },
  ]).option({ maxTimeMS: READ_GIVEN_UP_MS });
  const words = new Map();
  for (const { _id, wines } of spellings) {
    const { name, error } = cleanFlavour(_id);
    if (error) continue;
    const id = flavourId({ name });
    if (words.has(id)) words.get(id).wines += wines;
    else words.set(id, { name, wines });
  }
  return [...words.values()]
    .filter(({ wines }) => wines >= FLAVOUR_WORDS.minWines)
    .sort((a, b) => b.wines - a.wines || (a.name < b.name ? -1 : 1))
    .slice(0, FLAVOUR_WORDS.max)
    .map(({ name }) => ({ name }));
}

let offered = null;
// When the list is to be read again, and the reading that is under way.
let readAgainAt = 0;
let reading = null;

function readAgain() {
  reading ??= readFlavourWords()
    .then((words) => {
      offered = { lang: 'en', words };
      readAgainAt = Date.now() + FLAVOUR_WORDS.keepMs;
    })
    .catch((err) => {
      logger.warn({ err }, 'the flavour words could not be read');
      readAgainAt = Date.now() + FLAVOUR_WORDS.retryMs;
    })
    .finally(() => { reading = null; });
  return reading;
}

/**
 * The flavours a taster is offered while they type: one list, the same for every
 * glass, tasting and person, so asking for it says nothing about a wine, and
 * neither does the answer. How many wines have a word is not in it. Read once a
 * day: an older list is still answered with while the next one is on its way, and
 * whoever is there before the first waits for it. Where it cannot be read there is
 * the one from before, or an empty one.
 * REST GET /api/tastings/flavour-words and GET /api/tasting-guest/:id/flavour-words;
 * no MCP twin, since any word can be sent.
 * → { lang: 'en', words: [{ name }] }
 */
async function flavourWords() {
  if (Date.now() >= readAgainAt) {
    const read = readAgain();
    if (!offered) await read;
  }
  return offered || { lang: 'en', words: [] };
}

module.exports = { vocabulary, flavourWords };
