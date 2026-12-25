/**
 * "Like this one at home": the wines in a member's cellars that are most like a wine they
 * look at. Caller: services/wineCheck, for POST /api/wines/check and /check-list with the
 * right wine_similar, and for the MCP tool wine_fit.
 *
 * Alike is what the wines' vectors say (services/vectorStore), the same ones the fit is
 * worked out with. Some wine at home is always the nearest, also when nothing there is
 * like it. So a wine counts only when it lies nearer than nearly all of a fixed sample of
 * registry wines (services/wineFit) does: of a hundred wines picked at random, five would.
 * And it has the same type, because nobody takes a white for one like their red.
 */
const WineDefinition = require('../models/WineDefinition');
const { isEmbeddingConfigured } = require('./embedding');
const { WINE_POPULATE } = require('./labelWineMatch');
const { logger } = require('./audit');
const vectorStore = require('./vectorStore');
const { currentIndex, sampleWines, vectorFor, MIN_SAMPLE } = require('./wineFit');

const MOST = 3;
const NEARER_THAN = 0.95; // of the sample
const LOOKED_AT = 12;     // the nearest of them, before the type is known

/** The wines at home that lie nearer to `query` than the sample does, the nearest first: ids. */
async function nearestOf(query, wine, atHome, sample, index) {
  const own = new Set(atHome);
  const hits = await vectorStore.search(query, {
    ...index, wineIds: [...new Set([...sample, ...atHome])], limit: Infinity, excludeWineId: wine._id, distinctWines: true,
  });
  const inSample = new Set(sample);
  const bar = hits.filter((hit) => inSample.has(hit.wineDefinitionId)).map((hit) => hit.score);
  if (bar.length < MIN_SAMPLE) return null;
  const least = bar[Math.floor(bar.length * (1 - NEARER_THAN))];
  return hits.filter((hit) => own.has(hit.wineDefinitionId) && hit.score > least).slice(0, LOOKED_AT).map((hit) => hit.wineDefinitionId);
}

/**
 * Up to three of these wines that are like the asked one, the nearest first: registry
 * rows with country, region and grapes. An empty list when none is; null when it cannot
 * be told, such as for a described wine without a type. Never throws.
 *
 * @param {string} userId whose allowance for new vectors is used (services/wineFit)
 * @param {object} wine a registry wine, or the same fields of a described one (no _id)
 * @param {string[]} atHome the ids of the wines that are in the member's cellars now
 */
async function similarAtHome(userId, wine, atHome) {
  if (!isEmbeddingConfigured()) return null;
  try {
    const index = currentIndex();
    const sample = await sampleWines(index);
    if (sample.length < MIN_SAMPLE) return null;
    if (!atHome.some((id) => id !== String(wine._id))) return [];
    const query = await vectorFor(String(userId), wine, index);
    const ids = query && await nearestOf(query, wine, atHome, sample, index);
    if (!ids) return null;
    const rows = new Map((await WineDefinition.find({ _id: { $in: ids }, nonWine: { $ne: true } }).populate(WINE_POPULATE).lean()).map((row) => [String(row._id), row]));
    return ids.map((id) => rows.get(id)).filter((row) => row && (!wine.type || row.type === wine.type)).slice(0, MOST);
  } catch (err) {
    logger.warn({ err: err.message, wine: wine._id ? String(wine._id) : null }, 'The wines at home that are like this one could not be found');
    return null;
  }
}

module.exports = { similarAtHome };
