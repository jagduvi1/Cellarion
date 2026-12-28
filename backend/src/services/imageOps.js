/**
 * Bottle-image ingestion — ONE implementation for every surface (the REST
 * upload route in routes/images.js, the MCP attach_bottle_image tool and the
 * photos an import brings in, services/importPhotos), so validation,
 * sanitisation, per-bottle caps, persistence and the background-removal
 * hand-off can never drift (same rule as bottleOps/rackOps/journalOps).
 *
 * The pipeline takes a BUFFER (REST reads multer's temp file into one; MCP
 * decodes base64 or a guarded URL download, as the import does): sanitizeImageBuffer validates it
 * decodes, is a supported format (jpeg/png/webp), is within the pixel bomb
 * cap, and re-encodes with metadata (EXIF/GPS) stripped — fail closed. The
 * CLEAN bytes are what get persisted under a fresh random name; caller input
 * never lands on disk verbatim.
 *
 * Access is the CALLER's job (house style): `bottle`, when given, must already
 * be access-checked to editor+.
 */
const path = require('path');
const { writeFileAtomic } = require('../utils/atomicWrite');
const crypto = require('crypto');
const BottleImage = require('../models/BottleImage');
const { ORIGINALS_DIR, SCANS_DIR } = require('../config/upload');
const { LABEL_PHOTO_URL } = require('../utils/labelPhotoAddress');
const { sanitizeImageBuffer, detectImageFormat } = require('./imageSanitizer');
const { processImage, hashImageBytes } = require('./imageProcessor');
const { encodeKeptPhoto, KEPT_EXTENSION } = require('./photoFormat');
const { stripHtml } = require('../utils/sanitize');
const { photoVintage } = require('../utils/imageVintage');

const MAX_IMAGES_PER_BOTTLE = 20;
const EXT_FOR = { jpeg: 'jpg', png: 'png', webp: 'webp' };
const INLINE_IMAGE = /^data:image\/(?:png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=]+)$/;

/**
 * The bytes of an inline `data:image/…;base64,` reference (a photo attached to
 * a wine request, or a wine picture stored inline before pictures became
 * files), or null for anything else. Not validated here: they go through
 * ingestBottleImage like any upload.
 */
function decodeInlineImage(value) {
  const m = typeof value === 'string' ? value.match(INLINE_IMAGE) : null;
  if (!m) return null;
  const buffer = Buffer.from(m[1], 'base64');
  return buffer.length ? buffer : null;
}

/**
 * Image credits (attribution on wine-library photos) are ADMIN-only, on every
 * surface. The gate lives HERE — in the shared pipeline, not in each caller —
 * so REST and MCP cannot drift: a non-admin's credit is silently dropped, an
 * admin's is HTML-stripped and capped, exactly like the web upload always did.
 */
function sanitizeCredit(credit, userRoles) {
  const isAdmin = Array.isArray(userRoles) && userRoles.includes('admin');
  if (!isAdmin || !credit || typeof credit !== 'string') return null;
  return stripHtml(credit).trim().slice(0, 200) || null;
}

/**
 * Validate, sanitise and persist one image buffer for a bottle (and/or a
 * registry wine), create its BottleImage row and kick off background removal.
 *
 * @param {object} opts
 * @param {Buffer}  opts.buffer            raw image bytes (≤ the caller's cap)
 * @param {string}  opts.userId            uploader
 * @param {string[]} [opts.userRoles]      uploader's roles — credit only sticks for admins
 * @param {object}  [opts.bottle]          access-checked bottle doc (editor+)
 * @param {string}  [opts.wineDefinitionId] pre-validated registry wine id
 * @param {string}  [opts.credit]          RAW credit — gated + sanitised here (admin-only)
 * @param {{ side?: 'front'|'back' }} [opts.publish]  an ADMIN-approved photo: the row is born
 *   approved + public, reviewed by the uploader, BEFORE background removal is
 *   kicked off. The worker keeps an already-approved row approved; a row
 *   approved after the hand-off raced it and usually ended 'processed' —
 *   invisible in every gallery.
 * @param {'web'|'mcp'|'import'} [opts.via='web']   the surface, named in the audit row ('import' writes none per photo)
 * @param {object}  req                    for downstream audit attribution
 * @returns {{ image }} | {{ error: { status, message } }}
 */
async function ingestBottleImage({ buffer, userId, userRoles = [], bottle = null, wineDefinitionId = null, credit = null, keepBackground = false, publish = null, via = 'web' }, req) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { error: { status: 400, message: 'No image data provided' } };
  }

  if (bottle) {
    const imageCount = await BottleImage.countDocuments({ bottle: bottle._id });
    if (imageCount >= MAX_IMAGES_PER_BOTTLE) {
      return { error: { status: 400, code: 'photo_limit', message: `Maximum of ${MAX_IMAGES_PER_BOTTLE} images per bottle reached` } };
    }
  }

  // Decode + validate + strip metadata in one fail-closed step. The returned
  // buffer preserves the DECODED format, so sniff that (never a client claim)
  // for the stored extension.
  let clean;
  try {
    clean = await sanitizeImageBuffer(buffer);
  } catch (err) {
    return { error: { status: 400, message: 'Image could not be processed — it must be a JPEG, PNG or WebP within normal dimensions' } };
  }
  const format = detectImageFormat(clean);
  if (!format) {
    return { error: { status: 400, message: 'Image format could not be verified' } };
  }

  // keepBackground: the uploader opted out of background
  // removal — a label-only photo or a product shot, which rembg would cut up.
  // The original is then the kept image from the start: processedUrl points at
  // it so every consumer that prefers processedUrl (exports, the wine's
  // display image, the upload preview) works unchanged, and the row is
  // 'processed' immediately, so nothing polls for a job that never runs.
  // It is stored the way every kept photo is (services/photoFormat: WebP,
  // at most 2048 px) — the full frame is only needed as rembg's source.
  const keep = keepBackground === true;
  let stored = clean;
  let extension = EXT_FOR[format];
  if (keep) {
    try {
      stored = await encodeKeptPhoto(clean);
      extension = KEPT_EXTENSION;
    } catch {
      return { error: { status: 400, message: 'Image could not be processed — it must be a JPEG, PNG or WebP within normal dimensions' } };
    }
  }

  const filename = `${crypto.randomUUID()}.${extension}`;
  // Join against the fixed uploads dir with a server-generated basename — no
  // caller-controlled path segment exists. A disk failure (EACCES, ENOSPC) is
  // an INFRA fault, not the caller's — surface a clean 500 rather than letting
  // it throw out of the tool as a non-JSON crash.
  try {
    // Into a publicly served, immutably cached folder: never half-written.
    await writeFileAtomic(path.join(ORIGINALS_DIR, filename), stored);
  } catch (err) {
    console.error('[imageOps] failed to persist image:', err.message);
    return { error: { status: 500, message: 'Could not save the image right now — please try again later' } };
  }

  // Content hash of the stored bytes (export/re-import dedup). Best-effort —
  // a hash failure must never block the upload.
  let contentHash = null;
  try { contentHash = hashImageBytes(stored); } catch { /* non-fatal */ }

  const originalUrl = `/api/uploads/originals/${filename}`;
  let image = new BottleImage({
    bottle: bottle ? bottle._id : null,
    wineDefinition: wineDefinitionId || null,
    // A photo is of one bottle, so it is of that bottle's vintage.
    vintage: bottle ? photoVintage(bottle.vintage) : null,
    uploadedBy: userId,
    originalUrl,
    processedUrl: keep ? originalUrl : null,
    status: keep ? 'processed' : 'uploaded',
    keepBackground: keep,
    credit: sanitizeCredit(credit, userRoles),
    contentHash,
    // Published at birth (see `publish` above): approved before the worker
    // can read the row, so its settled status stays 'approved'.
    ...(publish ? {
      status: 'approved',
      visibility: 'public',
      side: publish.side === 'back' ? 'back' : 'front',
      reviewedBy: userId,
      reviewedAt: new Date(),
    } : {}),
  });
  await image.save();
  // A keep-background photo is ready as uploaded: on a server that does not
  // review photos it is published now (others, once background removal ends),
  // and the caller is answered with the photo as published.
  if (keep && !publish && await require('./trustedContributions').approvePhotoIfTrusted(image._id, req)) {
    image = (await BottleImage.findById(image._id)) || image;
  }

  // One attach row per photo put on a bottle: the admin flows that publish a
  // registry picture write their own row, a photo uploaded before its bottle
  // exists is audited when it is linked, and an import writes ONE
  // 'import.photos' row for its batch (services/importPhotos) rather than a
  // row per photo, which would push the rest of the cellar's history off its
  // activity page.
  if (bottle && via !== 'import') {
    const { logAudit } = require('./audit');
    logAudit(req, 'image.attach', { type: 'bottle', id: bottle._id, cellarId: bottle.cellar },
      { via, imageId: String(image._id) });
  }

  // Fire-and-forget background removal (rembg) — same hand-off as the route.
  if (!keep) {
    processImage(image._id).catch((err) => console.error('Background processing error:', err.message));
  }

  return { image };
}

/**
 * Admin surface: ingest an image and make it the wine's OFFICIAL photo in one
 * step — pre-approved (public), replacing any prior official image, with the
 * credit stored on both the image and the wine. ONE implementation for the
 * admin REST route and the admin MCP tool, mirroring what
 * routes/admin/images.js approve does for user uploads. Background removal
 * still needs the source at this point, so the original stays for now;
 * imageProcessor's post-process hook upgrades wine.image to the clean version
 * when it's ready and then discards the original (discardOriginal).
 *
 * Caller must have verified the wine exists and the actor is an admin
 * (userRoles is still forwarded so the shared credit gate applies uniformly).
 */
async function attachOfficialWineImage({ buffer, wineDefinitionId, credit = null, userId, userRoles = [], keepBackground = false }, req) {
  const ingest = await ingestBottleImage({ buffer, userId, userRoles, wineDefinitionId, credit, keepBackground }, req);
  if (ingest.error) return ingest;
  const image = ingest.image;

  await BottleImage.updateMany(
    { wineDefinition: wineDefinitionId, assignedToWine: true },
    { assignedToWine: false }
  );
  image.status = 'approved';
  image.visibility = 'public';
  image.reviewedBy = userId;
  image.reviewedAt = new Date();
  image.assignedToWine = true;
  await image.save();

  const WineDefinition = require('../models/WineDefinition');
  await WineDefinition.findByIdAndUpdate(wineDefinitionId, {
    image: image.processedUrl || image.originalUrl,
    // The GATED credit from the shared pipeline — never the raw caller input.
    imageCredit: image.credit,
    // Atomic writes skip the save hook that stamps updatedAt, and the Bridge's
    // change check reads only updatedAt.
    updatedAt: new Date(),
  });
  require('./search').indexWine(wineDefinitionId);

  return { image };
}

/**
 * Persist the ORIGINAL frame a label scan was run on, so a curator working the
 * pending-identity queue can read the label instead of guessing from three
 * broken strings. Bytes that live only in the request handler are
 * garbage-collected with it, and an unreadable label then leaves an
 * unfixable registry row.
 *
 * Deliberately NOT ingestBottleImage: no per-bottle cap applies (there is no
 * bottle), no background removal is kicked off (the scan flow already ran one
 * on a copy, and a curator wants the untouched frame), and the row is born
 * private + kind:'label-scan' so it can never reach a gallery or a wine image.
 * The file goes to a folder of its own, which opens only to an address made for
 * somebody who may see the photo (utils/labelPhotoAddress).
 *
 * The buffer must ALREADY be sanitised (the scan route's sanitizeImageBuffer
 * output — decoded, pixel-capped, EXIF/GPS stripped): this function persists
 * what it is given, so passing raw client bytes here would be a bug.
 *
 * Best-effort by contract: a failure returns null and the caller carries on —
 * losing the scan copy must never fail the user's scan.
 *
 * @param {ObjectId} [wineDefinition] the wine it is the label of, when that is
 *   known already (services/apiWineTell); a scan is given its wine at the commit
 * @param {'front'|'back'} [side='front'] which face of the bottle this frame
 *   shows. Only the back-label rescue scan passes 'back'; everything else is a
 *   front label and the default keeps every existing caller correct. Stored so
 *   a curator shown two photos is told which is which — same data category,
 *   same retention, same sweeps either way.
 * @returns {Promise<object|null>} the BottleImage doc, or null
 */
async function persistLabelScan({ buffer, userId, side = 'front', wineDefinition = null }) {
  try {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return null;
    const format = detectImageFormat(buffer);
    if (!format) return null;
    const filename = `${crypto.randomUUID()}.${EXT_FOR[format]}`;
    await writeFileAtomic(path.join(SCANS_DIR, filename), buffer);
    let contentHash = null;
    try { contentHash = hashImageBytes(buffer); } catch { /* non-fatal */ }
    const image = new BottleImage({
      bottle: null,
      wineDefinition,           // a scan's: set at commit, by services/wineCommit
      uploadedBy: userId,
      originalUrl: LABEL_PHOTO_URL + filename,
      status: 'uploaded',
      visibility: 'private',
      kind: 'label-scan',
      side: side === 'back' ? 'back' : 'front',
      contentHash,
    });
    await image.save();
    return image;
  } catch (err) {
    console.warn('[imageOps] label-scan persist failed (non-fatal):', err.message);
    return null;
  }
}

/**
 * Choose which photo a bottle shows by default — ONE implementation for
 * PUT /api/bottles/:id/default-image and the MCP set_bottle_default_image
 * tool. `imageId` null/'' clears the choice. A photo qualifies when it belongs
 * to this bottle, or is a published picture of the bottle's wine (the same
 * candidates the web picker offers). `bottle` is an access-checked document.
 * A change is audited here ('image.default'), once for both surfaces; `req`
 * names the actor. Choosing the photo that already is the default writes no row.
 * Returns { error } | { bottle, prev } (prev = the previous default image id).
 */
async function setBottleDefaultImage(bottle, imageId, req) {
  const mongoose = require('mongoose');
  const { logAudit } = require('./audit');
  const prev = bottle.defaultImage ? String(bottle.defaultImage) : null;
  const audit = (now) => {
    if (now === prev) return;
    logAudit(req, 'image.default', { type: 'bottle', id: bottle._id, cellarId: bottle.cellar },
      { imageId: now, prev });
  };
  if (!imageId) {
    bottle.defaultImage = null;
    await bottle.save();
    audit(null);
    return { bottle, prev };
  }
  // Cast the caller's id before it touches the query (a junk string would
  // throw a CastError; the cast also clears user-input-in-query taint).
  if (!mongoose.isValidObjectId(imageId)) {
    return { error: { status: 400, message: 'Invalid image ID' } };
  }
  const imageOid = new mongoose.Types.ObjectId(String(imageId));
  // The wine clause only when the bottle HAS a wine: BottleImage.wineDefinition
  // defaults to null, so for a bottle waiting on a request it would match ANY
  // approved unattached image.
  const orClauses = [{ bottle: bottle._id }];
  if (bottle.wineDefinition) {
    const wineId = bottle.wineDefinition._id || bottle.wineDefinition;
    orClauses.push({ wineDefinition: wineId, status: 'approved', visibility: 'public' });
  }
  const image = await BottleImage.findOne({ _id: imageOid, $or: orClauses });
  if (!image) {
    return { error: { status: 404, message: 'Image not found or not associated with this bottle' } };
  }
  bottle.defaultImage = image._id;
  await bottle.save();
  audit(String(image._id));
  return { bottle, prev };
}

/**
 * The uploader deletes their own, still-personal photo — ONE implementation
 * for DELETE /api/images/:id and the MCP delete_bottle_image tool. Someone
 * else's photo is reported as not found (its existence is not confirmed); a
 * photo that has become the wine's registry picture is refused, because other
 * people's pages show it (report it instead). Every reference is cleared
 * before the files go, so nothing renders a hole. Not reversible.
 * Returns { error } | { image } (the deleted row, lean-ish, for audit/answers).
 */
async function deleteOwnImage(imageId, userId, req) {
  const Bottle = require('../models/Bottle');
  const { logAudit } = require('./audit');
  const image = await BottleImage.findById(imageId);
  if (!image || String(image.uploadedBy) !== String(userId)) {
    return { error: { status: 404, message: 'Image not found' } };
  }
  if (image.assignedToWine) {
    return {
      error: {
        status: 409,
        code: 'assigned_to_wine',
        message: 'This photo is being used as the wine\'s picture in the shared registry, so removing it would change the wine page for everyone. Report it instead and an admin will take it down.',
      },
    };
  }

  await Bottle.updateMany({ defaultImage: image._id }, { $set: { defaultImage: null } });
  if (image.wineDefinition) {
    const WineDefinition = require('../models/WineDefinition');
    await WineDefinition.updateOne(
      { _id: image.wineDefinition, scanImage: image._id }, { $set: { scanImage: null } }
    );
    await WineDefinition.updateOne(
      { _id: image.wineDefinition, scanImageBack: image._id }, { $set: { scanImageBack: null } }
    );
  }

  const { unlinkImageFiles } = require('./imageProcessor');
  try { await unlinkImageFiles(image); } catch (err) {
    // The row is what makes the photo reachable; a stranded file is a
    // janitorial problem, not a reason to tell the user it is still there.
    console.warn('[images] unlink failed during user delete (continuing):', err.message);
  }
  await BottleImage.deleteOne({ _id: image._id });

  logAudit(req, 'image.delete', { type: 'image', id: image._id },
    { kind: image.kind, visibility: image.visibility, status: image.status, byOwner: true });
  return { image };
}

module.exports = {
  ingestBottleImage, attachOfficialWineImage, persistLabelScan, decodeInlineImage, MAX_IMAGES_PER_BOTTLE,
  setBottleDefaultImage, deleteOwnImage,
};
