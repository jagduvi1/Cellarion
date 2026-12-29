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
// rows: [{ row, ledFirst, ledLast }], ledsPerPlace (1 to 4, or null), nudges:
// [{ place, by, size? }] } (`by` moves a place along the strip, `size` makes
// its window wider or narrower).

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

// ── What a cellar's lights show (scenes) ─────────────────────────────────
// The server works out every colour and LED; a scene names bottles.

// GET /api/cellars/:id/lights — any member: { controllers: [{ id, name,
// connected }], racks: [{ id, name, state: usable | stale | controller_away,
// controller, connected }], scene: { base, highlight } } (each null, or
// { scene, lens, bottles, secondsLeft }).
export const getCellarLights = (apiFetch, cellarId) => apiFetch(`/api/cellars/${cellarId}/lights`);

// POST /api/cellars/:id/lights/scene — any member. The body is
// { scene: 'locate', bottles: [ids] } (they pulse, 3 minutes), { scene:
// 'place', moves: [{ to: { rack, position }, from?: { rack, position } }] }
// (at most 12, at most 6 of them with a from; the place a bottle goes to
// pulses and the place it leaves is steady, in one hue for each move with a
// from, 3 minutes; a `to` with no from pulses white), { scene:
// 'lens', lens: 'type' | 'maturity' | 'age' | 'rating', bottles?: [ids] }
// (the rack view, 5 minutes), { scene: 'zone', rack: id, zone: name } (a
// rack zone's places in its colour, in the rack view's place, 5 minutes) or
// { scene: 'off', layer?: 'highlight' | 'base' }.
// At most 500 bottles. Answers { layer, secondsLeft, lit, notShown: { reason:
// count }, notShownBottles: [{ id, reason }], superseded? } (a place scene
// also notShownPlaces: [{ rack, position, reason }]), or { off }.
// `keepalive` lets an `off` sent while the page closes still arrive.
export const setLightScene = (apiFetch, cellarId, body, { keepalive } = {}) =>
  apiFetch(`/api/cellars/${cellarId}/lights/scene`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
    ...(keepalive ? { keepalive: true } : {}),
  });
