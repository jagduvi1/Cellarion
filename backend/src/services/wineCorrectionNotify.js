/**
 * Telling a submitter what became of their wine correction — shared by every
 * place a correction gets DECIDED, so none of them can forget:
 *   - services/wineProposalDecisionOps  an admin approves or rejects it
 *   - services/wineMergeOps (merge),    the wine is merged away or deleted and
 *     routes/admin/wines.js (delete)    its pending corrections close with it
 *
 * The second group is why this is a service: the bottle page promises "we'll
 * notify you when a curator has decided", and a correction that makes a wine
 * collide with its twin ends in exactly that merge. Closed without a word, it
 * would be invisible on the web too, because the bottle now points at the
 * keeper.
 *
 * Only the USER pipeline (services/wineProposalOps stamps `via` on every row
 * it files — web, connector or bridge). A sommelier's own proposals are filed
 * without one and decided in batches of a hundred; a notification per row
 * would bury that account's inbox under its own work. Rows filed by users
 * before `via` existed carry none either and stay silent. And never for a
 * decision on one's own proposal.
 *
 * Fire-and-forget, like every notify call: a notification failure must never
 * undo — or even surface as the failure of — a recorded decision.
 */
const WineCorrectionProposal = require('../models/WineCorrectionProposal');
const { createNotification } = require('./notifications');
const { moveTargetLabel } = require('./moveTarget');

// What a submitter calls each correctable field.
const FIELD_WORDS = {
  producer: 'producer', name: 'wine name', appellation: 'appellation', region: 'region',
  country: 'country', classification: 'classification', type: 'type', grapes: 'grapes',
  sweetnessStyle: 'sweetness style',
};

const plain = (v) => (v && typeof v.toObject === 'function' ? v.toObject() : (v || {}));

/**
 * Where a decision's notification leads. A fix that was not applied opens the
 * submitter's own bottle of the wine when they still have one (in a cellar or
 * on order): that page holds what they can do next (file it again with a
 * source, or move the bottle with "Change wine" when the bottle is another
 * wine than the record), and the wine's public page holds neither. A drunk
 * bottle's page has no "Change wine", so it is not opened for this. An applied
 * fix, and a submitter with no such bottle, open the wine's page. No wine id,
 * no link. Returns { link, onBottle }: `onBottle` says the link is a bottle
 * page, where a move can be made.
 */
async function decisionLink(proposal, wine, approved) {
  if (!wine || !wine._id) return { link: null, onBottle: false };
  const winePage = { link: `/wines/${wine._id}`, onBottle: false };
  if (approved) return winePage;
  try {
    // Required here, not at the top: ownerInquiryOps loads models and the mail
    // service, which an applied fix never needs.
    const { liveBottleLink } = require('./ownerInquiryOps');
    const bottlePage = await liveBottleLink(proposal.proposer, wine._id, null, { notConsumed: true });
    return bottlePage ? { link: bottlePage, onBottle: true } : winePage;
  } catch (err) {
    console.warn('[wineCorrectionNotify] no bottle link for the decision notification:', err.message);
    return winePage;
  }
}

/**
 * @param {object} proposal   the decided row ({ kind, via, proposer, proposedFields })
 * @param {object|null} wine  { _id?, producer, name } — labels the message; `_id`
 *                            (when set) decides where the notification links to
 *                            (decisionLink)
 * @param {*} deciderId       who decided (null for lifecycle closure)
 * @param {boolean} approved
 * @param {string} [reason]   shown under a "not applied" message
 * @param {object} [opts]
 * @param {object} [opts.moveTo]  { producer, name } of the wine the curator
 *                            says the submitter's bottle belongs to (stored on
 *                            the proposal as moveBottleTo): the message names
 *                            it, and says where the move is made when the
 *                            notification opens a bottle of theirs
 */
function notifyProposer(proposal, wine, deciderId, approved, reason, { moveTo = null } = {}) {
  if (!proposal || proposal.kind !== 'field_correction' || !proposal.via || !proposal.proposer) return;
  if (deciderId && String(proposal.proposer) === String(deciderId)) return;
  const pf = plain(proposal.proposedFields);
  const fields = Object.keys(pf)
    .filter((f) => FIELD_WORDS[f] && pf[f] !== undefined && pf[f] !== null && pf[f] !== '' && !(Array.isArray(pf[f]) && !pf[f].length))
    .map((f) => FIELD_WORDS[f]);
  const what = fields.length ? ` (${fields.join(', ')})` : '';
  const label = wine ? ([wine.producer, wine.name].filter(Boolean).join(' — ') || 'a wine') : 'a wine';
  const moveLabel = !approved && moveTo ? moveTargetLabel(moveTo) : '';
  // The move is offered on a bottle page: the sentence that sends them there
  // is said only when the notification opens one.
  const message = (onBottle) => (approved
    ? `Your suggested fix for ${label}${what} is now live in the registry. Thank you for improving it.`
    : `Your suggested fix for ${label}${what} was not applied.${reason ? `\n\n${reason}` : ''}`
      + (moveLabel ? `\n\nThe curators think your bottle is ${moveLabel}.${onBottle ? ' Open your bottle to move it there in one step.' : ''}` : ''));
  decisionLink(proposal, wine, approved)
    .then(({ link, onBottle }) => createNotification(
      proposal.proposer,
      'wine_correction_decided',
      approved ? 'Wine correction applied' : 'Wine correction not applied',
      message(onBottle),
      link
    ))
    .catch((err) => {
      console.warn('[wineCorrectionNotify] decision notification failed (non-fatal):', err.message);
    });
}

/**
 * Lifecycle closure: close every PENDING proposal on (or targeting) a wine
 * that is going away, and tell the user-pipeline submitters why. The rows
 * become status 'closed', not 'rejected' — nobody judged them; the wine simply
 * stopped existing under that id (a merge usually resolves the complaint) —
 * and `decidedBy` stays null, so a closure never counts as a disagreement with
 * the sommelier.
 *
 * The submitters are read BEFORE the update (afterwards the rows are just
 * closed rows); a lookup failure costs the notifications, never the closure.
 *
 * @param {*} wineId          the wine going away
 * @param {string} rejectReason
 * @param {object} [opts]
 * @param {object} [opts.wine]   { producer, name } of the wine going away — the label
 * @param {*} [opts.linkWineId]  where the notification links (the merge keeper); none for a delete
 * @param {*} [opts.actorId]     the admin doing it — not told about their own proposal
 */
async function closePendingForWine(wineId, rejectReason, { wine = null, linkWineId = null, actorId = null } = {}) {
  const filter = { status: 'pending', $or: [{ wineDefinition: wineId }, { mergeTargetId: wineId }] };
  let toTell = [];
  try {
    toTell = await WineCorrectionProposal.find({ ...filter, kind: 'field_correction', via: { $ne: null } })
      .select('proposer proposedFields kind via').lean();
  } catch (err) {
    console.warn('[wineCorrectionNotify] could not read submitters before closure (non-fatal):', err.message);
  }
  const result = await WineCorrectionProposal.updateMany(
    filter,
    { $set: { status: 'closed', decidedAt: new Date(), rejectReason } }
  );
  const labelled = { ...(linkWineId ? { _id: linkWineId } : {}), producer: wine?.producer || null, name: wine?.name || null };
  for (const p of toTell) notifyProposer(p, labelled, actorId, false, rejectReason);
  return result;
}

module.exports = { notifyProposer, closePendingForWine };
