/**
 * The format of an image, read from its first bytes and nothing else.
 *
 * sharp chooses its decoder from the content of the bytes, never from a
 * declared type or a file name. So every path that gives sharp bytes it did
 * not produce itself (an upload, an API or MCP client, a fetched URL, an
 * archive, a stored inline image, a file in the uploads folder) asks here
 * first, names the formats it takes, and answers with its own error for
 * anything else before sharp is called.
 *
 * For every format a path may take (JPEG, PNG, WebP, GIF, HEIF) the signature
 * is at least as strict as the one sharp's own loader answers to, and no two
 * signatures can match the same bytes. sharp then opens the bytes with that
 * format's loader; a JPEG that carries a gain map goes to its Ultra HDR
 * loader, which answers to the same first bytes. TIFF is named only so that a
 * path can say what it refuses.
 */

const fs = require('fs');

// The formats a photo may have on every path that keeps or shows one.
const PHOTO_FORMATS = Object.freeze(['jpeg', 'png', 'webp']);

const HEADER_BYTES = 12;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Classic TIFF and BigTIFF, in either byte order.
const TIFF_STARTS = new Set([0x49492a00, 0x4d4d002a, 0x49492b00, 0x4d4d002b]);
// The ISO media brands that are a HEIF picture (HEIC and AVIF among them).
const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1', 'avif']);
// A HEIF file opens with its file-type box: the box length, 'ftyp', the brand.
const HEIF_MAX_FIRST_BOX = 2048;

/**
 * The format the first bytes name: 'jpeg', 'png', 'webp', 'gif', 'tiff',
 * 'heif', or null for anything else (text formats such as SVG included) and
 * for what is not a Buffer. Naming a format is not accepting it: that is the
 * caller's list (acceptedImageFormat).
 */
function imageFormatOf(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < HEADER_BYTES) return null;
  const tag = (from, to) => bytes.toString('latin1', from, to);
  if (bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return 'png';
  if (tag(0, 4) === 'RIFF' && tag(8, 12) === 'WEBP') return 'webp';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (tag(0, 4) === 'GIF8') return 'gif';
  const start = bytes.readUInt32BE(0);
  if (TIFF_STARTS.has(start)) return 'tiff';
  if (start <= HEIF_MAX_FIRST_BOX && start % 4 === 0 && tag(4, 8) === 'ftyp' && HEIF_BRANDS.has(tag(8, 12))) return 'heif';
  return null;
}

/**
 * The format of `bytes` when it is one of `accepted` (default: the three
 * photo formats), else null. The check to make before sharp is given bytes
 * from outside; nothing is decoded here.
 */
function acceptedImageFormat(bytes, accepted = PHOTO_FORMATS) {
  const format = imageFormatOf(bytes);
  return format && accepted.includes(format) ? format : null;
}

/**
 * acceptedImageFormat for a stored file, from its first bytes alone: the
 * check to make before sharp is given a path. Rejects when the file cannot
 * be opened.
 */
async function acceptedFileFormat(filePath, accepted = PHOTO_FORMATS) {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEADER_BYTES), 0, HEADER_BYTES, 0);
    return acceptedImageFormat(buffer.subarray(0, bytesRead), accepted);
  } finally {
    await handle.close();
  }
}

module.exports = { imageFormatOf, acceptedImageFormat, acceptedFileFormat, PHOTO_FORMATS };
