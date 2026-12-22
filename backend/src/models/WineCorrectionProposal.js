const mongoose = require('mongoose');
const { originSchemaFields } = require('../utils/contributionOrigin');

/**
 * A sommelier's proposed correction to a SHARED registry wine — an identity
 * field fix (producer/name/appellation/region/country/classification), a
 * duplicate merge, or a non-wine quarantine flag. Raised from the maturity
 * queue (typically over MCP via propose_wine_correction); an admin reviews the
 * diff and applies it in one click (routes/admin/wineProposals.js).
 *
 * Why proposals and not direct writes: type/grapes/tasting-profile corrections
 * ARE direct (set_wine_profile) because a wrong value there is recoverable and
 * undoable. Identity fields drive dedup keys, URLs and every owner's display —
 * and verified experience says curator assertions on producer/name are
 * sometimes confidently wrong (web verification overturns some of them) —
 * so they stay human-gated, with the curator's research preserved as a
 * structured, appliable diff instead of a prose ticket an admin re-types.
 *
 * GDPR: registered in services/userDataRegistry.js (proposals deleted with the
 * proposer's account, decidedBy cleared off other users' proposals when the
 * deciding admin is erased, authored proposals included in /me/export).
 */

// Identity fields a proposal may correct. region/country are STRINGS here —
// resolved to taxonomy refs at APPROVE time (routes/admin/wineProposals.js),
// so a proposal can never mint taxonomy and an unresolvable country fails the
// approve, not the propose.
const proposedFieldsSchema = new mongoose.Schema({
  producer:       { type: String, trim: true, maxlength: 200 },
  name:           { type: String, trim: true, maxlength: 200 },
  appellation:    { type: String, trim: true, maxlength: 200 },
  region:         { type: String, trim: true, maxlength: 200 },
  country:        { type: String, trim: true, maxlength: 200 },
  classification: { type: String, trim: true, maxlength: 200 },
  // Type and grapes go through this pipeline like every other identity field,
  // so a curator who sees a wine stored red on nothing but white grapes can
  // propose the fix instead of handing it to an admin to do by hand.
  //
  // Validated at BOTH ends rather than here: the MCP tool rejects a bad type or
  // an unknown variety at file time (so the curator learns immediately), and
  // the approve path re-checks against live taxonomy (because a grape can be
  // renamed or merged between filing and approval). A plain String here matches
  // how country and region are already carried.
  type:           { type: String, trim: true, maxlength: 20 },
  // The colour of a sparkling/dessert/fortified wine (utils/wineColour.js).
  // Validated at filing against the vocabulary and
  // at approval against the type the wine has BY THEN — a colour means nothing
  // once the wine is red, white or rosé.
  colour:         { type: String, trim: true, maxlength: 20 },
  // Variety NAMES, not ids: the proposal records what the curator meant, and
  // resolution to taxonomy happens at approval — same reason country travels as
  // a name. A proposed list REPLACES the wine's list; `default: undefined`
  // keeps "not proposed" distinct from "proposed empty".
  grapes:         { type: [{ type: String, trim: true, maxlength: 60 }], default: undefined },
  // The sweetness style: the term the wine is KNOWN by when its label prints
  // none (services/proposalFields STYLE_FIELD). The term travels as its NAME,
  // like a grape, and resolves on the wine's scale at approval; `source` is
  // who names it and `url` the page that does, already in the form the wine
  // stores (utils/sweetnessStyle). One object, so an amendment replaces all
  // three together; `default: undefined` keeps "not proposed" off the row.
  sweetnessStyle: {
    type: new mongoose.Schema({
      term:   { type: String, trim: true, maxlength: 60, required: true },
      source: { type: String, enum: ['producer', 'trade'], required: true },
      url:    { type: String, trim: true, maxlength: 500, required: true },
    }, { _id: false }),
    default: undefined,
  },
}, { _id: false });

const wineCorrectionProposalSchema = new mongoose.Schema({
  proposer: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  wineDefinition: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'WineDefinition',
    required: true,
    index: true,
  },
  kind: {
    type: String,
    enum: ['field_correction', 'merge', 'non_wine'],
    required: true,
  },
  // Only set for kind 'field_correction'.
  proposedFields: {
    type: proposedFieldsSchema,
    default: undefined,
  },
  // Only set for kind 'merge' — the wine this one should be absorbed into.
  mergeTargetId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'WineDefinition',
    required: function () { return this.kind === 'merge'; },
  },
  // A URL backing the claim (producer site, appellation register, …) — what
  // makes a one-click approve possible instead of the admin redoing research.
  evidenceUrl: {
    type: String,
    trim: true,
    maxlength: 500,
    validate: {
      validator: (v) => !v || /^https?:\/\//i.test(v),
      message: 'evidenceUrl must start with http:// or https://',
    },
  },
  reason: {
    type: String,
    required: [true, 'Reason is required'],
    trim: true,
    minlength: [10, 'Reason too short'],
    maxlength: [1000, 'Reason too long'],
  },
  // The wine's identity fields as they stood when the proposal was made
  // (region/country as display names). The admin diff renders against LIVE
  // values; this snapshot is what lets it show drift in between.
  currentSnapshot: {
    type: mongoose.Schema.Types.Mixed,
    default: null,
  },
  // 'rejected' is a reviewer's judgement (decidedBy set, rejectReason theirs).
  // 'closed' is lifecycle closure: the wine was merged away or deleted while
  // the proposal was pending, so nothing remained to decide — decidedBy stays
  // null and rejectReason says what happened. Kept apart from 'rejected' so a
  // closure is never read as a disagreement: a merge into a record that
  // already carries the proposed producer is no verdict on the proposal.
  status: {
    type: String,
    enum: ['pending', 'approved', 'rejected', 'closed'],
    default: 'pending',
    index: true,
  },
  decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  decidedAt: { type: Date, default: null },
  rejectReason: { type: String, trim: true, maxlength: 2000 }, // 500 is too short for a real explanation
  // Set with a rejection of a field correction, when the reason is that the
  // submitter's bottle is another wine than this record: that wine. Their
  // bottle page then offers "Change wine" with it already chosen
  // (services/moveTarget.js). Optional.
  moveBottleTo: { type: mongoose.Schema.Types.ObjectId, ref: 'WineDefinition', default: null },
  // What the approve actually did (fields applied / bottles moved / queue rows
  // cleared) — the reviewer-facing receipt.
  appliedNote: { type: String, trim: true, maxlength: 500 },
  // When the proposer's Cellar Cred for this accepted proposal was awarded
  // (services/suggestionCred); null = not awarded — not yet, not earning, or
  // taken back. Written only by conditional updates, so a row earns once.
  credAwardedAt: { type: Date, default: null },
  // Later filings by the SAME proposer while the row was pending: each one merged its fields into proposedFields and is
  // recorded here with its own reason and evidence, so the original reason
  // and evidenceUrl stay the claim for the original fields and the admin reads
  // the amendments as what they are. Appended atomically ($push); never
  // rewritten. `default: undefined` keeps "never amended" distinct from [].
  amendments: {
    type: [new mongoose.Schema({
      at: { type: Date, default: Date.now },
      fields: { type: [{ type: String, trim: true, maxlength: 40 }], default: undefined },
      reason: { type: String, trim: true, required: true, minlength: 10, maxlength: 1000 },
      evidenceUrl: {
        type: String,
        trim: true,
        maxlength: 500,
        validate: {
          validator: (v) => !v || /^https?:\/\//i.test(v),
          message: 'evidenceUrl must start with http:// or https://',
        },
      },
    }, { _id: false })],
    default: undefined,
  },
  // Which surface filed this, and which bridge key / install if it came from
  // one (utils/contributionOrigin.js).
  ...originSchemaFields(mongoose),
}, { timestamps: true });

wineCorrectionProposalSchema.index({ status: 1, createdAt: -1 });
// Provenance lookups: everything one install or one key sent us.
wineCorrectionProposalSchema.index({ bridgeKey: 1, createdAt: -1 }, { sparse: true });
wineCorrectionProposalSchema.index({ instanceHost: 1, createdAt: -1 }, { sparse: true });

// At most ONE pending proposal per (wine, kind) — makes the duplicate-propose
// conflict race-safe (two concurrent creates can't both insert a pending row),
// same pattern as AiBudgetRequest's one-pending-per-user index. Compound with
// status so it doesn't duplicate the field-level `index: true` on
// wineDefinition; the partial filter means decided rows never collide.
wineCorrectionProposalSchema.index(
  { wineDefinition: 1, kind: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } }
);

module.exports = mongoose.model('WineCorrectionProposal', wineCorrectionProposalSchema);
