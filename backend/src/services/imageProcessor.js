const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('../utils/atomicWrite');
const crypto = require('crypto');
const { PROCESSED_DIR } = require('../config/upload');
const BottleImage = require('../models/BottleImage');
const { unlinkThumbFor, warmThumbFor, sweepOrphanThumbs } = require('./thumbnails');
const { encodeKeptPhoto, prepareRembgInput, KEPT_EXTENSION } = require('./photoFormat');

/**
 * SHA-256 (hex) of an image's bytes — the dedup key stored on BottleImage.contentHash.
 * Hash the file we KEEP and EXPORT (the cropped/processed image when it exists,
 * else the original), so a cellar export re-imported by the same user matches an
 * image they already have and is reused instead of being written again. Used by
 * the live upload path, the processor, and the backfill migration so all images
 * carry a hash on the same basis as services/cellarImport.js.
 */
function hashImageBytes(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

const REMBG_URL = process.env.REMBG_URL || 'http://rembg:5000';
const UPLOADS_ROOT = '/app/uploads';

function safeUploadPath(relativePart) {
  const resolved = path.resolve(UPLOADS_ROOT, relativePart);
  if (!resolved.startsWith(UPLOADS_ROOT + path.sep) && resolved !== UPLOADS_ROOT) {
    throw new Error('Path traversal blocked');
  }
  return resolved;
}

/**
 * Unlink ONE upload file unless another BottleImage still references it.
 *
 * Reference-safe: import-time content dedup (services/cellarImport.js) can point
 * TWO BottleImage docs at the same file on disk (so we don't re-store an image
 * the user already has). Before unlinking a file we therefore check whether any
 * OTHER BottleImage still references that URL, and skip the unlink if so — so
 * deleting one doc never orphans another doc's still-needed file. When the image
 * has no other references (the common case), the file is simply removed.
 *
 * Never throws — a missing file or transient error must not abort the
 * surrounding operation. Returns true when the file is gone (unlinked, or was
 * already missing), false when it was kept for another document.
 */
async function unlinkIfUnreferenced(imageId, url) {
  if (!url || typeof url !== 'string' || !url.startsWith('/api/uploads/')) return true;
  try {
    const stillReferenced = await BottleImage.countDocuments({
      _id: { $ne: imageId },
      $or: [{ originalUrl: url }, { processedUrl: url }],
    });
    if (stillReferenced > 0) return false; // another image doc shares this file — keep it
  } catch (err) {
    // If the reference check fails, fall through and unlink as before — the
    // pre-dedup behaviour. Shared files are rare; orphaning a file is worse
    // than the (very unlikely) case of removing a still-referenced one.
    console.warn(`[images] reference check failed for ${url}:`, err.message);
  }
  try {
    await fs.promises.unlink(safeUploadPath(url.replace('/api/uploads/', '')));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn(`[images] could not unlink ${url}:`, err.message);
    }
  }
  // Its card thumbnail (services/thumbnails) goes with it — a no-op for a file
  // that never had one.
  await unlinkThumbFor(url);
  return true;
}

/**
 * Best-effort unlink of a BottleImage's on-disk files (original + processed).
 * Used by GDPR erasure so the underlying files don't outlive the DB rows that
 * are their only reference. Never throws — a missing file or transient error
 * must not abort the surrounding deletion.
 */
async function unlinkImageFiles(image) {
  if (!image) return;
  for (const url of [image.originalUrl, image.processedUrl]) {
    await unlinkIfUnreferenced(image._id, url);
  }
  // The label crop is cut from this photo and belongs to this row alone. A
  // caller holding a row without `label` leaves the file to the hourly sweep
  // (labelCrop.sweepOrphanLabels).
  if (image.label && image.label.url) await require('./labelCrop').unlinkLabelFile(image.label.url);
}

/**
 * Drop the ORIGINAL upload once background removal has produced the processed
 * file — the processed image is the only copy Cellarion keeps.
 *
 * The original is the raw photo, background included — a kitchen table, a
 * hand, a face — served from /api/uploads/originals/ for as long as it
 * exists, and nothing needs it once rembg has run: every display path prefers
 * processedUrl, the cellar export ships the processed file, and the only
 * retry path (POST /api/images/:id/retry) exists for images that have NO
 * processed file yet. Keeping it is pure exposure. Deleting it here, not only
 * on admin approval, means a private photo — the common case — does not keep
 * its raw frame on disk for good.
 *
 * Skipped when the original IS the kept file (a keepBackground row, where
 * processedUrl === originalUrl — see models/BottleImage) and when there is no
 * processed file at all (a failed rembg run still needs its source for the
 * retry; an imported never-cropped photo has nothing else). Reference-safe
 * like everything else here, and never throws: a stray unlink failure must not
 * fail the processing job that just succeeded — the hourly orphan sweep
 * (cleanupOrphanedImages) picks up a file nothing references any more.
 *
 * Nulls originalUrl in the DB directly (not via image.save()) so a caller
 * holding a stale document snapshot cannot resurrect the URL, and mirrors the
 * change onto the in-memory doc for callers that go on to save it.
 */
async function discardOriginal(image) {
  if (!image || !image.originalUrl || !image.processedUrl) return;
  if (image.originalUrl === image.processedUrl) return;
  const url = image.originalUrl;
  await unlinkIfUnreferenced(image._id, url);
  // An original can have a thumbnail too (a card showed it while the photo
  // was still 'uploaded'); it goes with the file.
  await unlinkThumbFor(url);
  try {
    await BottleImage.updateOne({ _id: image._id, originalUrl: url }, { $set: { originalUrl: null } });
  } catch (err) {
    console.warn(`[images] could not clear originalUrl for ${image._id}:`, err.message);
  }
  image.originalUrl = null;
}

// Background removals in progress — graceful shutdown (services/shutdown)
// lets them finish, so a deploy does not strand a photo in 'processing'
// until the hourly cleanup resets it for a manual retry.
const inFlight = new Set();

async function processImage(imageId) {
  const run = runProcessImage(imageId);
  inFlight.add(run);
  try {
    return await run;
  } finally {
    inFlight.delete(run);
  }
}

/** Resolves once no background removal is running — including ones started while waiting. */
async function whenProcessingIdle() {
  while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
}

// Best-effort: a photo whose label was not found now is picked up by the
// backfill (labelCrop.runLabelBackfill), so this never fails the processing.
async function findLabelOf(imageId) {
  try {
    await require('./labelCrop').detectLabel(imageId);
  } catch (err) {
    require('./audit').logger.warn({ err, imageId: String(imageId) }, 'Label crop not found now; the backfill tries again');
  }
}

async function runProcessImage(imageId) {
  const image = await BottleImage.findById(imageId);
  if (!image) return;
  // A label scan is curation evidence kept exactly as received — never sent
  // to rembg (a retry on one would then discard the frame the curator needs).
  if (image.kind === 'label-scan') return;
  // Runnable states: a fresh or failed upload ('uploaded'), or an image an
  // admin approved before rembg got to it ('approved' with no processed file)
  // — with the reprocess-all job gone, this is its only way to ever be
  // processed. The prior status is restored on failure and, for an approved
  // row, kept on success.
  const priorStatus = image.status;
  const runnable = priorStatus === 'uploaded' || (priorStatus === 'approved' && !image.processedUrl);
  if (!runnable) return;
  const settledStatus = priorStatus === 'approved' ? 'approved' : 'processed';

  // The uploader opted out of background removal (label-only photo, product
  // shot — see models/BottleImage.keepBackground). The original is the kept
  // image; a retry or a stray 'uploaded' row just settles it without rembg.
  if (image.keepBackground) {
    image.processedUrl = image.originalUrl;
    image.status = settledStatus;
    await image.save();
    await findLabelOf(imageId);
    await require('./trustedContributions').approvePhotoIfTrusted(imageId);
    return;
  }

  // Mark as processing
  image.status = 'processing';
  await image.save();

  // The uploader can delete the photo while this runs. No row then knows the
  // file written here and no sweep covers its folder, so it goes at once.
  let writtenUrl = null;
  const dropWrittenFile = () => unlinkIfUnreferenced(imageId, writtenUrl);

  try {
    // Read original file from disk
    const originalPath = safeUploadPath(image.originalUrl.replace('/api/uploads/', ''));
    const fileBuffer = fs.readFileSync(originalPath);

    // rembg gets the frame scaled down to what is kept anyway — a full-size
    // phone photo could exhaust its memory (services/photoFormat).
    const input = await prepareRembgInput(fileBuffer);

    // Build multipart form data using Node 20 built-in fetch
    const formData = new FormData();
    const blob = new Blob([input.buffer], { type: input.type });
    formData.append('image', blob, input.filename);

    const response = await fetch(`${REMBG_URL}/remove-bg`, {
      method: 'POST',
      body: formData,
      signal: AbortSignal.timeout(120000) // 2 min timeout
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`rembg returned ${response.status}: ${errText}`);
    }

    // rembg answers with a lossless PNG; what is kept is a WebP of it
    // (services/photoFormat — about 8× smaller, transparency intact).
    const resultBuffer = Buffer.from(await response.arrayBuffer());
    const keptBuffer = await encodeKeptPhoto(resultBuffer);
    const basename = path.basename(image.originalUrl, path.extname(image.originalUrl));
    const processedFilename = `${basename}.${KEPT_EXTENSION}`;
    const processedPath = path.join(PROCESSED_DIR, processedFilename);
    writtenUrl = `/api/uploads/processed/${processedFilename}`;

    // Into a publicly served, immutably cached folder: never half-written.
    await writeFileAtomic(processedPath, keptBuffer);
    // A re-run (retry / admin reprocess) rewrites the same filename: drop the
    // thumbnail rendered from the previous bytes so the next request re-renders.
    await unlinkThumbFor(writtenUrl);

    // Official wine images (assignedToWine) may have been APPROVED before (or
    // while) this job ran — admin-direct uploads are, and a web approval of an
    // 'uploaded' image races it. Re-read the flag and the status (this job's
    // doc snapshot predates the approval) BEFORE writing the settled status, so
    // an approval that landed mid-run is kept rather than overwritten with
    // 'processed'; then upgrade the WINE's display image from the original to
    // the clean processed version, so an early approval never leaves the wine
    // pointing at the original.
    const official = await BottleImage.findById(imageId).select('assignedToWine wineDefinition status');
    if (!official) {
      await dropWrittenFile();
      return;
    }

    // Update document. The processed (cropped) image is the version we keep
    // and export, so the dedup hash is computed from it (overriding the
    // original-bytes hash stamped at upload) — keeping it consistent with what a
    // cellar export carries and re-imports.
    image.processedUrl = writtenUrl;
    image.status = official.status === 'approved' ? 'approved' : settledStatus;
    image.contentHash = hashImageBytes(keptBuffer);
    await image.save();

    if (official.assignedToWine && official.wineDefinition) {
      if (official.status !== 'approved') {
        await BottleImage.updateOne({ _id: imageId }, { status: 'approved' });
      }
      const WineDefinition = require('../models/WineDefinition');
      await WineDefinition.findByIdAndUpdate(official.wineDefinition, { image: image.processedUrl, updatedAt: new Date() });
      require('./search').indexWine(official.wineDefinition);
    }

    // The processed file is the only copy we keep — the raw frame goes.
    // AFTER the wine-image upgrade above, so WineDefinition.image never points
    // at a file that has just been deleted, even for a moment.
    await discardOriginal(image);

    // Render the card thumbnail now, so the first cellar view after an upload
    // reads a file instead of queueing a render. Best-effort: a miss here is
    // rendered on first request instead.
    await warmThumbFor(image.processedUrl);

    // Its label crop, so the label view of a card has it at once.
    await findLabelOf(imageId);

    // A server that does not review photos publishes it now it is ready.
    await require('./trustedContributions').approvePhotoIfTrusted(imageId);

    console.log(`Image ${imageId} processed successfully`);
  } catch (error) {
    // Deleted while this ran: its original was gone, or the save found no row.
    // Not a failure, and there is nothing to put back. (undefined = the check
    // itself failed: treat the row as still there.)
    const current = await BottleImage.findById(imageId).select('assignedToWine status').catch(() => undefined);
    if (current === null) {
      await dropWrittenFile();
      return;
    }
    console.error(`Image processing failed for ${imageId}:`, error.message);
    // Revert to the prior status so it can be retried (POST /api/images/:id/
    // retry accepts 'uploaded', and 'approved' with no processed file) — and
    // never demote an approval: an official (assignedToWine) image, or one
    // approved while this job ran. Re-read, as the success path does: this
    // job's doc snapshot can predate it (attachOfficialWineImage makes the row
    // official right after starting this job). The original stays on disk:
    // it is the retry's source.
    const keepApproved = image.assignedToWine || current?.assignedToWine || current?.status === 'approved';
    image.status = keepApproved ? 'approved' : priorStatus;
    await image.save();
  }
}

// There is no "re-run rembg over every image": a processed image has no
// source frame to re-run, by design (see discardOriginal). An image whose rembg
// run FAILED keeps its original and is re-run via POST /api/images/:id/retry.

/**
 * Clean up images stuck in 'processing' for more than 1 hour (likely failed silently)
 * and remove orphaned original files that have no matching database record.
 */
async function cleanupOrphanedImages() {
  try {
    // Reset images stuck in 'processing' for >1h back to 'uploaded'
    const stuckThreshold = new Date(Date.now() - 60 * 60 * 1000);
    const result = await BottleImage.updateMany(
      { status: 'processing', updatedAt: { $lt: stuckThreshold } },
      { status: 'uploaded' }
    );
    if (result.modifiedCount > 0) {
      console.log(`[cleanup] Reset ${result.modifiedCount} stuck processing images to uploaded`);
    }

    // Label crops no photo points at (a deletion path that held the row
    // without its label). Before the thumbnail sweep, which then drops their
    // thumbnails; and before the originals sweep, which can return early.
    // Its own failure must not cost the sweeps after it their run.
    try {
      const labelsRemoved = await require('./labelCrop').sweepOrphanLabels();
      if (labelsRemoved > 0) {
        console.log(`[cleanup] Removed ${labelsRemoved} orphaned label crops`);
      }
    } catch (err) {
      require('./audit').logger.warn({ err }, 'Orphaned label crop sweep failed');
    }

    // Pictures of add-ons that no add-on names. As above, its failure costs nobody else.
    await require('./addOnPictures').sweepPictures()
      .catch((err) => require('./audit').logger.warn({ err }, 'Sweeping the pictures of add-ons failed'));

    // Thumbnails whose source is gone (a deletion path that skipped
    // unlinkThumbFor). Runs before the originals sweep, which can return early.
    const thumbsRemoved = await sweepOrphanThumbs();
    if (thumbsRemoved > 0) {
      console.log(`[cleanup] Removed ${thumbsRemoved} orphaned thumbnails`);
    }

    // Remove orphaned files from disk (originals and label scans with no DB record)
    for (const folder of ['originals', 'scans']) await removeOrphanedOriginals(path.join(UPLOADS_ROOT, folder));
  } catch (error) {
    console.error('[cleanup] Image cleanup failed:', error.message);
  }
}

/** Remove the files of a folder that no row has as its original. */
async function removeOrphanedOriginals(folder) {
  if (!fs.existsSync(folder)) return;

  // originalUrl is null for every processed image (discardOriginal) and for
  // rejected ones, so the query skips nulls: path.basename(null) throws, and
  // would silently disable the orphan sweep once any image was moderated.
  // A file whose unlink failed in discardOriginal lands here too: nothing
  // references it any more, so it is an orphan.
  const files = await fs.promises.readdir(folder);
  const dbImages = await BottleImage.find({ originalUrl: { $ne: null } }, 'originalUrl').lean();
  const knownFiles = new Set(dbImages.map(img => path.basename(img.originalUrl)));

  let removed = 0;
  for (const file of files) {
    if (knownFiles.has(file)) continue;

    // Only remove files older than 1 hour to avoid racing with in-progress
    // uploads. Async fs — the sync walk held the event loop for the whole
    // directory scan, freezing the API every hour as uploads accumulate.
    const filePath = path.join(folder, file);
    try {
      const stat = await fs.promises.stat(filePath);
      if (Date.now() - stat.mtimeMs > 60 * 60 * 1000) {
        await fs.promises.unlink(filePath);
        removed++;
      }
    } catch {
      // File vanished mid-sweep (e.g. processed and cleaned) — fine
    }
  }
  if (removed > 0) {
    console.log(`[cleanup] Removed ${removed} orphaned files from ${path.basename(folder)}`);
  }
}

module.exports = { processImage, whenProcessingIdle, cleanupOrphanedImages, safeUploadPath, unlinkImageFiles, unlinkIfUnreferenced, discardOriginal, hashImageBytes };
