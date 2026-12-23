// Adjusting the label crop of a photo — the one body behind
// PUT /api/images/:id/label (routes/images.js) and the MCP set_photo_label
// tool (mcp/tools/images.js). services/labelCrop does the file work; this
// decides who may, validates, and writes the audit row. What a member changes
// on a published photo is looked at afterwards: services/labelCheckOps.

const BottleImage = require('../models/BottleImage');
const AuditLog = require('../models/AuditLog');
const { logAudit, logger } = require('./audit');
const { cleanBox, labelView, detectLabel, setManualLabel } = require('./labelCrop');
const { reviewState, isPublished } = require('./imageModerationOps');
const { isSommOrAdmin } = require('../middleware/auth');
const { errorBody } = require('../config/errorCodes');

const refuse = (status, body) => ({ error: { status, body } });

// How many close-ups of published photos one member may change in 24 hours.
// Each change shows for everyone before a curator has seen it, so this bounds
// what one account can disturb in a day; a person going through their own
// cellar stays far below it.
const DAILY_CHANGES_MAX = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

const sameBox = (a, b) => (!a || !b ? !a && !b : ['x', 'y', 'w', 'h'].every((k) => a[k] === b[k]));

/**
 * The note for the curator's list when a member's change leaves the close-up
 * at `box` (BottleImage.labelChange): the first unchecked change's `before`
 * stays, and a close-up back where it was needs no look (null).
 */
function changeNote(image, box) {
  const now = image.label;
  const before = image.labelChange?.before
    || { box: now?.box || null, source: now?.source || 'auto', finder: now?.finder || null, confidence: now?.confidence ?? null };
  return sameBox(before.box, box) ? null : { at: new Date(), before };
}

// Counted on the activity log, which records every change anyway: two changes
// in the same moment may both pass on the last one, which is harmless here.
async function changesToday(userId) {
  return AuditLog.countDocuments({
    'actor.userId': userId,
    timestamp: { $gt: new Date(Date.now() - DAY_MS) },
    action: 'image.label',
    'detail.forEveryone': true,
  });
}

/**
 * Set where the label is on a photo for `user` ({ id, roles }; the signed-in
 * user of `req` unless given). `body` is one of:
 *   { box: { x, y, w, h } }  — the crop, fractions of the photo
 *   { box: null }            — show the whole photo
 *   { auto: true }           — let the finder look again (replaces a person's crop)
 * A published photo is everyone's to correct: any member may change its crop,
 * it shows for everyone at once, and it joins the curator's list (at most
 * DAILY_CHANGES_MAX a day). The uploader may change their own photo in any
 * state. A curator (sommelier or admin) may also change the crop of a photo in
 * the photo queue (pending, or reported), and what a curator sets needs no
 * check. Nobody reaches someone else's private photo: the crop file is served
 * to anyone who has its address, so it is a 404 like any photo they cannot see.
 * Returns { label, forEveryone } (labelCrop.labelView; whether other people's
 * cards show the change) or { error: { status, body } }, body the coded answer
 * to send (config/errorCodes.js).
 */
async function setPhotoLabel({ req, user = req.user, via = 'web' }, imageId, body = {}) {
  const image = await BottleImage.findById(imageId)
    .select('uploadedBy kind status visibility processedUrl label labelChange bottle wineDefinition reportedAt').lean();
  const curator = isSommOrAdmin(user);
  const mine = !!image && String(image.uploadedBy) === String(user.id);
  const published = isPublished(image);
  const inQueue = !!image && curator && reviewState(image) !== null;
  if (!image || image.kind === 'label-scan' || !(mine || published || inQueue)) {
    return refuse(404, errorBody('image_not_found'));
  }
  if (!image.processedUrl || image.status === 'rejected') return refuse(409, errorBody('photo_not_ready'));

  const wantsAuto = body.auto === true;
  const hasBox = Object.prototype.hasOwnProperty.call(body, 'box');
  if (wantsAuto === hasBox) return refuse(400, errorBody('label_crop_body_invalid'));
  let box = null;
  if (hasBox && body.box !== null) {
    box = cleanBox(body.box);
    if (!box) return refuse(400, errorBody('label_crop_box_invalid'));
  }
  if (published && !curator && (await changesToday(user.id)) >= DAILY_CHANGES_MAX) {
    return refuse(429, errorBody('label_crop_daily_limit', { max: DAILY_CHANGES_MAX }));
  }

  const changeFor = (newBox) => (curator ? null : changeNote(image, newBox));
  let stored;
  try {
    stored = wantsAuto
      ? await detectLabel(image._id, { overManual: true, changeFor })
      : await setManualLabel(image, box, { change: changeFor(box) });
  } catch (err) {
    // The kept photo is missing or unreadable: nothing was stored.
    logger.warn({ err, imageId: String(image._id) }, 'Label crop could not be cut');
    return refuse(409, errorBody('label_crop_failed'));
  }
  if (!stored) return refuse(409, errorBody('photo_changed'));

  logAudit(req, 'image.label', { type: 'image', id: image._id }, {
    via,
    source: stored.source,
    whole: !stored.box,
    byOwner: mine,
    // A member's change everyone sees: what the daily limit counts.
    ...(published && !curator ? { forEveryone: true } : {}),
  });
  return { label: labelView(stored), forEveryone: published };
}

module.exports = { setPhotoLabel, DAILY_CHANGES_MAX };
