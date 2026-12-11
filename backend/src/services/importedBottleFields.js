// What an import file can say about a bottle that the add form does not ask:
// its retail barcode and its opened (Coravin / preservation) state. One body
// for both importers, the bottle import (routes/import.js POST /confirm) and
// the cellar import (services/cellarImport.js), so a file brings a bottle in
// the same way through either. A Cellarion export carries these fields
// (services/cellarExport.js), and so does a file another tool writes in the
// same format.

const { normalizeBarcode } = require('../utils/barcode');
const { PRESERVATION_METHODS } = require('../utils/openBottleUtils');
const { ORDERED_STATUS } = require('../config/constants');
const { learnBarcodesSoon } = require('./barcodeRegistry');

/**
 * Puts the file's barcode and opened state on a new, unsaved bottle; call it
 * once the bottle's status is set. Forgiving like the rest of the import: a
 * code that is not a public GTIN, an unreadable date, an unknown method or an
 * impossible pour is dropped and the bottle still imports. A bottle on order
 * has not been opened, so it gets no opened state.
 * Callers: routes/import.js POST /confirm, services/cellarImport.js.
 */
function applyImportedBottleFields(bottle, item) {
  const code = normalizeBarcode(item.barcode);
  if (code) bottle.barcode = code;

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
