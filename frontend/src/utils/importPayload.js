import { photoLinkFor } from './importPhotoLinks';

// The confirm's importKey: made once per reviewed file and sent with every
// try, so the server adds that review's bottles once (backend
// services/importConfirmClaim).
export { newKey as newImportKey } from './randomKey';

/**
 * Builds one /api/bottles/import/confirm item from a review row + the user's
 * selection. Extracted from ImportBottles so the payload boundary is unit-
 * testable: every field the parsers emit and the backend consumes must be
 * forwarded here — a field missing from this mapping silently disappears
 * between the review screen and the created bottle.
 */
export function buildImportItem(r, selection) {
  return {
    wineDefinition: selection !== 'request' && selection !== 'create' ? selection : undefined,
    requestWine: selection === 'request' ? true : undefined,
    // AI-identified NEW wine the user confirmed at review — /confirm creates
    // it (validate is read-only and returns the proposal as aiProposed).
    aiWine: selection === 'create' ? r.aiProposed : undefined,
    wineName: r.item.wineName,
    producer: r.item.producer,
    vintage: r.item.vintage,
    price: r.item.price,
    currency: r.item.currency,
    bottleSize: r.item.bottleSize,
    purchaseDate: r.item.purchaseDate,
    purchaseLocation: r.item.purchaseLocation,
    // The shop's link, what the bottle is kept for and who it is set aside
    // for, as a Cellarion export carries them (the server keeps only an
    // http(s) link and a valid year: backend services/importedBottleFields).
    purchaseUrl: r.item.purchaseUrl,
    occasion: r.item.occasion,
    reservedFor: r.item.reservedFor,
    reservedUntil: r.item.reservedUntil,
    // The retail barcode and the opened (Coravin / preservation) state a
    // Cellarion export carries (backend services/importedBottleFields).
    barcode: r.item.barcode,
    openedAt: r.item.openedAt,
    preservationMethod: r.item.preservationMethod,
    pours: r.item.pours,
    location: r.item.location,
    notes: r.item.notes,
    rating: r.item.rating,
    ratingScale: r.item.ratingScale,
    // CellarTracker imports carry grape varieties and a personal drink
    // window; the backend importer consumes these when present.
    grapes: r.item.grapes,
    // …and geography (CT Appellation, the Country/Region/SubRegion/Appellation
    // Locale path, SubRegion, and a generic appellation column): without it a
    // wine minted from an import loses the appellation the user's own file
    // states, and a curator has to put it back by hand.
    country: r.item.country,
    region: r.item.region,
    appellation: r.item.appellation,
    classification: r.item.classification,
    // The wine colour every parser computes. The mappers return null rather
    // than guessing 'red' (importFields mapWineType): a forwarded value is
    // stored, and a stored guess becomes a fact.
    type: r.item.type,
    // The colour of a sparkling, dessert or fortified wine (a sparkling rosé),
    // where the file states one (a Cellarion export does).
    colour: r.item.colour,
    // CellarTracker tracks spirits beside wine (Category "Distilled", Type
    // "Spirits"). Passed through so the row can be flagged rather than
    // silently filed as a fortified wine.
    nonWineHint: r.item.nonWineHint,
    drinkFrom: r.item.drinkFrom ?? undefined,
    drinkTo: r.item.drinkTo ?? undefined,
    dateAdded: r.item.dateAdded || r.item.purchaseDate,
    // Rack placement — the backend places via rackPosition OR row+col
    // (grid), layer+slotInLayer (shelf), and sizes auto-created racks from
    // the per-item rackType/rackRows/rackCols hints (utils/rackImport.js).
    rackName: r.item.rackName,
    rackPosition: r.item.rackPosition,
    row: r.item.row,
    col: r.item.col,
    layer: r.item.layer,
    slotInLayer: r.item.slotInLayer,
    internalSlot: r.item.internalSlot,
    rackType: r.item.rackType,
    rackRows: r.item.rackRows,
    rackCols: r.item.rackCols,
    addToHistory: r.item.addToHistory,
    consumedReason: r.item.consumedReason,
    consumedAt: r.item.consumedAt,
    consumedRating: r.item.consumedRating,
    consumedRatingScale: r.item.consumedRatingScale,
    consumedNote: r.item.consumedNote,
    // Wishlist destination (e.g. Vivino scan-history sent to the wishlist):
    // the backend creates a WishlistItem instead of a Bottle.
    addToWishlist: r.item.addToWishlist,
    // Bought, not delivered yet (a CellarTracker pending purchase): the
    // bottle is created ON ORDER, with the expected month when known.
    onOrder: r.item.onOrder,
    expectedArrival: r.item.expectedArrival,
    // A reference to the photo the owner took in another cellar app (a Ma
    // Cave à Vins export). The link itself stays in the browser until
    // applyImportPhotoChoice puts it in, when the owner asked for the photos.
    photoRef: r.item.photoRef,
  };
}

/**
 * The review step's "Not delivered yet" choice, applied to the confirm items:
 * every row that becomes a bottle in the cellar is imported ON ORDER instead.
 * Rows going to history or the wishlist are left alone, and a row already on
 * order keeps its own expected month.
 */
export function applyImportOnOrder(items, { onOrder, expectedArrival } = {}) {
  if (!onOrder) return items;
  return items.map((it) => {
    if (it.addToHistory || it.addToWishlist || it.onOrder) return it;
    // Not in the cellar yet, so in no rack: the file's placement is dropped
    // (otherwise the import would create racks that stay empty).
    const {
      rackName, rackPosition, row, col, layer, slotInLayer, internalSlot, rackType, rackRows, rackCols,
      ...rest
    } = it;
    return { ...rest, onOrder: true, expectedArrival: expectedArrival || undefined };
  });
}

/**
 * The "bring in the photos" choice, applied to the confirm items. Every item
 * loses its photo reference and any photo link a file put on it; only when
 * the owner ticked the box on the file's photo notice (utils/importMaCave
 * maCaveWarnings, `include`) does an item get its photo link back, from the
 * links of the file in hand (utils/importPhotoLinks). So no link reaches the
 * server before /confirm, none without the tick, and a reference from another
 * file or a resumed draft brings none.
 */
export function applyImportPhotoChoice(items, importWarnings) {
  const wanted = (importWarnings || []).some((w) => w.code === 'macave-photos' && w.include === true);
  return items.map(({ photoUrl, photoRef, ...rest }) => {
    const link = wanted ? photoLinkFor(photoRef) : undefined;
    return link ? { ...rest, photoUrl: link } : rest;
  });
}
