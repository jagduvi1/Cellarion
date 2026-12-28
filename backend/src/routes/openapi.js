/**
 * GET /api/openapi.json — the public API contract (openapi/document.js) — and
 * GET /api/registry/openapi.json — the Registry API's (openapi/registryDocument.js),
 * each for THIS server's version, so a self-hosted server describes what it
 * really offers. Public, read-only and readable cross-origin, for OpenAPI
 * tools and the /developers pages. No token; nothing personal in them.
 */
const express = require('express');
const { version } = require('../../package.json');
const featureFlags = require('../config/featureFlags');
const { buildOpenApiDocument } = require('../openapi/document');
const { buildRegistryDocument } = require('../openapi/registryDocument');
const { siteBaseUrl } = require('../utils/siteUrl');

/**
 * A router that serves one document, built once for each state of the add-ons
 * flag: a super admin changes it while the server runs, and the next reader
 * must see it. Everybody reads the same document, so a feature that only the
 * super admin has is off in it. The Registry API's document is the same in
 * every state.
 */
function documentRoute(build) {
  const router = express.Router();
  const cached = new Map();
  const document = () => {
    const addOns = featureFlags.publicState('addOns');
    if (!cached.has(addOns)) cached.set(addOns, JSON.stringify(build({ version, serverUrl: siteBaseUrl(), addOns })));
    return cached.get(addOns);
  };
  router.get('/', (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.removeHeader('Access-Control-Allow-Credentials');
    res.set('Cache-Control', 'public, max-age=300');
    res.type('application/json').send(document());
  });
  return router;
}

module.exports = documentRoute(buildOpenApiDocument);
module.exports.registryDocumentRoute = documentRoute(buildRegistryDocument);
