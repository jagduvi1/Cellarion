/**
 * Registry copies on a SELF-HOSTED install: wines its users adopted from the
 * shared registry through the Bridge (services/registryBridge.adoptWine). A
 * copy carries `registryId`; once the registry reports the wine removed
 * (`registryRemovedAt`), the copy is left alone and is a local wine like any
 * other.
 *
 * A copy's public page on the install names the registry's own page as its
 * canonical address (routes/og/wine.js), and the install's sitemap leaves
 * copies out (routes/sitemap.js). Search engines then index the registry's
 * page once, instead of a duplicate of it on every connected install.
 */
const client = require('./registryBridgeClient');

/**
 * The MongoDB filter for "is a registry copy". A fresh object per call.
 * Used by the sitemap and by the Bridge's weekly refresh and its status card.
 */
function registryCopyFilter() {
  return { registryId: { $exists: true, $ne: null }, registryRemovedAt: null };
}

/** The same test for one loaded wine. */
function isRegistryCopy(wine) {
  return !!(wine && wine.registryId && !wine.registryRemovedAt);
}

/**
 * The registry's page for a copy, for the canonical link on the copy's public
 * page (routes/og/wine.js). Built from the slug the registry last sent, else
 * from the registry id, which the registry redirects to the current slug.
 * null for a wine that is not a copy.
 */
function registryPageUrl(wine) {
  if (!isRegistryCopy(wine)) return null;
  const { url } = client.config();
  return `${url}/wines/${encodeURIComponent(wine.registrySlug || wine.registryId)}`;
}

module.exports = { registryCopyFilter, isRegistryCopy, registryPageUrl };
