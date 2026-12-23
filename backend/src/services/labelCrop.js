// The label crop of a bottle photo: finding it, rendering it, keeping it in
// step with the photo.
//
// BottleImage.label (see the model) holds the box and the rendered file. Three
// writers: a new photo once it is processed (imageProcessor → detectLabel),
// the backfill over photos that have none yet or were cropped by an older
// finder (runLabelBackfill, from the scheduler), and a person: anyone adjusting
// it (services/labelCropOps → setManualLabel) or a curator putting back what a
// change replaced (services/labelCheckOps → restoreLabel). The finder never
// replaces a person's crop.
//
// The crop file is /api/uploads/labels/<uuid>.webp: public by unguessable
// name like the photo it is cut from, and cached as immutable, so every new
// crop gets a new name and the file it replaces is deleted once the row points
// at the new one. Its card thumbnail comes from services/thumbnails.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const BottleImage = require('../models/BottleImage');
const { findLabelInImage, LABEL_FINDER_VERSION } = require('./labelFinder');
const { writeFileAtomic } = require('../utils/atomicWrite');
const { acceptedFileFormat } = require('../utils/imageFormat');
const thumbnails = require('./thumbnails');
const { logger } = require('./audit');

const LABELS_SUBDIR = 'labels';
// The crop is kept sharp enough to read the label on the bottle page; cards
// get its thumbnail.
const LABEL_MAX_EDGE = 1200;
const LABEL_QUALITY = 82;
const MAX_INPUT_PIXELS = 8000 * 8000;
// The smallest side a crop may have, as a fraction of the photo.
const MIN_SIDE = 0.05;
const LABEL_URL = /^\/api\/uploads\/labels\/([A-Za-z0-9_-]+\.webp)$/;
const KEPT_URL = /^\/api\/uploads\/(processed|originals)\/([A-Za-z0-9_-]+\.(?:png|jpe?g|webp))$/i;
// The backfill: photos per run, and a pause between them so a run never
// holds the server's CPU for long.
const BACKFILL_BATCH = 300;
const BACKFILL_PAUSE_MS = 50;
// A crop file nothing points at is deleted once it is this old (a write that
// lost a race, a deletion path that did not pass the label along).
const ORPHAN_AGE_MS = 60 * 60 * 1000;

const r4 = (n) => Math.round(n * 10000) / 10000;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/**
 * A crop box from outside ({ x, y, w, h }, fractions of the photo), clamped
 * inside the photo and rounded; null when it is not a usable box.
 */
function cleanBox(box) {
  if (!box || typeof box !== 'object') return null;
  const nums = ['x', 'y', 'w', 'h'].map((k) => (typeof box[k] === 'number' ? box[k] : NaN));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const x = clamp(nums[0], 0, 1);
  const y = clamp(nums[1], 0, 1);
  const w = Math.min(nums[2], 1 - x);
  const h = Math.min(nums[3], 1 - y);
  // A hair of floating point under the smallest side is the smallest side.
  if (w < MIN_SIDE - 1e-9 || h < MIN_SIDE - 1e-9) return null;
  return { x: r4(x), y: r4(y), w: r4(w), h: r4(h) };
}

/** The label as a client sees it: where it is, its file, and who set it. */
function labelView(label) {
  if (!label) return null;
  return {
    box: label.box ? { x: label.box.x, y: label.box.y, w: label.box.w, h: label.box.h } : null,
    url: label.url || null,
    source: label.source,
  };
}

// `thumbs`: the thumbnail service the crops' card thumbnails come from
// (services/thumbnails; a test hands one over the same uploads folder).
function createLabelCrop({ uploadsRoot = '/app/uploads', sharp: sharpImpl = null, thumbs = thumbnails } = {}) {
  const getSharp = () => sharpImpl || require('sharp');
  const { unlinkThumbFor, warmThumbFor } = thumbs;
  const sourcePathOf = (url) => {
    const m = KEPT_URL.exec(url || '');
    return m ? path.join(uploadsRoot, m[1], m[2]) : null;
  };
  const labelPathOf = (url) => {
    const m = LABEL_URL.exec(url || '');
    return m ? path.join(uploadsRoot, LABELS_SUBDIR, m[1]) : null;
  };

  /** Cut `box` out of a kept photo into a new crop file; returns its URL. */
  async function renderLabelFile(sourceUrl, box) {
    const src = sourcePathOf(sourceUrl);
    // A kept photo is a JPEG, PNG or WebP by its first bytes, whatever its
    // name says: read before sharp is given the path.
    if (!src || !(await acceptedFileFormat(src))) throw new Error('not a kept photo');
    const sharp = getSharp();
    const meta = await sharp(src, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    // An EXIF rotation by 90° swaps the sides the box was measured on.
    const turned = (meta.orientation || 1) >= 5;
    const W = turned ? meta.height : meta.width;
    const H = turned ? meta.width : meta.height;
    const left = clamp(Math.round(box.x * W), 0, W - 1);
    const top = clamp(Math.round(box.y * H), 0, H - 1);
    const width = clamp(Math.round(box.w * W), 1, W - left);
    const height = clamp(Math.round(box.h * H), 1, H - top);
    const buf = await sharp(src, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .extract({ left, top, width, height })
      .resize({ width: LABEL_MAX_EDGE, height: LABEL_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: LABEL_QUALITY })
      .toBuffer();
    const dir = path.join(uploadsRoot, LABELS_SUBDIR);
    await fs.promises.mkdir(dir, { recursive: true });
    const name = `${crypto.randomUUID()}.webp`;
    await writeFileAtomic(path.join(dir, name), buf);
    return `/api/uploads/${LABELS_SUBDIR}/${name}`;
  }

  /** Delete a crop file and its thumbnail. Never throws. */
  async function unlinkLabelFile(url) {
    const file = labelPathOf(url);
    if (!file) return;
    try {
      await fs.promises.unlink(file);
    } catch (err) {
      if (err.code !== 'ENOENT') logger.warn({ err, url }, 'Could not delete a label crop');
    }
    await unlinkThumbFor(url);
  }

  /**
   * Store a label on a photo if the photo is still the one it was found on
   * (same processedUrl) and, unless `overManual`, nobody has set one by hand
   * since. `change` is the note for the curator's list (BottleImage.labelChange),
   * written with the label; undefined leaves it as it is. Deletes the crop it
   * replaces, or the new crop when nothing was stored. Returns the stored
   * label, or null when the row had moved on.
   */
  async function storeLabel(image, label, { overManual = false, change } = {}) {
    const filter = { _id: image._id, processedUrl: image.processedUrl };
    if (!overManual) filter.$or = [{ label: null }, { 'label.source': 'auto' }];
    const set = change === undefined ? { label } : { label, labelChange: change };
    const before = await BottleImage.findOneAndUpdate(filter, { $set: set }, { returnDocument: 'before', projection: { label: 1 } }).lean();
    if (!before) {
      if (label.url) await unlinkLabelFile(label.url);
      return null;
    }
    const old = before.label && before.label.url;
    if (old && old !== label.url) await unlinkLabelFile(old);
    // Best-effort: a thumbnail not rendered now is rendered on first view.
    if (label.url) await warmThumbFor(label.url);
    return label;
  }

  /**
   * Run the finder on one photo and store what it found. A person's crop is
   * kept unless `overManual` ("find it again" on the bottle page). A photo
   * kept with its background is shown whole: it is usually already a picture
   * of the label. A photo the finder cannot read is stored as whole too, so
   * the backfill does not return to it on every run. `changeFor(box)` gives
   * the note for the curator's list once the box is known (storeLabel). Returns
   * the stored label, or null (no kept file, a label scan, or the photo changed).
   */
  async function detectLabel(imageId, { overManual = false, changeFor } = {}) {
    const opts = (box) => ({ overManual, change: changeFor ? changeFor(box) : undefined });
    const image = await BottleImage.findById(imageId).select('kind processedUrl originalUrl keepBackground label').lean();
    if (!image || image.kind === 'label-scan' || !image.processedUrl) return null;
    if (!overManual && image.label && image.label.source === 'manual') return image.label;
    const base = { source: 'auto', finder: LABEL_FINDER_VERSION, setAt: new Date(), box: null, url: null, confidence: null };
    if (image.keepBackground || image.processedUrl === image.originalUrl) {
      return storeLabel(image, base, opts(null));
    }
    let found = null;
    let url = null;
    try {
      const src = sourcePathOf(image.processedUrl);
      found = src ? await findLabelInImage(src, getSharp()) : null;
      if (found && found.box) url = await renderLabelFile(image.processedUrl, found.box);
    } catch (err) {
      logger.warn({ err, imageId: String(imageId) }, 'Could not find the label on a photo; it is shown whole');
      found = null;
    }
    return storeLabel(image, {
      ...base,
      box: url ? found.box : null,
      url,
      confidence: found ? found.confidence : null,
    }, opts(url ? found.box : null));
  }

  /**
   * A person's crop: `box` (already cleanBox'ed) or null for the whole photo.
   * `change`: the note for the curator's list (storeLabel). Returns the stored
   * label, or null when the photo changed meanwhile.
   */
  async function setManualLabel(image, box, { change } = {}) {
    const url = box ? await renderLabelFile(image.processedUrl, box) : null;
    return storeLabel(image, { source: 'manual', finder: null, confidence: null, setAt: new Date(), box, url }, { overManual: true, change });
  }

  /**
   * Put back the close-up a change replaced (BottleImage.labelChange.before),
   * with its own origin, so the finder's crop stays one a better finder may
   * redo. Takes the photo off the curator's list. Returns the stored label, or
   * null when the photo changed meanwhile.
   */
  async function restoreLabel(image, { box = null, source, finder = null, confidence = null }) {
    const url = box ? await renderLabelFile(image.processedUrl, box) : null;
    return storeLabel(image, { source, finder, confidence, setAt: new Date(), box, url }, { overManual: true, change: null });
  }

  let backfillRunning = false;

  /**
   * Find the labels of photos that have none yet, or whose crop an older
   * finder made — one photo at a time, up to `limit` per run. The scheduler
   * runs it every few minutes until nothing is left. Returns { done, failed }.
   */
  async function runLabelBackfill({ limit = BACKFILL_BATCH, pauseMs = BACKFILL_PAUSE_MS } = {}) {
    if (backfillRunning) return { done: 0, failed: 0, skipped: true };
    backfillRunning = true;
    let done = 0;
    let failed = 0;
    try {
      const rows = await BottleImage.find({
        kind: { $ne: 'label-scan' },
        status: { $ne: 'rejected' },
        processedUrl: { $type: 'string' },
        $or: [{ label: null }, { 'label.source': 'auto', 'label.finder': { $ne: LABEL_FINDER_VERSION } }],
      }).select('_id').limit(limit).lean();
      for (const row of rows) {
        try {
          await detectLabel(row._id);
          done++;
        } catch (err) {
          failed++;
          logger.warn({ err, imageId: String(row._id) }, 'Label backfill could not store a label');
        }
        if (pauseMs) await new Promise((resolve) => setTimeout(resolve, pauseMs));
      }
    } finally {
      backfillRunning = false;
    }
    if (done || failed) logger.info({ done, failed }, 'Label backfill run');
    return { done, failed };
  }

  /**
   * Delete crop files no photo points at — the safety net for a deletion path
   * that did not pass the label along. Returns the number removed.
   */
  async function sweepOrphanLabels() {
    const dir = path.join(uploadsRoot, LABELS_SUBDIR);
    let names;
    try {
      names = await fs.promises.readdir(dir);
    } catch {
      return 0;
    }
    if (!names.length) return 0;
    const rows = await BottleImage.find({ 'label.url': { $type: 'string' } }).select('label.url').lean();
    const known = new Set(rows.map((r) => path.basename(r.label.url)));
    let removed = 0;
    for (const name of names) {
      if (known.has(name)) continue;
      const file = path.join(dir, name);
      try {
        const st = await fs.promises.stat(file);
        if (Date.now() - st.mtimeMs < ORPHAN_AGE_MS) continue;
        await fs.promises.unlink(file);
        if (name.endsWith('.webp')) await unlinkThumbFor(`/api/uploads/${LABELS_SUBDIR}/${name}`);
        removed++;
      } catch { /* gone meanwhile */ }
    }
    return removed;
  }

  return { renderLabelFile, unlinkLabelFile, detectLabel, setManualLabel, restoreLabel, runLabelBackfill, sweepOrphanLabels };
}

const defaultLabelCrop = createLabelCrop();

module.exports = {
  createLabelCrop,
  cleanBox,
  labelView,
  detectLabel: defaultLabelCrop.detectLabel,
  setManualLabel: defaultLabelCrop.setManualLabel,
  restoreLabel: defaultLabelCrop.restoreLabel,
  unlinkLabelFile: defaultLabelCrop.unlinkLabelFile,
  runLabelBackfill: defaultLabelCrop.runLabelBackfill,
  sweepOrphanLabels: defaultLabelCrop.sweepOrphanLabels,
  LABEL_MAX_EDGE,
};
