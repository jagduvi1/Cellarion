import { JSON_HEADERS } from './apiConstants';

// The add-ons a member has registered (Settings → Build an add-on; backend
// routes/addOns.js). The four calls that change something take the account
// password. Their refusals: 403 for a wrong password or an account without one
// (not 401, which apiFetch treats as an ended session), 400 and 409 with a code
// (addon_*), 404 for an add-on that is gone, 429.
const send = (apiFetch, url, method, body) =>
  apiFetch(url, { method, headers: JSON_HEADERS, body: JSON.stringify(body) });

// GET /api/add-ons — { addOns: [{ id, clientId, name, purpose, operator,
// website, privacyUrl, contactEmail, cost, runsOn: 'server' | 'device', rights,
// redirectUris, incomplete, … }], max, rules: { version } }. `rights` starts
// with 'identity'. An `incomplete` one (a removal or a registration that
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
