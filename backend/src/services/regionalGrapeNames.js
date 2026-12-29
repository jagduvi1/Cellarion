const Grape = require('../models/Grape');
const { resolveGrapeDisplayName } = require('../utils/grapeDisplay');
const { logger } = require('./audit');

/**
 * The wine with `displayName` on each grape: the name its own region uses
 * ("Tinta Roriz" on a Douro Port), as the bottle and wine pages show it. For a
 * wine read with the bottle cards' populate, whose grapes leave regionalNames
 * out. Called by the vintage page (GET /api/cellars/:id/vintages/…). Display
 * only: a failed lookup returns the wine as it was.
 */
async function withRegionalGrapeNames(wine) {
  const grapes = Array.isArray(wine?.grapes) ? wine.grapes.filter((g) => g && g._id && g.name) : [];
  if (grapes.length === 0) return wine;
  try {
    const rows = await Grape.find({ _id: { $in: grapes.map((g) => g._id) } }).select('regionalNames').lean();
    const regional = new Map(rows.map((r) => [String(r._id), r.regionalNames]));
    const ctx = { countryId: wine.country, regionId: wine.region, wineName: wine.name };
    return {
      ...wine,
      grapes: wine.grapes.map((g) => (g && g._id && g.name
        ? { ...g, displayName: resolveGrapeDisplayName({ ...g, regionalNames: regional.get(String(g._id)) }, ctx) || g.name }
        : g)),
    };
  } catch (err) {
    logger.warn({ err, wine: String(wine._id) }, 'regional grape names lookup failed');
    return wine;
  }
}

module.exports = { withRegionalGrapeNames };
