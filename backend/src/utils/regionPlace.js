/**
 * The place of a wine region, from its country and its names, out of the checked list
 * data/regionPlaces.json. A region that is not in the list has no place, and no dot on the
 * map of the statistics: a dot in the wrong place is worse than none.
 *
 * models/Region asks for a new region, services/regionPlaceBackfill for the ones that are
 * there. One row of the list: { code, name, aliases?, lat, lng, ref? }, `ref` as in
 * models/placeSchema.
 */
const { normalizeString } = require('./normalize');
const LIST = require('../data/regionPlaces.json');

const keyOf = (code, name) => `${code}|${normalizeString(name)}`;

// A region's own name counts before another one's alias.
const index = new Map();
for (const namesOf of [({ name }) => [name], ({ aliases = [] }) => aliases]) {
  for (const row of LIST) {
    for (const name of namesOf(row)) if (!index.has(keyOf(row.code, name))) index.set(keyOf(row.code, name), row);
  }
}

/** { lat, lng, ref? }, or null. `names`: the region's name first, then its synonyms. */
function placeOf(code, names) {
  if (!code) return null;
  const row = names.filter(Boolean).map((name) => index.get(keyOf(code, name))).find(Boolean);
  return row ? { lat: row.lat, lng: row.lng, ...(row.ref ? { ref: row.ref } : {}) } : null;
}

module.exports = { placeOf };
