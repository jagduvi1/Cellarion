/**
 * "Move to": the wine a curator names as where a member's bottle belongs.
 *
 * It rides on a curator's question and on its reply (models/WineOwnerInquiry
 * `moveTo` / `replyMoveTo`) and on a field correction that was not applied
 * (models/WineCorrectionProposal `moveBottleTo`). The member's bottle page
 * then offers "Change wine" with that wine already chosen, and over MCP the
 * member's assistant reads it as `move_to` and calls change_bottle_wine. The
 * member always makes the move: nothing here touches a bottle.
 *
 * One rule for which wine may be named, one shape for what a member is shown,
 * and what a wine merge or delete does with the three references.
 */
const WineOwnerInquiry = require('../models/WineOwnerInquiry');
const WineCorrectionProposal = require('../models/WineCorrectionProposal');
const { findVisibleWine } = require('./wineVisibility');
const { isValidId } = require('../utils/validation');

// What a populate of a move target loads: the fields the wine picker shows
// for a chosen wine, and the flags moveTargetView decides on.
const MOVE_TARGET_SELECT = 'name producer type pendingIdentity draft nonWine canary';

// Not a wine of the shared registry a member is sent to: a record moved out
// of it as "not wine", and a seeded record that is no real wine.
const outsideTheRegistry = (wine) => wine.nonWine === true || wine.canary === true;

/**
 * Checks the wine a curator names as the place for bottles filed under
 * `fromWineId`. Callers: createOwnerInquiry and resolveOwnerInquiry
 * (services/ownerInquiryOps, REST and MCP) and rejectProposal
 * (services/wineProposalDecisionOps, REST). Nothing named (undefined, null or
 * '') is fine and gives `wine: null`. Returns { ok: true, wine } with the
 * wine's _id, name, producer and type, or { ok: false, code, message }.
 */
async function findMoveTarget(fromWineId, toWineId) {
  if (toWineId === undefined || toWineId === null || toWineId === '') return { ok: true, wine: null };
  if (typeof toWineId !== 'string' || !isValidId(toWineId)) {
    return { ok: false, code: 'invalid_input', message: 'The wine to move the bottle to must be a 24-hex wine id.' };
  }
  // No viewer: only a wine EVERY member can see may be named. A wine still
  // waiting for its identity, or somebody's private draft, is one the owner
  // could not move a bottle to.
  const wine = await findVisibleWine(toWineId, { noDrafts: true, select: 'name producer type nonWine canary', lean: true });
  if (!wine || outsideTheRegistry(wine)) {
    return { ok: false, code: 'not_found', message: 'No registry wine with that id to move the bottle to. A wine waiting for its identity, a private draft, or a record that is not wine cannot be named.' };
  }
  // On the loaded ids: the same id in another letter case is the same wine.
  if (String(wine._id) === String(fromWineId)) {
    return { ok: false, code: 'invalid_input', message: 'The wine to move the bottle to is this wine itself: name the other wine.' };
  }
  return { ok: true, wine: { _id: wine._id, name: wine.name, producer: wine.producer, type: wine.type } };
}

/**
 * A populated move target as a member is shown it ({ _id, name, producer,
 * type }), or null when none was named, the wine is gone, or it is no longer
 * a registry wine every member can see. Used by the recipient view of an inquiry
 * (ownerInquiryOps.recipientRow) and the member's own corrections
 * (wineProposalOps.listMineForWine).
 */
function moveTargetView(wine) {
  // A bare id (a reference nobody populated) is not a wine to show.
  if (!wine || !wine._id || typeof wine.name !== 'string' || wine.pendingIdentity === true || wine.draft === true || outsideTheRegistry(wine)) return null;
  return { _id: wine._id, name: wine.name, producer: wine.producer || null, type: wine.type || null };
}

/** "Producer — Name" of a move target, for a notification or a summary. */
const moveTargetLabel = (wine) => [wine?.producer, wine?.name].filter(Boolean).join(' — ');

/**
 * Wine merge: a move target that named the merged-away wine names the kept
 * one, and so does the record of where an owner's bottle went. A row about
 * either wine of the merge that now suggests the kept wine has nothing left
 * to suggest (the merge put the bottles there) and loses its target; that
 * covers a decided row too, which keeps the merged-away wine as its own.
 * Called after the inquiries followed the merge, by performWineMerge
 * (services/wineMergeOps) and the golden-record merge (routes/admin/wines.js).
 */
async function moveTargetsFollowMerge(sourceId, targetId) {
  await Promise.all([
    WineOwnerInquiry.updateMany({ moveTo: sourceId }, { $set: { moveTo: targetId } }),
    WineOwnerInquiry.updateMany({ replyMoveTo: sourceId }, { $set: { replyMoveTo: targetId } }),
    WineOwnerInquiry.updateMany(
      { 'recipients.movedTo': sourceId },
      { $set: { 'recipients.$[moved].movedTo': targetId } },
      { arrayFilters: [{ 'moved.movedTo': sourceId }] }
    ),
    WineCorrectionProposal.updateMany({ moveBottleTo: sourceId }, { $set: { moveBottleTo: targetId } }),
  ]);
  const eitherWine = { $in: [sourceId, targetId] };
  await Promise.all([
    WineOwnerInquiry.updateMany({ wineDefinition: eitherWine, moveTo: targetId }, { $set: { moveTo: null } }),
    WineOwnerInquiry.updateMany({ wineDefinition: eitherWine, replyMoveTo: targetId }, { $set: { replyMoveTo: null } }),
    WineCorrectionProposal.updateMany({ wineDefinition: eitherWine, moveBottleTo: targetId }, { $set: { moveBottleTo: null } }),
  ]);
}

/**
 * Wine delete: no row goes on suggesting a wine that is gone, or naming it as
 * where a bottle went (the date of that move stays). Called by the admin wine
 * delete (routes/admin/wines.js).
 */
async function moveTargetsForgetWine(wineId) {
  await Promise.all([
    WineOwnerInquiry.updateMany({ moveTo: wineId }, { $set: { moveTo: null } }),
    WineOwnerInquiry.updateMany({ replyMoveTo: wineId }, { $set: { replyMoveTo: null } }),
    WineOwnerInquiry.updateMany(
      { 'recipients.movedTo': wineId },
      { $set: { 'recipients.$[moved].movedTo': null } },
      { arrayFilters: [{ 'moved.movedTo': wineId }] }
    ),
    WineCorrectionProposal.updateMany({ moveBottleTo: wineId }, { $set: { moveBottleTo: null } }),
  ]);
}

module.exports = {
  MOVE_TARGET_SELECT,
  findMoveTarget,
  moveTargetView,
  moveTargetLabel,
  moveTargetsFollowMerge,
  moveTargetsForgetWine,
};
