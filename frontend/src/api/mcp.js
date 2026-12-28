import { JSON_HEADERS } from './apiConstants';

// Recent AI activity (the Settings section of that name). Reads the
// McpActionLog ledger for the logged-in user and reverts individual actions.
// JWT-only: these paths live under /api/mcp but are NOT in apiTokenAuth's
// SCOPE_ALLOWLIST, so a `cel_` token cannot read or unwind the ledger — only
// the user's own browser session can. See backend/src/routes/mcp.js.

// GET /api/mcp/activity — { activity: [...], total, revert_window_days }
// Newest first. Each entry: { id, tool, action, summary, cellar_id, bottle_id,
// by ('token'|'session'), reversed, via_undo, revertible, created_at }.
export const getMcpActivity = (apiFetch, { limit = 50, skip = 0 } = {}) =>
  apiFetch(`/api/mcp/activity?limit=${limit}&skip=${skip}`);

// POST /api/mcp/activity/:id/revert — reverse ONE past action via the same
// engine undo_last uses. Returns { reverted: true, summary, data } on success;
// 409 conflict (already reverted / world moved on / too old), 404, 403, 400.
export const revertMcpActivity = (apiFetch, id) =>
  apiFetch(`/api/mcp/activity/${id}/revert`, { method: 'POST', headers: JSON_HEADERS });

// GET /api/mcp/oauth/consent — { name }: who wants to connect, as the server has
// it, or null for a program without a name. The address of the connect page can be
// written by anybody, so a name in it is not shown. 404 for a program the server
// does not know.
export const getAiClient = (apiFetch, clientId) =>
  apiFetch(`/api/mcp/oauth/consent?client_id=${encodeURIComponent(clientId)}`);

// POST /api/mcp/oauth/approve — the OAuth 2.1 consent decision, for a one-click
// AI connector (the /connect-ai/authorize page) and for an add-on (the
// /add-ons/connect page). `body` carries the OAuth request params the backend
// redirected here with, `approved` (true/false) and the chosen `scopes`; for an
// add-on also the `version` of what the page showed.
// Returns { redirect } for BOTH approve and deny — the browser is sent there
// (the external client's redirect_uri). JWT-only: the backend re-validates the
// whole request server-side, so this is the user's consent, not a trust point.
export const approveOAuthConnection = (apiFetch, body) =>
  apiFetch('/api/mcp/oauth/approve', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
