/**
 * One bottle as a program adds it with a personal API token: the body behind
 * POST /api/bottles (routes/bottles.js) and behind each bottle of POST
 * /api/bottles/bulk-add (routes/bottlesBulk.js), so a bottle is answered the
 * same way alone or in a batch. The rules it applies live in
 * services/apiNewWines; the bottle is saved by services/bottleOps addBottle,
 * the body the app and the MCP add_bottle tool use too. No AI or embedding
 * call is made (openapi/contract.test.js).
 */
const { findVisibleWine } = require('./wineVisibility');
const { addBottle, validateBottleCommitFields } = require('./bottleOps');
const { resolveOrMintWine } = require('./wineCommit');
const { recordRead, readerFor } = require('./registryReadTracker');
const { isValidId } = require('../utils/validation');
const {
  apiNewWine, apiBottleFields, apiBottleSize, newWineAllowance, apiWinesWaitForCheck,
  apiCandidates, apiAddedWine, newWineLimitBody, registryWineIds,
} = require('./apiNewWines');

/**
 * The documented parts of one bottle as a program sent it, and the first
 * reason it is refused before anything is read: no wine, a wine named both
 * ways, or a size Cellarion cannot read (the app's fallback to 750 ml would
 * store a magnum as a standard bottle). REST callers: POST /api/bottles and
 * each bottle of POST /api/bottles/bulk-add.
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
 * documents it. `allowance` (newWineAllowance) is read when not given; a wine
 * this call creates is taken off it, so a batch can share one.
 *
 * @returns {Promise<{ status: number, body: object, freesKey?: true, retryAfterS?: number }>}
 *   `freesKey`: nothing was applied, so the caller frees an Idempotency-Key
 *   (candidates, or a refusal past the allowance); `retryAfterS`: when the
 *   allowance is back.
 */
async function addApiBottle(cellarDoc, { wineDefinition, newWine, fields }, req, { allowance = null } = {}) {
  let wineDoc;
  let created = false;
  if (wineDefinition) {
    if (!isValidId(wineDefinition)) return { status: 400, body: { error: 'Invalid wine definition ID' } };
    // Visible to this caller (services/wineVisibility): their own wine that
    // waits for a check, yes; a stranger's, the same 404 a missing id gets.
    wineDoc = await findVisibleWine(wineDefinition, { userId: req.user.id, roles: req.user.roles });
    if (!wineDoc) return { status: 404, body: { error: 'Wine definition not found' } };
  } else {
    // The bottle's fields are checked BEFORE the mint: a 400 after it would
    // leave a wine with no bottle, counted against the allowance.
    const preCheck = validateBottleCommitFields(fields);
    if (preCheck.error) return { status: preCheck.error.status, body: { error: preCheck.error.message } };
    // Past today's allowance a wine the registry has still resolves, and
    // nothing new is created.
    const today = allowance || await newWineAllowance(req.user.id);
    const minted = await resolveOrMintWine(newWine, req, { via: 'api', unchecked: apiWinesWaitForCheck(), matchOnly: today.left === 0 });
    if (minted.error) return { status: minted.error.status, body: { error: minted.error.message } };
    if (minted.noMatch) {
      // Waiting helps only when there is an allowance to come back to.
      return { status: 429, body: newWineLimitBody(today.limit), freesKey: true, ...(today.limit > 0 ? { retryAfterS: today.resetsInS } : {}) };
    }
    if (minted.candidates) {
      // Registry identities shown to a program are reads of the registry,
      // counted for the daily readers report like any other.
      await recordRead(readerFor(req), registryWineIds(minted.candidates.map((c) => c.wine)));
      return { status: 200, body: { candidates: apiCandidates(minted.candidates) }, freesKey: true };
    }
    wineDoc = minted.wine;
    created = minted.created;
    if (created) today.left = Math.max(0, today.left - 1);
  }

  const result = await addBottle(cellarDoc, wineDoc, fields, req, { via: 'api' });
  if (result.error) return { status: result.error.status, body: { error: result.error.message } };
  if (!created) await recordRead(readerFor(req), registryWineIds([wineDoc]));
  // The bottle with its wine as an id, like the consume and move answers.
  return { status: 201, body: { bottle: result.bottle, wine: apiAddedWine(wineDoc, created) } };
}

module.exports = { apiBottleInput, addApiBottle };
