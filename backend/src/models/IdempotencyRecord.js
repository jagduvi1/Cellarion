const mongoose = require('mongoose');

/**
 * IdempotencyRecord — the stored outcome of one write sent with an
 * `Idempotency-Key` header (middleware/idempotency.js), so that sending the
 * same write again returns the first outcome instead of applying it twice.
 *
 * Why: offline mode queues writes made in a cellar with no signal and sends
 * them when it comes back. In a basement the common failure is not "no
 * network" but "the request arrived and the reply didn't" — without this, the
 * retry would consume a bottle that is already consumed, or clash with its own
 * earlier slot placement.
 *
 * `body` is the answer in stored form (a populated reference is stored as its
 * id), or `{ replayed: true }` for an answer the ledger does not keep: one that
 * only draws current data (a whole rack — middleware/idempotency
 * keepStatusOnly) or one over the size cap. A row is therefore small: it
 * records that a write happened, not what the screen showed.
 *
 * `fingerprint` is a hash of the request's JSON body: a repeat must carry the
 * same body, or it is a different request and refused (422).
 *
 * Scoped per user: a key is only ever looked up together with its owner, so one
 * account can never read or collide with another's outcome. The key of a write
 * an add-on sent starts with the add-on's client id (middleware/idempotency
 * ledgerKeyOf), which keeps it apart from the member's own. `status: null`
 * marks a write still in progress. Rows expire 8 days after creation (TTL). The
 * offline queue keeps a change for up to 90 days (frontend utils/offlineQueue),
 * so a change sent after its record has expired is guarded by its own
 * precondition (ifActive, ifUnchanged, expectOccupant / expectFrom / expectTo /
 * ?expect=, expectPours; an open refuses a bottle already open), which refuses
 * a second apply instead of replaying it.
 *
 * The import confirm keeps its import key here too, under its own path and
 * without the middleware (services/importConfirmClaim): a long import must
 * never be taken over as abandoned, nor run again after a failure part-way.
 *
 * GDPR: registered in services/userDataRegistry.js — purged on account
 * deletion; not exported (a transient technical record of a request already
 * reflected in the exported data itself).
 */
const idempotencyRecordSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  key: { type: String, required: true },
  method: { type: String, required: true },
  path: { type: String, required: true },
  fingerprint: { type: String, default: null },
  status: { type: Number, default: null },
  body: { type: mongoose.Schema.Types.Mixed, default: null },
  createdAt: { type: Date, default: Date.now },
});

idempotencyRecordSchema.index({ user: 1, key: 1 }, { unique: true });
// TTL on its own single-field index (a competing plain index on createdAt would
// silently disable TTL — see models/ExportLink.js).
idempotencyRecordSchema.index({ createdAt: 1 }, { expireAfterSeconds: 8 * 24 * 60 * 60 });

module.exports = mongoose.model('IdempotencyRecord', idempotencyRecordSchema);
