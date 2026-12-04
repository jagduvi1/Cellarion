/**
 * What an app key is shown on the Registry API (routes/bridgeV1.js, served at
 * /api/registry/v1 and /api/bridge/v1; the key's kind decides, not the path).
 *
 * An app key gets the open layer of the Registry Data Terms
 * (frontend/src/pages/RegistryTerms.js, section 2): each wine's identity, the
 * address of its page, its description as its public page shows it, and its
 * published public values. Not the style sentence the public page shows
 * beside the description: it is the structured profile (body, tannin,
 * acidity, sweetness) in words, and that stays out of the open layer. Only when the app asks
 * (`?include=image`) does a wine also carry a member's own photo of its
 * bottle (memberPhotoPaths).
 * Never the drink windows, the structured tasting profile or the community
 * rating, which an install key receives. Every app reply carries the licence
 * block. The API only ever adds fields, so this starts narrow.
 */
const { siteBaseUrl } = require('../utils/siteUrl');
const { publicProfileSummary } = require('./registryTiering');
const { absoluteImageUrl } = require('./photoState');
const { coerceStringQuery } = require('../utils/validation');
const BottleImage = require('../models/BottleImage');

// Worded as the Registry Data Terms, section 2, word them.
const ATTRIBUTION = 'Wine data from the Cellarion registry (cellarion.app), ODbL';
const PHOTO_CREDIT = 'Photo: Cellarion registry';

/** Whether the request came with an app key. A key without a kind is an install key. */
function isAppKey(req) {
  return !!(req.bridge && req.bridge.keyDoc && req.bridge.keyDoc.kind === 'app');
}

/** Whether the app asked for photos: `?include=image` (a comma list, for what may come later). */
function wantsImages(req) {
  return coerceStringQuery(req.query && req.query.include).split(',').map((s) => s.trim()).includes('image');
}

/** The address of a wine's public page on this site. */
function wineUrl(w) {
  return `${siteBaseUrl()}/wines/${encodeURIComponent(w.slug || String(w._id))}`;
}

/** The licence block every app reply carries. */
function licenceBlock() {
  return {
    data: { name: 'ODbL-1.0', url: 'https://opendatacommons.org/licenses/odbl/1-0/', contents: 'DbCL-1.0', attribution: ATTRIBUTION },
    photos: { credit: PHOTO_CREDIT, use: 'Show a photo next to its wine; do not collect the photos.' },
    terms: `${siteBaseUrl()}/terms`,
  };
}

/**
 * The wine's photo path when it is held as a file here and carries no
 * credit, else null. A link to somewhere else and an inline picture are never
 * handed on, and neither is a picture with a credit: only an admin can set
 * one (services/imageOps sanitizeCredit), and it marks a picture that belongs
 * to someone else and is shown here with permission.
 */
function localUncreditedPhoto(w) {
  const img = typeof w.image === 'string' ? w.image.trim() : '';
  if (!img || /^(https?:|data:)/i.test(img)) return null;
  if (typeof w.imageCredit === 'string' && w.imageCredit.trim()) return null;
  return img;
}

/**
 * Which of these wines' photos may be handed on to an app: a local,
 * uncredited photo that a member took of their own bottle, i.e. one whose
 * BottleImage row has a bottle. A photo attached straight to the wine by an
 * admin or a curator may come from a producer's site even without a credit,
 * and a photo with no row cannot be traced, so neither is handed on.
 * Callers: routes/bridgeV1.js search, GET /wines/:id and GET /requests, for
 * an app key that asked for photos (photosFor). Returns a Set of paths.
 */
async function memberPhotoPaths(wines) {
  const paths = [...new Set(wines.map(localUncreditedPhoto).filter(Boolean))];
  if (!paths.length) return new Set();
  const rows = await BottleImage.find({
    $or: [{ processedUrl: { $in: paths } }, { originalUrl: { $in: paths } }],
    bottle: { $ne: null },
  }).select('processedUrl originalUrl -_id').lean();
  const wanted = new Set(paths);
  const found = new Set();
  for (const r of rows) {
    for (const u of [r.processedUrl, r.originalUrl]) if (wanted.has(u)) found.add(u);
  }
  return found;
}

/** The photos an app may be given for these wines, or null when it did not ask (`?include=image`). */
async function photosFor(req, wines) {
  return wantsImages(req) ? memberPhotoPaths(wines) : null;
}

/** The wine's photo as a URL when it is among the member photos found for it, else null. */
function shareablePhotoUrl(w, memberPhotos) {
  const img = localUncreditedPhoto(w);
  return img && memberPhotos && memberPhotos.has(img) ? absoluteImageUrl(img) : null;
}

/**
 * An identity as an app sees it: the install identity without its picture
 * fields, plus `image` (a URL or null) when the app asked for photos.
 * @param {object} ident   the protocol identity (routes/bridgeV1.js identity())
 * @param {object} wine    the wine row it was built from
 * @param {Set|null} photos  photosFor(): null when the app did not ask
 */
function appIdentity(ident, wine, { photos = null } = {}) {
  const { image, imageCredit, ...rest } = ident;
  return photos ? { ...rest, image: shareablePhotoUrl(wine, photos) } : rest;
}

/**
 * One wine as GET /wines/:id answers an app key. No LWIN code: hardly any wine
 * carries one, and the codes are Liv-ex's under a licence of their own, so the
 * field waits until it has something to say (fields are only ever added).
 * @param {object} ident   the protocol identity of the wine
 * @param {object} wine    the wine row (aiProfile, updatedAt)
 * @param {Array}  values  the published public values, as an install gets them
 */
function appWine(ident, wine, values, { photos = null } = {}) {
  return {
    ...appIdentity(ident, wine, { photos }),
    updatedAt: wine.updatedAt || null,
    profile: appProfile(wine.aiProfile),
    values,
  };
}

/** The description and who wrote it, as the public page shows them; null without a description. */
function appProfile(aiProfile) {
  const summary = publicProfileSummary(aiProfile);
  return summary ? { description: summary.description, source: summary.source } : null;
}

module.exports = {
  isAppKey, wantsImages, wineUrl, licenceBlock, memberPhotoPaths, photosFor, shareablePhotoUrl, appIdentity, appWine,
  ATTRIBUTION, PHOTO_CREDIT,
};
