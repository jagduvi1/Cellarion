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

// What an inline photo from outside may decode to. A photo of a label needs
// far less than the 64 MP an upload may have (imageSanitizer MAX_PIXELS), and a
// small PNG can still decode to a huge flat canvas, so a photo that arrives
// through a key gets the lower ceiling.
const INBOUND_MAX_PIXELS = 4096 * 4096;
const ENCODE_TIMEOUT_SECONDS = 10;

/**
 * The format the first bytes name: 'jpeg', 'png', 'webp' or null. sharp picks
 * its decoder from the content, not the declared type, so this is what keeps
 * any other decoder (SVG, TIFF, HEIF) from ever running on bytes from outside.
 */
function sniffImageFormat(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) return 'png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/**
 * Image bytes as they may travel: upright, at most REQUEST_IMAGE_EDGE px,
 * WebP with its transparency, no metadata. Also used for the wine picture a
 * contribution carries (services/registryContributionOps). Null when the
 * bytes are not a JPEG, PNG or WebP, cannot be decoded, or do not fit.
 */
async function encodeRequestImage(input, { maxPixels } = {}) {
  try {
    if (!sniffImageFormat(input)) return null;
    const sharp = require('sharp');
    const { MAX_PIXELS } = require('./imageSanitizer');
    const out = await sharp(input, { limitInputPixels: maxPixels || MAX_PIXELS })
      .rotate()
      .resize({ width: REQUEST_IMAGE_EDGE, height: REQUEST_IMAGE_EDGE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .timeout({ seconds: ENCODE_TIMEOUT_SECONDS })
      .toBuffer();
    const url = `data:image/webp;base64,${out.toString('base64')}`;
    return url.length <= INLINE_REQUEST_IMAGE_MAX ? url : null;
  } catch {
    return null;
  }
}

const base64Of = (dataUrl) => dataUrl.slice(dataUrl.indexOf(',') + 1);

/** An inline photo (a data URL) re-encoded by encodeRequestImage. */
async function cleanRequestImage(dataUrl, opts) {
  return encodeRequestImage(Buffer.from(base64Of(dataUrl), 'base64'), opts);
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
 * The cheap check on a photo that arrives through a Bridge or app key
 * (routes/bridgeV1.js POST /requests and /contributions), made before the
 * quota is spent and before anything is decoded. Returns { ok: false } for a
 * value no intake could take as a photo: not text, an inline image over the
 * cap, or one whose bytes are not a JPEG, PNG or WebP. Otherwise
 * { ok: true, image, inline }: the value trimmed (as the intake services trim
 * it, so the inline test sees what they will store), and whether it still has
 * to go through cleanInboundImage. A link or an upload path is left for the
 * intake services to validate as they always do.
 */
function checkInboundImage(image) {
  if (image == null || image === '') return { ok: true, image, inline: false };
  if (typeof image !== 'string') return { ok: false };
  const value = image.trim();
  if (!INLINE_ANY_IMAGE.test(value)) return { ok: true, image: value, inline: false };
  if (value.length > INLINE_REQUEST_IMAGE_MAX) return { ok: false };
  const head = Buffer.from(base64Of(value).slice(0, 32), 'base64');
  return sniffImageFormat(head) ? { ok: true, image: value, inline: true } : { ok: false };
}

/**
 * An inline photo that passed checkInboundImage, re-encoded so only its
 * pixels are stored (no EXIF, no GPS), under the lower inbound pixel ceiling.
 * Null when it cannot be decoded.
 */
async function cleanInboundImage(dataUrl) {
  return cleanRequestImage(dataUrl, { maxPixels: INBOUND_MAX_PIXELS });
}

module.exports = {
  encodeRequestImage, cleanRequestImage, outgoingRequestImage, checkInboundImage, cleanInboundImage, sniffImageFormat,
  INLINE_REQUEST_IMAGE, INLINE_REQUEST_IMAGE_MAX, REQUEST_IMAGE_EDGE, INBOUND_MAX_PIXELS,
};
