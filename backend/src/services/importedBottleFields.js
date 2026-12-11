// What an import file can say about a bottle beyond its wine, price and
// place: its retail barcode, the shop's link, who it is set aside for, and its
// opened (Coravin / preservation) state. One body
// for both importers, the bottle import (routes/import.js POST /confirm) and
// the cellar import (services/cellarImport.js), so a file brings a bottle in
// the same way through either. A Cellarion export carries these fields
// (services/cellarExport.js), and so does a file another tool writes in the
// same format.

const { normalizeBarcode } = require('../utils/barcode');
const { stripHtml, isSafeUrl } = require('../utils/sanitize');
const { parseDrinkYear } = require('../utils/validation');
const { PRESERVATION_METHODS } = require('../utils/openBottleUtils');
const { ORDERED_STATUS } = require('../config/constants');
const { learnBarcodesSoon } = require('./barcodeRegistry');

// The Bottle schema's caps.
const MAX_URL = 2048;
const MAX_RESERVED_FOR = 200;

/**
 * Puts the file's barcode, shop link, reservation and opened state on a new,
 * unsaved bottle; call it once the bottle's status is set. Forgiving like the
 * rest of the import: a code that is not a public GTIN, a link that is not
 * http(s), a year out of range, an unreadable date, an unknown method or an
 * impossible pour is dropped and the bottle still imports. A bottle on order
 * has not been opened, so it gets no opened state.
 * Callers: routes/import.js POST /confirm, services/cellarImport.js.
 */
function applyImportedBottleFields(bottle, item) {
  const code = normalizeBarcode(item.barcode);
  if (code) bottle.barcode = code;

  // Only an http(s) address, as the add form requires (services/bottleOps).
  const url = typeof item.purchaseUrl === 'string' ? item.purchaseUrl.trim() : '';
  if (url && url.length <= MAX_URL && isSafeUrl(url)) bottle.purchaseUrl = url;

  // A bottle is reserved when either is set; a calendar year, like drinkFrom.
  const reservedFor = typeof item.reservedFor === 'string'
    ? (stripHtml(item.reservedFor) || '').trim().slice(0, MAX_RESERVED_FOR)
    : '';
  if (reservedFor) bottle.reservedFor = reservedFor;
  const reservedUntil = parseDrinkYear(item.reservedUntil, 'reservedUntil');
  if (reservedUntil.ok && reservedUntil.value !== undefined) bottle.reservedUntil = reservedUntil.value;

  if (!item.openedAt || bottle.status === ORDERED_STATUS) return;
  const openedAt = new Date(item.openedAt);
  if (isNaN(openedAt.getTime())) return;
  bottle.openedAt = openedAt;
  if (PRESERVATION_METHODS.includes(item.preservationMethod)) bottle.preservationMethod = item.preservationMethod;
  if (Array.isArray(item.pours)) {
    // The Bottle schema's bounds: 1–6000 ml a pour.
    bottle.pours = item.pours
      .map((p) => ({ at: p?.at ? new Date(p.at) : new Date(), ml: Math.round(Number(p?.ml)) }))
      .filter((p) => !isNaN(p.at.getTime()) && Number.isFinite(p.ml) && p.ml >= 1 && p.ml <= 6000)
      .slice(0, 100);
  }
}

/**
 * Teaches the shared registry the barcodes an import brought in, as a bottle
 * added by hand does (services/barcodeRegistry.js), one code after another in
 * the background. Callers: routes/import.js POST /confirm and
 * services/cellarImport.js (never for a demo clone).
 */
function learnImportedBarcodes(items) {
  learnBarcodesSoon((items || []).map((it) => normalizeBarcode(it && it.barcode)), { via: 'import' });
}

module.exports = { applyImportedBottleFields, learnImportedBarcodes };
