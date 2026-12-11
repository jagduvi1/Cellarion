// Adjusting the label crop of a photo — the one body behind
// PUT /api/images/:id/label (routes/images.js) and the MCP set_photo_label
// tool (mcp/tools/images.js). services/labelCrop does the file work; this
// decides who may, validates, and writes the audit row.

const BottleImage = require('../models/BottleImage');
const { logAudit, logger } = require('./audit');
const { cleanBox, labelView, detectLabel, setManualLabel } = require('./labelCrop');
const { reviewState } = require('./imageModerationOps');
const { isSommOrAdmin } = require('../middleware/auth');
const { errorBody } = require('../config/errorCodes');

const refuse = (status, body) => ({ error: { status, body } });

/**
 * Set where the label is on a photo for `user` ({ id, roles }; the signed-in
 * user of `req` unless given). `body` is one of:
 *   { box: { x, y, w, h } }  — the crop, fractions of the photo
 *   { box: null }            — show the whole photo
 *   { auto: true }           — let the finder look again (replaces a person's crop)
 * The uploader may change their own photo's crop, unless it has become the
 * wine's picture in the shared registry (everyone's cards show it: report it
 * instead, like deleting it). A curator (sommelier or admin) may change the
 * crop of a photo curators already look at — a published one, or one in the
 * photo queue (pending, or reported with 'label-crop') — never a member's
 * private photo: the crop file is served to anyone who has its address.
 * Someone else sees a published photo but cannot change it (403 — report it);
 * a photo they cannot see is a 404.
 * Returns { label } (labelCrop.labelView) or { error: { status, body } }, body
 * the coded answer to send (config/errorCodes.js).
 */
async function setPhotoLabel({ req, user = req.user, via = 'web' }, imageId, body = {}) {
  const image = await BottleImage.findById(imageId)
    .select('uploadedBy kind status visibility processedUrl label assignedToWine bottle wineDefinition reportedAt').lean();
  const mine = !!image && String(image.uploadedBy) === String(user.id);
  const published = !!image && image.status === 'approved' && image.visibility === 'public';
  const curating = !!image && isSommOrAdmin(user) && (published || reviewState(image) !== null);
  if (!image || image.kind === 'label-scan' || !(mine || published || curating)) {
    return refuse(404, errorBody('image_not_found'));
  }
  if (!curating && !mine) return refuse(403, errorBody('label_crop_not_yours'));
  if (!curating && image.assignedToWine) return refuse(409, errorBody('label_crop_registry_photo'));
  if (!image.processedUrl || image.status === 'rejected') return refuse(409, errorBody('photo_not_ready'));

  const wantsAuto = body.auto === true;
  const hasBox = Object.prototype.hasOwnProperty.call(body, 'box');
  if (wantsAuto === hasBox) return refuse(400, errorBody('label_crop_body_invalid'));
  let box = null;
  if (hasBox && body.box !== null) {
    box = cleanBox(body.box);
    if (!box) return refuse(400, errorBody('label_crop_box_invalid'));
  }

  let stored;
  try {
    stored = wantsAuto ? await detectLabel(image._id, { overManual: true }) : await setManualLabel(image, box);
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
  });
  return { label: labelView(stored) };
}

module.exports = { setPhotoLabel };
