/**
 * One reviewed import is added to its cellar once.
 *
 * A large confirm (POST /api/bottles/import/confirm) can take longer than the
 * app and the proxy wait for its answer (120 s). The server goes on adding the
 * bottles while the page reports no answer, and sending the same review again
 * would add every bottle a second time. So the page sends an `importKey`, made
 * once per reviewed file (frontend pages/ImportBottles.js), and the confirm
 * claims it before its first write: a second send with that key is refused
 * with 409 while the first runs, after it finished, and after it stopped
 * part-way. The draft the review was saved as (models/ImportSession) is claimed
 * with it, so a reload that resumes that draft cannot run it again either. Once
 * bottles were written the draft stays as a marker without the file's rows, so
 * another tab that loaded the same draft, and sends after the first finished,
 * is refused too.
 *
 * The key is kept as an IdempotencyRecord (unique per user and key, 8-day TTL,
 * purged with the account) under the confirm's path. Not through
 * middleware/idempotency: that one takes over a request left running after
 * 2 minutes and frees the key after a 5xx, and either would run a long or
 * half-finished import a second time.
 *
 * A claim is never taken over when it grows old. A run that died part-way has
 * added some of the bottles and only the member can tell which: they check the
 * cellar and import the rest from a new upload, which has a new key.
 */
const IdempotencyRecord = require('../models/IdempotencyRecord');
const ImportSession = require('../models/ImportSession');
const { errorBody } = require('../config/errorCodes');
const { logger } = require('./audit');
const { isValidId } = require('../utils/validation');
// An import key has the shape of an Idempotency-Key header.
const { KEY_PATTERN } = require('../middleware/idempotency');

const CONFIRM_PATH = '/api/bottles/import/confirm';

// What a draft keeps once its bottles were written: who, where, and how it
// ended. Every other path (the file's rows, the choices made in review) goes,
// a path added to the schema later included.
const MARKER_PATHS = new Set(['_id', '__v', 'user', 'cellar', 'status', 'createdAt', 'updatedAt']);
const filePaths = () => Object.fromEntries(
  Object.keys(ImportSession.schema.paths).filter((p) => !MARKER_PATHS.has(p)).map((p) => [p, 1]),
);

const refuse = (status, body) => ({ refused: { status, body } });

// What a second send of a claimed key is told: done only when the first run answered 200.
const alreadySent = (existing) => (existing && existing.status === 200
  ? refuse(409, errorBody('import_already_done'))
  : refuse(409, errorBody('import_already_started')));

/**
 * Claims one confirm before it writes anything. Called by routes/import.js
 * POST /confirm (no MCP twin). Returns { claim } to pass to
 * settleImportConfirm, or { refused: { status, body } } to answer as is.
 * A request with neither a key nor a draft gets an empty claim and runs
 * unguarded, as older clients did. Throws on a database failure, with
 * nothing left claimed.
 */
async function claimImportConfirm({ userId, cellarId, importKey, sessionId }) {
  // Only strings reach a query below, each behind $eq: a body value can be an object.
  const key = typeof importKey === 'string' && KEY_PATTERN.test(importKey) ? importKey : null;
  if (importKey != null && key === null) return refuse(400, { error: 'Invalid importKey' });
  const draftId = isValidId(sessionId) ? sessionId : null;
  if (sessionId != null && draftId === null) return refuse(400, { error: 'Invalid sessionId' });

  let recordId = null;
  if (key) {
    try {
      recordId = (await IdempotencyRecord.create({ user: userId, key, method: 'POST', path: CONFIRM_PATH }))._id;
    } catch (err) {
      if (!err || err.code !== 11000) throw err;
      return alreadySent(await IdempotencyRecord.findOne({ user: userId, key: { $eq: key } }).select('status').lean());
    }
  }

  let claimedSession = null;
  if (draftId) {
    try {
      claimedSession = await ImportSession.findOneAndUpdate(
        { _id: { $eq: draftId }, user: userId, cellar: { $eq: String(cellarId) }, status: 'draft' },
        { $set: { status: 'importing' } },
        { projection: { _id: 1 } },
      ).lean();
      // A draft already claimed or imported: another tab, or a page that resumed
      // it, sent it first. A draft that is gone (replaced by a newer one, or
      // expired) is no reason to refuse.
      const earlier = claimedSession ? null : await ImportSession.findOne(
        { _id: { $eq: draftId }, user: userId, status: { $ne: 'draft' } },
      ).select('status').lean();
      if (earlier) {
        if (recordId) await IdempotencyRecord.deleteOne({ _id: recordId });
        return refuse(409, errorBody(earlier.status === 'imported' ? 'import_already_done' : 'import_already_started'));
      }
    } catch (err) {
      if (recordId) await IdempotencyRecord.deleteOne({ _id: recordId }).catch((e) => logger.warn({ err: e }, 'Import confirm claim: freeing the key failed'));
      throw err;
    }
  }

  return { claim: { recordId, sessionId: claimedSession ? claimedSession._id : null, wrote: false } };
}

/**
 * Records how a claimed confirm ended; `status` is the answer it gives. The
 * route sets claim.wrote before its first bottle. Nothing written: the key is
 * freed and the draft is a draft again, so the same review may be sent again.
 * Rows written: the key keeps the status, so a resend is refused, and the
 * draft becomes a marker without the file's rows ('imported' after a 200,
 * still 'importing' after a failure), which refuses a later send naming it;
 * the 7-day TTL removes it. Called by routes/import.js POST /confirm. Never
 * throws: a failed write here is logged, and the claim then stays as it was.
 */
async function settleImportConfirm(claim, status) {
  if (!claim) return;
  try {
    if (!claim.wrote) {
      await Promise.all([
        claim.recordId && IdempotencyRecord.deleteOne({ _id: claim.recordId }),
        claim.sessionId && ImportSession.updateOne({ _id: claim.sessionId, status: 'importing' }, { $set: { status: 'draft' } }),
      ]);
      return;
    }
    await Promise.all([
      claim.recordId && IdempotencyRecord.updateOne({ _id: claim.recordId }, { $set: { status } }),
      claim.sessionId && ImportSession.updateOne(
        { _id: claim.sessionId },
        { $set: { status: status === 200 ? 'imported' : 'importing' }, $unset: filePaths() },
      ),
    ]);
  } catch (err) {
    logger.warn({ err, recordId: String(claim.recordId), sessionId: String(claim.sessionId), status }, 'Import confirm claim: recording the outcome failed');
  }
}

module.exports = { claimImportConfirm, settleImportConfirm };
