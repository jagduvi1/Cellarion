// One image reference → the bytes an MCP image content block carries.
//
// Two tools hand pixels to a model: the sommelier's get_pending_wine_images
// (label frames for curation) and get_photo (photo URLs are no use to an MCP
// client — Claude's fetch refuses URLs that arrive in tool results, and the
// uploads sit behind the app anyway). Both must downscale the same way, so the rule lives here once:
// auto-rotate, fit inside MAX_EDGE, white where the background was removed (a
// JPEG has no see-through, and on the black it would get instead a dark bottle
// loses its outline), JPEG at a quality a label stays legible at. The caller
// decides WHICH reference it may show; this only renders it.
//
// sharp is already a backend dependency (services/imageSanitizer).
const { safeUploadPath } = require('./imageProcessor');
const { acceptedImageFormat, PHOTO_FORMATS } = require('../utils/imageFormat');

const IMAGE_MAX_EDGE = 1024;
const IMAGE_QUALITY = 82;
const UPLOAD_PREFIX = '/api/uploads/';
const DATA_URI = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i;
// What a stored reference may hold: a photo file, or an inline image, which
// may also be a GIF (services/accountOps INLINE_IMAGE). Read from the first
// bytes before sharp is given them, for a file as for an inline image: the
// upload path can name any file under the uploads folder.
const RENDERED_FORMATS = [...PHOTO_FORMATS, 'gif'];

/** Where the bytes of a stored reference come from, or null when nowhere we serve. */
function imageSource(ref) {
  if (!ref || typeof ref !== 'string') return null;
  if (ref.startsWith(UPLOAD_PREFIX)) return { kind: 'upload', relative: ref.slice(UPLOAD_PREFIX.length) };
  if (DATA_URI.test(ref)) return { kind: 'inline' };
  if (/^https?:\/\//i.test(ref)) return { kind: 'external', url: ref };
  return null;
}

// Frames drawn over a w × h picture, as an SVG layer of the same size. `frames`:
// { box: { x, y, w, h } (fractions), color, dashed }.
function framesSvg(frames, w, h) {
  const stroke = Math.max(2, Math.round(Math.max(w, h) / 250));
  const rects = frames.map(({ box, color, dashed }) => {
    const x = box.x * w + stroke / 2;
    const y = box.y * h + stroke / 2;
    const width = Math.max(1, box.w * w - stroke);
    const height = Math.max(1, box.h * h - stroke);
    return `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="none" stroke="${color}" stroke-width="${stroke}"${dashed ? ` stroke-dasharray="${stroke * 4} ${stroke * 3}"` : ''}/>`;
  });
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${rects.join('')}</svg>`);
}

/**
 * Render a stored image reference (an /api/uploads/ path or an inline data:
 * image) as a downscaled JPEG. `frames` (framesSvg) are drawn on it.
 * Returns { data (base64), mimeType, bytes } or
 * null when the reference is not something this server holds bytes for — an
 * external https URL, an empty field. Throws on an unreadable file, on
 * bytes that are not one of RENDERED_FORMATS, or on a malformed image, so the
 * caller can answer `unavailable` honestly.
 */
async function renderImage(ref, { maxEdge = IMAGE_MAX_EDGE, quality = IMAGE_QUALITY, frames = [] } = {}) {
  const src = imageSource(ref);
  if (!src || src.kind === 'external') return null;
  let buf;
  if (src.kind === 'inline') {
    buf = Buffer.from(ref.match(DATA_URI)[2], 'base64');
  } else {
    // require('fs').promises rather than fs/promises: the image test suites
    // mock the 'fs' module, and the read has to go through that mock.
    buf = await require('fs').promises.readFile(safeUploadPath(src.relative));
  }
  if (!acceptedImageFormat(buf, RENDERED_FORMATS)) throw new Error('Not an image this server shows');
  const sharp = require('sharp');
  const sized = sharp(buf)
    .rotate()
    .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' });
  if (!frames.length) return jpegBlock(await sized.jpeg({ quality }).toBuffer());
  // The frames are laid over the picture at the size it ended up with.
  const { data, info } = await sized.png().toBuffer({ resolveWithObject: true });
  return jpegBlock(await sharp(data)
    .composite([{ input: framesSvg(frames, info.width, info.height), left: 0, top: 0 }])
    .jpeg({ quality })
    .toBuffer());
}

function jpegBlock(out) {
  return { data: out.toString('base64'), mimeType: 'image/jpeg', bytes: out.length };
}

module.exports = { renderImage, imageSource, IMAGE_MAX_EDGE, IMAGE_QUALITY };
