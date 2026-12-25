/**
 * The wine a program names when it adds something with an API key, by its id or
 * by description. One body for a bottle (services/apiBottleAdd: POST
 * /api/bottles and each bottle of the bulk add), a wish (services/
 * apiWishlistAdd: POST /api/wishlist with an add-on's key) and a wine that is
 * told (services/apiWineTell: POST /api/wines/tell), so a wine is found,
 * created and refused the same way in all of them. The rules it applies are
 * services/apiNewWines; the wine itself comes from services/wineCommit, which
 * the app and the MCP tools use too.
 */
const { logger } = require('./audit');
const { findVisibleWine } = require('./wineVisibility');
const { resolveOrMintWine } = require('./wineCommit');
const { recordRead, readerFor } = require('./registryReadTracker');
const { countNewWine } = require('./addOnUsage');
const { newWineAllowance, apiWinesWaitForCheck, apiCandidates, newWineLimitBody, registryWineIds } = require('./apiNewWines');
const { isValidId } = require('../utils/validation');

// A counter that could not be written must not cost the member the bottle: the
// wine is in the registry by now, and the add that made it was counted.
const countForAddOn = (req) => countNewWine(req)
  .catch((err) => logger.warn({ err, clientId: req.apiToken.addOn.clientId }, 'A new wine was not counted for its add-on'));

/**
 * Resolve the wine of one add: by id, or by description within today's
 * `allowance` of new wines (newWineAllowance, read when not given; a wine this
 * call creates is taken off it, so a batch can share one; with a `refusal` when the
 * caller has its own words for none left). Check the rest of
 * what was sent BEFORE this: a refusal after it would leave a wine with nothing
 * in it, counted against the allowance. A private draft of the member is found
 * by its id as it is by its description, for a wish as for a bottle: the id came
 * from an answer that says to use it.
 *
 * @returns {Promise<{ wine, created: boolean } | { notFound: true } | { answer: object }>}
 *   `answer` ends the add: { status, body, freesKey?, retryAfterS? } for
 *   utils/apiAnswer. `freesKey`: nothing was applied, and the same request may
 *   come again. The words for `notFound` are the caller's.
 */
async function resolveApiWine({ wineDefinition, newWine }, req, { allowance = null } = {}) {
  if (wineDefinition) {
    if (!isValidId(wineDefinition)) return { answer: { status: 400, body: { error: 'Invalid wine definition ID' } } };
    // Visible to this caller (services/wineVisibility): their own wine that
    // waits for a check, yes; a stranger's, the same 404 a missing id gets.
    const wine = await findVisibleWine(wineDefinition, { userId: req.user.id, roles: req.user.roles });
    return wine ? { wine, created: false } : { notFound: true };
  }

  // Past today's allowance a wine the registry has still resolves, and nothing
  // new is created.
  const today = allowance || await newWineAllowance(req.user.id);
  const found = await resolveOrMintWine(newWine, req, { via: 'api', unchecked: apiWinesWaitForCheck(), matchOnly: today.left === 0 });
  if (found.error) {
    // 409: another request made the wine at this moment, and asking again finds it.
    const { status, message } = found.error;
    return { answer: { status, body: { error: message }, ...(status === 409 ? { freesKey: true } : {}) } };
  }
  if (found.noMatch && today.refusal) return { answer: today.refusal };
  if (found.noMatch) {
    // Waiting helps only when there is an allowance to come back to.
    return { answer: { status: 429, body: newWineLimitBody(today.limit), freesKey: true, ...(today.limit > 0 ? { retryAfterS: today.resetsInS } : {}) } };
  }
  if (found.candidates) {
    // Registry identities shown to a program are reads of the registry,
    // counted for the daily readers report like any other.
    await recordRead(readerFor(req), registryWineIds(found.candidates.map((c) => c.wine)));
    return { answer: { status: 200, body: { candidates: apiCandidates(found.candidates) }, freesKey: true } };
  }
  if (found.created) {
    today.left = Math.max(0, today.left - 1);
    if (req.apiToken?.addOn) await countForAddOn(req);
  }
  return { wine: found.wine, created: found.created };
}

module.exports = { resolveApiWine };
