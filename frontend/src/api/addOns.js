import { JSON_HEADERS } from './apiConstants';

// Add-ons (backend routes/addOns.js): first the ones a member has registered
// (Add-ons → Build your own), then the ones a member connects, and last the list
// everybody can look through.
//
// The four calls that change a registered one take the account password. Their
// refusals: 403 for a wrong password or an account without one (not 401, which
// apiFetch treats as an ended session), 400 and 409 with a code (addon_*), 404
// for an add-on that is gone, 429.
const send = (apiFetch, url, method, body) =>
  apiFetch(url, { method, headers: JSON_HEADERS, body: JSON.stringify(body) });

// GET /api/add-ons — { addOns: [{ id, clientId, name, purpose, operator,
// website, privacyUrl, contactEmail, cost, runsOn: 'server' | 'device', rights,
// redirectUris, incomplete, page, check, slug, members: { taken, max } … }], max,
// rules: { version } }. `page` and `check` are the add-on's page and what Cellarion
// said about it (pages/AddOnBuilder); `members.max` is null for a checked one.
// `rights` starts with 'identity'. An `incomplete` one (a removal or a registration that
// stopped half-way) has runsOn null and can only be removed.
export const listAddOns = (apiFetch) => apiFetch('/api/add-ons');

// POST /api/add-ons — body: { password, acceptRules, runsOn, name, purpose,
// operator, website, privacyUrl, contactEmail, cost, rights, redirectUris }.
// 201 { addOn, clientSecret? }: the secret, for one that runs on a server, is
// shown exactly ONCE.
export const registerAddOn = (apiFetch, body) => send(apiFetch, '/api/add-ons', 'POST', body);

// PATCH /api/add-ons/:id — body: the password and any of the fields above, but
// not runsOn. 200 { addOn }. A right left out of `rights` ends at once for
// everyone who connected the add-on.
export const updateAddOn = (apiFetch, id, body) => send(apiFetch, `/api/add-ons/${id}`, 'PATCH', body);

// POST /api/add-ons/:id/secret — 200 { addOn, clientSecret }, shown ONCE; the
// old secret stops working.
export const replaceAddOnSecret = (apiFetch, id, { password }) =>
  send(apiFetch, `/api/add-ons/${id}/secret`, 'POST', { password });

// DELETE /api/add-ons/:id — also ends the connection of everyone who has it.
export const removeAddOn = (apiFetch, id, { password }) =>
  send(apiFetch, `/api/add-ons/${id}`, 'DELETE', { password });

// PUT /api/add-ons/:id/page — body: any of { about, platforms, isFree, getUrl, pictures },
// the last being the names of the pictures to keep, in order. Asks no password: an admin
// reads the page before anybody else does. 200 { addOn }.
export const saveAddOnPage = (apiFetch, id, page) => send(apiFetch, `/api/add-ons/${id}/page`, 'PUT', page);

// POST /api/add-ons/:id/pictures?kind=logo|picture — 201 { addOn }. 400
// addon_picture_invalid, addon_pictures_full.
export const uploadAddOnPicture = (apiFetch, id, kind, file) => {
  const body = new FormData();
  body.append('picture', file);
  return apiFetch(`/api/add-ons/${id}/pictures?kind=${kind}`, { method: 'POST', body });
};

// POST /api/add-ons/:id/check — ask Cellarion to check it: 200 { addOn }. 400
// addon_page_incomplete with the missing `fields`. DELETE takes the question back.
export const askForAddOnCheck = (apiFetch, id) => apiFetch(`/api/add-ons/${id}/check`, { method: 'POST' });
export const takeBackAddOnCheck = (apiFetch, id) => apiFetch(`/api/add-ons/${id}/check`, { method: 'DELETE' });

// GET /api/add-ons/guide — the API document with everything about add-ons in it, for the
// super admin while only they have the feature (pages/Developers). 404 to others then.
export const getAddOnGuide = (apiFetch) => apiFetch('/api/add-ons/guide');

// GET /api/add-ons/consent — what the approve screen shows (pages/ConnectAddOn):
// { addOn: { name, purpose, operator, website, privacyUrl, cost, checked, checkedAt },
// version, rights, held, returnTo: { host, thisDevice }, blocked }. `rights` are
// the ones asked for, 'identity' first; `held` the ones the member's connection
// has already ([] for a new one); `blocked` is null or the body of the refusal
// an Allow would get. `version` goes back with the Allow (approveOAuthConnection
// in api/mcp.js). 404 addon_not_found, 400 addon_link_invalid.
export const getAddOnConsent = (apiFetch, { client_id, redirect_uri, scope }) =>
  apiFetch(`/api/add-ons/consent?${new URLSearchParams({ client_id, redirect_uri, scope })}`);

// GET /api/add-ons/connected — { connected: [{ clientId, name, operator, website,
// privacyUrl, rights, connectedAt, lastUsedAt, gone }] }, the newest first. It
// and the DELETE answer whether or not the add-ons feature is on.
export const listConnectedAddOns = (apiFetch) => apiFetch('/api/add-ons/connected');

// DELETE /api/add-ons/connected/:clientId — ends the connection at once. Asks no
// password. 404 addon_not_connected when there is none.
export const disconnectAddOn = (apiFetch, clientId) =>
  apiFetch(`/api/add-ons/connected/${encodeURIComponent(clientId)}`, { method: 'DELETE' });

// GET /api/add-ons/directory — { addOns: [{ slug, clientId, name, operator, purpose,
// platforms, isFree, cost, logoUrl, comingSoon, checkedAt }] }, by name, and those that are
// coming soon last (their checkedAt is null). Needs no account. 404 while add-ons are closed.
export const getAddOnDirectory = (apiFetch) => apiFetch('/api/add-ons/directory');

// GET /api/add-ons/directory/:slug — { addOn }: the same with about, website, privacyUrl,
// getUrl, pictures and rights.
export const getAddOnPage = (apiFetch, slug) => apiFetch(`/api/add-ons/directory/${encodeURIComponent(slug)}`);
