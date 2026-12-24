import { JSON_HEADERS, API_URL } from './apiConstants';

// Tastings (backend routes/tastings.js for members, routes/tastingGuest.js
// for guests). The member functions take `apiFetch` first, like every module
// here. A guest has no session: the guest functions take the key their
// browser got when they joined (utils/tastingStore) and use plain fetch,
// so a guest's request can never trip the member session's refresh.

const json = (method, data) => ({ method, headers: JSON_HEADERS, body: JSON.stringify(data) });
const since = (version) => (Number.isInteger(version) ? `?v=${version}` : '');

// ── Members ─────────────────────────────────────────────────────────────────

/** → { tastings, truncated }. With `q`, the ones whose name or place holds that text, or a wine the member may know to be in them. */
export const getTastings = (apiFetch, { q, ...options } = {}) => apiFetch(`/api/tastings${q ? `?q=${encodeURIComponent(q)}` : ''}`, options);

/** The tasting; with `version`, only when it moved since ({ unchanged, version } otherwise). */
export const getTasting = (apiFetch, id, { version, signal } = {}) =>
  apiFetch(`/api/tastings/${id}${since(version)}`, { signal });

/**
 * data: its settings; with `group` it is that group's next evening, whose members are invited. With a `requestKey`
 * (utils/randomKey) the same start sent again answers with the first tasting.
 */
export const createTasting = (apiFetch, data) => apiFetch('/api/tastings', json('POST', data));

/** settings: the fields to change; with `seats`, shown: { seated: [taster ids] }, whom of the waiting list the host was told it gives one. */
export const updateTasting = (apiFetch, id, settings) => apiFetch(`/api/tastings/${id}`, json('PATCH', settings));

export const deleteTasting = (apiFetch, id) => apiFetch(`/api/tastings/${id}`, { method: 'DELETE' });

/** wines: [{ bottleId } | { wineId, vintage? } | { name, producer?, vintage? }], each with an optional flight; shown: config/tastings asShown. */
export const addTastingWines = (apiFetch, id, wines, shown) => apiFetch(`/api/tastings/${id}/wines`, json('POST', { wines, shown }));

/** order: every wine once, [{ id, flight }], in pouring order. */
export const arrangeTastingWines = (apiFetch, id, order) => apiFetch(`/api/tastings/${id}/wines`, json('PUT', { order }));

/** What a wine is, for the guessing: only the fields sent change. */
export const setTastingWineAnswer = (apiFetch, id, wineId, answer) =>
  apiFetch(`/api/tastings/${id}/wines/${wineId}`, json('PATCH', { answer }));

/** The countries, regions and grapes a guess is picked from. */
export const getTastingVocabulary = (apiFetch, { signal } = {}) => apiFetch('/api/tastings/vocabulary', { signal });

/** The flavours offered while a taster types one: { lang, words: [{ name }] }, the same for every tasting. */
export const getTastingFlavourWords = (apiFetch, { signal } = {}) => apiFetch('/api/tastings/flavour-words', { signal });

export const removeTastingWine = (apiFetch, id, wineId) => apiFetch(`/api/tastings/${id}/wines/${wineId}`, { method: 'DELETE' });

// Where each taster brings a bottle, the member's own (not the host's flight).
/** wines: [{ bottleId } | { wineId, vintage? } | { name, producer?, vintage? }]; shown: config/tastings asShown. → { tasting, added, skipped } */
export const bringTastingWines = (apiFetch, id, wines, { shown, signal } = {}) => apiFetch(`/api/tastings/${id}/my-wines`, { ...json('POST', { wines, shown }), signal });

export const setMyTastingWineAnswer = (apiFetch, id, wineId, answer, { signal } = {}) =>
  apiFetch(`/api/tastings/${id}/my-wines/${wineId}`, { ...json('PATCH', { answer }), signal });

export const takeBackTastingWine = (apiFetch, id, wineId, { signal } = {}) => apiFetch(`/api/tastings/${id}/my-wines/${wineId}`, { method: 'DELETE', signal });

/** → { tasting, invited, skipped: [{ id, reason }], quiet?: [ids] }; quiet are the ones who were invited without a notification. */
export const inviteToTasting = (apiFetch, id, userIds) => apiFetch(`/api/tastings/${id}/invitations`, json('POST', { userIds }));

export const respondToTasting = (apiFetch, id, accept) => apiFetch(`/api/tastings/${id}/respond`, json('POST', { accept }));

/** Seat people without a phone, by name: the host types in what they write on paper. */
export const addPaperTasters = (apiFetch, id, names) => apiFetch(`/api/tastings/${id}/paper-tasters`, json('POST', { names }));

export const setTastingHelper = (apiFetch, id, tasterId) => apiFetch(`/api/tastings/${id}/helper`, json('PUT', { tasterId }));

export const removeTaster = (apiFetch, id, tasterId) => apiFetch(`/api/tastings/${id}/tasters/${tasterId}`, { method: 'DELETE' });

/** The host gives a seat to somebody on the waiting list, first in line or not. */
export const giveTastingSeat = (apiFetch, id, tasterId) => apiFetch(`/api/tastings/${id}/tasters/${tasterId}/seat`, { method: 'PUT' });

/**
 * The host's note of what the evening cost: { total?, currency?, people?: [{ id, inSplit?, paid? }] }, only what is sent
 * changes; or { gone: 0, shown: { gone } }, which takes out the shares of people who left, as many as the host was shown.
 * With a total or a currency, `shown` is { totals, currencies }: all that stood in the two fields while it was typed. Over
 * anything else it is refused.
 */
export const setTastingCost = (apiFetch, id, cost) => apiFetch(`/api/tastings/${id}/cost`, json('PATCH', cost));

export const leaveTasting = (apiFetch, id, { signal } = {}) => apiFetch(`/api/tastings/${id}/me`, { method: 'DELETE', signal });

export const setTastingJoinLink = (apiFetch, id, { open, reset = false }) =>
  apiFetch(`/api/tastings/${id}/join-link`, json('PUT', { open, reset }));

/** The join link as a QR code: { url, dataUrl }. */
export const getTastingJoinQr = (apiFetch, id) => apiFetch(`/api/tastings/${id}/join-qr`);

export const joinTasting = (apiFetch, code) => apiFetch('/api/tastings/join', json('POST', { code }));

/** A member of the tasting's group comes to it: a seat, or a place on the waiting list where every one is taken. → { tasting, waiting } */
export const takeTastingSeat = (apiFetch, id) => apiFetch(`/api/tastings/${id}/seat`, { method: 'POST' });

/** A guest who signed in takes their seat, and what they scored, along. */
export const claimGuestSeat = (apiFetch, id, guestKey) => apiFetch(`/api/tastings/${id}/claim`, json('POST', { guestKey }));

export const startTasting = (apiFetch, id) => apiFetch(`/api/tastings/${id}/start`, { method: 'POST' });

/** what: { letters: [...] } | { next: true } | { flight: n } | { all: true } */
export const revealTasting = (apiFetch, id, what) => apiFetch(`/api/tastings/${id}/reveal`, json('POST', what));

/** Say of the glass with this letter that its bottle was faulty, or that it was not. */
export const markTastingGlass = (apiFetch, id, letter, faulty) =>
  apiFetch(`/api/tastings/${id}/glasses/${encodeURIComponent(letter)}`, json('PATCH', { faulty }));

export const closeTasting = (apiFetch, id) => apiFetch(`/api/tastings/${id}/close`, { method: 'POST' });

// With `forTaster` (a taster's id) it is the host who types in what that
// taster on paper wrote. The other `options` of the two below are the
// request's own: `signal`, and `keepalive` for a send on the way out of the page.
const forWhom = (forTaster) => (forTaster ? `?for=${encodeURIComponent(forTaster)}` : '');

/**
 * Only the fields sent change: { score?, scale?, note?, guess?, grid?, flavours?, flavoursShown? }; of a grid only the steps sent. The flavours are
 * sent whole, with every word this screen has had for the glass: one the server holds that is not among those stays.
 */
export const saveTastingEntry = (apiFetch, id, letter, fields, { forTaster, ...options } = {}) =>
  apiFetch(`/api/tastings/${id}/entries/${encodeURIComponent(letter)}${forWhom(forTaster)}`, { ...json('PUT', fields), ...options });

/** order: the letters of every wine of the flight that is not revealed, best first; [] clears the ranking. */
export const saveTastingRanking = (apiFetch, id, flight, order, { forTaster, ...options } = {}) =>
  apiFetch(`/api/tastings/${id}/ranking${forWhom(forTaster)}`, { ...json('PUT', { flight, order }), ...options });

export const answerTastingNotes = (apiFetch, id, save) => apiFetch(`/api/tastings/${id}/notes`, json('POST', { save }));

export const answerTastingBottle = (apiFetch, id, letter, drunk) =>
  apiFetch(`/api/tastings/${id}/bottles/${encodeURIComponent(letter)}`, json('POST', { drunk }));

/**
 * The host's text about a closed tasting, and whether it is published on a page of its own. shown: what the screen had,
 * with a text: { published }, the page there or not, and { editedAt }, of the text this one replaces. → { tasting, changed }
 */
export const setTastingWriteup = (apiFetch, id, { text, published, shown }) => apiFetch(`/api/tastings/${id}/writeup`, json('PUT', { text, published, shown }));

/** A moderator takes a reported page down. shown: { editedAt }, of the text as they read it. */
export const takeDownTastingWriteup = (apiFetch, id, { shown } = {}) => apiFetch(`/api/tastings/${id}/writeup/takedown`, json('POST', { shown }));

// ── Guests ──────────────────────────────────────────────────────────────────

const guestFetch = (path, { guestKey, ...options } = {}) => fetch(`${API_URL}/api/tasting-guest${path}`, {
  ...options,
  headers: { ...(options.headers || {}), ...(guestKey ? { Authorization: `Bearer ${guestKey}` } : {}) },
});

/** What a join link leads to: { invite: { name, host, date, place, started, bring, offer } }; offer is what a yes gets: 'seat', 'waiting' or 'none'. */
export const getTastingInvite = (code, { signal } = {}) => guestFetch(`/invite/${encodeURIComponent(code)}`, { signal });

/** → 201 { tastingId, guestKey, tasting }. The key is in this answer and nowhere else. */
export const joinTastingAsGuest = (code, name) => guestFetch('/join', json('POST', { code, name }));

export const getGuestTasting = (guestKey, id, { version, signal } = {}) => guestFetch(`/${id}${since(version)}`, { guestKey, signal });

export const saveGuestEntry = (guestKey, id, letter, fields, options = {}) =>
  guestFetch(`/${id}/entries/${encodeURIComponent(letter)}`, { guestKey, ...json('PUT', fields), ...options });

export const saveGuestRanking = (guestKey, id, flight, order, options = {}) =>
  guestFetch(`/${id}/ranking`, { guestKey, ...json('PUT', { flight, order }), ...options });

/** A guest types the wine they bring: [{ name, producer?, vintage? }]; shown: config/tastings asShown. */
export const bringGuestWines = (guestKey, id, wines, { shown, signal } = {}) =>
  guestFetch(`/${id}/my-wines`, { guestKey, ...json('POST', { wines, shown }), signal });

export const setMyGuestWineAnswer = (guestKey, id, wineId, answer, { signal } = {}) =>
  guestFetch(`/${id}/my-wines/${wineId}`, { guestKey, ...json('PATCH', { answer }), signal });

export const takeBackGuestWine = (guestKey, id, wineId, { signal } = {}) => guestFetch(`/${id}/my-wines/${wineId}`, { guestKey, method: 'DELETE', signal });

export const getGuestVocabulary = (guestKey, id, { signal } = {}) => guestFetch(`/${id}/vocabulary`, { guestKey, signal });

export const getGuestFlavourWords = (guestKey, id, { signal } = {}) => guestFetch(`/${id}/flavour-words`, { guestKey, signal });

export const leaveTastingAsGuest = (guestKey, id, { signal } = {}) => guestFetch(`/${id}/me`, { guestKey, method: 'DELETE', signal });

// ── Anyone who has the link of a write-up (backend routes/tastingWriteups.js) ─

const anyoneFetch = (path, options) => fetch(`${API_URL}${path}`, options);
const writeupPath = (token) => `/api/tasting-writeups/${encodeURIComponent(token)}`;

/** The page of a published write-up: { page }. */
export const getTastingWriteup = (token, { signal } = {}) => anyoneFetch(writeupPath(token), { signal });

/** Report it: { reason, details? }. `apiFetch` of who is signed in, or null: a reader without an account can, too. */
export const reportTastingWriteup = (apiFetch, token, data) => (apiFetch || anyoneFetch)(`${writeupPath(token)}/report`, json('POST', data));
