const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const { CONSUMED_STATUSES, NOT_IN_CELLAR_STATUSES, ORDERED_STATUS } = require('../config/constants');
const { readableCellars } = require('../utils/cellarAccess');
const { buildProfileMap, classifyMaturity } = require('../utils/maturityUtils');

const YEAR = /^\d{4}$/;
// The years, newest first, then NV and whatever is not a year.
const byYear = (a, b) => (YEAR.test(b.vintage) - YEAR.test(a.vintage)) || b.vintage.localeCompare(a.vintage);

/**
 * The vintages one member has, has on order or has drunk of one wine, over
 * every cellar they may open. Read by GET /api/wines/:id/own-vintages: the
 * wine page's "In your cellar" and the vintage page's buttons for the others.
 *
 * Returns, newest first, { vintage, bottles, onOrder, drunk, status, cellars:
 * [{ id, name, bottles }] }: `status` is the phase today when every bottle of
 * the vintage reads the same, else null, and `cellars` starts with the one
 * holding the most. Vintages are never merged, and an empty vintage is NV, as
 * on the vintage page.
 */
async function ownVintages(userId, wineId) {
  const cellars = await Cellar.find(readableCellars(userId)).select('name').lean();
  if (cellars.length === 0) return [];
  const nameOf = new Map(cellars.map((c) => [String(c._id), c.name]));
  const rows = await Bottle.find({ cellar: { $in: cellars.map((c) => c._id) }, wineDefinition: wineId })
    .select('cellar vintage status drinkFrom drinkTo peakFrom peakUntil purchaseDate createdAt')
    .lean();
  const bottles = rows.map((b) => ({ ...b, vintage: (b.vintage || '').trim() || 'NV', wineDefinition: { _id: wineId } }));
  const here = (b) => !NOT_IN_CELLAR_STATUSES.includes(b.status);
  const profiles = await buildProfileMap(bottles.filter(here));

  const found = new Map();
  for (const b of bottles) {
    if (!found.has(b.vintage)) found.set(b.vintage, { bottles: 0, onOrder: 0, drunk: 0, phases: new Set(), cellars: new Map() });
    const v = found.get(b.vintage);
    const cellar = String(b.cellar);
    if (!v.cellars.has(cellar)) v.cellars.set(cellar, 0);
    if (here(b)) {
      v.bottles += 1;
      v.cellars.set(cellar, v.cellars.get(cellar) + 1);
      v.phases.add(classifyMaturity(b, profiles));
    } else if (b.status === ORDERED_STATUS) v.onOrder += 1;
    else if (CONSUMED_STATUSES.includes(b.status)) v.drunk += 1;
  }
  return [...found].map(([vintage, v]) => ({
    vintage,
    bottles: v.bottles,
    onOrder: v.onOrder,
    drunk: v.drunk,
    status: v.phases.size === 1 ? [...v.phases][0] : null,
    cellars: [...v.cellars]
      .map(([id, n]) => ({ id, name: nameOf.get(id), bottles: n }))
      .sort((a, b) => b.bottles - a.bottles),
  })).sort(byYear);
}

module.exports = { ownVintages };
