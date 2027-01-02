import { JSON_HEADERS } from './apiConstants';
import { textLanguageQuery } from '../utils/textLanguage';

export const listCellars = (apiFetch) => apiFetch('/api/cellars');

export const getCellar = (apiFetch, id, params = '') =>
  apiFetch(`/api/cellars/${id}${params ? `?${params}` : ''}`);

export const getCellarStatistics = (apiFetch, id, currency) =>
  apiFetch(`/api/cellars/${id}/statistics?currency=${currency}`);

/** Bottles per maturity stage, for the filter's maturity buttons: { maturity, total }. */
export const getCellarMaturityCounts = (apiFetch, id) =>
  apiFetch(`/api/cellars/${id}/maturity-counts`);

/**
 * What the price slider of the filter window stands on, for one cellar or
 * several: { stops, lowest, highest, unpriced, currency }, the amounts it stops
 * at, the exact lowest and highest price, and how many bottles have no price.
 * `signal` cancels a request the window no longer needs.
 */
export const getPriceStops = (apiFetch, cellarIds, currency, { signal } = {}) =>
  apiFetch(`/api/cellars/multi/price-stops?${new URLSearchParams({ cellars: cellarIds.join(','), priceCurrency: currency })}`, { signal });

/**
 * The rating a bottle of this wine and vintage would show once added to the
 * cellar, from the bottles of it the member drank: { drunkRating: { rating
 * (0–100), count } | null }. `signal` cancels a lookup the form no longer needs.
 */
export const getDrunkRating = (apiFetch, id, wineId, vintage, { signal } = {}) =>
  apiFetch(`/api/cellars/${id}/drunk-rating?${new URLSearchParams({ wine: wineId, vintage })}`, { signal });

export const getCellarAudit = (apiFetch, id) =>
  apiFetch(`/api/cellars/${id}/audit`);

export const getCellarHistory = (apiFetch, id, params = '') =>
  apiFetch(`/api/cellars/${id}/history${params ? `?${params}` : ''}`);

// Bottles bought for this cellar that have not arrived yet (status 'ordered').
export const getCellarOnOrder = (apiFetch, id) =>
  apiFetch(`/api/cellars/${id}/on-order`);

// Cross-cellar (multi-select) views. `params` is a URLSearchParams string that
// must include `cellars=id1,id2,...` plus any search/filter params.
export const getMultiCellarBottles = (apiFetch, params = '') =>
  apiFetch(`/api/cellars/multi/bottles${params ? `?${params}` : ''}`);

export const getMultiCellarHistory = (apiFetch, params = '') =>
  apiFetch(`/api/cellars/multi/history${params ? `?${params}` : ''}`);

export const updateCellar = (apiFetch, id, data) =>
  apiFetch(`/api/cellars/${id}`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  });

export const deleteCellar = (apiFetch, id) =>
  apiFetch(`/api/cellars/${id}`, { method: 'DELETE' });

export const updateCellarColor = (apiFetch, id, color) =>
  apiFetch(`/api/cellars/${id}/color`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ color }),
  });

// Hand the cellar to another member. The outgoing owner stays on as an editor,
// so the "build it for someone, then give it to them" workflow keeps working.
export const transferCellarOwnership = (apiFetch, id, newOwnerId) =>
  apiFetch(`/api/cellars/${id}/transfer-ownership`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ newOwnerId }),
  });

// One wine and vintage in a cellar: the page behind a grouped "n identical
// bottles" entry.
export const getCellarVintage = (apiFetch, id, wineId, vintage) =>
  apiFetch(`/api/cellars/${id}/vintages/${wineId}/${encodeURIComponent(vintage || 'NV')}${textLanguageQuery()}`);
