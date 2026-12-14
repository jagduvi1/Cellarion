// Which face of the bottle a photo shows — the one body behind
// PUT /api/images/:id/side (routes/images.js) and the MCP set_photo_side tool
// (mcp/tools/images.js). A curator records the same field when approving a
// photo (review_image side); the uploader may change it at any time, and their
// choice stands (sideByOwner: a later review leaves it alone). The cards read
// it: a back-label photo is never a bottle's picture while a front photo
// exists (services/bottleImageUrls).

const BottleImage = require('../models/BottleImage');
const { logAudit } = require('./audit');
const { errorBody } = require('../config/errorCodes');

const SIDES = ['front', 'back'];
const refuse = (status, body) => ({ error: { status, body } });

/**
 * Mark one of `user`'s own photos ({ id }; the signed-in user of `req` unless
 * given) as showing the 'front' or the 'back' of the bottle. Only the uploader
 * may: the mark decides which photo their own cards show. A photo someone else
 * published is a 403, one the caller cannot see (or a label scan, or a
 * rejected photo) a 404.
 * Returns { side, changed } or { error: { status, body } }, body the coded
 * answer to send (config/errorCodes.js).
 */
async function setPhotoSide({ req, user = req.user, via = 'web' }, imageId, side) {
  if (!SIDES.includes(side)) return refuse(400, errorBody('photo_side_invalid'));
  const image = await BottleImage.findById(imageId).select('uploadedBy kind status visibility side').lean();
  const mine = !!image && String(image.uploadedBy) === String(user.id);
  const published = !!image && image.status === 'approved' && image.visibility === 'public';
  if (!image || image.kind === 'label-scan' || image.status === 'rejected' || !(mine || published)) {
    return refuse(404, errorBody('image_not_found'));
  }
  if (!mine) return refuse(403, errorBody('photo_side_not_yours'));

  const from = image.side === 'back' ? 'back' : 'front';
  // Stamped even when the side stays: the owner confirmed it, so a curator's
  // review must not flip it later.
  await BottleImage.updateOne({ _id: image._id }, { $set: { side, sideByOwner: true } });
  if (from === side) return { side, changed: false };
  logAudit(req, 'image.side', { type: 'image', id: image._id }, { via, side, from });
  return { side, changed: true };
}

module.exports = { setPhotoSide, SIDES };
