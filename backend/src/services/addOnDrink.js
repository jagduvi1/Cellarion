/**
 * An add-on marks a bottle as drunk for its member, with the rating and the note they
 * give it there. REST: POST /api/add-ons/bottles/:id/drink, with the right
 * bottles_drink (routes/addOns). The app and the MCP tool consume_bottle have calls of
 * their own; all three go through services/bottleOps consumeBottle.
 *
 * Only a bottle that is in a cellar the member owns or may edit
 * (utils/cellarAccess addOnCellars). Every other one is answered as if it did not
 * exist, also one they may only view. One that has left already keeps the record it
 * has, so a call that is sent twice writes nothing over the first. Giving a bottle away
 * or selling it is not for an add-on.
 */
const Bottle = require('../models/Bottle');
const { errorBody } = require('../config/errorCodes');
const { isValidId } = require('../utils/validation');
const { findEditableCellar } = require('./addOnMember');
const { takeOne } = require('./addOnUsage');
const { pick } = require('./apiNewWines');
const { consumeBottle } = require('./bottleOps');
const { placeOf } = require('./rackOps');

const TOLD = Object.freeze(['_id', 'cellar', 'wineDefinition', 'vintage', 'status', 'consumedAt']);

/** Returns { status, body, retryAfterS? } for utils/apiAnswer. */
async function drinkBottle(req, bottleId, { rating, ratingScale, note, drunkAt }) {
  const notFound = { status: 404, body: errorBody('bottle_not_found') };
  const bottle = isValidId(bottleId) ? await Bottle.findById(bottleId) : null;
  if (!bottle || !(await findEditableCellar(req.user.id, bottle.cellar))) return notFound;
  if (bottle.status !== 'active') return { status: 409, body: errorBody('addon_bottle_gone') };

  const { refusal } = await takeOne(req, 'drinks');
  if (refusal) return refusal;
  const result = await consumeBottle(bottle, { reason: 'drank', note, rating, ratingScale, consumedAt: drunkAt, from: await placeOf(bottle) }, req);
  if (result.error) return { status: result.error.status, body: { error: result.error.message } };
  return { status: 200, body: { bottle: pick(result.bottle, TOLD) } };
}

module.exports = { drinkBottle };
