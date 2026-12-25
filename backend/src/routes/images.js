const path = require('path');
const express = require('express');
const fs = require('fs');
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');
const { requireAuth, requireNonDemo } = require('../middleware/auth');
const liveWindowLimiter = require('../middleware/liveWindowLimiter');
const { upload, ORIGINALS_DIR } = require('../config/upload');
const BottleImage = require('../models/BottleImage');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const { rateLimitKey } = require('../utils/clientIp');
const { getCellarRole } = require('../utils/cellarAccess');
const { processImage } = require('../services/imageProcessor');
const { sanitizeImageBuffer } = require('../services/imageSanitizer');
const { ingestBottleImage } = require('../services/imageOps');
const { mayCurationReadScan, logCurationImageRead } = require('../services/labelScanAccess');
const { labelPhotoAddress } = require('../utils/labelPhotoAddress');
const { isValidId } = require('../utils/validation');
const { stripHtml } = require('../utils/sanitize');
const { photoVintage, vintageOfficialOrder } = require('../utils/imageVintage');
const rateLimitsConfig = require('../config/rateLimits');
const { logAudit } = require('../services/audit');
const { approvePhotoIfTrusted } = require('../services/trustedContributions');
const { labelView } = require('../services/labelCrop');
const { setPhotoLabel } = require('../services/labelCropOps');
const { setPhotoSide } = require('../services/photoSideOps');
const asyncHandler = require('../utils/asyncHandler');

/**
 * Safely remove an uploaded file, but only if it resides within the expected
 * upload directory.  This prevents path-traversal attacks where a crafted
 * filename could trick the server into deleting arbitrary files.
 */
function safeUnlink(filePath) {
  const resolved = path.resolve(filePath);
  const originalsPrefix = path.resolve(ORIGINALS_DIR) + path.sep;
  if (!resolved.startsWith(originalsPrefix)) {
    console.error('Refusing to delete file outside upload directory:', resolved);
    return;
  }
  fs.unlinkSync(resolved);
}

const MAX_IMAGES_PER_BOTTLE = 20;

// Rate limiter for background removal preview — 5 requests per minute per user
const bgRemovalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  keyGenerator: (req) => req.user?.id || rateLimitKey(req),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({ error: 'Too many background removal requests, please try again later' });
  }
});

// Adjusting a label crop renders a new crop file each time: 30 a minute per
// user is far more than a person dragging a box needs.
const labelCropLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: (req) => req.user?.id || rateLimitKey(req),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({ error: 'Too many label crop changes, please try again in a minute' });
  }
});

// Per-user upload cap on /upload. The per-bottle MAX_IMAGES_PER_BOTTLE limits
// per-resource growth, but doesn't stop a user creating bottles + uploading
// in a loop to fill the disk. Keyed on req.user.id (not IP) so an attacker
// rotating IPs can't bypass. Window and max are admin-tunable and read live.
const imageUploadLimiter = liveWindowLimiter({
  windowMs: () => rateLimitsConfig.get().imageUploadBurst.windowMs,
  max:      () => rateLimitsConfig.get().imageUploadBurst.max,
  keyGenerator: (req) => String(req.user?.id || ''),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: 'image-upload', userId: req.user?.id });
    res.status(429).json({ error: 'Too many image uploads. Please wait and try again later.' });
  }
});

// No format or dimension pre-check here: the /upload route hands the bytes
// to services/imageOps, whose sanitizeImageBuffer (imageSanitizer) reads the
// format from the first bytes, then decodes, validates and strips in one
// fail-CLOSED step. The per-request MAX_IMAGES_PER_BOTTLE cap lives here for
// the link-to-bottle route.

const router = express.Router();

// Wrap multer so its errors become 4xx instead of bubbling to the central
// handler, which returns 500 and masks the reason in production — the user
// gets zero indication their photo was too big or the wrong format. Same
// pattern as cellarImport.js's handleUpload.
function handleImageUpload(req, res, next) {
  upload.single('image')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Image too large (max 10 MB)' });
      return res.status(400).json({ error: err.message || 'Invalid image upload' });
    }
    next();
  });
}

// POST /api/images/upload - Upload image for a bottle or wine definition
// requireNonDemo: image upload writes a 10 MB original to disk and spawns a
// rembg background-removal job (memory-heavy, shared with real users' label
// scans). The demo is JSON-only / zero-compute by design, so uploads are off.
//
// Validation/sanitisation/persistence live in services/imageOps.js — ONE
// implementation shared with the MCP attach_bottle_image tool, so the two
// surfaces cannot drift. This route keeps multer (streaming disk upload) and
// the authorization checks; the shared pipeline takes the bytes from there.
// Note: sanitizeImageBuffer enforces the pixel cap FAIL-CLOSED (the previous
// file-header dimension check failed open on unreadable headers).
router.post('/upload', requireAuth, requireNonDemo, imageUploadLimiter, handleImageUpload, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }

    const { bottleId, wineDefinitionId, credit } = req.body;
    // Multipart field, so a string: "1" / "true" / "on" from the upload form's
    // "keep the background" checkbox (a label-only photo comes back cropped
    // from rembg, which expects a whole bottle).
    const keepBackground = ['1', 'true', 'on'].includes(String(req.body.keepBackground ?? '').trim().toLowerCase());

    // Verify bottle ownership if bottleId is provided (access is the route's
    // job; the per-bottle image cap lives in the shared pipeline).
    let bottle = null;
    if (bottleId) {
      if (!mongoose.Types.ObjectId.isValid(bottleId)) {
        safeUnlink(req.file.path);
        return res.status(400).json({ error: 'Invalid bottleId' });
      }
      bottle = await Bottle.findById(bottleId);
      if (!bottle) {
        safeUnlink(req.file.path);
        return res.status(404).json({ error: 'Bottle not found' });
      }
      // Same rule as middleware/bottleAccess: a soft-deleted cellar and a
      // caller with no role both read as a missing bottle; only a viewer,
      // who can see the bottle, is told they may not add to it.
      const cellar = await Cellar.findById(bottle.cellar);
      const cellarRole = cellar && !cellar.deletedAt ? getCellarRole(cellar, req.user.id) : null;
      if (!cellarRole) {
        safeUnlink(req.file.path);
        return res.status(404).json({ error: 'Bottle not found' });
      }
      if (cellarRole === 'viewer') {
        safeUnlink(req.file.path);
        return res.status(403).json({ error: 'Not authorized to upload images for this bottle' });
      }
    }

    if (wineDefinitionId && !mongoose.isValidObjectId(String(wineDefinitionId))) {
      safeUnlink(req.file.path);
      return res.status(400).json({ error: 'Invalid wine definition ID' });
    }

    // Hand the bytes to the shared pipeline and drop the multer temp — the
    // pipeline persists a sanitised re-encode under its own random name.
    let buffer;
    try {
      buffer = fs.readFileSync(req.file.path);
    } finally {
      safeUnlink(req.file.path);
    }
    const result = await ingestBottleImage({
      buffer,
      userId: req.user.id,
      // Credit is gated INSIDE the shared pipeline (admin-only + stripHtml) —
      // one implementation with the MCP attach tool, so the gate can't drift.
      userRoles: req.user.roles,
      bottle,
      wineDefinitionId: wineDefinitionId ? String(wineDefinitionId) : null,
      credit,
      keepBackground,
      // Named in the 'image.attach' audit row the pipeline writes for a bottle.
      via: 'web',
    }, req);
    if (result.error) {
      return res.status(result.error.status).json({ error: result.error.message });
    }

    res.status(201).json({ image: result.image });
  } catch (error) {
    console.error('Image upload error:', error);
    res.status(500).json({ error: 'Failed to upload image' });
  }
});

// GET /api/images/bottle/:bottleId - Get images for a bottle
const VINTAGE_GALLERY_BOTTLES = 500; // the vintage page's own cap (routes/cellars VINTAGE_PAGE_LIMIT)
router.get('/bottle/:bottleId', requireAuth, async (req, res) => {
  try {
    if (!isValidId(req.params.bottleId)) return res.status(400).json({ error: 'Invalid ID' });

    // Verify bottle access (owner or shared cellar viewer+); a soft-deleted
    // cellar's bottles are not found, as in middleware/bottleAccess.
    const bottle = await Bottle.findById(req.params.bottleId);
    if (!bottle) {
      return res.status(404).json({ error: 'Bottle not found' });
    }
    const cellar = await Cellar.findById(bottle.cellar);
    const cellarRole = cellar && !cellar.deletedAt ? getCellarRole(cellar, req.user.id) : null;
    if (!cellarRole) {
      return res.status(404).json({ error: 'Bottle not found' });
    }

    // Fetch bottle-specific images:
    // - Public approved images for everyone
    // - Private approved images only for the uploader
    // - Non-approved images only for the uploader
    // The uploader sees their own photos in every state EXCEPT rejected. The
    // reject route deletes the files and nulls both URLs, keeping only a
    // tombstone row — and a row with no URL is not a photo anyone can show.
    // Handing it back gives every client a photo it cannot render (the
    // frontend side is pinned in components/ImageCarousel.test.js).
    // ?scope=vintage (the vintage page): the photos of EVERY bottle of this
    // wine and vintage in this cellar, not just this one — a label photo
    // added through one bottle belongs to the vintage, and the page must not
    // lose it when that bottle is drunk or another one sorts first. Same
    // visibility rule per photo; the caller already has a role on the cellar,
    // so its sibling bottles are theirs to see.
    let bottleIds = null;
    if (req.query.scope === 'vintage' && bottle.wineDefinition) {
      const v = typeof bottle.vintage === 'string' && bottle.vintage.trim() ? bottle.vintage.trim() : 'NV';
      const siblings = await Bottle.find({
        cellar: bottle.cellar,
        wineDefinition: bottle.wineDefinition,
        vintage: v === 'NV' ? { $in: ['NV', '', null] } : v,
      }).select('_id').limit(VINTAGE_GALLERY_BOTTLES).lean();
      bottleIds = [...new Set([String(bottle._id), ...siblings.map((s) => String(s._id))])];
    }
    const bottleImages = await BottleImage.find({
      bottle: bottleIds ? { $in: bottleIds } : req.params.bottleId,
      $or: [
        { status: 'approved', visibility: 'public' },
        { uploadedBy: req.user.id, status: { $ne: 'rejected' } }
      ]
    }).sort({ createdAt: -1 });

    // Also fetch public approved wine-level images so the user can pick any as default
    let wineImages = [];
    if (bottle.wineDefinition) {
      const bottleImageIds = new Set(bottleImages.map(img => img._id.toString()));
      wineImages = await BottleImage.find({
        wineDefinition: bottle.wineDefinition,
        status: 'approved',
        visibility: 'public'
      }).sort({ assignedToWine: -1, createdAt: -1 });
      // Exclude any that are already in the bottle-specific list
      wineImages = wineImages.filter(img => !bottleImageIds.has(img._id.toString()));
      // Photos of THIS vintage first, led by the
      // vintage's official photo: the first wine-level slide is the one a
      // bottle without its own photo opens on, and a 2016 bottle should open
      // on a 2016 label when one exists. With none, the wine's official image
      // leads. Within each part the official-first, newest-first
      // order of the query holds.
      const thisVintage = photoVintage(bottle.vintage);
      if (thisVintage) {
        const same = wineImages.filter(img => img.vintage === thisVintage);
        const other = wineImages.filter(img => img.vintage !== thisVintage);
        // All rows here are this bottle's wine, so the rule is just the order.
        const official = [...same].sort(vintageOfficialOrder)[0] || null;
        wineImages = [...(official ? [official] : []), ...same.filter(img => img !== official), ...other];
      }
    }

    // The gallery is read by every cellar member, viewers
    // included, and returned whole documents — uploader, reviewer and reporter
    // identities of every public wine photo. The page needs the picture, its
    // credit and state, and whether the photo is the caller's own.
    const me = String(req.user.id);
    const publicImage = (doc) => {
      const o = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
      const { uploadedBy, reviewedBy, reviewedAt, reports, reportedAt, contentHash, retainUntil, label, labelChange, ...rest } = o;
      return { ...rest, label: labelView(label), mine: uploadedBy != null && String(uploadedBy) === me };
    };
    const images = [...bottleImages, ...wineImages].map(publicImage);

    // Sort default image first if the bottle has one set
    if (bottle.defaultImage) {
      const defaultId = bottle.defaultImage.toString();
      images.sort((a, b) => {
        const aIsDefault = a._id.toString() === defaultId ? -1 : 0;
        const bIsDefault = b._id.toString() === defaultId ? -1 : 0;
        return aIsDefault - bIsDefault;
      });
    }

    res.json({ images, defaultImageId: bottle.defaultImage || null });
  } catch (error) {
    console.error('Get bottle images error:', error);
    res.status(500).json({ error: 'Failed to get images' });
  }
});

// GET /api/images/wine/:wineDefinitionId - Get images for a wine definition
// ?all=true (admin only) includes all non-rejected images
router.get('/wine/:wineDefinitionId', requireAuth, async (req, res) => {
  try {
    if (!isValidId(req.params.wineDefinitionId)) return res.status(400).json({ error: 'Invalid ID' });

    const isAdmin = req.user.roles && req.user.roles.includes('admin');
    const showAll = req.query.all === 'true' && isAdmin;

    const filter = {
      wineDefinition: req.params.wineDefinitionId,
      // Belt-and-braces, matching the MCP twin of this query (mcp/tools/somm.js).
      // Label scans are the raw frames handed to the AI — private curator
      // evidence that DOES carry a wineDefinition, so it sits inside this
      // query's candidate set and is excluded only transitively by
      // status/visibility. Two contentHash-keyed promotion paths can flip a row
      // to approved+public without checking kind, and /api/uploads serves by
      // unguessable filename with no auth, so a scan that ever leaked here
      // would be permanently, anonymously fetchable. Exclude it by name.
      kind: { $ne: 'label-scan' },
      ...(showAll
        // The admin branch deliberately keeps private/unapproved rows, but
        // never label scans — admin/images.js already removes them from every
        // moderation surface and refuses to promote them.
        ? { status: { $ne: 'rejected' } }
        : { status: 'approved', visibility: 'public' })
    };

    // Non-admins get a projection. The full document carries uploadedBy,
    // reviewedBy, contentHash and the uploader's bottle id — and uploadedBy is
    // joinable to a name via GET /api/users/public/:id, so shipping it to every
    // user browsing a wine's photos attributes each one to a named account.
    // Admin surfaces still need the full row (duplicate detection uses
    // contentHash), so only the public branch is narrowed.
    const query = BottleImage.find(filter).sort({ assignedToWine: -1, createdAt: -1 });
    if (!showAll) query.select('_id processedUrl originalUrl credit assignedToWine status visibility kind side label createdAt');

    const images = await query;

    // The crop's place and address only: the finder's own fields stay inside.
    res.json({ images: showAll ? images : images.map((img) => ({ ...img.toJSON(), label: labelView(img.label) })) });
  } catch (error) {
    console.error('Get wine images error:', error);
    res.status(500).json({ error: 'Failed to get images' });
  }
});

// GET /api/images/:id - Get single image by ID (for polling processing status)
router.get('/:id', requireAuth, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });

    const image = await BottleImage.findById(req.params.id);
    if (!image) {
      return res.status(404).json({ error: 'Image not found' });
    }

    let authorized = false;

    // User uploaded the image
    if (image.uploadedBy.toString() === req.user.id) {
      authorized = true;
    }

    // Image is approved AND public (visible to all authenticated users). An
    // approved-but-private image stays restricted to its uploader / bottle-owner
    // / cellar members handled below — matches the list endpoints, which gate on
    // { status: 'approved', visibility: 'public' }.
    if (!authorized && image.status === 'approved' && image.visibility === 'public') {
      authorized = true;
    }

    // Curation: a sommelier/admin working the pending-identity queue must be
    // able to fetch the label scan and the owner's bottle photos of a wine
    // whose identity they are being asked to complete — that is the entire
    // point of keeping the scan. Deliberately the SMALLEST possible widening:
    // only somm/admin, and only for an image tied to a wine that is still
    // pending (or the label scan itself, which exists for no other purpose and
    // is never public). It does NOT open ordinary users' bottle galleries to
    // curators. The bytes are served without a sign-in, a label scan's only to
    // the address this answer holds (utils/labelPhotoAddress), so this is the
    // one gate that matters.
    let curationRead = false;
    let curationWineId = null;
    if (!authorized && (req.user.roles?.includes('somm') || req.user.roles?.includes('admin'))) {
      if (image.kind === 'label-scan') {
        // PURPOSE-BOUND, not blanket. A label scan is curation evidence while
        // its wine is pending AND for the grace window after it promotes — so a
        // wrong completion can still be corrected against the label, which is
        // the whole reason the scan outlives the queue at all. Outside that it
        // is an ordinary private photo of a wine nobody has been asked to
        // identify, which no somm token may read. One definition, shared with
        // the MCP tool (services/labelScanAccess).
        const WineDefinition = require('../models/WineDefinition');
        const scanWine = image.wineDefinition
          ? await WineDefinition.findById(image.wineDefinition).select('pendingIdentity draft').lean()
          : null;
        authorized = mayCurationReadScan(scanWine, image);
        curationRead = authorized;
      } else {
        // The photo may name the wine directly, or only the bottle it hangs
        // off (the plain AddBottle upload path) — resolve both.
        let wineId = image.wineDefinition;
        if (!wineId && image.bottle) {
          const b = await Bottle.findById(image.bottle).select('wineDefinition').lean();
          wineId = b?.wineDefinition || null;
        }
        const WineDefinition = require('../models/WineDefinition');
        // A private draft is pending too, but its photos are not curation
        // evidence — nobody has been asked to identify it.
        if (wineId && await WineDefinition.exists({ _id: wineId, pendingIdentity: true, draft: { $ne: true } })) {
          authorized = true;
          curationRead = true;
          curationWineId = wineId;
        }
      }
    }
    // A curator reading somebody's private photo or label scan leaves a
    // record — same helper and action as the MCP twin.
    if (curationRead) {
      logCurationImageRead(req, {
        wineId: curationWineId || image.wineDefinition || null,
        imageIds: [image._id],
        privateCount: image.visibility !== 'public' ? 1 : 0,
        scanCount: image.kind === 'label-scan' ? 1 : 0,
        via: 'rest',
      });
    }

    // User owns the bottle this image is attached to, or has cellar access
    if (!authorized && image.bottle) {
      const bottle = await Bottle.findById(image.bottle);
      if (bottle && bottle.user.toString() === req.user.id) {
        authorized = true;
      }
      if (!authorized && bottle && bottle.cellar) {
        const cellar = await Cellar.findById(bottle.cellar);
        // Membership of a soft-deleted cellar grants nothing until it is restored.
        if (cellar && !cellar.deletedAt && getCellarRole(cellar, req.user.id)) {
          authorized = true;
        }
      }
    }

    if (!authorized) {
      return res.status(404).json({ error: 'Image not found' });
    }

    // PROJECT the response. Returning the whole document handed
    // back uploadedBy — and the somm/admin branch above exists precisely so a
    // curator can read a stranger's label scan, which the pending-wine queue
    // goes to deliberate lengths to keep ANONYMOUS (services/pendingWineOps).
    // Sending the uploader's id with the bytes undid that in one line. These
    // are the fields the client polls for.
    res.json({
      image: {
        _id: image._id,
        kind: image.kind || 'bottle',
        status: image.status,
        visibility: image.visibility,
        originalUrl: labelPhotoAddress(image.originalUrl),
        processedUrl: image.processedUrl,
        bottle: image.bottle,
        wineDefinition: image.wineDefinition,
        assignedToWine: image.assignedToWine,
        credit: image.credit,
        label: labelView(image.label),
        createdAt: image.createdAt,
        updatedAt: image.updatedAt,
      },
    });
  } catch (error) {
    console.error('Get image error:', error);
    res.status(500).json({ error: 'Failed to get image' });
  }
});

// POST /api/images/remove-bg-preview - Remove background from a base64 image (no DB storage)
router.post('/remove-bg-preview', requireAuth, requireNonDemo, bgRemovalLimiter, async (req, res) => {
  try {
    const { image } = req.body;
    if (!image || typeof image !== 'string') {
      return res.status(400).json({ error: 'image (base64 data URL) is required' });
    }

    // Strip data URL prefix and decode — only allow known image MIME types
    const mimeMatch = image.match(/^data:image\/(jpeg|png|webp);base64,/);
    if (!mimeMatch) {
      return res.status(400).json({ error: 'image must be a base64 data URL with MIME type image/jpeg, image/png, or image/webp' });
    }
    const base64Data = image.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');

    // Fail-closed pixel/format guard + metadata strip before handing the image
    // to the single-worker rembg service. Without it a small compressed payload
    // can decode to a 100M+ pixel "decompression bomb" that ties up rembg for
    // the full timeout (DoS). Mirrors the /upload path, which sanitises on disk.
    let safeBuffer;
    try {
      safeBuffer = await sanitizeImageBuffer(buffer);
    } catch {
      return res.status(400).json({ error: 'Image is too large or not a valid JPEG, PNG, or WebP' });
    }

    const REMBG_URL = process.env.REMBG_URL || 'http://rembg:5000';
    const formData = new FormData();
    const blob = new Blob([safeBuffer], { type: 'image/jpeg' });
    formData.append('image', blob, 'input.jpg');

    const response = await fetch(`${REMBG_URL}/remove-bg`, {
      method: 'POST',
      body: formData,
      signal: AbortSignal.timeout(120000)
    });

    if (!response.ok) {
      return res.status(502).json({ error: 'Background removal service failed' });
    }

    const resultBuffer = Buffer.from(await response.arrayBuffer());
    const processedBase64 = `data:image/png;base64,${resultBuffer.toString('base64')}`;

    res.json({ processedImage: processedBase64 });
  } catch (error) {
    console.error('BG preview removal error:', error.message);
    res.status(500).json({ error: 'Failed to remove background' });
  }
});

// POST /api/images/link-to-bottle - Link uploaded images to a bottle after creation
router.post('/link-to-bottle', requireAuth, async (req, res) => {
  try {
    const { bottleId, imageIds } = req.body;

    if (!bottleId || !imageIds || !Array.isArray(imageIds)) {
      return res.status(400).json({ error: 'bottleId and imageIds array are required' });
    }
    if (imageIds.length > MAX_IMAGES_PER_BOTTLE) {
      return res.status(400).json({ error: `Maximum of ${MAX_IMAGES_PER_BOTTLE} images per bottle` });
    }
    if (!isValidId(bottleId) || !imageIds.every(id => isValidId(id))) {
      return res.status(400).json({ error: 'Invalid ID' });
    }

    // Verify cellar access — bottles are owned by the cellar owner, so shared-cellar
    // editors must be allowed to link the images they uploaded (mirrors /upload,
    // including its 404 for a soft-deleted cellar or a caller with no role).
    const bottle = await Bottle.findById(bottleId);
    if (!bottle) {
      return res.status(404).json({ error: 'Bottle not found' });
    }
    const cellar = await Cellar.findById(bottle.cellar);
    const cellarRole = cellar && !cellar.deletedAt ? getCellarRole(cellar, req.user.id) : null;
    if (!cellarRole) {
      return res.status(404).json({ error: 'Bottle not found' });
    }
    if (cellarRole === 'viewer') {
      return res.status(403).json({ error: 'Not authorized to link images to this bottle' });
    }

    // Enforce the same per-bottle cap /upload applies — the normal AddBottle
    // flow uploads bottleless images then links here, so this is where it binds.
    const existingCount = await BottleImage.countDocuments({ bottle: bottleId });
    if (existingCount + imageIds.length > MAX_IMAGES_PER_BOTTLE) {
      return res.status(400).json({ error: `Maximum of ${MAX_IMAGES_PER_BOTTLE} images per bottle reached` });
    }

    // Only the caller's own uploads are linked; the audit row names exactly
    // those, and a request that matches none of them writes no row.
    const own = { _id: { $in: imageIds }, uploadedBy: req.user.id };
    const ownIds = new Set((await BottleImage.distinct('_id', own)).map(String));
    const linkedIds = [...new Set(imageIds.map(String))].filter(id => ownIds.has(id));

    // The AddBottle flow uploads before the bottle exists, so the photo learns
    // its vintage here, with its bottle.
    await BottleImage.updateMany(own, { bottle: bottleId, vintage: photoVintage(bottle.vintage) });
    if (linkedIds.length) {
      logAudit(req, 'image.link', { type: 'bottle', id: bottle._id, cellarId: bottle.cellar },
        { imageIds: linkedIds, via: 'web' });
      // Uploaded before the bottle existed: on a server that does not review
      // photos, the ready ones are published now that they have a bottle.
      for (const id of linkedIds) await approvePhotoIfTrusted(id, req);
    }

    res.json({ message: 'Images linked to bottle' });
  } catch (error) {
    console.error('Link images error:', error);
    res.status(500).json({ error: 'Failed to link images' });
  }
});

// POST /api/images/:id/retry - Retry background removal
router.post('/:id/retry', requireAuth, requireNonDemo, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });

    const image = await BottleImage.findById(req.params.id);
    if (!image) {
      return res.status(404).json({ error: 'Image not found' });
    }
    if (image.uploadedBy.toString() !== req.user.id) {
      return res.status(403).json({ error: 'Not authorized' });
    }
    // A label scan is curation evidence, kept as received — never processed;
    // and since originals are discarded after rembg, a retry on one would
    // delete the very frame the curator needs.
    if (image.kind === 'label-scan') {
      return res.status(400).json({ error: 'A label scan is never processed' });
    }
    // Retry is for an image with NO processed file yet: a run that failed
    // ('uploaded'), or one an admin approved before rembg got to it
    // ('approved' with no processedUrl) — without retry the latter is stuck.
    if (image.processedUrl || !['uploaded', 'approved'].includes(image.status)) {
      return res.status(400).json({ error: 'Image is not waiting to be processed' });
    }

    processImage(image._id).catch(err =>
      console.error('Retry processing error:', err.message)
    );
    logAudit(req, 'image.retry', { type: 'image', id: image._id },
      { bottleId: image.bottle ? String(image.bottle) : null });

    res.json({ message: 'Processing restarted' });
  } catch (error) {
    console.error('Retry error:', error);
    res.status(500).json({ error: 'Failed to retry processing' });
  }
});

// ── Removing a photo ────────────────────────────────────────────────────────
//
// A member must be able to remove one unwanted photo on its own, not only as a
// SIDE EFFECT of deleting the bottle, the cellar or the whole account. An admin
// is no fallback for this: label scans are deliberately excluded from the
// review queue, so an admin has no surface that lists them.
//
// The line between the two verbs is whether the photo is still ONLY the
// uploader's. A photo assigned to a wine has become registry content that other
// people's pages render, so withdrawing it is a decision with more than one
// stakeholder — that is a report, and an admin resolves it with the existing
// reject flow. Everything else is just someone's own picture, and they may
// delete it without asking.

// 'label-crop': the label close-up cut from the photo shows the wrong part.
// Anyone who sees a published photo can fix it with PUT /:id/label below;
// reported, it waits on the curator's close-up list (services/labelCheckOps).
// The photo itself stays.
const REPORT_REASONS = ['private-info', 'not-this-wine', 'poor-quality', 'label-crop', 'offensive', 'other'];
const REPORTS_MAX = 20;

// DELETE /api/images/:id — the uploader removes their own, still-personal photo
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    // Shared with the MCP delete_bottle_image tool (services/imageOps): a
    // stranger's photo is a 404, not a 403 (its existence is not confirmed);
    // a registry picture is refused; references are cleared before the files go.
    const { deleteOwnImage } = require('../services/imageOps');
    const result = await deleteOwnImage(req.params.id, req.user.id, req);
    if (result.error) {
      const { status, message, code } = result.error;
      return res.status(status).json({ error: message, ...(code ? { code } : {}) });
    }

    res.json({ message: 'Photo deleted' });
  } catch (error) {
    console.error('Delete image error:', error);
    res.status(500).json({ error: 'Failed to delete photo' });
  }
});

// PUT /api/images/:id/label — where the label is on a photo, for the label
// view of bottle cards. Body: { box: { x, y, w, h } } (fractions of the
// photo), { box: null } for the whole photo, or { auto: true } to let the
// finder look again. Any member on a published photo (it shows for everyone,
// and a curator looks at it afterwards), the uploader on their own. Same body
// as the MCP set_photo_label tool (services/labelCropOps).
router.put('/:id/label', requireAuth, requireNonDemo, labelCropLimiter, asyncHandler(async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
  const result = await setPhotoLabel({ req, via: 'web' }, req.params.id, req.body || {});
  if (result.error) return res.status(result.error.status).json(result.error.body);
  res.json({ label: result.label });
}));

// PUT /api/images/:id/side — mark one of your own photos as the front or the
// back label. Body: { side: 'front' | 'back' }. A back-label photo is kept for
// its details and never becomes the bottle's picture while a front photo
// exists. Same body as the MCP set_photo_side tool (services/photoSideOps).
router.put('/:id/side', requireAuth, requireNonDemo, asyncHandler(async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
  const result = await setPhotoSide({ req, via: 'web' }, req.params.id, (req.body || {}).side);
  if (result.error) return res.status(result.error.status).json(result.error.body);
  res.json({ side: result.side });
}));

// POST /api/images/:id/report — raise it for an admin instead of deleting
router.post('/:id/report', requireAuth, requireNonDemo, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    const { reason, detail } = req.body || {};
    if (!REPORT_REASONS.includes(reason)) {
      return res.status(400).json({ error: `reason must be one of: ${REPORT_REASONS.join(', ')}` });
    }
    const cleanDetail = typeof detail === 'string' ? stripHtml(detail).trim().slice(0, 500) : '';

    const image = await BottleImage.findById(req.params.id);
    if (!image) return res.status(404).json({ error: 'Image not found' });

    // Only report what you can actually see: your own, or a published one.
    const mine = String(image.uploadedBy) === String(req.user.id);
    const published = image.status === 'approved' && image.visibility === 'public';
    if (!mine && !published) return res.status(404).json({ error: 'Image not found' });

    if ((image.reports || []).some((r) => String(r.user) === String(req.user.id))) {
      return res.status(409).json({ error: 'You have already reported this photo — an admin will look at it.' });
    }
    if ((image.reports || []).length >= REPORTS_MAX) {
      // Already loudly reported; record nothing further but answer honestly.
      return res.json({ message: 'Thanks — this photo is already flagged for review.' });
    }

    // One moment for both, so "the reports since reportedAt" are the ones still
    // waiting for an answer (services/labelCheckOps reads them that way).
    const at = new Date();
    image.reports.push({ user: req.user.id, reason, detail: cleanDetail || null, createdAt: at });
    if (!image.reportedAt) image.reportedAt = at;
    await image.save();

    logAudit(req, 'image.report', { type: 'image', id: image._id },
      { reason, ownPhoto: mine, reportCount: image.reports.length });

    res.json({ message: 'Thanks — an admin will review this photo.' });
  } catch (error) {
    console.error('Report image error:', error);
    res.status(500).json({ error: 'Failed to report photo' });
  }
});

module.exports = router;
