// Guard middleware for the public /api/uploads static mount: only image
// extensions are served.
//
// CACHING: the immutable long cache belongs to a file we ACTUALLY SERVED, so
// it is set by uploadsCacheHeaders below (passed to express.static's
// setHeaders), never by this guard. An image-looking path with no file behind
// it falls through to the 404 handler, and a one-year immutable header on
// that 404 lets Cloudflare cache it for a year with no purge available — a
// blog image or a bottle photo requested a moment before its file lands would
// stay missing. A miss is explicitly uncacheable.
//
// NOTE: this mount is INTENTIONALLY unauthenticated. Bottle images must load
// from plain <img src> tags (which cannot send Authorization headers), and
// filenames are unguessable random UUIDs. Do not add requireAuth here without
// also changing how the frontend renders images. The label photos are the
// exception: their folder opens only to an address that was made for somebody
// who may see the photo (utils/labelPhotoAddress).
const fs = require('fs');
const path = require('path');
const { opensLabelPhoto } = require('../utils/labelPhotoAddress');

const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];

const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
// A label photo is deleted when its purpose has ended, so no shared cache may
// keep it. The browser of the one who looks at it may, for an hour.
const LABEL_PHOTO_CACHE = 'private, max-age=3600';
// A picture of an add-on goes when the add-on does, or when an admin takes it down, and
// no cache can be told: so none keeps it for long.
const ADD_ON_CACHE = 'public, max-age=3600';
const CACHE_OF = Object.freeze({ scans: LABEL_PHOTO_CACHE, 'add-ons': ADD_ON_CACHE });

/** The folder a request is for and the rest of its path, as express.static will read them. */
function servedFrom(requestPath) {
  let decoded = requestPath;
  try { decoded = decodeURIComponent(requestPath); } catch { /* malformed: read raw */ }
  const [, folder, ...rest] = path.posix.normalize(decoded).split('/');
  return { folder: folder.toLowerCase(), file: rest.join('/') };
}

function uploadsGuard(req, res, next) {
  // Receipts kept during the receipt-scan beta (services/receiptArchive) share
  // the uploads volume but are private: never served, whatever the extension.
  // 404, not 403, so the folder's existence is not confirmed either.
  const { folder, file } = servedFrom(req.path);
  if (folder === 'receipts' || (folder === 'scans' && !opensLabelPhoto(file, req.query))) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).json({ error: 'Not found' });
  }
  const ext = path.extname(req.path).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    return res.status(403).json({ error: 'File type not allowed' });
  }
  // Uncacheable until a file is found: express.static replaces this on a hit
  // (uploadsCacheHeaders), and a miss keeps it, so no 404 is ever cached.
  res.setHeader('Cache-Control', 'no-store');
  next();
}

/**
 * express.static setHeaders hook: a file that really exists is immutable
 * (filenames are content-addressed or random UUIDs and never rewritten),
 * except a label photo, which only its viewer's browser may keep, and a picture of an
 * add-on, which is kept for an hour.
 */
function uploadsCacheHeaders(res, filePath) {
  res.setHeader('Cache-Control', CACHE_OF[path.basename(path.dirname(filePath))] || IMMUTABLE_CACHE);
}

// `/processed/x.png` or `/originals/x.jpg` — a kept photo's pre-WebP address.
const CONVERTED_PHOTO = /^\/(processed|originals)\/([A-Za-z0-9_-]+)\.(?:png|jpe?g)$/i;

/**
 * A photo converted to WebP (scripts/convert-photos-webp.js) keeps answering
 * at its old address, for good. Those addresses live on where Cellarion can't
 * rewrite them: other Cellarion servers that copied a registry wine over the
 * Bridge, Home Assistant, MCP clients, offline copies on phones, shared
 * links. Mounted AFTER express.static, so it runs only on a miss: `x.png`
 * that is gone is answered with `x.webp` from the same folder — the same
 * photo, never a different file — and anything else falls through to the
 * no-store 404.
 */
function createConvertedPhotoFallback({ uploadsRoot = '/app/uploads' } = {}) {
  return function convertedPhotoFallback(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const m = CONVERTED_PHOTO.exec(req.path);
    if (!m) return next();
    const webp = path.join(uploadsRoot, m[1], `${m[2]}.webp`);
    fs.promises.access(webp).then(() => {
      res.setHeader('Cache-Control', IMMUTABLE_CACHE);
      // cacheControl:false — send would otherwise replace ours with max-age=0.
      res.sendFile(webp, { cacheControl: false }, (err) => {
        if (err && !res.headersSent) {
          res.setHeader('Cache-Control', 'no-store');
          next();
        }
      });
    }, () => next());
  };
}

const convertedPhotoFallback = createConvertedPhotoFallback();

/**
 * A photo here may be shown on another site: a Cellarion install shows the
 * photos of the wines it copied over the Bridge straight from this address,
 * and an app on the Registry API shows a wine's photo next to it (Registry
 * Data Terms, section 2). helmet's default Cross-Origin-Resource-Policy,
 * same-origin, makes the browser block every such <img>, so this mount
 * answers cross-origin. It opens nothing a direct request could not read:
 * the mount is unauthenticated already (see the NOTE above).
 */
function allowCrossOriginEmbedding(req, res, next) {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
}

// A read of this public mount (a photo or its thumbnail) is not an API call
// and must not spend the per-IP API budget (app.js apiLimiter). One open cellar
// page loads dozens of thumbnails, and a Home Assistant install fetches every
// label photo from ONE address that also carries its polls, inventory reads
// and take-outs, so a large cellar could 429 the whole integration. Nothing
// here is expensive per request: a file read or a miss, and thumbnail renders
// are bounded on their own (services/thumbnails: 2 at once, a short queue,
// then 503, each thumbnail rendered once).
function isPublicUploadRead(req) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const p = req.originalUrl.split('?')[0];
  return p.startsWith('/api/uploads/');
}

module.exports = {
  allowCrossOriginEmbedding,
  isPublicUploadRead,
  uploadsGuard,
  uploadsCacheHeaders,
  createConvertedPhotoFallback,
  convertedPhotoFallback,
  ALLOWED_EXTENSIONS,
  IMMUTABLE_CACHE,
  LABEL_PHOTO_CACHE,
};
