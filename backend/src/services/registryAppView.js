/**
 * What an app key is shown on the Registry API (routes/bridgeV1.js, served at
 * /api/registry/v1 and /api/bridge/v1; the key's kind decides, not the path).
 *
 * An app key gets the open layer of the Registry Data Terms
 * (frontend/src/pages/RegistryTerms.js, section 2): each wine's identity, the
 * address of its page, its description and style sentence as its public page
 * shows them, and its published public values. Only when the app asks
 * (`?include=image`) does a wine also carry a member's photo of its label.
 * Never the drink windows, the structured tasting profile or the community
 * rating, which an install key receives. Every app reply carries the licence
 * block. The API only ever adds fields, so this starts narrow.
 */
const { siteBaseUrl } = require('../utils/siteUrl');
const { publicProfileSummary } = require('./registryTiering');
const { absoluteImageUrl } = require('./photoState');
const { coerceStringQuery } = require('../utils/validation');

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
 * The wine's photo when it may be handed on: a member's own photo, held as a
 * file here. A link to somewhere else, an inline picture and any picture with
 * a credit are not. Only an admin can set a credit (services/imageOps
 * sanitizeCredit), and one marks a picture that belongs to someone else and
 * is shown here with permission.
 */
function shareablePhotoUrl(w) {
  const img = typeof w.image === 'string' ? w.image.trim() : '';
  if (!img || /^(https?:|data:)/i.test(img)) return null;
  if (typeof w.imageCredit === 'string' && w.imageCredit.trim()) return null;
  return absoluteImageUrl(img);
}

/**
 * An identity as an app sees it: the install identity without its picture
 * fields, plus `image` (a URL or null) when the app asked for photos.
 * @param {object} ident  the protocol identity (routes/bridgeV1.js identity())
 * @param {object} wine   the wine row it was built from
 */
function appIdentity(ident, wine, { images = false } = {}) {
  const { image, imageCredit, ...rest } = ident;
  return images ? { ...rest, image: shareablePhotoUrl(wine) } : rest;
}

/**
 * One wine as GET /wines/:id answers an app key. No LWIN code: hardly any wine
 * carries one, and the codes are Liv-ex's under a licence of their own, so the
 * field waits until it has something to say (fields are only ever added).
 * @param {object} ident   the protocol identity of the wine
 * @param {object} wine    the wine row (aiProfile, updatedAt)
 * @param {Array}  values  the published public values, as an install gets them
 */
function appWine(ident, wine, values, { images = false } = {}) {
  return {
    ...appIdentity(ident, wine, { images }),
    updatedAt: wine.updatedAt || null,
    profile: publicProfileSummary(wine.aiProfile),
    values,
  };
}

module.exports = {
  isAppKey, wantsImages, wineUrl, licenceBlock, shareablePhotoUrl, appIdentity, appWine,
  ATTRIBUTION, PHOTO_CREDIT,
};
