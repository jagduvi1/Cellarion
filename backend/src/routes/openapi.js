/**
 * GET /api/openapi.json — the public API contract (openapi/document.js) — and
 * GET /api/registry/openapi.json — the Registry API's (openapi/registryDocument.js),
 * each for THIS server's version, so a self-hosted server describes what it
 * really offers. Public, read-only and readable cross-origin, for OpenAPI
 * tools and the /developers pages. No token; nothing personal in them.
 */
const express = require('express');
const { version } = require('../../package.json');
const { buildOpenApiDocument } = require('../openapi/document');
const { buildRegistryDocument } = require('../openapi/registryDocument');
const { siteBaseUrl } = require('../utils/siteUrl');

/** A router that serves one document, built once per process. */
function documentRoute(build) {
  const router = express.Router();
  let cached = null;
  const document = () => {
    if (!cached) cached = JSON.stringify(build({ version, serverUrl: siteBaseUrl() }));
    return cached;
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
