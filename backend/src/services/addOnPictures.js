/**
 * The logo and the pictures of an add-on's page, as files. A picture is known by its
 * file name alone, on the AddOn row (`page` and `shown` in models/addOnPageSchema), and
 * is served from /api/uploads like every other picture: public to whoever has its
 * name, which cannot be guessed.
 *
 * Callers: services/addOnPage (a builder's upload), services/addOnCheck (what is no
 * longer shown), services/addOnOps endAddOn (the add-on is gone).
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { UPLOAD_DIR } = require('../config/upload');
const { logger } = require('./audit');
const { encodeKeptPhoto, encodeLogo } = require('./photoFormat');

const FOLDER = 'add-ons';
// A screenshot of the largest phone has five million; a file of a few MB can hold a hundred times that.
const MAX_PIXELS = 16 * 1000 * 1000;
const DIR = path.join(UPLOAD_DIR, FOLDER);

const urlOf = (name) => (name ? `/api/uploads/${FOLDER}/${name}` : null);

/** Store an upload as `kind` ('logo' or 'picture') and return its file name. Null when it is no picture we can read. */
async function savePicture(kind, buffer) {
  let encoded;
  try {
    encoded = await (kind === 'logo' ? encodeLogo : encodeKeptPhoto)(buffer, { maxPixels: MAX_PIXELS });
  } catch (err) {
    logger.info({ err: err.message, kind }, 'An upload for an add-on is no picture we can read');
    return null;
  }
  const name = `${crypto.randomUUID()}.webp`;
  await fs.promises.mkdir(DIR, { recursive: true });
  await fs.promises.writeFile(path.join(DIR, name), encoded);
  return name;
}

async function deletePicture(name) {
  try {
    await fs.promises.unlink(path.join(DIR, path.basename(name)));
  } catch (err) {
    if (err.code !== 'ENOENT') logger.warn({ err, name }, 'A picture of an add-on could not be deleted');
  }
}

/** Every file name an AddOn row holds. */
const picturesOf = (addOn) => [addOn?.page, addOn?.shown].filter(Boolean)
  .flatMap((part) => [part.logo, ...(part.pictures || [])]).filter(Boolean);

/** Delete the files that the row had `before` and has no more. `after` is null when the add-on is gone. */
async function deleteUnused(before, after) {
  const kept = new Set(picturesOf(after));
  await Promise.all([...new Set(picturesOf(before))].filter((name) => !kept.has(name)).map(deletePicture));
}

/** Delete the files no add-on names, an hour old or more: of an upload that stopped half-way. Daily (services/imageProcessor cleanupOrphanedImages). Returns how many. */
async function sweepPictures() {
  const files = await fs.promises.readdir(DIR).catch((err) => { if (err.code === 'ENOENT') return []; throw err; });
  if (!files.length) return 0;
  const AddOn = require('../models/AddOn'); // here: the model of the page needs nothing of this file
  const named = new Set((await AddOn.find().select('page.logo page.pictures shown.logo shown.pictures').lean()).flatMap(picturesOf));
  let removed = 0;
  for (const file of files.filter((name) => !named.has(name))) {
    const { mtimeMs } = await fs.promises.stat(path.join(DIR, file));
    if (Date.now() - mtimeMs < 60 * 60 * 1000) continue;
    await deletePicture(file);
    removed += 1;
  }
  return removed;
}

module.exports = { DIR, urlOf, savePicture, deletePicture, deleteUnused, sweepPictures };
