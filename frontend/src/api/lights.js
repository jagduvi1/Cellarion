import { JSON_HEADERS } from './apiConstants';

// Cellar lights. A light controller is a device that drives LED strips behind
// the bottles of one cellar. It is bound 1:1 to its own API token, which is
// minted when the controller is added and shown exactly ONCE.

// GET /api/lights/controllers — { controllers: [...], maxControllers }. Each
// controller says whether it is `connected` right now.
export const listLightControllers = (apiFetch) => apiFetch('/api/lights/controllers');

// POST /api/lights/controllers — body: { name, cellarId?, password }.
// Returns { controller, token } where `token` is the plaintext shown exactly ONCE.
// Errors: 400 (name, cellar or the cap), 403 (wrong password — NOT 401, which
// apiFetch treats as session expiry; or no password on the account), 429.
export const createLightController = (apiFetch, { name, cellarId, password }) =>
  apiFetch('/api/lights/controllers', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ name, cellarId: cellarId || undefined, password }),
  });

// PUT /api/lights/controllers/:id — { name?, cellarId? (null takes it out of its cellar) }
export const updateLightController = (apiFetch, id, data) =>
  apiFetch(`/api/lights/controllers/${id}`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });

// DELETE /api/lights/controllers/:id — also ends the controller's token.
export const deleteLightController = (apiFetch, id) =>
  apiFetch(`/api/lights/controllers/${id}`, { method: 'DELETE' });

// POST /api/lights/controllers/:id/test — the test pattern for 30 seconds.
// Returns { frame }; 409 (code lights_controller_not_connected) when the
// controller is not connected.
export const testLightController = (apiFetch, id) =>
  apiFetch(`/api/lights/controllers/${id}/test`, { method: 'POST' });

// ── A rack's light map (which LEDs sit behind which place) ──────────────
// The server works out every place and LED: the set-up screen sends its draft
// and asks the server to light a place. A draft is { controllerId, output,
// rows: [{ row, ledFirst, ledLast }], ledsPerPlace (1, 2 or 3), nudges:
// [{ place, by }] }.

// GET /api/racks/:id/light-map — { rack, supported, layout: { rows: [{ row,
// places }], left } | null, bottles: [{ place, name, vintage, … }], disabled,
// map: { controller, output, rows, ledsPerPlace, nudges } | null, stale, usable }.
export const getRackLightMap = (apiFetch, rackId) => apiFetch(`/api/racks/${rackId}/light-map`);

// PUT /api/racks/:id/light-map — saves the draft; answers like the GET.
export const saveRackLightMap = (apiFetch, rackId, draft) =>
  apiFetch(`/api/racks/${rackId}/light-map`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(draft),
  });

// DELETE /api/racks/:id/light-map
export const deleteRackLightMap = (apiFetch, rackId) =>
  apiFetch(`/api/racks/${rackId}/light-map`, { method: 'DELETE' });

// POST /api/racks/:id/light-map/suggest — { controllerId, output, marked:
// [{ row, ledFirst, ledLast }] } → { rows, alternates, warnings: [{ code, … }] }.
export const suggestRackLightRows = (apiFetch, rackId, { controllerId, output, marked }) =>
  apiFetch(`/api/racks/${rackId}/light-map/suggest`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ controllerId, output, marked }),
  });

// POST /api/racks/:id/light-map/probe — lights for a minute either one LED
// { controllerId, output, led } or one place of a draft { draft, place }
// (then it answers { frame, leds: { output, first, count } }). 409 (code
// lights_controller_not_connected) when the controller is not connected.
// `signal` cancels a probe the set-up screen no longer waits for.
export const probeRackLights = (apiFetch, rackId, body, { signal } = {}) =>
  apiFetch(`/api/racks/${rackId}/light-map/probe`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
    signal,
  });
