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

/** The part of a row that names files (`page` or `shown`), with `names` in place of the old ones. */
const renamed = (part, names) => ({
  ...(part.logo ? { logo: names.get(part.logo) } : {}), ...(part.pictures ? { pictures: part.pictures.map((name) => names.get(name)) } : {}),
});

/**
 * Give the pictures of an add-on new addresses. What was public stays in link previews and
 * search engines under the old ones, and when an admin takes a page down, those must be
 * gone. The builder keeps the pictures. Callers: services/addOnCheck takeMarkBack and
 * services/addOnAdmin stopAddOn, which do not fail when this does: it is logged.
 */
async function moveAway(addOnId) {
  const AddOn = require('../models/AddOn'); // here: the model of the page needs nothing of this file
  try {
    for (let tries = 0; tries < 5; tries += 1) {
      const addOn = await AddOn.findOne({ _id: addOnId }).lean();
      const old = [...new Set(picturesOf(addOn))];
      if (!old.length) return;
      const names = new Map(old.map((name) => [name, `${crypto.randomUUID()}.webp`]));
      await Promise.all(old.map((name) => fs.promises.copyFile(path.join(DIR, path.basename(name)), path.join(DIR, names.get(name)))));
      const set = Object.fromEntries(['page', 'shown'].filter((part) => addOn[part])
        .flatMap((part) => Object.entries(renamed(addOn[part], names)).map(([field, value]) => [`${part}.${field}`, value])));
      // A builder who changes the page at this moment wins, and it is tried again.
      const { modifiedCount } = await AddOn.updateOne({ _id: addOnId, updatedAt: addOn.updatedAt }, { $set: set }, { timestamps: false });
      await Promise.all((modifiedCount ? old : [...names.values()]).map(deletePicture));
      if (modifiedCount) return;
    }
    logger.warn({ addOnId }, 'The pictures of an add-on that was taken down kept their addresses: it was changed again and again');
  } catch (err) {
    logger.warn({ err, addOnId }, 'The pictures of an add-on that was taken down kept their addresses');
  }
}

/**
 * Delete the files no add-on names, an hour old or more: of an upload that stopped half-way.
 * Runs with the other sweeps (services/imageProcessor cleanupOrphanedImages). Returns how
 * many. On a database without a single member nothing is deleted: that is a new or a wrong
 * one, or one that is still being restored, and not a server where nobody has an add-on.
 */
async function sweepPictures() {
  const files = await fs.promises.readdir(DIR).catch((err) => { if (err.code === 'ENOENT') return []; throw err; });
  if (!files.length) return 0;
  const [AddOn, User] = ['AddOn', 'User'].map((name) => require(`../models/${name}`)); // here: as above
  if (!(await User.exists({}))) return 0;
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

module.exports = { DIR, urlOf, savePicture, deletePicture, deleteUnused, moveAway, sweepPictures };
