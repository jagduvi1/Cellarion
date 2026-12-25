/**
 * One producer, several names: an estate that was renamed, or one that is known by two
 * names. The rows are models/ProducerNames, and a wine carries the other names of its
 * producer in `otherProducers`, so nothing here reads the database.
 */
const { normalizeString, normalizeProducerKey } = require('./normalize');
const { producerSegment } = require('./wineIdentity');

/** Do two normalized spellings differ only by decoration? (token subset,
 *  either direction — "philipp kuhn" ⊂ "weingut philipp kuhn", and the
 *  reverse when the typed form is the fuller one) */
const decorationOnlyDiff = (aNorm, bNorm) => {
  const a = new Set(aNorm.split(' ').filter(Boolean));
  const b = new Set(bNorm.split(' ').filter(Boolean));
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const t of small) if (!big.has(t)) return false;
  return true;
};

/**
 * Whether two names are the same one, written a little differently ("Château Philippe le
 * Hardi", "Philippe le Hardi"). Stricter than the comparison key, which makes one of
 * "Château de Santenay" and "Domaine de Santenay". A single word is only itself: "Santenay"
 * is a village and not the estate.
 */
function isSameProducerName(a, b) {
  const [x, y] = [normalizeString(a || ''), normalizeString(b || '')];
  if (!x || !y) return false;
  if (x === y) return true;
  const words = Math.min(x.split(' ').length, y.split(' ').length);
  return words > 1 && producerSegment(a) === producerSegment(b) && decorationOnlyDiff(x, y);
}

/** The names of a wine's producer, the stored one first. */
const producerNamesOf = (wine) => [wine.producer || '', ...(wine.otherProducers || []).map((other) => other.name)];

/** The comparison key for a wine's producer that is one for all its names: for grouping wines that may be doubles. */
const producerGroupKey = (wine) => producerNamesOf(wine).map((name) => normalizeProducerKey(name)).filter(Boolean).sort()[0] || '';

/** The name that stood on the label in this year. The stored one, unless an older name is known to have been in use then. */
function producerOnLabel(wine, vintage) {
  const year = Number(vintage);
  if (!Number.isInteger(year) || year <= 0) return wine.producer;
  const inUse = (wine.otherProducers || [])
    .filter((other) => other.kind === 'former' && other.lastVintage && year <= other.lastVintage)
    .sort((a, b) => a.lastVintage - b.lastVintage);
  return inUse[0]?.name || wine.producer;
}

module.exports = { decorationOnlyDiff, isSameProducerName, producerNamesOf, producerGroupKey, producerOnLabel };
