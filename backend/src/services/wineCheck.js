/**
 * One wine asked about by one member: do they have it, how is it rated, is it on
 * their wishlist, and how well does it fit them. The body behind POST
 * /api/wines/check, which an add-on with the right wine_match calls, and behind
 * the MCP tool wine_fit, so that an add-on and an assistant are told the same
 * facts.
 *
 * An add-on can name the wine in a third way, by what a phone read off its label
 * (services/labelWineMatch); the MCP tool has no such way, because an assistant
 * reads a label itself.
 *
 * It only reads: a description is matched against the registry and never
 * creates a wine, and nothing about the member is stored or audited. What a
 * program was shown counts as registry reads, as on every other surface.
 *
 * The cellars that count are those the member owns or may edit
 * (utils/cellarAccess editableCellars, and addOnCellars where an add-on asks): a
 * couple often keeps one cellar under one account, and "you have none" would be
 * wrong for the other of the two. A cellar the member may only view does not
 * count. A bottle does not say who rated it, so in a shared cellar the rating may
 * be the other person's.
 *
 * Vintages are never merged, neither the bottles nor the ratings
 * (services/drunkRatings has the rule): the rating of a 2015 says nothing about
 * the 2020. A rating in a review is not counted, as the statistics and the
 * rating filters do not count it either.
 *
 * Of the wishlist only this is told: whether the one wine is wished for, and for
 * which years. Never the rest of the list, and never what else a wish holds (a
 * note, a priority, a shop link, a date). It is the member's own list: sharing a
 * cellar shares no wishes.
 */
const { NOT_IN_CELLAR_STATUSES, ORDERED_STATUS } = require('../config/constants');
const { errorBody } = require('../config/errorCodes');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const Country = require('../models/Country');
const User = require('../models/User');
const WishlistItem = require('../models/WishlistItem');
const { editableCellars, addOnCellars } = require('../utils/cellarAccess');
const {
  normalizeString, resolveCountryName, resolveGrapeName, isRecognizedCountry, isUnknownName,
} = require('../utils/normalize');
const { bottleRating, fromNormalized } = require('../utils/ratingUtils');
const { isValidId, parseAndValidateVintage } = require('../utils/validation');
const {
  apiNewWine, apiWineIdentity, apiCandidates, publicWineUrl, apiWinesWaitForCheck, registryWineIds,
} = require('./apiNewWines');
const { wineOfLabel, WINE_POPULATE } = require('./labelWineMatch');
const { recordRead, readerFor } = require('./registryReadTracker');
const { resolveOrMintWine } = require('./wineCommit');
const { fitFor } = require('./wineFit');
const { WINE_TYPES } = require('./wineProfileOps');
const { findVisibleWine } = require('./wineVisibility');

const refuse = (status, body) => ({ refusal: { status, body } });

/**
 * Why a wine the registry does not know cannot be described like this, or
 * null: a country nobody recognises, refused in the words that adding the wine
 * would meet (services/findOrCreateWine findOrCreateCountry). Without it the
 * check would say "not known" and the add after it 400.
 */
async function countryRefusal(country) {
  if (isUnknownName(country)) return 'country is required';
  const name = resolveCountryName(country);
  if (isRecognizedCountry(name) || await Country.exists({ normalizedName: normalizeString(name) })) return null;
  return `Unrecognized country "${country.trim().slice(0, 80)}" — use the country's English name (e.g. "Spain")`;
}

/** The facts of a described wine in the shape of a registry row, in the registry's words where it has them. */
function describedWine(newWine) {
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const named = (value) => (text(value) ? { name: text(value) } : null);
  return {
    name: text(newWine.name),
    producer: text(newWine.producer),
    type: WINE_TYPES.includes(newWine.type) ? newWine.type : null,
    country: named(resolveCountryName(newWine.country)),
    region: named(newWine.region),
    appellation: text(newWine.appellation),
    classification: text(newWine.classification),
    grapes: (newWine.grapes || []).map((grape) => ({ name: resolveGrapeName(grape) })),
  };
}

/** Why nothing can be read from a label sent like this, or null. The words never repeat what was sent. */
function labelProblem(label) {
  if (typeof label !== 'object' || Array.isArray(label)) return 'label must be an object';
  const { lines, barcode } = label;
  if (lines !== undefined && !(Array.isArray(lines) && lines.every((line) => typeof line === 'string'))) return 'label.lines must be a list of texts';
  if (barcode !== undefined && typeof barcode !== 'string') return 'label.barcode must be a text';
  return lines?.length || barcode ? null : 'label must have lines or a barcode';
}

/**
 * The wine that was asked about: { wine } the registry's row, { candidates }
 * when several come close, { described } when the registry does not know the
 * wine that was described, what wineOfLabel answers for a label ({ wine,
 * candidates, read }), or { refusal: { status, body } }.
 */
async function findWine({ wineDefinition, newWine, label }, req, userId) {
  const ways = [wineDefinition, newWine, label].filter(Boolean).length;
  if (ways === 0) return refuse(400, { error: 'A wine (wineDefinition, newWine or label) is required' });
  if (ways > 1) return refuse(400, { error: 'Provide one of wineDefinition, newWine and label, not several' });
  if (label) {
    const problem = labelProblem(label);
    return problem ? refuse(400, { error: problem }) : wineOfLabel(label, userId);
  }
  if (wineDefinition) {
    if (!isValidId(wineDefinition)) return refuse(400, { error: 'Invalid wine definition ID' });
    // The member's eyes, never a curator's: a wine another member waits with does not exist here.
    const wine = await findVisibleWine(wineDefinition, { userId, populate: WINE_POPULATE, lean: true });
    return wine ? { wine } : refuse(404, errorBody('wine_not_found'));
  }
  // Only the documented fields: a scan photo sent along would be stored on the wine it matches.
  const described = apiNewWine(newWine);
  // As an add through the API resolves it, so that the check and the add that
  // follows it land on the same wine. matchOnly: nothing is ever created, and
  // confirmCreate then means "none of the candidates is this wine".
  const found = await resolveOrMintWine(described, req, { via: 'api', unchecked: apiWinesWaitForCheck(), matchOnly: true });
  if (found.error) return refuse(found.error.status, { error: found.error.message });
  if (!found.noMatch) return found;
  const problem = await countryRefusal(described.country);
  return problem ? refuse(400, { error: problem }) : { described: describedWine(described) };
}

/** `bottles` by vintage, as [[vintage, bottles]] in order: the years, then NV, then Unknown. */
function byVintage(bottles) {
  const lots = new Map();
  for (const bottle of bottles) {
    const vintage = bottle.vintage || 'NV';
    if (!lots.has(vintage)) lots.set(vintage, []);
    lots.get(vintage).push(bottle);
  }
  return [...lots].sort(([a], [b]) => (a < b ? -1 : 1));
}

function ownedOf(bottles) {
  const count = (list) => {
    const onOrder = list.filter((b) => b.status === ORDERED_STATUS).length;
    return { bottles: list.length - onOrder, onOrder };
  };
  const here = bottles.filter((b) => b.status === ORDERED_STATUS || !NOT_IN_CELLAR_STATUSES.includes(b.status));
  return { ...count(here), vintages: byVintage(here).map(([vintage, list]) => ({ vintage, ...count(list) })) };
}

function ratedOf(bottles, ratingScale) {
  const rated = bottles.filter((b) => bottleRating(b) !== null);
  const average = (list) => list.reduce((sum, b) => sum + bottleRating(b), 0) / list.length;
  return {
    ratingScale,
    vintages: byVintage(rated).map(([vintage, list]) => (
      { vintage, average: fromNormalized(average(list), ratingScale), count: list.length })),
  };
}

/** What the member has of the wine in the cellars that count and how it is rated: { owned, rated }. Read anew for every question. */
async function bottleFacts(userId, wineId, thatCount) {
  const cellars = await Cellar.find(thatCount).distinct('_id');
  const [bottles, user] = await Promise.all([
    Bottle.find({ cellar: { $in: cellars }, wineDefinition: wineId })
      .select('vintage status rating ratingScale consumedRating consumedRatingScale').lean(),
    User.findById(userId).select('preferences.ratingScale').lean(),
  ]);
  return { owned: ownedOf(bottles), rated: ratedOf(bottles, user?.preferences?.ratingScale || '5') };
}

/**
 * The year a wish names, or null. `NV` names none: a row of a file without a
 * vintage is imported as `NV` (routes/import), so it can stand for any year.
 * `Unknown` names none either. The wishlist keeps whatever was typed in the
 * field, so what is not a plain year from 1900 on is not told.
 */
function wishedYear(vintage) {
  const { ok, value } = parseAndValidateVintage(vintage);
  return ok && !['NV', 'Unknown'].includes(value) ? value : null;
}

/** Whether the wine is on the member's wishlist, and the years wished for. Read anew for every question. */
async function wishedOf(userId, wineId) {
  const wishes = await WishlistItem.find({ user: userId, wineDefinition: wineId, status: 'wanted' }).select('vintage').lean();
  const years = new Set(wishes.map((wish) => wishedYear(wish.vintage)).filter(Boolean));
  return { onWishlist: wishes.length > 0, vintages: [...years].sort() };
}

// A drink that is not wine is kept out of every comparison.
const fitOf = (userId, wine, thatCount) => (wine.nonWine === true ? { percentile: null, missing: 'not_available' } : fitFor(userId, wine, thatCount));

/**
 * Check one wine for one member. REST: POST /api/wines/check; MCP: wine_fit.
 *
 * @param {{ req: object, userId: string }} caller – `req` says who reads the
 *   registry. The callers also pass `via`; the answer is the same for both
 * @param {{ wineDefinition?: string, newWine?: object, label?: object }} asked –
 *   exactly one: an id, the documented NewWine, or what a phone read off a label
 *   ({ lines?: string[], barcode?: string })
 * @returns {Promise<{ ok: true, data: object } | { ok: false, status: number, body: object }>}
 *   `data` always has the same six keys: wine and candidates (neither when the
 *   registry does not know the wine), owned, rated and wished (null without a
 *   wine: the bottle or the wish may lie under another spelling), and fit. For a
 *   label it has `read` too, candidates can stand beside a wine, as the others it
 *   could have been, and a wine that is not known has no fit: which line is its
 *   name and which its producer is not told.
 */
async function checkWine({ req, userId }, { wineDefinition, newWine, label } = {}) {
  const { refusal, wine, candidates = [], described, read } = await findWine({ wineDefinition, newWine, label }, req, userId);
  if (refusal) return { ok: false, ...refusal };

  const thatCount = req.apiToken?.addOn ? addOnCellars(userId) : editableCellars(userId);
  const nothing = { wine: null, candidates: [], owned: null, rated: null, wished: null, fit: null };
  if (described) return { ok: true, data: { ...nothing, fit: await fitFor(userId, described, thatCount) } };

  await recordRead(readerFor(req), registryWineIds([...(wine ? [wine] : []), ...candidates.map((c) => c.wine)]));
  const data = { ...nothing, candidates: apiCandidates(candidates), ...(read ? { read } : {}) };
  if (!wine) return { ok: true, data };
  const [facts, wished, fit] = await Promise.all([bottleFacts(userId, wine._id, thatCount), wishedOf(userId, wine._id), fitOf(userId, wine, thatCount)]);
  return { ok: true, data: { ...data, wine: { ...apiWineIdentity(wine), url: publicWineUrl(wine) }, ...facts, wished, fit } };
}

module.exports = { checkWine };
