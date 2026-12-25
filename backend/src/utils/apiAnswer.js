const { releaseKey } = require('../middleware/idempotency');

/**
 * Send what an add through the API came to (services/apiBottleAdd,
 * services/apiWishlistAdd and services/apiWineTell), or a refusal of
 * services/addOnUsage. `freesKey`:
 * nothing was applied, so the same request may come back with its
 * Idempotency-Key. `retryAfterS`: when it is worth asking again.
 *
 * @param {{ status: number, body: object, freesKey?: true, retryAfterS?: number }} answer
 */
async function sendApiAnswer(req, res, { status, body, freesKey, retryAfterS }) {
  if (freesKey) await releaseKey(req);
  if (retryAfterS) res.set('Retry-After', String(retryAfterS));
  return res.status(status).json(body);
}

module.exports = { sendApiAnswer };
