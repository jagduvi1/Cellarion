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
