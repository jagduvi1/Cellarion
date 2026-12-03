import { JSON_HEADERS } from './apiConstants';

// Registry Bridge keys (Settings → Connect a self-hosted Cellarion). Account-
// bound `cbr_` keys a self-hosted install uses to reach the shared registry —
// see backend/src/routes/bridgeKeys.js and docs/registry-bridge.md.

// GET /api/bridge/keys — { keys: [...], maxActive, terms: { version, accepted, url } }
export const listBridgeKeys = (apiFetch) => apiFetch('/api/bridge/keys');

// POST /api/bridge/keys — body: { name, password, acceptTerms } for an install
// key; with kind: 'app' and appUrl for an app key on the Registry API. Returns
// { key, id, name, prefix, kind } plus `env` (install) or `api: { baseUrl,
// docs }` (app); `key` is the plaintext shown ONCE.
// Errors: 400 (validation / terms_required / key_cap / invalid_app_url), 403
// (wrong password — NOT 401, which apiFetch would treat as session expiry),
// 429 (auth limit).
export const createBridgeKey = (apiFetch, { name, password, acceptTerms, kind, appUrl }) =>
  apiFetch('/api/bridge/keys', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ name, password, acceptTerms, ...(kind === 'app' ? { kind, appUrl } : {}) }),
  });

// DELETE /api/bridge/keys/:id — revoke; takes effect on the key's next request.
export const revokeBridgeKey = (apiFetch, id) =>
  apiFetch(`/api/bridge/keys/${id}`, { method: 'DELETE' });

// POST /api/bridge/keys/:id/import-window — ×5 quotas for 24 h, once per 30 days.
export const openBridgeImportWindow = (apiFetch, id) =>
  apiFetch(`/api/bridge/keys/${id}/import-window`, { method: 'POST' });

// ── Self-hosted side (this install's own connection to the shared registry) ──

// GET /api/bridge/status — { enabled, reason, url, keyPrefix, blocked, lastError,
// held, removed, lastRefresh, me } — see backend/src/services/registryBridge.js.
export const getBridgeStatus = (apiFetch) => apiFetch('/api/bridge/status');

// POST /api/bridge/adopt — body: { registryId }. Copies one shared-registry wine
// into this install and returns { wine, created } — a normal local wine doc.
// Errors: 400 invalid, 404 not connected / gone from the registry, 503 unreachable.
export const adoptRegistryWine = (apiFetch, registryId) =>
  apiFetch('/api/bridge/adopt', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ registryId }),
  });

// PATCH /api/bridge/refresh — body: { mode: 'weekly' | 'off' }. Admins of this
// install only. 409 env_override while REGISTRY_BRIDGE_REFRESH in .env decides.
export const setBridgeRefreshMode = (apiFetch, mode) =>
  apiFetch('/api/bridge/refresh', {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ mode }),
  });

// ── Contributions: wines made on this install offered to the shared registry
// (backend/src/services/registryContributionOps.js). Offering and taking back
// are for this install's admins.

// GET /api/bridge/contributions — { enabled, offerable, counts: { queued, sent,
// declined, duplicate, failed }, attention: [...] } (admins).
export const getRegistryContributions = (apiFetch) => apiFetch('/api/bridge/contributions');

// GET /api/bridge/contributions/:wineId — { enabled } or { enabled, linked,
// offerable, contribution: { status, notes, duplicateOf, … } | null }.
export const getWineContribution = (apiFetch, wineId) =>
  apiFetch(`/api/bridge/contributions/${encodeURIComponent(wineId)}`);

// POST /api/bridge/contributions — body: { wineIds } or { all: true }.
// 202 { queued, wine? } (wine: the state of a single wine, sent at once).
export const contributeWines = (apiFetch, body) =>
  apiFetch('/api/bridge/contributions', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });

// DELETE /api/bridge/contributions/:wineId — take back an offer nothing on
// cellarion.app waits on. 409 when it is already there.
export const withdrawWineContribution = (apiFetch, wineId) =>
  apiFetch(`/api/bridge/contributions/${encodeURIComponent(wineId)}`, { method: 'DELETE' });
