/**
 * What an add-on with the right bottles_change does to a bottle of its member: change
 * what stands on it, and move it. REST only (routes/addOns):
 *
 *   PATCH /api/add-ons/bottles/:id        changeBottle
 *   PUT   /api/add-ons/bottles/:id/place  placeBottle
 *
 * Only a bottle that is in a cellar the member owns or may edit
 * (utils/cellarAccess addOnCellars); every other one is answered as if it did not exist.
 * The changes go through the same services as the app's own (services/bottleOps,
 * services/rackOps), so each stands in the cellar's log with what it was before and with
 * the add-on's name. What an add-on never does here: delete a bottle, push another one
 * out of its place, hand one over to somebody else, or set the years a wine is to be
 * drunk.
 */
const Bottle = require('../models/Bottle');
const Rack = require('../models/Rack');
const { errorBody } = require('../config/errorCodes');
const { isValidId, parseSlotPosition } = require('../utils/validation');
const { findEditableCellar } = require('./addOnMember');
const { takeOne } = require('./addOnUsage');
const { apiBottleSize, pick } = require('./apiNewWines');
const { updateBottleFields } = require('./bottleOps');
const { placeBottleInRack, placeProblem, placeOf, clearRackSlot, moveBottleToCellar } = require('./rackOps');

const CHANGEABLE = Object.freeze(['vintage', 'bottleSize', 'price', 'currency', 'rating', 'ratingScale', 'notes', 'location', 'purchaseDate', 'purchaseLocation', 'purchaseUrl']);
// The member's plans for the bottle, and the code that teaches the shared registry.
const REFUSED = Object.freeze(['drinkFrom', 'drinkTo', 'peakFrom', 'peakUntil', 'occasion', 'reservedFor', 'reservedUntil', 'barcode', 'expectedArrival', 'wineDefinition']);
// Text an assistant of the owner reads later: whose words they are is kept (models/Bottle).
// The date of purchase too: the phase of a wine without a vintage is counted from it, and an
// add-on that wrote it is not told that phase (services/addOnReads).
const WORDS = Object.freeze(['notes', 'location', 'purchaseLocation', 'purchaseUrl', 'purchaseDate']);
const TOLD = Object.freeze(['_id', 'cellar', 'wineDefinition', 'vintage', 'bottleSize', 'status']);

const refuse = (status, body) => ({ status, body });
const failed = ({ status, message }) => refuse(status, { error: message });

/** The bottle, when it is in a cellar the member may change: { bottle, cellar } or { answer }, the refusal to send. */
async function findBottle(req, id) {
  const bottle = isValidId(id) ? await Bottle.findById(id) : null;
  const cellar = bottle && await findEditableCellar(req.user.id, bottle.cellar);
  if (!cellar) return { answer: refuse(404, errorBody('bottle_not_found')) };
  return bottle.status === 'active' ? { bottle, cellar } : { answer: refuse(409, errorBody('addon_bottle_gone')) };
}

/** Change what stands on a bottle. A field that is not sent stays, and null empties one. Returns { status, body, retryAfterS? }. */
async function changeBottle(req, id, sent) {
  const refused = REFUSED.find((name) => sent[name] !== undefined);
  if (refused) return refuse(400, errorBody('addon_field_refused', { field: refused }));
  const fields = pick(sent, CHANGEABLE.filter((name) => sent[name] !== undefined));
  if (!Object.keys(fields).length) return refuse(400, { error: 'Nothing to change was sent' });
  // Here and not where it is stored: there the answer would say whether the bottle is rated.
  if (fields.ratingScale !== undefined && fields.rating === undefined) return refuse(400, { error: 'Send rating together with ratingScale' });
  if (fields.bottleSize) {
    const size = apiBottleSize(fields.bottleSize);
    if (size.error) return refuse(400, { error: size.error });
    fields.bottleSize = size.code;
  }
  const { bottle, answer } = await findBottle(req, id);
  if (answer) return answer;
  const { refusal } = await takeOne(req, 'changes');
  if (refusal) return refusal;

  if (WORDS.some((name) => fields[name])) {
    bottle.editedAddOn = req.apiToken.addOn.clientId;
    bottle.markModified('editedAddOn');
  }
  const { error } = await updateBottleFields(bottle, fields, req);
  if (error) return failed(error);
  // What was sent, and not what differed: that would tell what stood there before.
  return { status: 200, body: { bottle: pick(bottle, TOLD), changed: Object.keys(fields) } };
}

const slotOf = (rack, bottle) => rack.slots.find((slot) => String(slot.bottle) === String(bottle._id));

/**
 * Put a bottle somewhere else: `cellar` another cellar, `rack` with `position` a place in
 * a rack of the cellar it is then in, `rack: null` out of its rack. Everything is looked
 * at before anything is moved, so a refusal leaves the bottle where it was. Returns
 * { status, body, retryAfterS? }.
 */
async function placeBottle(req, id, { cellar: toCellar, rack: toRack, position: sent }) {
  if (toCellar === undefined && toRack === undefined) return refuse(400, { error: 'A cellar or a rack is required' });
  const { bottle, cellar, answer } = await findBottle(req, id);
  if (answer) return answer;

  const target = toCellar === undefined || String(toCellar) === String(cellar._id) ? cellar : (isValidId(toCellar) && await findEditableCellar(req.user.id, toCellar));
  if (!target) return refuse(404, errorBody('cellar_not_found'));
  if (String(target.user) !== String(cellar.user)) return refuse(409, errorBody('addon_other_owner'));

  let rack = null;
  const position = parseSlotPosition(sent);
  if (toRack) {
    rack = isValidId(toRack) ? await Rack.findOne({ _id: toRack, cellar: target._id, deletedAt: null }) : null;
    if (!rack) return refuse(404, errorBody('rack_not_found'));
    const { message } = placeProblem(rack, position) || {};
    if (message) return refuse(400, { error: message });
    const taken = rack.slots.find((slot) => slot.position === position);
    if (taken && String(taken.bottle) !== String(bottle._id)) return refuse(409, errorBody('addon_slot_taken'));
  }
  const { refusal } = await takeOne(req, 'changes');
  if (refusal) return refusal;

  if (target !== cellar) {
    const { error } = await moveBottleToCellar(bottle, cellar, target, req, { from: await placeOf(bottle) });
    if (error) return failed(error);
  }
  if (rack) {
    const { error } = await placeBottleInRack(rack, position, bottle._id, req);
    if (error) return failed(error);
  } else if (toRack === null && target === cellar) {
    const now = await Rack.findOne({ cellar: cellar._id, 'slots.bottle': bottle._id });
    const { error } = now ? await clearRackSlot(now, slotOf(now, bottle).position, req) : {};
    if (error) return failed(error);
  }
  bottle.depopulate('wineDefinition'); // the move filled it in
  const holds = await Rack.findOne({ 'slots.bottle': bottle._id, deletedAt: null }).select('slots').lean();
  return { status: 200, body: { bottle: pick(bottle, TOLD), location: holds ? { rack: holds._id, position: slotOf(holds, bottle).position } : null } };
}

module.exports = { changeBottle, placeBottle };
