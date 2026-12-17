/**
 * Copying one shared-registry wine into this self-hosted install (Registry
 * Bridge). The one body for POST /api/bridge/adopt and the MCP tool
 * copy_registry_wine: it copies the wine (services/registryBridge.adoptWine),
 * writes the audit row when a copy was made, and says why when it was not.
 */
const bridge = require('./registryBridge');
const { logAudit } = require('./audit');

const ADOPT_STATUS = { disabled: 404, invalid: 400, not_found: 404, unavailable: 503, conflict: 409 };
const ADOPT_MESSAGE = {
  disabled: 'This install is not connected to the shared registry.',
  invalid: 'Invalid registry wine id.',
  not_found: 'That wine is no longer in the shared registry.',
  unavailable: 'The shared registry could not be reached right now — try again in a minute, or add the wine by hand.',
  conflict: 'A wine with this identity here is already linked to a different registry wine — an admin can merge or correct it.',
};

/**
 * Copy registry wine `registryId` into this install, or find the copy it
 * already holds. Callers: routes/bridge.js (POST /api/bridge/adopt) and MCP
 * copy_registry_wine. Returns { ok: true, wine, created } with the wine's
 * country, region and grapes populated, or { ok: false, code, status, message }.
 */
async function adoptRegistryWine({ req, via }, registryId) {
  const r = await bridge.adoptWine(registryId, req.user.id);
  if (!r.ok) {
    return { ok: false, code: r.code, status: ADOPT_STATUS[r.code] || 500, message: ADOPT_MESSAGE[r.code] || 'Adoption failed' };
  }
  if (r.created) {
    logAudit(req, 'wine.adopt_registry', { type: 'wine', id: r.wine._id }, {
      registryId: String(registryId), name: r.wine.name, producer: r.wine.producer, ...(via ? { via } : {}),
    });
  }
  return { ok: true, wine: r.wine, created: r.created };
}

module.exports = { adoptRegistryWine, ADOPT_MESSAGE };
