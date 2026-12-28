/**
 * The rows of a semi-blind line-up. Two people can bring the same wine, or the
 * host pours one twice on purpose. The tasters then read one row for it, "× 2",
 * and a "which wine" guess that names the row is right for either glass:
 * nothing at the table would tell the two apart.
 *
 * This is the one place that says which wines belong together. The list, the
 * menus and the points all go by it (services/tastingView, tastingGuess through
 * the view, tastingEntryOps, tastingOps.removeWine).
 *
 * The same wine is the same wine of the same vintage, read off the label kept
 * with the tasting, as the list writes it. Never off the registry: two of its
 * wines merged into one months later would change the points of an evening that
 * is over. A wine without a year is the same as the same wine without one, and
 * never the same as one with a year: nobody has said that it is of that year.
 *
 * A row goes by the pick key of its wine that was put in first, so a late
 * bottle that turns out to be the same wine leaves a choice already made as it
 * was. What was put in when says nothing about the glasses, and the key is
 * random.
 *
 * Pure functions over plain objects.
 */
const { normalizeWineName } = require('../utils/normalize');

// A letter or a figure the normaliser has no place for.
const DROPPED = /(?![a-z0-9])[\p{L}\p{N}]/u;

/**
 * A text as it is compared: without case, accents and signs, and a dash is a
 * space ("Châteauneuf-du-Pape" is "Chateauneuf du Pape"). Upper case comes
 * first because it writes "Großes" as a label without the ß does, "GROSSES".
 * The normaliser drops a letter that is not a to z under its accent, and with
 * it what tells two wines apart ("Ασύρτικο", "Ξινόμαυρο"): a text it would take
 * letters from keeps them, and the stars of a star grade.
 */
function folded(text) {
  const spaced = String(text || '').toUpperCase().toLowerCase().replace(/[-–—]/g, ' ');
  const plain = spaced.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!DROPPED.test(plain)) return normalizeWineName(spaced);
  return plain.replace(/[^\p{L}\p{M}\p{N}\s*★]/gu, '').replace(/\s+/g, ' ').trim();
}

// The vintages that say there is no year to go by. Which of them a label has
// says how the wine was put in, not what it is: a bottle saved without one is
// NV in its cellar, and a wine of the registry, or one typed in, has nothing.
const NO_YEAR = ['', 'nv', 'unknown'];

/**
 * What a wine's label reads as in the list: producer, name and vintage, with a
 * producer the name already carries read once (tastingShared.wineLine) and a
 * year only where there is one, also where somebody typed "NV" after the name.
 * Empty for a label that names nothing.
 */
function readsAs({ label }) {
  const { name, producer, vintage } = label || {};
  const [called, by, year] = [folded(name), folded(producer), folded(vintage)];
  const wine = (called.includes(by) ? called : `${by} ${called}`).trim();
  if (NO_YEAR.includes(year)) return wine.replace(/ nv$/, '');
  return wine && `${wine} ${year}`;
}

// An id tells when a wine was put in, wherever the host has moved it since.
const inOrderOfComing = (a, b) => (String(a._id) < String(b._id) ? -1 : 1);

/**
 * The rows these wines stand in. A wine nobody named is like no other one.
 * → Map(wine id → [the wines of its row, itself among them, the one put in first ahead])
 */
function rowsByWine(wines) {
  const rows = new Map();
  const rowOf = new Map();
  for (const wine of [...(wines || [])].sort(inOrderOfComing)) {
    const reads = readsAs(wine) || String(wine._id);
    if (!rows.has(reads)) rows.set(reads, []);
    rows.get(reads).push(wine);
    rowOf.set(String(wine._id), rows.get(reads));
  }
  return rowOf;
}

/** The pick key of the row a wine stands in, by the wine's id, or null where there is none. */
const rowKeyOf = (rows, wineId) => rows.get(String(wineId))?.[0].pick || null;

/**
 * The update that takes one wine of a row out of a running flight while the
 * same wine stays in another glass. The guesses that name the one taken out go
 * over to the one that stays, in the same step: they said the right wine, and
 * where a glass of it is revealed already their points are on the table. The
 * row keeps its key, for a choice that is still on its way from a phone. Used
 * by tastingOps.removeWine. An aggregation pipeline, because it reads the
 * entries it rewrites.
 * → { stays: the wine that takes the guesses, update }
 */
function takenOutOfRow(row, wine) {
  const stays = row.find((one) => one !== wine);
  const left = { $filter: { input: '$wines', as: 'wine', cond: { $ne: ['$$wine._id', wine._id] } } };
  const overToIt = { $mergeObjects: ['$$entry', { guess: { $mergeObjects: ['$$entry.guess', { wine: stays._id }] } }] };
  return {
    stays,
    update: [{
      $set: {
        version: { $add: ['$version', 1] },
        wines: { $map: { input: left, as: 'wine', in: { $cond: [{ $eq: ['$$wine._id', stays._id] }, { $mergeObjects: ['$$wine', { pick: row[0].pick }] }, '$$wine'] } } },
        entries: { $map: { input: '$entries', as: 'entry', in: { $cond: [{ $eq: ['$$entry.guess.wine', wine._id] }, overToIt, '$$entry'] } } },
      },
    }],
  };
}

module.exports = { rowsByWine, rowKeyOf, takenOutOfRow };
