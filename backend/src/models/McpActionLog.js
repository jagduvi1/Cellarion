const mongoose = require('mongoose');

/**
 * McpActionLog — the write-safety ledger for MCP mutations.
 *
 * One row per mutating MCP tool call. Powers three things:
 *  1. Idempotency: a retrying/looping agent that resends the same
 *     idempotency_key gets the ORIGINAL result back instead of acting twice
 *     (create_tasting: the tasting it made, as it is now).
 *  2. undo_last: the newest un-reversed action is what "undo" undoes; `prev`
 *     snapshots whatever the reverse operation needs (e.g. the consumed-*
 *     fields so undoing a restore can re-consume identically).
 *  3. The "recent AI activity" timeline (frontend) — what did my connected
 *     AI change, with one-click revert.
 *
 * Retention: 90 days (TTL below) — matches AuditLog's default; undo itself is
 * bounded much tighter by the bottle restore window. GDPR: registered in
 * services/userDataRegistry.js (export + purge on account deletion).
 */
const mcpActionLogSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // The cel_ token that performed the action; null when a logged-in session
  // (JWT) called the MCP directly. Never store the token itself.
  tokenId: { type: mongoose.Schema.Types.ObjectId, ref: 'ApiToken', default: null },
  tool: { type: String, required: true },
  // 'pending' is the idempotency CLAIM stub (see actionLedger.js): a row
  // reserved atomically BEFORE the mutation runs, overwritten with the real
  // action on success. Never shown in the timeline, never undo-eligible.
  action: { type: String, enum: ['pending', 'consume', 'restore', 'add', 'update', 'lot_update', 'undo_add', 'bulk_preview', 'bulk_add', 'somm_maturity', 'somm_maturity_remove', 'somm_wine_profile', 'somm_price', 'somm_price_decline', 'somm_proposal', 'somm_grape', 'cellar_create', 'rack_create', 'place', 'unplace', 'move', 'arrange_preview', 'arrange', 'tasting_note', 'attach_image', 'winelist_add', 'winelist_price', 'open', 'pour', 'close', 'personal_data',
    // Bottles on order marked as arrived (mark_arrived: one bottle, or a
    // delivery of several as one row), and their undo.
    'arrive', 'arrive_bulk', 'unarrive',
    // Irreversible writes that reach a human queue or the shared registry:
    // recorded so an idempotency_key can replay them after an ambiguous
    // transport failure. Never undo-eligible.
    'support_ticket', 'support_reply', 'wine_request', 'suggest_correction', 'suggest_value', 'propose_key',
    // A drink moved to Other on the member's word (mark_not_wine): applied
    // or filed for a curator; an admin restores a row — never undo-eligible.
    'not_wine',
    // An owner's answer to a curator's question (answer_curator_question):
    // single-shot on the inquiry itself, so never undo-eligible.
    'inquiry_answer',
    // Curator queue closes (resolve_owner_inquiry, respond_to_wine_report,
    // fix_pending_wine, merge_pending_wine, review_image): notifications or a
    // registry write are already out, so never undo-eligible. Nor is
    // defer_pending_wine or defer_maturity_row: deferring again is the only
    // follow-up either needs; nor check_photo_label, which set_photo_label
    // corrects.
    'somm_owner_inquiry_resolve', 'somm_wine_report_close', 'somm_pending_fix', 'somm_pending_merge', 'somm_pending_defer', 'somm_maturity_defer', 'somm_image_review', 'somm_label_check',
    // Whatever a tasting tool changed (mcp/tools/tastings, tastingGroups, tastingWriteup): final by design, or
    // changed back with another call of the same tool, so never undo-eligible.
    'tasting',
    // Bottle corrections: delete_bottle (reversible from the
    // snapshot in prev), change_bottle_wine and set_bottle_default_image
    // (reversible); delete_bottle_image (the file is gone) and a wine change
    // on a bottle that had no wine before (nothing to go back to) are never
    // undo-eligible.
    'delete', 'change_wine', 'default_image', 'delete_image', 'change_wine_from_request'], required: true },
  bottle: { type: mongoose.Schema.Types.ObjectId, ref: 'Bottle' },
  cellar: { type: mongoose.Schema.Types.ObjectId, ref: 'Cellar' },
  // Small, non-PII operational detail (reason, ml, …) for the timeline.
  detail: { type: mongoose.Schema.Types.Mixed, default: {} },
  // Snapshot needed to REVERSE this action (e.g. consumed-* fields).
  prev: { type: mongoose.Schema.Types.Mixed, default: null },
  // Client-supplied replay guard; unique per user when present.
  idempotencyKey: { type: String, default: null },
  // The ok()-envelope body originally returned — replayed verbatim on an
  // idempotent retry so the caller can't tell the difference. Not in a
  // 'tasting' row: that one keeps its line for the timeline and the tasting's
  // id, and create_tasting makes the retry's answer from it (mcp/tastingTrail).
  result: { type: mongoose.Schema.Types.Mixed, default: null },
  // True while this row is an idempotency claim whose mutation has not yet
  // completed (the claim is taken atomically BEFORE the write, so a concurrent
  // same-key twin cannot double-execute). Cleared by logAction on success;
  // deleted by releaseClaim when the tool fails; a crashed claim is reclaimable
  // after a staleness window (and TTL-reaped regardless).
  pending: { type: Boolean, default: false },
  // Set once undo_last (or a manual revert) has reversed this action.
  reversed: { type: Boolean, default: false },
  // True on rows created BY undo_last (the record of a reversal). Excluded
  // from undo candidacy so sequential undos walk backward through the user's
  // own actions instead of ping-ponging on one.
  viaUndo: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});

mcpActionLogSchema.index(
  { user: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);
mcpActionLogSchema.index({ user: 1, createdAt: -1 });
// TTL — single index on createdAt, no competing plain index (IndexOptionsConflict
// silently disables TTL otherwise; see models/AuditLog.js).
mcpActionLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

module.exports = mongoose.model('McpActionLog', mcpActionLogSchema);

// Actions that are NOT real AI activity: the two preview stubs (shown, maybe
// declined — changed nothing) and the transient `pending` idempotency claim
// stub (actionLedger.js). SINGLE SOURCE so the activity timeline, the admin
// write count, AND the GDPR export all exclude the same set and can't drift —
// a stub must never surface as "what your AI did".
module.exports.NON_ACTIVITY_ACTIONS = ['bulk_preview', 'arrange_preview', 'pending'];
