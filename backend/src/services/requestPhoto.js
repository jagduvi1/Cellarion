/**
 * A label photo that travels with a wine request or a contributed wine,
 * between a Cellarion that sends it and cellarion.app that stores it.
 *
 * Both directions re-encode an inline photo the same way, so nothing but the
 * pixels crosses: a photo posted straight to an API is stored as sent, EXIF
 * (camera, GPS) included, and sharp drops all metadata. The sending side is a
 * self-hosted install (services/registryBridge, services/registryContributionOps);
 * the receiving side is the Bridge and Registry API router (routes/bridgeV1.js),
 * which cannot rely on every key holder having done it first.
 */

// An inline photo travels up to the cap a request has on either side
// (services/accountOps MAX_IMAGE_REF_LENGTH): the label is what lets a curator
// on cellarion.app identify the wine.
const INLINE_REQUEST_IMAGE = /^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/;
const INLINE_REQUEST_IMAGE_MAX = 500000;
const REQUEST_IMAGE_EDGE = 1200;
// Any inline image a sender may try, for the receiving side's check: one it
// cannot re-encode is refused rather than stored as sent.
const INLINE_ANY_IMAGE = /^data:image\/[a-z0-9.+-]+;base64,/i;

/**
 * Image bytes as they may travel: upright, at most REQUEST_IMAGE_EDGE px,
 * WebP with its transparency, no metadata. Also used for the wine picture a
 * contribution carries (services/registryContributionOps). Null when the
 * bytes cannot be decoded or do not fit.
 */
async function encodeRequestImage(input) {
  try {
    const sharp = require('sharp');
    const { MAX_PIXELS } = require('./imageSanitizer');
    const out = await sharp(input, { limitInputPixels: MAX_PIXELS })
      .rotate()
      .resize({ width: REQUEST_IMAGE_EDGE, height: REQUEST_IMAGE_EDGE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    const url = `data:image/webp;base64,${out.toString('base64')}`;
    return url.length <= INLINE_REQUEST_IMAGE_MAX ? url : null;
  } catch {
    return null;
  }
}

/** An inline photo (a data URL) re-encoded by encodeRequestImage. */
async function cleanRequestImage(dataUrl) {
  return encodeRequestImage(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
}

/**
 * A request photo as it may leave an install: a link as it is, an inline
 * image within the cap re-encoded, anything else not at all (null: the
 * request goes without).
 */
async function outgoingRequestImage(image) {
  const img = image ? String(image) : '';
  if (/^https?:\/\//i.test(img)) return img;
  if (img.length <= INLINE_REQUEST_IMAGE_MAX && INLINE_REQUEST_IMAGE.test(img)) return cleanRequestImage(img);
  return null;
}

/**
 * A photo as it may be STORED when it arrives through a Bridge or app key
 * (routes/bridgeV1.js POST /requests and /contributions). Anything that is not
 * an inline image passes unchanged, for the intake services to validate as
 * they always do; an inline image is re-encoded. Returns { ok: true, image },
 * or { ok: false } for an inline image that cannot be decoded or does not fit.
 */
async function inboundRequestImage(image) {
  if (typeof image !== 'string' || !INLINE_ANY_IMAGE.test(image)) return { ok: true, image };
  const clean = image.length <= INLINE_REQUEST_IMAGE_MAX ? await cleanRequestImage(image) : null;
  return clean ? { ok: true, image: clean } : { ok: false };
}

module.exports = {
  encodeRequestImage, cleanRequestImage, outgoingRequestImage, inboundRequestImage,
  INLINE_REQUEST_IMAGE, INLINE_REQUEST_IMAGE_MAX, REQUEST_IMAGE_EDGE,
};
