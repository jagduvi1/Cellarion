/**
 * Which registry wine a label is, from the text and the barcode a phone read.
 * REST: POST /api/wines/check with `label` (services/wineCheck). There is no
 * MCP twin: an assistant reads the label itself and describes the wine. What it
 * describes is looked at here too when nothing else finds it
 * (services/shortNameMatch).
 *
 * No AI is asked. A barcode the registry knows answers first; otherwise every
 * line of the label becomes a query of its own, and the wines that are found
 * are ranked by how much of each is on the label (utils/labelRanking). Only
 * this server's own registry is searched: one that is connected to the shared
 * registry (services/registryBridge) does not ask it here.
 *
 * What was read off a label is used for the search and thrown away: it is not
 * stored or audited, this server does not log it, and no error text repeats it.
 * MongoDB's own log can hold it for a while: it quotes a query that was slow,
 * and MongoDB is given the words of a label while Meilisearch is away.
 *
 * The wines are not chosen, ordered or marked by what the member has, which
 * would tell the program a part of their wine list. A wine of theirs that waits
 * for a check is the one exception: nobody else can see it, and without it they
 * would be told that a wine they have just added is not known. The consent
 * screen promises that the program gets no list of their wines, so of these
 * only one is told, and only when the label names it outright and holds little
 * else (utils/labelRanking namedOutright). A long list of guesses finds none,
 * and a front label sent together with the back hardly ever does.
 */
const WineDefinition = require('../models/WineDefinition');
const { normalizeBarcode } = require('../utils/barcode');
const { grapeSearchNames } = require('../utils/grapeDisplay');
const {
  LIMITS, readLabel, compare, isSure, judge, speaksAgainst, namedOutright, closestByWords,
} = require('../utils/labelRanking');
const { logger } = require('./audit');
const { lookupBarcode } = require('./barcodeLookup');
const searchService = require('./search');
const { loadTerms } = require('./sweetnessOps');
const { wineVisibilityFilter } = require('./wineVisibility');

// What services/wineCheck needs of a wine, by a label or by its id: to tell it, and to work out its fit.
const WINE_POPULATE = [
  { path: 'country', select: 'name' },
  { path: 'region', select: 'name' },
  { path: 'grapes', select: 'name regionalNames' },
];
// What the search index leaves out for everybody (services/search fullSync).
const SEARCHABLE = { nonWine: { $ne: true }, canary: { $ne: true } };
const TEXT_HITS = 60; // taken from MongoDB's text index, about what the lines find together
// Of the member's own waiting wines: the newest are looked through, as after an
// import there can be thousands, and the few that share the most words compared.
const WAITING = Object.freeze({ newest: 500, compared: 10 });
const HIT_FIELDS = 'name producer otherProducers appellation type colour classification labelSweetness country region grapes';

/** A stored wine in the shape the search index has it, which the ranking reads, and with what the index does not hold. */
const asHit = (wine) => ({
  id: String(wine._id),
  name: wine.name,
  producer: wine.producer || '',
  otherProducers: (wine.otherProducers || []).map((other) => other.name),
  appellation: wine.appellation || '',
  type: wine.type,
  colour: wine.colour,
  classification: wine.classification || '',
  labelSweetness: wine.labelSweetness, // its word is known once loadTerms has run
  regionName: wine.region?.name || '',
  countryName: wine.country?.name || '',
  grapeNames: grapeSearchNames(wine).join(', '),
});

/** The wines near these lines: Meilisearch, or MongoDB's text index while it is away, which reads misspelled labels less well. */
async function nearLines({ queries, naming }, limit = LIMITS.hitsPerQuery) {
  if (!queries.length) return [];
  if (searchService.getIsAvailable()) {
    try {
      return await searchService.searchLines(queries, { limit, max: LIMITS.ranked });
    } catch (err) {
      // Its code alone: the message of a refused search can quote the query.
      logger.warn({ code: err.cause?.code || err.code || err.name }, 'A label was matched without Meilisearch');
    }
  }
  const words = [...new Set(naming.flat())].join(' ');
  const found = await WineDefinition.find({ ...SEARCHABLE, $text: { $search: words }, pendingIdentity: { $ne: true } })
    .sort({ score: { $meta: 'textScore' }, _id: 1 }).limit(TEXT_HITS)
    .select(HIT_FIELDS).populate(WINE_POPULATE).lean();
  return found.map(asHit);
}

/** The one of the member's own wines that wait for a check, or of their private drafts, that the label names, or null. */
async function ownWaiting(label, userId) {
  if (!label.queries.length) return null;
  const newest = await WineDefinition.find({ ...SEARCHABLE, createdBy: userId, pendingIdentity: true })
    .sort({ _id: -1 }).limit(WAITING.newest).select(HIT_FIELDS).lean();
  const close = closestByWords(newest, label, WAITING.compared);
  await WineDefinition.populate(close, WINE_POPULATE);
  return namedOutright(close.map(asHit), label);
}

/** The whole rows of these wines the member can see, by id. The index can still hold one that was hidden or merged since. */
async function loadWines(ids, viewer) {
  const wines = await WineDefinition.find({ _id: { $in: ids }, ...SEARCHABLE, ...wineVisibilityFilter(viewer) }).populate(WINE_POPULATE).lean();
  return new Map(wines.map((wine) => [String(wine._id), wine]));
}

/** The registry wines one line of text finds, whole and best first, that the member can see. For services/shortNameMatch. */
async function wineRowsNear(line, userId, limit) {
  const hits = await nearLines({ queries: [line], naming: [line.split(' ')] }, limit);
  const rows = await loadWines(hits.map((hit) => hit.id), { userId, roles: [] });
  return hits.map((hit) => rows.get(String(hit.id))).filter((wine) => wine && wine.pendingIdentity !== true);
}

async function wineOfBarcode(barcode, viewer) {
  const code = normalizeBarcode(barcode);
  const { wine } = code ? await lookupBarcode(code, viewer) : { wine: null };
  return wine ? (await loadWines([wine._id], viewer)).get(String(wine._id)) || null : null;
}

/**
 * The registry wine of a label.
 *
 * @param {{ lines?: string[], barcode?: string }} label – the lines in any
 *   order, also those of several photos; read up to LIMITS (utils/labelRanking).
 *   With those of the back label an answer is seldom sure. A barcode that is
 *   none, or that nobody knows, counts as not sent
 * @param {string} userId – the member, never as a curator
 * @returns {Promise<{ wine: object|null, candidates: { wine: object, score: number }[], read: { by: 'barcode'|'text', vintage: string|null } }>}
 *   `wine`: the one it is, when that is sure; `candidates`: the others it could
 *   be, best first, or all of them when it is not. `by` is 'barcode' when the
 *   barcode gave `wine`.
 */
async function wineOfLabel({ lines = [], barcode }, userId) {
  const viewer = { userId, roles: [] };
  const label = readLabel(lines);
  await loadTerms(); // for the sweetness a wine has in its record and not in its name
  const [coded, near, own] = await Promise.all([wineOfBarcode(barcode, viewer), nearLines(label), ownWaiting(label, userId)]);
  // Each wine once: the index can still hold one that waits for a check again.
  const close = [...near.slice(0, LIMITS.ranked - 1), ...(own ? [own] : [])];
  const { ranked, ahead } = judge([...new Map(close.map((hit) => [hit.id, hit])).values()], label);
  const rows = await loadWines(ranked.map(({ wine }) => wine.id), viewer);
  const shown = ranked.map(({ wine, score }) => ({ wine: rows.get(wine.id), score }))
    .filter(({ wine }) => wine && (wine.pendingIdentity !== true || String(wine._id) === own?.id));

  // Sure only of the wine that was ranked first, never of the next one in its place. The
  // stored wine decides: the index knows neither its classification nor its sweetness.
  const first = shown[0]?.wine;
  const named = ahead && first && String(first._id) === ranked[0].wine.id && isSure(compare(asHit(first), label)) ? first : null;
  const others = (than) => shown.filter(({ wine }) => String(wine._id) !== String(than._id)).slice(0, LIMITS.candidates - 1);
  const answer = (wine, candidates, by) => ({ wine, candidates, read: { by, vintage: label.vintage } });
  if (!coded) return named ? answer(named, others(named), 'text') : answer(null, shown, 'text');

  // One mistaken scan is enough to tie a barcode to the wrong wine. When the text
  // is sure of another one, or speaks against this one, the member is asked.
  const compared = compare(asHit(coded), label);
  return (named && String(named._id) !== String(coded._id)) || speaksAgainst(compared, label, ranked[0])
    ? answer(null, [{ wine: coded, score: compared.score }, ...others(coded)], 'text')
    : answer(coded, others(coded), 'barcode');
}

module.exports = { wineOfLabel, wineRowsNear, WINE_POPULATE };
