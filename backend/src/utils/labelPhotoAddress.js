/**
 * The address of a label photo (models/BottleImage kind 'label-scan').
 *
 * Its file is in a folder of its own, `scans`, and /api/uploads serves that folder
 * only to an address made here (middleware/uploadsStatic). An <img> sends no sign-in,
 * so the address itself has to say that it was given to somebody who may see the
 * photo: the member whose photo it is, or a curator with the wine in hand. It ends
 * after a day or two, and no shared cache keeps the photo.
 *
 * Handed out by GET /api/images/:id, the curators' queue (services/pendingWineOps)
 * and the member's data export (services/userData/accountAndCellar).
 */
const crypto = require('crypto');

const LABEL_PHOTO_URL = '/api/uploads/scans/';
const DAY_MS = 24 * 60 * 60 * 1000;

// The purpose is in what is signed, so that no other token made with the server's
// secret (utils/unsubscribe, utils/accountDeletionLink) can stand in for this one.
const signatureOf = (file, until) => crypto.createHmac('sha256', process.env.JWT_SECRET)
  .update(`label-photo:${file}:${until}`).digest('hex');

/**
 * The address to give to somebody who may see the photo. The same all day (UTC), so
 * that a page which loads its list again does not fetch every photo again. The
 * address of any other photo, or none, comes back as it is.
 */
function labelPhotoAddress(url, now = Date.now()) {
  if (typeof url !== 'string' || !url.startsWith(LABEL_PHOTO_URL)) return url;
  const until = (Math.floor(now / DAY_MS) + 2) * DAY_MS;
  return `${url}?until=${until}&sig=${signatureOf(url.slice(LABEL_PHOTO_URL.length), until)}`;
}

/** Whether a request for the label photo `file` came with an address that is still good. */
function opensLabelPhoto(file, { until, sig } = {}, now = Date.now()) {
  if (typeof until !== 'string' || typeof sig !== 'string' || !(Number(until) > now)) return false;
  const expected = Buffer.from(signatureOf(file, until));
  const given = Buffer.from(sig);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

module.exports = { LABEL_PHOTO_URL, labelPhotoAddress, opensLabelPhoto };
