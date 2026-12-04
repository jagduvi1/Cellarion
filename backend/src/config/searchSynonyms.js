/**
 * Words the wine search treats as the same word (Meilisearch `synonyms`).
 *
 * Each group is mutual: typing any word of a group also finds the others. The
 * registry stores a word one way (regions are mostly kept under their English
 * name, a few under their local one), while people type the abbreviation on
 * their label or the name in their own language; without a group, "Ch Margaux"
 * or "St Emilion" or "Piemonte Nebbiolo" misses the wines it means.
 *
 * Keep a group to words that mean the same place or title and nothing else:
 * a word that is also an appellation of its own (Moselle, for one) stays out,
 * because a group widens every search that contains any of its words.
 * Lower case; accents may be written, the search compares without them.
 */
const SYNONYM_GROUPS = [
  // Abbreviations printed on labels.
  ['château', 'ch'],
  ['saint', 'st'],
  ['sainte', 'ste'],
  ['mount', 'mt'],
  // Regions: the name in the registry first, then the names people type.
  ['burgundy', 'bourgogne', 'burgund'],
  ['tuscany', 'toscana', 'toskana', 'toscane'],
  ['piedmont', 'piemonte', 'piemont'],
  ['sicily', 'sicilia', 'sizilien', 'sicile'],
  ['sardinia', 'sardegna', 'sardinien', 'sardaigne'],
  ['lombardy', 'lombardia', 'lombardei', 'lombardie'],
  ['puglia', 'apulia', 'apulien', 'pouilles'],
  ['catalonia', 'catalunya', 'cataluña', 'katalonien', 'catalogne'],
  ['andalusia', 'andalucía', 'andalusien', 'andalousie'],
  ['corsica', 'corse', 'korsika'],
  ['styria', 'steiermark', 'styrie'],
  ['alsace', 'elsass'],
  ['pfalz', 'palatinate'],
  ['franken', 'franconia', 'franconie'],
  ['lisboa', 'lisbon', 'lissabon', 'lisbonne'],
];

/** The groups as Meilisearch's `synonyms` setting: every word → the rest of its group. */
function meiliSynonyms(groups = SYNONYM_GROUPS) {
  const out = {};
  for (const group of groups) {
    for (const word of group) out[word] = group.filter((other) => other !== word);
  }
  return out;
}

module.exports = { SYNONYM_GROUPS, meiliSynonyms };
