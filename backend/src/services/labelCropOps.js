// Adjusting the label crop of a photo — the one body behind
// PUT /api/images/:id/label (routes/images.js) and the MCP set_photo_label
// tool (mcp/tools/images.js). services/labelCrop does the file work; this
// decides who may, validates, and writes the audit row.

const BottleImage = require('../models/BottleImage');
const { logAudit } = require('./audit');
const { cleanBox, labelView, detectLabel, setManualLabel } = require('./labelCrop');
const { isSommOrAdmin } = require('../middleware/auth');

/**
 * Set where the label is on a photo for `user` ({ id, roles }; the signed-in
 * user of `req` unless given). `body` is one of:
 *   { box: { x, y, w, h } }  — the crop, fractions of the photo
 *   { box: null }            — show the whole photo
 *   { auto: true }           — let the finder look again (replaces a person's crop)
 * The uploader may change their own photo's crop; a curator (sommelier or
 * admin) any photo's — the fix for a photo reported with 'label-crop', worked
 * from the photo review queue. Someone else sees a published photo but cannot
 * change it (403 — report it); a photo they cannot see is a 404.
 * Returns { label } (labelCrop.labelView) or { error: { status, message } }.
 */
async function setPhotoLabel({ req, user = req.user, via = 'web' }, imageId, body = {}) {
  const image = await BottleImage.findById(imageId).select('uploadedBy kind status visibility processedUrl label').lean();
  const mine = !!image && String(image.uploadedBy) === String(user.id);
  const published = !!image && image.status === 'approved' && image.visibility === 'public';
  const curator = isSommOrAdmin(user);
  if (!image || image.kind === 'label-scan' || !(mine || published || curator)) {
    return { error: { status: 404, message: 'Image not found' } };
  }
  if (!mine && !curator) {
    return { error: { status: 403, message: 'Only the person who took this photo can change its label crop. Report the photo if the crop is wrong.' } };
  }
  if (!image.processedUrl || image.status === 'rejected') {
    return { error: { status: 409, message: 'This photo is not ready yet — try again once it has been processed.' } };
  }

  let stored;
  let box = null;
  if (body.auto === true) {
    stored = await detectLabel(image._id, { overManual: true });
  } else if (Object.prototype.hasOwnProperty.call(body, 'box')) {
    if (body.box !== null) {
      box = cleanBox(body.box);
      if (!box) return { error: { status: 400, message: 'box must be { x, y, w, h }: fractions of the photo, each side at least 0.05' } };
    }
    stored = await setManualLabel(image, box);
  } else {
    return { error: { status: 400, message: 'Send box ({ x, y, w, h } or null for the whole photo) or auto: true' } };
  }
  if (!stored) return { error: { status: 409, message: 'The photo changed meanwhile — reload it and try again.' } };

  logAudit(req, 'image.label', { type: 'image', id: image._id }, {
    via,
    source: stored.source,
    whole: !stored.box,
    byOwner: mine,
  });
  return { label: labelView(stored) };
}

module.exports = { setPhotoLabel };
