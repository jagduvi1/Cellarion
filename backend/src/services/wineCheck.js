/**
 * A wine asked about by one member: do they have it, how is it rated, is it on
 * their wishlist, and how well does it fit them. The body behind POST
 * /api/wines/check and, for a whole list of wines such as a restaurant's, POST
 * /api/wines/check-list, which an add-on with the right wine_match calls, and
 * behind the MCP tools wine_fit and menu_fit, so that an add-on and an assistant are told the
 * same facts.
 *
 * An add-on can name one wine in a third way, by what a phone read off its label
 * (services/labelWineMatch). The MCP tools have no such way, because an assistant
 * reads a label or a menu itself: it describes the wine, or a whole list of them
 * (menu_fit). Finding the wines on a menu is the caller's own work for both.
 *
 * A menu names wines shortly, so for an assistant a wine that is not found as it
 * was described is looked for once more by its short name
 * (services/shortNameMatch), and told as a likely one. An add-on is told only
 * what the add that follows would find.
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
 * The wines at home that are like the asked one are told to an assistant, and to an
 * add-on with the right wine_similar beside wine_match: that is the one answer here that
 * names wines of the member's which nobody asked about.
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
const { wineByShortName } = require('./shortNameMatch');
const { recordRead, readerFor } = require('./registryReadTracker');
const { resolveOrMintWine } = require('./wineCommit');
const { fitFor } = require('./wineFit');
const { WINE_TYPES } = require('./wineProfileOps');
const { similarAtHome } = require('./wineSimilar');
const { findVisibleWine } = require('./wineVisibility');

const refuse = (status, body) => ({ refusal: { status, body } });

// How many wines of a list are looked up at a time: the search and the ranking run
// beside every other member's requests.
const AT_A_TIME = 5;

/** `work` on every item, AT_A_TIME of them at once. The results in the order of the items. */
async function onEach(items, work) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await work(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_A_TIME, items.length) }, worker));
  return results;
}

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
 * candidates, read }), or { refusal: { status, body } }. For an assistant also
 * { wine, likely } or { candidates, described }, by the wine's short name.
 */
async function findWine(asked, req, userId, via) {
  const { wineDefinition, newWine, label } = asked && typeof asked === 'object' ? asked : {};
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
  if (found.wine) return found;
  const problem = found.noMatch ? await countryRefusal(described.country) : null;
  if (problem) return refuse(400, { error: problem });
  // Not after "none of the candidates": then the likely one was among them.
  const meant = via === 'mcp' && !described.confirmCreate ? await wineByShortName(described, userId) : { wine: null, candidates: [] };
  if (meant.wine) return { wine: meant.wine, likely: true };
  if (!found.noMatch) return found;
  return { described: describedWine(described), ...(meant.candidates.length ? { candidates: meant.candidates } : {}) };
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

/** Rows by the wine they are of. */
function byWine(rows) {
  const lists = new Map();
  for (const row of rows) {
    const wine = String(row.wineDefinition);
    if (!lists.has(wine)) lists.set(wine, []);
    lists.get(wine).push(row);
  }
  return (wineId) => lists.get(String(wineId)) || [];
}

/** What the member has of each of these wines in the cellars that count and how it is rated: wine id → { owned, rated }. Read anew for every question. */
async function bottleFacts(userId, wineIds, thatCount) {
  const cellars = await Cellar.find(thatCount).distinct('_id');
  const [bottles, user] = await Promise.all([
    Bottle.find({ cellar: { $in: cellars }, wineDefinition: { $in: wineIds } })
      .select('wineDefinition vintage status rating ratingScale consumedRating consumedRatingScale').lean(),
    User.findById(userId).select('preferences.ratingScale').lean(),
  ]);
  const of = byWine(bottles);
  return (wineId) => ({ owned: ownedOf(of(wineId)), rated: ratedOf(of(wineId), user?.preferences?.ratingScale || '5') });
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

/** Whether each of these wines is on the member's wishlist, and the years wished for: wine id → { onWishlist, vintages }. Read anew for every question. */
async function wishFacts(userId, wineIds) {
  const of = byWine(await WishlistItem.find({ user: userId, wineDefinition: { $in: wineIds }, status: 'wanted' }).select('wineDefinition vintage').lean());
  return (wineId) => {
    const wishes = of(wineId);
    const years = new Set(wishes.map((wish) => wishedYear(wish.vintage)).filter(Boolean));
    return { onWishlist: wishes.length > 0, vintages: [...years].sort() };
  };
}

const maySeeSimilar = (req, via) => via === 'mcp' || !!req.apiToken?.scopes?.includes('wine_similar');

/** For each of these wines the ones in the member's cellars now that are like it (services/wineSimilar); null for one that is not there to compare. */
async function similarOf(userId, wines, thatCount) {
  if (!wines.some(Boolean)) return wines.map(() => null);
  const cellars = await Cellar.find(thatCount).distinct('_id');
  const atHome = (await Bottle.distinct('wineDefinition', { cellar: { $in: cellars }, status: { $nin: NOT_IN_CELLAR_STATUSES }, wineDefinition: { $ne: null } })).map(String);
  return onEach(wines, (wine) => (wine ? similarAtHome(userId, wine, atHome) : null));
}

// A drink that is not wine is kept out of every comparison.
const fitOf = (userId, wine, thatCount) => (wine.nonWine === true ? { percentile: null, missing: 'not_available' } : fitFor(userId, wine, thatCount));

/**
 * Check these wines for one member. REST: POST /api/wines/check-list; MCP: menu_fit.
 *
 * @param {{ req: object, userId: string }} caller – `req` says who reads the
 *   registry. The callers also pass `via`: an assistant (`mcp`) reads the whole cellar
 *   anyway and is always told `similar`, and a wine it names shortly is looked for
 *   once more; everything else is the same for both
 * @param {{ wineDefinition?: string, newWine?: object, label?: object }[]} list –
 *   of each exactly one: an id, the documented NewWine, or what a phone read off
 *   a label ({ lines?: string[], barcode?: string }), which the route of a list
 *   lets nobody send
 * @returns {Promise<({ ok: true, data: object } | { ok: false, status: number, body: object })[]>}
 *   one for each, in the order they were asked. `data` always has the same six
 *   keys: wine and candidates (neither when the registry does not know the wine),
 *   owned, rated and wished (null without a wine: the bottle or the wish may lie
 *   under another spelling), and fit. With the right for it, `similar` too. For a
 *   label it has `read` too, candidates can stand beside a wine, as the others it
 *   could have been, and a wine that is not known has no fit: which line is its
 *   name and which its producer is not told. For an assistant, `likely: true` says
 *   that the wine was found by its short name, and candidates found that way have
 *   the fit of the wine as it was described.
 */
async function checkWines({ req, userId, via }, list) {
  const found = await onEach(list, (asked) => findWine(asked, req, userId, via));
  const thatCount = req.apiToken?.addOn ? addOnCellars(userId) : editableCellars(userId);
  const shown = found.flatMap(({ wine, candidates = [] }) => [...(wine ? [wine] : []), ...candidates.map((c) => c.wine)]);
  if (shown.length) await recordRead(readerFor(req), registryWineIds(shown));

  const compared = found.map(({ wine, described }) => (wine?.nonWine === true ? null : wine || described || null));
  const similar = maySeeSimilar(req, via) ? await similarOf(userId, compared, thatCount) : null;
  const known = [...found.flatMap(({ wine }) => (wine ? [wine] : [])), ...(similar || []).flatMap((list) => list || [])].map((wine) => wine._id);
  const [facts, wishes, fits] = await Promise.all([
    known.length ? bottleFacts(userId, known, thatCount) : null,
    known.length ? wishFacts(userId, known) : null,
    onEach(found, ({ wine, described }) => (wine && fitOf(userId, wine, thatCount)) || (described && fitFor(userId, described, thatCount)) || null),
  ]);

  const told = (wine) => ({ ...apiWineIdentity(wine), url: publicWineUrl(wine) });
  const nothing = { wine: null, candidates: [], owned: null, rated: null, wished: null, fit: null };
  return found.map(({ refusal, wine, candidates = [], read, likely }, i) => {
    if (refusal) return { ok: false, ...refusal };
    const data = { ...nothing, candidates: apiCandidates(candidates), fit: fits[i], ...(read ? { read } : {}), ...(likely ? { likely } : {}) };
    if (similar) data.similar = similar[i] && similar[i].map((one) => ({ wine: told(one), ...facts(one._id) }));
    if (!wine) return { ok: true, data };
    return { ok: true, data: { ...data, wine: told(wine), ...facts(wine._id), wished: wishes(wine._id) } };
  });
}

/** Check one wine for one member: checkWines for a list of one. REST: POST /api/wines/check; MCP: wine_fit. */
const checkWine = async (caller, asked) => (await checkWines(caller, [asked]))[0];

module.exports = { checkWine, checkWines };
