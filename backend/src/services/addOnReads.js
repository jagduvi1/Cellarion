/**
 * What an add-on can read of the member's own, each part with a right of its own
 * (config/addOnRights). REST only, with an add-on's key (routes/addOns):
 *
 *   GET /api/add-ons/inventory  cellar_read, and more of each bottle with cellar_details
 *   GET /api/add-ons/wishlist   wishlist_read
 *   GET /api/add-ons/taste      taste_read (services/addOnTaste)
 *
 * The cellars are those the member can see, also the ones they may only view: the
 * same as with a personal token (utils/cellarAccess addOnReadableCellars). The
 * answers are written out field by field, never passed on as they were loaded: what
 * the app or a personal token learns to read later is not for add-ons by itself.
 * Never in them: a year of a drink window (the phase is), a photo the member took
 * (services/bottleImageUrls picks it for their own screens; an add-on gets the picture
 * everybody sees), the name of another person, and that an add-on wrote something. The phase of a wine without a vintage is
 * counted from the day it was bought. An add-on could try one day after the other and
 * read the years from the phases, so it gets none for a bottle whose day an add-on wrote.
 */
const { ADDON_LIMITS } = require('../config/addOnRights');
const { isOnlyForSuperAdmin } = require('../config/featureFlags');
const Bottle = require('../models/Bottle');
const WineDefinition = require('../models/WineDefinition');
const WishlistItem = require('../models/WishlistItem');
const { addOnReadableCellars } = require('../utils/cellarAccess');
const { photoVintage, vintageKey } = require('../utils/imageVintage');
const { apiWineIdentity, publicWineUrl } = require('./apiNewWines');
const { buildInventory } = require('./integrationInventory');
const { WINE_POPULATE } = require('./labelWineMatch');
const { snapshotTag } = require('./offlineSnapshot');
const { findVintageOfficials } = require('./vintageImages');

const INVENTORY_SCHEMA = 1;

const wineIdOf = (bottle) => (bottle.wineDefinition ? String(bottle.wineDefinition._id || bottle.wineDefinition) : null);

/**
 * The published photo of each bottle's wine and vintage, in the field bottleImageOf
 * (services/integrationInventory) reads it from. With none it falls back to the wine's
 * registry image. The member's own photos, also the private ones, are not looked up.
 */
async function attachPublicPictures(bottles) {
  const named = bottles.map((bottle) => ({ wine: wineIdOf(bottle), vintage: photoVintage(bottle.vintage) }));
  const distinct = (field) => [...new Set(named.map((one) => one[field]).filter(Boolean))];
  const officials = await findVintageOfficials(distinct('wine'), distinct('vintage'));
  return bottles.map((bottle, i) => ({ ...bottle, vintageImageUrl: officials.get(vintageKey(named[i].wine, named[i].vintage))?.url ?? null }));
}

/** What stands on every bottle: which wine it is, and where it lies or how it left. */
const bottleOf = (b) => ({
  id: b.id,
  wine: b.wine,
  pending: b.pending,
  cellar: b.cellar,
  status: b.status,
  vintage: b.vintage,
  size: b.size,
  addedAt: b.addedAt,
  opened: b.opened,
  consumedAt: b.consumed?.at ?? null,
  maturity: b.maturity,
  location: b.location,
  place: b.place,
  image: b.image,
});

/** What the member wrote about it and paid for it. A field of their own says nothing of who filled it in. */
const detailsOf = (b) => ({
  price: b.price,
  currency: b.currency,
  purchaseDate: b.purchaseDate,
  purchaseLocation: b.purchaseLocation,
  rating: b.rating,
  ratingScale: b.ratingScale,
  notes: b.notes,
  consumedRating: b.consumed?.rating ?? null,
  consumedRatingScale: b.consumed?.ratingScale ?? null,
  consumedNote: b.consumed?.note ?? null,
  ownFields: b.personal.map(({ key, type, unit, value, level }) => ({ key, type, unit, value, level })),
});

const hasDetails = (req) => req.apiToken.scopes.includes('cellar_details');

/**
 * The validator of the inventory (services/offlineSnapshot), one for each kind of
 * answer: with and without the details, with and without what was drunk, and while
 * the member's shared cellars are left out.
 */
const inventoryTagFor = (req, include) => snapshotTag(req.user.id, Date.now(), {
  salt: ['add-on-inventory', 'public-pictures', INVENTORY_SCHEMA, hasDetails(req), isOnlyForSuperAdmin('addOns'), ...include].join(':'),
});

/** Every bottle in the cellars the member can see, with its wine and its place. `include`: services/integrationInventory parseInclude. */
async function inventoryFor(req, include) {
  const all = await buildInventory(req.user.id, { attachBottleImageUrls: attachPublicPictures, include, cellarFilter: addOnReadableCellars(req.user.id) });
  const withDetails = hasDetails(req);
  const datedByAddOns = new Set((await Bottle.distinct('_id', {
    cellar: { $in: all.cellars.map((cellar) => cellar.id) },
    vintage: { $in: ['NV', null, ''] },
    $or: [{ addOn: { $type: 'string' } }, { editedAddOn: { $type: 'string' } }],
  })).map(String));
  // A wine that waits for a check or is a draft has at most the photo its member took.
  const unpublished = new Set((await WineDefinition.distinct('_id', {
    _id: { $in: Object.keys(all.wines) }, $or: [{ pendingIdentity: true }, { draft: true }],
  })).map(String));
  const pictureOf = (wineId, image) => (unpublished.has(String(wineId)) ? null : image);
  const phaseOf = (b) => (datedByAddOns.has(String(b.id)) ? { maturity: null } : {});
  return {
    schema: INVENTORY_SCHEMA,
    generatedAt: all.generatedAt,
    cellars: all.cellars.map(({ id, name, role }) => ({ id, name, role })),
    racks: all.racks.map(({ id, cellar, name }) => ({ id, cellar, name })),
    wines: Object.fromEntries(Object.entries(all.wines).map(([id, wine]) => [id, { ...wine, image: pictureOf(id, wine.image) }])),
    bottles: all.bottles.map((b) => ({ ...bottleOf(b), image: pictureOf(b.wine, b.image), ...phaseOf(b), ...(withDetails ? detailsOf(b) : {}) })),
    ...(include.includes('consumed') ? { consumedTotal: all.consumedTotal, consumedTruncated: all.consumedTruncated } : {}),
  };
}

/** The wines the member wishes for, the newest first, with what they wrote beside each. */
async function wishlistFor(req) {
  const wanted = { user: req.user.id, status: 'wanted' };
  const [wishes, total] = await Promise.all([
    WishlistItem.find(wanted).sort({ createdAt: -1, _id: -1 }).limit(ADDON_LIMITS.wishesRead).populate({ path: 'wineDefinition', populate: WINE_POPULATE }).lean(),
    WishlistItem.countDocuments(wanted),
  ]);
  return {
    total,
    wishes: wishes.filter((wish) => wish.wineDefinition).map((wish) => ({
      id: wish._id,
      wine: { ...apiWineIdentity(wish.wineDefinition), url: publicWineUrl(wish.wineDefinition) },
      vintage: wish.vintage || null,
      priority: wish.priority,
      notes: wish.notes || null,
      shopUrl: wish.shopUrl || null,
      addedAt: wish.createdAt,
    })),
  };
}

module.exports = { inventoryFor, inventoryTagFor, wishlistFor };
