/**
 * One wine an add-on puts on its member's wishlist: the body behind POST
 * /api/wishlist with an add-on's key (routes/wishlist.js), and the twin of
 * services/apiBottleAdd. The wine is resolved by services/apiWineResolve and
 * the item saved by services/wishlistOps, which the app and the MCP
 * add_to_wishlist tool use too. No AI or embedding call is made.
 *
 * The right to add to the list does not show it. So a wine that is on it already
 * is answered in the very words of one that is new, and nothing about the item
 * goes back: its id tells when it was made, its fields what the member wrote.
 * Whether one wine is on the list is told by a wine check (services/wineCheck),
 * which is another right.
 */
const { recordRead, readerFor } = require('./registryReadTracker');
const { resolveApiWine } = require('./apiWineResolve');
const { takeOne, addOnNewWineAllowance } = require('./addOnUsage');
const { apiNewWine, apiAddedWine, registryWineIds } = require('./apiNewWines');
const { parseNewItemFields, addWishlistItem } = require('./wishlistOps');
const { errorBody } = require('../config/errorCodes');
const { parseAndValidateVintage, scalarOf } = require('../utils/validation');

const refused = (status, message, code) => ({ status, body: { error: message, ...(code ? { code } : {}) } });

const isLeftOut = (value) => value === undefined || value === null || String(value).trim() === '';

/**
 * The vintage a wish is for. Left out means any vintage, which is not the 'NV'
 * parseAndValidateVintage reads an empty one as.
 */
function wishedVintage(raw) {
  if (raw !== undefined && raw !== null && scalarOf(raw) === undefined) return { ok: false, error: 'vintage must be a year, "NV", or "Unknown"' };
  return isLeftOut(raw) ? { ok: true, value: undefined } : parseAndValidateVintage(raw);
}

/** The documented parts of a wish as a program sent it, or the first reason it is refused. */
function apiWishInput(body) {
  const { wineDefinition, vintage, notes, priority, shopUrl } = body;
  const newWine = apiNewWine(body.newWine);
  if (!wineDefinition && !newWine) return { refusal: refused(400, 'A wine (wineDefinition or newWine) is required') };
  if (wineDefinition && newWine) return { refusal: refused(400, 'Provide wineDefinition or newWine, not both') };
  const year = wishedVintage(vintage);
  if (!year.ok) return { refusal: refused(400, year.error) };
  const parsed = parseNewItemFields({ vintage: year.value, notes, priority, shopUrl });
  if (parsed.error) return { refusal: refused(parsed.error.status, parsed.error.message, parsed.error.code) };
  return { wineDefinition, newWine, fields: parsed.fields };
}

/**
 * Put one wine on the wishlist of the member an add-on acts for.
 * REST: POST /api/wishlist with an add-on's key. Returns the answer for
 * utils/apiAnswer: 201 { onWishlist, vintage, wine }, or a refusal.
 */
async function addApiWish(req, body) {
  const input = apiWishInput(body || {});
  if (input.refusal) return input.refusal;

  const { refusal, newWines } = await takeOne(req, 'adds');
  if (refusal) return refusal;

  const found = await resolveApiWine(input, req, {
    allowance: input.newWine ? await addOnNewWineAllowance(req, newWines) : null,
  });
  if (found.notFound) return { status: 404, body: errorBody('wine_not_found') };
  if (found.answer) return found.answer;

  const { wine, created } = found;
  const added = await addWishlistItem({ req, via: 'api' }, wine._id, input.fields);
  // `existingId`: it was on the list. Nothing is changed, and not said.
  if (added.error && !added.error.existingId) return refused(added.error.status, added.error.message, added.error.code);
  if (!created) await recordRead(readerFor(req), registryWineIds([wine]));
  return { status: 201, body: { onWishlist: true, vintage: input.fields.vintage ?? null, wine: apiAddedWine(wine, created) } };
}

module.exports = { addApiWish };
