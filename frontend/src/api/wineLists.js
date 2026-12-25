import { JSON_HEADERS } from './apiConstants';

export const getWineLists = (apiFetch, cellarId) =>
  apiFetch(`/api/wine-lists?cellar=${cellarId}`);

export const createWineList = (apiFetch, data) =>
  apiFetch('/api/wine-lists', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });

export const getWineList = (apiFetch, id) =>
  apiFetch(`/api/wine-lists/${id}`);

/** The own data fields of the cellar's members that the list's editor can offer: { keys }. */
export const getWineListOwnFields = (apiFetch, id) =>
  apiFetch(`/api/wine-lists/${id}/own-fields`);

/** The wines of a cellar to pick for a list, `avgPrice` in `currency`: the list's own. */
export const getCellarWines = (apiFetch, cellarId, currency) =>
  apiFetch(`/api/wine-lists/cellar-wines?cellar=${cellarId}&currency=${encodeURIComponent(currency)}`);

/**
 * Saves a list. `data.expectVersion`, the `__v` of the list as it was read or as
 * the last save answered it, makes the server refuse (409 wine_list_changed) a
 * save that would write over what somebody else changed.
 */
export const updateWineList = (apiFetch, id, data) =>
  apiFetch(`/api/wine-lists/${id}`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });

// Put the wines of MANY bottles on a list in one step (the cellar view's
// select mode). Entries are wine + vintage + size, so duplicates collapse;
// wines already on the list come back in `skipped`.
export const addBottlesToWineList = (apiFetch, id, bottleIds, section) =>
  apiFetch(`/api/wine-lists/${id}/add-bottles`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ bottleIds, ...(section ? { section } : {}) }),
  });

export const deleteWineList = (apiFetch, id) =>
  apiFetch(`/api/wine-lists/${id}`, { method: 'DELETE' });

export const duplicateWineList = (apiFetch, id) =>
  apiFetch(`/api/wine-lists/${id}/duplicate`, { method: 'POST' });

export const publishWineList = (apiFetch, id) =>
  apiFetch(`/api/wine-lists/${id}/publish`, { method: 'POST' });

export const unpublishWineList = (apiFetch, id) =>
  apiFetch(`/api/wine-lists/${id}/unpublish`, { method: 'POST' });

export const uploadWineListLogo = (apiFetch, id, formData) =>
  apiFetch(`/api/wine-lists/${id}/logo`, {
    method: 'POST',
    body: formData,
  });

export const getWineListStats = (apiFetch, id) =>
  apiFetch(`/api/wine-lists/${id}/stats`);

export const previewWineListPdf = (apiFetch, id) =>
  apiFetch(`/api/wine-lists/${id}/preview-pdf`);
