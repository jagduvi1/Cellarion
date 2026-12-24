/**
 * One bottle as a program adds it with an API key: the body behind POST
 * /api/bottles (routes/bottles.js) and behind each bottle of POST
 * /api/bottles/bulk-add (routes/bottlesBulk.js), so a bottle is answered the
 * same way alone or in a batch. An add-on's key gets the narrower
 * addAddOnBottle. The rules it applies live in services/apiNewWines and
 * services/apiWineResolve; the bottle is saved by services/bottleOps
 * addBottle, the body the app and the MCP add_bottle tool use too. No AI or
 * embedding call is made (openapi/contract.test.js).
 */
const { addBottle, validateBottleCommitFields } = require('./bottleOps');
const { recordRead, readerFor } = require('./registryReadTracker');
const { resolveApiWine } = require('./apiWineResolve');
const { takeOne, addOnNewWineAllowance } = require('./addOnUsage');
const { findEditableCellar } = require('./addOnMember');
const { errorBody } = require('../config/errorCodes');
const { isValidId } = require('../utils/validation');
const { apiNewWine, apiBottleFields, apiBottleSize, apiAddedWine, registryWineIds, pick } = require('./apiNewWines');

// What an add-on may not decide about a bottle. A rating is the member's own
// judgement, and the wine check reads it back; a drink window set on a bottle
// takes the place of the reviewed one.
const ADDON_REFUSED_FIELDS = Object.freeze(['rating', 'ratingScale', 'drinkFrom', 'drinkTo']);

// What an add-on is told of the bottle it added. A list of what goes out, so
// that a field added to models/Bottle later does not go out with it. `user` is
// left out: it is the owner of the cellar, who may be somebody else than the
// member the add-on acts for.
const ADDON_BOTTLE_FIELDS = Object.freeze(['_id', 'cellar', 'wineDefinition', 'vintage', 'bottleSize', 'status', 'createdAt']);

/**
 * The documented parts of one bottle as a program sent it, and the first
 * reason it is refused before anything is read: no wine, a wine named both
 * ways, or a size Cellarion cannot read (the app's fallback to 750 ml would
 * store a magnum as a standard bottle). REST callers: POST /api/bottles
 * (through addAddOnBottle for an add-on) and each bottle of POST
 * /api/bottles/bulk-add.
 *
 * @returns {{ wineDefinition, newWine, fields: object, error?: string }}
 */
function apiBottleInput(body) {
  const source = body || {};
  const input = { wineDefinition: source.wineDefinition, newWine: apiNewWine(source.newWine), fields: apiBottleFields(source) };
  if (!input.wineDefinition && !input.newWine) return { ...input, error: 'A wine (wineDefinition or newWine) is required' };
  if (input.wineDefinition && input.newWine) return { ...input, error: 'Provide wineDefinition or newWine, not both' };
  const { bottleSize } = input.fields;
  if (bottleSize !== undefined && bottleSize !== null && bottleSize !== '') {
    const size = apiBottleSize(bottleSize);
    if (size.error) return { ...input, error: size.error };
    input.fields = { ...input.fields, bottleSize: size.code };
  }
  return input;
}

/**
 * Add one bottle from a checked input (apiBottleInput) to an ACCESS-CHECKED
 * cellar: resolve its wine (by id, or by description within today's
 * allowance of new wines), save the bottle, and answer as POST /api/bottles
 * documents it. `allowance` as in services/apiWineResolve.
 *
 * @returns {Promise<{ status: number, body: object, freesKey?: true, retryAfterS?: number }>}
 *   for utils/apiAnswer.
 */
async function addApiBottle(cellarDoc, { wineDefinition, newWine, fields }, req, { allowance = null } = {}) {
  if (newWine) {
    // The bottle's fields are checked BEFORE the mint: a 400 after it would
    // leave a wine with no bottle, counted against the allowance.
    const preCheck = validateBottleCommitFields(fields);
    if (preCheck.error) return { status: preCheck.error.status, body: { error: preCheck.error.message } };
  }
  const found = await resolveApiWine({ wineDefinition, newWine }, req, { allowance });
  // Not the code's own sentence: a program may read these words, and they stay as they are.
  if (found.notFound) return { status: 404, body: { ...errorBody('wine_not_found'), error: 'Wine definition not found' } };
  if (found.answer) return found.answer;

  const { wine, created } = found;
  const result = await addBottle(cellarDoc, wine, fields, req, { via: 'api' });
  if (result.error) return { status: result.error.status, body: { error: result.error.message } };
  if (!created) await recordRead(readerFor(req), registryWineIds([wine]));
  // The bottle with its wine as an id, like the consume and move answers.
  return { status: 201, body: { bottle: result.bottle, wine: apiAddedWine(wine, created) } };
}

/**
 * POST /api/bottles with an add-on's key: the same bottle, within what its
 * member allowed. Only into a cellar the member owns or may edit, and every
 * other one is answered as if it did not exist, also one they may only view (a
 * personal token is told 403 there); none of ADDON_REFUSED_FIELDS; within the
 * add-on's daily limits (services/addOnUsage); answered with
 * ADDON_BOTTLE_FIELDS. `body` is the request's own. Returns as addApiBottle.
 */
async function addAddOnBottle(req, body) {
  const input = apiBottleInput(body);
  if (input.error) return { status: 400, body: { error: input.error } };
  const field = ADDON_REFUSED_FIELDS.find((name) => input.fields[name] !== undefined);
  if (field) return { status: 400, body: errorBody('addon_field_refused', { field }) };
  const { error: fieldError } = validateBottleCommitFields(input.fields);
  if (fieldError) return { status: fieldError.status, body: { error: fieldError.message } };
  if (!body.cellar) return { status: 400, body: { error: 'A cellar is required' } };
  if (!isValidId(body.cellar)) return { status: 400, body: { error: 'Invalid cellar ID' } };
  const cellarDoc = await findEditableCellar(req.user.id, body.cellar);
  if (!cellarDoc) return { status: 404, body: errorBody('cellar_not_found') };

  const { refusal, newWines } = await takeOne(req, 'adds');
  if (refusal) return refusal;
  const allowance = input.newWine ? await addOnNewWineAllowance(req, newWines) : null;
  const answer = await addApiBottle(cellarDoc, input, req, { allowance });
  if (answer.status !== 201) return answer;
  return { status: 201, body: { bottle: pick(answer.body.bottle, ADDON_BOTTLE_FIELDS), wine: answer.body.wine } };
}

module.exports = { apiBottleInput, addApiBottle, addAddOnBottle };
