// The cellar list's "Producer A–Z" order: producer, then the wine's name,
// then the vintage, oldest first, non-vintage after the years. The direction
// turns only the producers around; one producer's wines read the same way in
// both, so its cuvées and vintages stay together in a fixed order. A bottle
// with no producer comes last either way.
//
// One comparator for every path that sorts a cellar, so the order is the same
// with or without a search: the list in routes/cellars.js and
// services/crossCellarQuery.js (sortBottlesByProducer in
// services/cellarGroupedPage.js), and the ranked search in
// services/bottleSearch.js.

const PRODUCER_SORT = 'producer';

// Case and accents do not count: "Château" sorts with "Chateau".
const textKey = (value) => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase();

/**
 * The keys compareProducerOrder reads, from a bottle's producer, wine name and
 * vintage (plain values; a vintage that is not a year sorts after the years).
 */
function producerOrderKey({ producer, wineName, vintage }) {
  const year = Number(vintage);
  return {
    producer: textKey(producer),
    wineName: textKey(wineName),
    vintage: vintage !== '' && vintage != null && Number.isInteger(year) ? year : Infinity,
  };
}

/** Compares two producerOrderKey results; dir -1 is Producer Z–A. */
function compareProducerOrder(a, b, dir = 1) {
  if (a.producer !== b.producer) {
    if (!a.producer) return 1;
    if (!b.producer) return -1;
    return (a.producer < b.producer ? -1 : 1) * dir;
  }
  if (a.wineName !== b.wineName) return a.wineName < b.wineName ? -1 : 1;
  if (a.vintage === b.vintage) return 0;
  return a.vintage < b.vintage ? -1 : 1;
}

module.exports = { PRODUCER_SORT, producerOrderKey, compareProducerOrder };
