/**
 * Keeps every label photo (models/BottleImage kind 'label-scan') in the folder of the
 * label photos, which opens only to an address made for its viewer
 * (utils/labelPhotoAddress). A new one goes there at once (services/imageOps
 * persistLabelScan). One that an older Cellarion kept, or that came back with a
 * backup, is still among the ordinary photos, and is moved.
 */
const fs = require('fs');
const path = require('path');
const BottleImage = require('../models/BottleImage');
const { LABEL_PHOTO_URL } = require('../utils/labelPhotoAddress');
const { logger } = require('./audit');
const { safeUploadPath, unlinkIfUnreferenced } = require('./imageProcessor');

/**
 * Move one: the copy is there before the row names it, and the old file goes last, so
 * wherever this stops the row has a file and the next run goes on. A photo whose file
 * is missing is moved in name, or it would be tried every night.
 */
async function moveOne({ _id, originalUrl }) {
  const name = path.basename(originalUrl);
  await fs.promises.copyFile(safeUploadPath(`originals/${name}`), safeUploadPath(`scans/${name}`))
    .catch((err) => { if (err.code !== 'ENOENT') throw err; });
  const { modifiedCount } = await BottleImage.updateOne({ _id, originalUrl }, { $set: { originalUrl: LABEL_PHOTO_URL + name } }, { timestamps: false });
  if (modifiedCount) await unlinkIfUnreferenced(_id, originalUrl);
  return modifiedCount;
}

/**
 * Move all that are not there yet. Called daily by services/scanImageRetentionJob.
 * One that fails does not stop the others.
 * @returns {Promise<number>} how many were moved
 */
async function moveLabelPhotos() {
  const elsewhere = await BottleImage.find({ kind: 'label-scan', originalUrl: /^\/api\/uploads\/originals\// }).select('originalUrl').lean();
  let moved = 0;
  for (const image of elsewhere) {
    try {
      moved += await moveOne(image);
    } catch (err) {
      logger.warn({ err, imageId: String(image._id) }, 'A label photo was not moved to its folder');
    }
  }
  if (moved) logger.info({ moved }, 'Label photos moved to their folder');
  return moved;
}

module.exports = { moveLabelPhotos };
