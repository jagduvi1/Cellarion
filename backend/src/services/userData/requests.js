// User-data registry entries: what a member asked of the people who run the
// registry. Wine requests, wines they told Cellarion about, wine reports,
// correction proposals, questions to bottle owners and support tickets.
// One part of the REGISTRY of services/userDataRegistry.js, which documents the
// entry shape and runs the entries in order.

const SupportTicket = require('../../models/SupportTicket');
const WineCorrectionProposal = require('../../models/WineCorrectionProposal');
const WineOwnerInquiry = require('../../models/WineOwnerInquiry');
const WineReport = require('../../models/WineReport');
const WineRequest = require('../../models/WineRequest');
const WineTip = require('../../models/WineTip');
const { canSeeWine } = require('../wineVisibility');
const { EXPORT_MAX, markTrunc } = require('./shared');

// An exported inquiry names its wine and the wines a curator suggested the
// bottle belongs to (with the question, with the reply).
const INQUIRY_WINES = [
  { path: 'wineDefinition', select: 'name producer' },
  { path: 'moveTo', select: 'name producer' },
  { path: 'replyMoveTo', select: 'name producer' },
  // Where a recipient's bottle went (only the exporting member's own entry
  // is ever written out).
  { path: 'recipients.movedTo', select: 'name producer' },
];

module.exports = [
  // ── Requests & reports ──────────────────────────────────────────────────
  {
    model: WineRequest, category: 'shared-content', userFields: ['user', 'resolvedBy'],
    purge: (ctx) => [
      WineRequest.deleteMany({ user: ctx.userId }),
      WineRequest.updateMany({ resolvedBy: ctx.userId }, { $unset: { resolvedBy: '' } }),
    ],
    exportFragment: async (ctx) => ({ wineRequests: markTrunc(ctx, 'wineRequests', await WineRequest.find({ user: ctx.userId }).limit(EXPORT_MAX).lean()) }),
  },
  {
    // What the wine is said to be is in `uncheckedWines` too: the row is the
    // member's own until a curator has checked it (models/WineDefinition), and it
    // goes with the account when nothing else holds it. The photo is in `images`.
    model: WineTip, category: 'personal-data', userFields: ['user'],
    purge: (ctx) => WineTip.deleteMany({ user: ctx.userId }),
    exportFragment: async (ctx) => ({
      toldWines: markTrunc(ctx, 'toldWines', await WineTip.find({ user: ctx.userId })
        .populate('wineDefinition', 'name producer pendingIdentity draft createdBy').limit(EXPORT_MAX).lean())
        .map(({ wineDefinition, toldAt, addOn }) => {
          // An admin can have merged the row into another member's that still
          // waits: how that one is described is not this member's to read.
          const wine = canSeeWine(wineDefinition, { userId: ctx.userId }) ? wineDefinition : null;
          return { name: wine?.name || null, producer: wine?.producer || null, toldAt, addOn: addOn || null };
        }),
    }),
  },
  {
    model: WineReport, category: 'shared-content', userFields: ['user', 'resolvedBy'],
    purge: (ctx) => [
      WineReport.deleteMany({ user: ctx.userId }),
      WineReport.updateMany({ resolvedBy: ctx.userId }, { $unset: { resolvedBy: '' } }),
    ],
    exportFragment: async (ctx) => ({
      // details/suggestedField/suggestedValue are text the USER typed —
      // portability requires they come back out.
      // adminResponse is our reply TO them: already shown on their Support
      // page, so it is part of the record they hold, not internal commentary.
      reports: { wines: markTrunc(ctx, 'wineReports', await WineReport.find({ user: ctx.userId }).select('wineDefinition reason status createdAt details suggestedField suggestedValue adminResponse respondedAt').limit(EXPORT_MAX).lean())
        .map(r => ({ reason: r.reason, status: r.status, createdAt: r.createdAt, details: r.details, suggestedField: r.suggestedField, suggestedValue: r.suggestedValue, adminResponse: r.adminResponse, respondedAt: r.respondedAt })) },
    }),
  },
  {
    // Same policy as WineReport (the closest sibling — user-authored rows
    // about shared registry wines): the proposer's rows are hard-deleted; the
    // departing user's ADMIN ref (decidedBy) is cleared off other users'
    // decided proposals so it doesn't dangle.
    model: WineCorrectionProposal, category: 'shared-content', userFields: ['proposer', 'decidedBy'],
    purge: (ctx) => [
      WineCorrectionProposal.deleteMany({ proposer: ctx.userId }),
      WineCorrectionProposal.updateMany({ decidedBy: ctx.userId }, { $unset: { decidedBy: '' } }),
    ],
    exportFragment: async (ctx) => ({
      // reason/proposedFields/evidenceUrl are text the USER typed —
      // portability requires they come back out, as for WineReport. The wine
      // label comes from the propose-time snapshot so it survives the wine
      // being merged away or renamed.
      wineCorrectionProposals: markTrunc(ctx, 'wineCorrectionProposals',
        await WineCorrectionProposal.find({ proposer: ctx.userId })
          .select('kind currentSnapshot proposedFields reason evidenceUrl amendments status rejectReason appliedNote createdAt decidedAt moveBottleTo')
          .populate('moveBottleTo', 'name producer')
          .limit(EXPORT_MAX).lean())
        .map(p => ({
          kind: p.kind,
          wine: [p.currentSnapshot?.producer, p.currentSnapshot?.name].filter(Boolean).join(' — ') || null,
          proposedFields: p.proposedFields || null,
          reason: p.reason,
          evidenceUrl: p.evidenceUrl || null,
          // Later filings on the same pending suggestion: each carries a reason
          // and an evidence link the USER typed, so they come back out too. The
          // bottle page files one field at a time, so fixing a second field IS
          // an amendment: the normal path, not an edge.
          amendments: (p.amendments || []).map(a => ({
            at: a.at || null,
            fields: a.fields || [],
            reason: a.reason,
            evidenceUrl: a.evidenceUrl || null,
          })),
          status: p.status,
          // The outcome, as the sibling queues export it (what a curator wrote
          // about the submission, and what an approval actually applied).
          rejectReason: p.rejectReason || null,
          // The wine a curator said their bottle belongs to, with a rejection.
          suggestedWine: [p.moveBottleTo?.producer, p.moveBottleTo?.name].filter(Boolean).join(' — ') || null,
          appliedNote: p.appliedNote || null,
          createdAt: p.createdAt,
          decidedAt: p.decidedAt || null,
        })),
    }),
  },
  {
    // Owner inquiries are multi-party (one question, up to 20 recipients), so
    // erasure is surgical: the departing user's RECIPIENT entry (their answer
    // included) is pulled while the question stays for the other recipients;
    // an inquiry left with no recipients is closed in postPurge (nobody can
    // answer it any more — the PriceTrackingRequest orphan pattern). Their
    // ASKED inquiries keep the question for the queue with askedBy nulled
    // (the schema is nullable for exactly this), and their admin ref
    // (resolvedBy) is cleared off other users' resolved inquiries.
    model: WineOwnerInquiry, category: 'shared-content', userFields: ['askedBy', 'recipients.user', 'resolvedBy'],
    purge: (ctx) => [
      WineOwnerInquiry.updateMany({ 'recipients.user': ctx.userId }, { $pull: { recipients: { user: ctx.userId } } }),
      WineOwnerInquiry.updateMany({ askedBy: ctx.userId }, { $set: { askedBy: null } }),
      WineOwnerInquiry.updateMany({ resolvedBy: ctx.userId }, { $unset: { resolvedBy: '' } }),
    ],
    postPurge: () => WineOwnerInquiry.updateMany(
      { recipients: { $size: 0 }, status: { $in: ['open', 'answered'] } },
      { $set: {
        status: 'closed',
        resolvedAt: new Date(),
        resolutionNote: 'Closed automatically: no recipients remain to answer.',
      } }
    ),
    exportFragment: async (ctx) => {
      // Both sides are the user's data: answers they wrote as a recipient
      // (with the question + wine label for context) and questions they asked
      // as a curator. Never other recipients' entries.
      const [received, asked] = await Promise.all([
        WineOwnerInquiry.find({ 'recipients.user': ctx.userId })
          // ownerReply is correspondence SENT TO them — theirs to export.
          // resolutionNote is not: it is the curator's private record.
          .select('question status recipients ownerReply moveTo replyMoveTo createdAt resolvedAt')
          .populate(INQUIRY_WINES)
          .limit(EXPORT_MAX).lean(),
        WineOwnerInquiry.find({ askedBy: ctx.userId })
          .select('question status resolutionNote ownerReply moveTo replyMoveTo createdAt resolvedAt')
          .populate(INQUIRY_WINES)
          .limit(EXPORT_MAX).lean(),
      ]);
      markTrunc(ctx, 'ownerInquiriesReceived', received);
      markTrunc(ctx, 'ownerInquiriesAsked', asked);
      const wineName = (w) => [w?.producer, w?.name].filter(Boolean).join(' — ') || null;
      const label = (i) => wineName(i.wineDefinition);
      return {
        ownerInquiries: {
          received: received.map((i) => {
            const mine = (i.recipients || []).find((r) => (r.user?.toString?.() || r.user) === ctx.userId);
            return {
              wine: label(i),
              question: i.question,
              // As the questions list shows it (ownerInquiryOps.recipientRow):
              // 'answered' means someone answered, which a recipient who has
              // not must not learn about the other owners.
              status: i.status === 'answered' && !mine?.response ? 'open' : i.status,
              myResponse: mine?.response || null,
              respondedAt: mine?.respondedAt || null,
              notifiedAt: mine?.notifiedAt || null,
              // When the question was also emailed to them (ownerInquiryEmail).
              emailedAt: mine?.emailedAt || null,
              // Only reaches them if they answered — same rule as the card.
              curatorReply: (mine?.response && i.ownerReply) || null,
              // The wine the curator suggested their bottle belongs to: the
              // reply's once resolved (only for those who answered), else the
              // question's. And when they moved a bottle there.
              suggestedWine: i.status === 'resolved' ? ((mine?.response && wineName(i.replyMoveTo)) || null) : wineName(i.moveTo),
              movedAt: mine?.movedAt || null,
              movedToWine: wineName(mine?.movedTo),
              createdAt: i.createdAt,
              resolvedAt: i.resolvedAt || null,
            };
          }),
          asked: asked.map((i) => ({
            wine: label(i),
            question: i.question,
            status: i.status,
            resolutionNote: i.resolutionNote || null,
            ownerReply: i.ownerReply || null,
            suggestedWine: wineName(i.moveTo),
            replySuggestedWine: wineName(i.replyMoveTo),
            createdAt: i.createdAt,
            resolvedAt: i.resolvedAt || null,
          })),
        },
      };
    },
  },
  {
    model: SupportTicket, category: 'personal-data', userFields: ['user', 'respondedBy', 'replies.by'],
    purge: (ctx) => [
      SupportTicket.deleteMany({ user: ctx.userId }),
      // Clear this user's staff ref off OTHER users' tickets.
      SupportTicket.updateMany({ respondedBy: ctx.userId }, { $unset: { respondedBy: '' } }),
      // Same for thread entries this user (as an admin) wrote on OTHER users'
      // tickets: replies[].by is required, so re-point it to the [deleted]
      // sentinel (the taxonomy-createdBy convention) instead of unsetting.
      SupportTicket.updateMany(
        { 'replies.by': ctx.userId },
        { $set: { 'replies.$[el].by': ctx.deletedUserId } },
        { arrayFilters: [{ 'el.by': ctx.userId }] }
      ),
    ],
    exportFragment: async (ctx) => ({
      supportTickets: markTrunc(ctx, 'supportTickets', await SupportTicket.find({ user: ctx.userId }).select('category feature subject message status adminResponse respondedAt replies createdAt').limit(EXPORT_MAX).lean())
        .map(t => ({ category: t.category, ...(t.feature ? { feature: t.feature } : {}), subject: t.subject, message: t.message, status: t.status, adminResponse: t.adminResponse, respondedAt: t.respondedAt, createdAt: t.createdAt,
          // The conversation, without the by refs (an admin's account id is
          // not the exporting user's data — author side + text suffice).
          replies: (t.replies || []).map(r => ({ author: r.author, message: r.message, createdAt: r.createdAt })) })),
    }),
  },
];
