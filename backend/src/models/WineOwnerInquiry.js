const mongoose = require('mongoose');
const { ANSWER_WINDOW_MS } = require('../config/ownerInquiries');

/**
 * A curator's question to the OWNERS of a shared registry wine — the one
 * registry-quality channel that reaches the people holding the physical
 * bottle ("what does the label say the producer is?"). Raised by an admin or
 * somm (REST or the MCP tool ask_bottle_owner) against records that web
 * research cannot settle; owners answer in-app from their bottle page, and
 * the answers land in the admin review queue (routes/admin/ownerInquiries.js)
 * and the somm MCP list (list_owner_inquiries, recipients anonymised).
 *
 * The loop CLOSES: resolving carries an optional `ownerReply` that notifies
 * every owner who answered and renders back on their bottle page for 30 days
 * (routes/ownerInquiries.js). An owner who reads a back label for us and then
 * hears nothing is unlikely to do it twice.
 *
 * MOVE TO: many questions come down to "your bottle looks like another wine
 * than this record". The question, and the reply, can each name that wine
 * (`moveTo`, `replyMoveTo`): the owner's card then offers "Change wine" with it
 * already chosen (services/moveTarget.js), and `recipients.movedAt` with
 * `recipients.movedTo` records that the owner made the move, and to which.
 *
 * GDPR: registered in services/userDataRegistry.js — a recipient's entry
 * (and their answer) is pulled on account erasure, askedBy is nulled on the
 * asker's erasure, and both sides are exported. Retention (also enforced
 * below): an OPEN inquiry expires when its answer window ends
 * (ANSWER_WINDOW_DAYS in config/ownerInquiries.js, counted from the day it is
 * asked; lazy sweep → status 'closed'); RESOLVED/CLOSED inquiries are
 * hard-deleted by TTL 180 days after resolution — answers are correspondence,
 * not a permanent record.
 */

const RESPONSE_MAX = 1000;

// One entry per notified owner. The bottle is what made them a recipient
// (and where their in-app card renders); the response is single-shot and
// immutable — routes/ownerInquiries.js enforces one answer per recipient.
const recipientSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  bottle: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Bottle',
  },
  notifiedAt: { type: Date, default: null },
  // When the question was also EMAILED to this owner (services/
  // ownerInquiryEmail); null = in-app and push only (email off, unverified
  // address, or another question already emailed them that day).
  emailedAt: { type: Date, default: null },
  response: { type: String, trim: true, maxlength: RESPONSE_MAX, default: null },
  respondedAt: { type: Date, default: null },
  // When a bottle of this owner went from the inquiry's wine to a wine it
  // suggests (moveTo / replyMoveTo), on any surface, and which of them
  // (services/ownerInquiryOps.noteBottleMoved). Both null again when a bottle
  // comes back from that wine. It records that the move was made, not where
  // the bottle is now: a later move elsewhere leaves it. What tells the
  // curator the question is settled for this owner without an answer; shown
  // only beside the wine the bottle went to.
  movedAt: { type: Date, default: null },
  movedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'WineDefinition', default: null },
}, { _id: false });

const wineOwnerInquirySchema = new mongoose.Schema({
  wineDefinition: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'WineDefinition',
    required: true,
    index: true,
  },
  // Nullable by design: GDPR erasure nulls the asker off their inquiries
  // (the question stays useful to the queue without them).
  askedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
    index: true,
  },
  askedVia: {
    type: String,
    enum: ['rest', 'mcp'],
    default: 'rest',
  },
  question: {
    type: String,
    required: [true, 'Question is required'],
    trim: true,
    minlength: [10, 'Question too short'],
    maxlength: [500, 'Question too long'],
  },
  recipients: {
    type: [recipientSchema],
    default: [],
  },
  // open → answered (first owner response) → resolved (admin, with note).
  // 'closed' is lifecycle-only: wine merge/delete or the expiry sweep.
  status: {
    type: String,
    enum: ['open', 'answered', 'resolved', 'closed'],
    default: 'open',
    index: true,
  },
  resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  // Set on BOTH resolve and lifecycle close (resolvedBy stays null for the
  // latter) — it is the TTL anchor for the 180-day hard-delete below.
  resolvedAt: { type: Date, default: null },
  // Resolve: what was done with the answers. Close: why it auto-closed.
  // CURATOR-FACING ONLY — never rendered to an owner. See ownerReply below.
  resolutionNote: { type: String, trim: true, maxlength: 500 },
  // The curator's reply BACK to the owners who answered — the one field here
  // a bottle owner ever reads. Deliberately NOT resolutionNote reused: that
  // note is the curator's private record, and publishing it would push candid
  // internal wording at real users. The split is the contract: anything
  // written HERE is user-facing, anything in resolutionNote is not.
  ownerReply: { type: String, trim: true, maxlength: RESPONSE_MAX, default: null },
  // The wine the curator thinks the owners' bottles may belong to instead,
  // named with the question. Optional; a wine every member can see
  // (services/moveTarget.findMoveTarget).
  moveTo: { type: mongoose.Schema.Types.ObjectId, ref: 'WineDefinition', default: null },
  // The same, named with the reply. A field of its own: a reply that says the
  // record was right must not carry the question's suggestion along, so each
  // message has the target it was sent with.
  replyMoveTo: { type: mongoose.Schema.Types.ObjectId, ref: 'WineDefinition', default: null },
  // End of the answer window: an open inquiry still unanswered then is marked
  // 'closed' by the lazy sweep in services/ownerInquiryOps.js (no cron needed —
  // the sweep runs ahead of every queue read).
  expiresAt: {
    type: Date,
    default: () => new Date(Date.now() + ANSWER_WINDOW_MS),
  },
}, { timestamps: true });

wineOwnerInquirySchema.index({ status: 1, createdAt: -1 });
wineOwnerInquirySchema.index({ 'recipients.user': 1, status: 1 });

// At most ONE open inquiry per wine — two concurrent asks can't both insert
// an open row (same race-safe shape as WineCorrectionProposal's one-pending-
// per-(wine, kind) index; the partial filter means decided rows never collide,
// and 'answered'/'resolved'/'closed' rows leave the constraint).
wineOwnerInquirySchema.index(
  { wineDefinition: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: 'open' } }
);

// GDPR retention: resolved/closed inquiries hard-delete 180 days after
// resolution. resolvedAt is set on every path out of open/answered (resolve,
// merge/delete closure, expiry sweep), so no decided row escapes the TTL.
wineOwnerInquirySchema.index(
  { resolvedAt: 1 },
  {
    expireAfterSeconds: 180 * 24 * 60 * 60,
    partialFilterExpression: { status: { $in: ['resolved', 'closed'] } },
  }
);

module.exports = mongoose.model('WineOwnerInquiry', wineOwnerInquirySchema);
