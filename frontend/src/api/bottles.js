import { JSON_HEADERS } from './apiConstants';
import { textLanguageQuery } from '../utils/textLanguage';

/**
 * Cross-cellar bottle list for the authenticated user.
 * `params` is a plain object whose entries become URL query params
 * (arrays are joined with commas, falsy values are skipped).
 */
export const listBottles = (apiFetch, params = {}) => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === '') continue;
    qs.set(k, Array.isArray(v) ? v.filter(Boolean).join(',') : String(v));
  }
  const query = qs.toString();
  return apiFetch(`/api/bottles${query ? `?${query}` : ''}`);
};

export const getBottle = (apiFetch, id) =>
  apiFetch(`/api/bottles/${id}${textLanguageQuery()}`);

/**
 * The viewer's own story with this bottle's wine: their other bottles of it,
 * how many remain and what happened to the ones already drunk.
 * `vintages`: 'this' (default, the bottle's own vintage) or 'all' — every
 * vintage of the wine as its own group, newest first.
 */
export const fetchLotHistory = (apiFetch, id, { vintages } = {}) =>
  apiFetch(`/api/bottles/${id}/lot-history${vintages ? `?vintages=${encodeURIComponent(vintages)}` : ''}`);

// Create ONE bottle (POST /api/bottles). There is no batch endpoint — a
// multi-bottle add is N sequential calls of this (see AddMoreBottlesModal).
export const createBottle = (apiFetch, data) =>
  apiFetch('/api/bottles', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });

export const updateBottle = (apiFetch, id, data) =>
  apiFetch(`/api/bottles/${id}`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });

export const consumeBottle = (apiFetch, id, data) =>
  apiFetch(`/api/bottles/${id}/consume`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });

// takeOutOfRack: the bottle leaves its rack slot (on the counter, not back in
// the rack); the answer's takenOutOf names the slot it left.
export const openBottle = (apiFetch, id, preservationMethod, { takeOutOfRack } = {}) =>
  apiFetch(`/api/bottles/${id}/open`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(typeof takeOutOfRack === 'boolean' ? { preservationMethod, takeOutOfRack } : { preservationMethod }),
  });

export const undoOpenBottle = (apiFetch, id) =>
  apiFetch(`/api/bottles/${id}/open`, { method: 'DELETE' });

export const pourBottle = (apiFetch, id, ml) =>
  apiFetch(`/api/bottles/${id}/pour`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(ml ? { ml } : {}),
  });

export const undoPour = (apiFetch, id) =>
  apiFetch(`/api/bottles/${id}/pour`, { method: 'DELETE' });

export const undoBottle = (apiFetch, id) =>
  apiFetch(`/api/bottles/${id}/undo`, {
    method: 'POST',
  });

// Put a consumed bottle back to active (inverse of consumeBottle) — for a
// drink/gift/sale logged by mistake. Comes back unplaced.
export const restoreBottle = (apiFetch, id) =>
  apiFetch(`/api/bottles/${id}/restore`, {
    method: 'POST',
  });

// A bottle on order has been delivered: it becomes an ordinary (unplaced)
// bottle in its cellar. arrivedAt is an optional 'YYYY-MM-DD'; default today.
export const markBottleArrived = (apiFetch, id, arrivedAt) =>
  apiFetch(`/api/bottles/${id}/arrive`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(arrivedAt ? { arrivedAt } : {}),
  });

// A delivery of MANY bottles on order, one day for all (action 'arrive').
// A bottle that is not on order comes back in `skipped` as 'not_on_order'.
export const bulkArriveBottles = (apiFetch, bottleIds, arrivedAt) =>
  apiFetch('/api/bottles/bulk', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ action: 'arrive', bottleIds, ...(arrivedAt ? { arrivedAt } : {}) }),
  });

// The bottle was saved under the wrong registry wine: move it to another one,
// keeping all its own data. applyToLot also moves the other bottles of the
// same wine and vintage in the user's own cellars.
export const changeBottleWine = (apiFetch, id, wineDefinitionId, { applyToLot = false } = {}) =>
  apiFetch(`/api/bottles/${id}/change-wine`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ wineDefinitionId, ...(applyToLot ? { applyToLot: true } : {}) }),
  });

export const moveBottle = (apiFetch, id, toCellarId) =>
  apiFetch(`/api/bottles/${id}/move`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ toCellarId }),
  });

// Move MANY bottles to another cellar you own in ONE request (POST
// /api/bottles/bulk-move). Partial success comes back in `skipped`.
export const bulkMoveBottles = (apiFetch, bottleIds, toCellarId) =>
  apiFetch('/api/bottles/bulk-move', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ bottleIds, toCellarId }),
  });

// Move MANY bottles to the cellar's "Recently deleted" (POST
// /api/bottles/bulk-delete). Kept 30 days, restorable; the response carries
// the batchId an Undo restores.
export const bulkDeleteBottles = (apiFetch, bottleIds, { onlyOnOrder = false } = {}) =>
  apiFetch('/api/bottles/bulk-delete', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(onlyOnOrder ? { bottleIds, onlyOnOrder: true } : { bottleIds }),
  });

// A cellar's "Recently deleted", newest first.
export const getRecentlyDeleted = (apiFetch, cellarId) =>
  apiFetch(`/api/bottles/trash?cellar=${encodeURIComponent(cellarId)}`);

// Bring bottles back from "Recently deleted": trash row `ids`, a whole
// `batchId`, or both.
export const restoreRecentlyDeleted = (apiFetch, cellarId, { ids, batchId } = {}) =>
  apiFetch('/api/bottles/trash/restore', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ cellar: cellarId, ...(ids && ids.length ? { ids } : {}), ...(batchId ? { batchId } : {}) }),
  });

// ONE edit applied to MANY bottles (POST /api/bottles/bulk, action 'update').
// `fields` is limited server-side to purchase details, reservation, the drink window and notes.
export const bulkUpdateBottles = (apiFetch, bottleIds, fields) =>
  apiFetch('/api/bottles/bulk', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ action: 'update', bottleIds, fields }),
  });

// A DIFFERENT value per bottle, many bottles in one request
// (POST /api/bottles/bulk-edit): the analytics table's edit mode.
// `edits` = [{ id, fields: { vintage?, price?, currency? } }]; the answer is
// { saved: [{ id, vintage, price, currency }], skipped: [{ id, reason, error? }] }.
export const bulkEditBottles = (apiFetch, edits) =>
  apiFetch('/api/bottles/bulk-edit', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ edits }),
  });

// Mark MANY bottles consumed with one reason and one date (action 'consume').
// Reserved ("spoken for") bottles come back in `skipped` as 'reserved' unless
// includeReserved is set.
export const bulkConsumeBottles = (apiFetch, bottleIds, { reason, note, consumedAt, includeReserved } = {}) =>
  apiFetch('/api/bottles/bulk', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ action: 'consume', bottleIds, reason, note, consumedAt, ...(includeReserved ? { includeReserved: true } : {}) }),
  });

// Put MANY taken-out bottles back (action 'restore') — the Undo of a bulk
// "mark as drunk", in one request. Per bottle: done, or skipped as
// 'not_consumed' (already back), 'restore_window_expired', 'not_found'.
export const bulkRestoreBottles = (apiFetch, bottleIds) =>
  apiFetch('/api/bottles/bulk', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ action: 'restore', bottleIds }),
  });

export const updateConsumedRating = (apiFetch, id, data) =>
  apiFetch(`/api/bottles/${id}/consumed-rating`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });

export const setBottleDefaultImage = (apiFetch, id, imageId) =>
  apiFetch(`/api/bottles/${id}/default-image`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ imageId }),
  });

export const validateImport = (apiFetch, data) =>
  apiFetch('/api/bottles/import/validate', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });

// POST /api/bottles/import/receipt — multipart, field `files`: up to five
// photos of one receipt, or one PDF. apiFetch leaves the Content-Type to the
// browser so the multipart boundary is set. Answers
// { receipt: { documentType, store, purchaseDate, currency }, items, skipped, warnings };
// the items go through validateImport like any parsed file.
export const scanReceipt = (apiFetch, files) => {
  const fd = new FormData();
  for (const file of files) fd.append('files', file);
  return apiFetch('/api/bottles/import/receipt', { method: 'POST', body: fd });
};

export const confirmImport = (apiFetch, data) =>
  apiFetch('/api/bottles/import/confirm', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });
