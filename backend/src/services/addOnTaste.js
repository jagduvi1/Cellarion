/**
 * A summary of a member's taste for an add-on: which kinds of wine, countries,
 * regions, grapes and producers they have most, and how they rate them. It counts
 * wines and names none. REST: GET /api/add-ons/taste, with the right taste_read
 * (routes/addOns).
 *
 * The wines are those the member chose, as services/wineFit has it: what they have,
 * have on order or have drunk in the cellars that count as their own (utils/cellarAccess
 * addOnCellars). What was given away or sold unopened says little, and a cellar they
 * may only view is somebody else's choice. A wine counts once, however many bottles
 * there are of it. An average rating is told from MIN_RATED rated wines on: one
 * rating of one wine would tell of that wine.
 */
const { CONSUMED_STATUSES } = require('../config/constants');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const User = require('../models/User');
const WineDefinition = require('../models/WineDefinition');
const { addOnCellars } = require('../utils/cellarAccess');
const { bottleRating, fromNormalized } = require('../utils/ratingUtils');

const LEFT_UNTASTED = CONSUMED_STATUSES.filter((status) => status !== 'drank');
const MOST = 15;     // of each list
const MIN_RATED = 3;

const mean = (numbers) => numbers.reduce((sum, n) => sum + n, 0) / numbers.length;

/** wine id → its average rating (0 to 100), or null when no bottle of it is rated. */
async function chosenWines(userId) {
  const cellars = await Cellar.find(addOnCellars(userId)).distinct('_id');
  const bottles = await Bottle.find({ cellar: { $in: cellars }, wineDefinition: { $ne: null }, status: { $nin: LEFT_UNTASTED } })
    .select('wineDefinition status rating ratingScale consumedRating consumedRatingScale').lean();
  const ratings = new Map();
  for (const bottle of bottles) {
    const wine = String(bottle.wineDefinition);
    if (!ratings.has(wine)) ratings.set(wine, []);
    const rating = bottleRating(bottle);
    if (rating !== null) ratings.get(wine).push(rating);
  }
  return new Map([...ratings].map(([wine, given]) => [wine, given.length ? mean(given) : null]));
}

/** The values `of` names for each wine, the ones on most wines first: [{ name, wines, percent, averageRating }]. */
function most(wines, of, ratingScale) {
  const groups = new Map();
  for (const wine of wines) {
    for (const name of new Set([].concat(of(wine) ?? []).filter(Boolean))) {
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(wine.rating);
    }
  }
  return [...groups]
    .sort(([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : 1))
    .slice(0, MOST)
    .map(([name, given]) => {
      const rated = given.filter((rating) => rating !== null);
      return {
        name,
        wines: given.length,
        percent: Math.round((100 * given.length) / wines.length),
        averageRating: rated.length >= MIN_RATED ? fromNormalized(mean(rated), ratingScale) : null,
      };
    });
}

/** Returns { wines, ratedWines, ratingScale, types, countries, regions, grapes, producers, style: { body, acidity, tannin, sweetness } }. */
async function tasteOf(userId) {
  const [chosen, user] = await Promise.all([chosenWines(userId), User.findById(userId).select('preferences.ratingScale').lean()]);
  const ratingScale = user?.preferences?.ratingScale || '5';
  const rows = await WineDefinition.find({ _id: { $in: [...chosen.keys()] }, nonWine: { $ne: true } })
    .select('producer type country region grapes aiProfile.body aiProfile.acidity aiProfile.tannin aiProfile.sweetness aiProfile.heldAt')
    .populate('country', 'name').populate('region', 'name').populate('grapes', 'name').lean();
  const wines = rows.map((row) => ({ ...row, rating: chosen.get(String(row._id)), profile: row.aiProfile?.heldAt ? null : row.aiProfile }));
  const list = (of) => most(wines, of, ratingScale);
  return {
    wines: wines.length,
    ratedWines: wines.filter((wine) => wine.rating !== null).length,
    ratingScale,
    types: list((wine) => wine.type),
    countries: list((wine) => wine.country?.name),
    regions: list((wine) => wine.region?.name),
    grapes: list((wine) => (wine.grapes || []).map((grape) => grape?.name)),
    producers: list((wine) => wine.producer),
    style: Object.fromEntries(['body', 'acidity', 'tannin', 'sweetness'].map((trait) => [trait, list((wine) => wine.profile?.[trait])])),
  };
}

module.exports = { tasteOf };
