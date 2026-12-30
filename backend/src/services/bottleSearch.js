/**
 * Cellar search, on MongoDB.
 *
 * There is no bottles search index: it would hold a second copy of every
 * bottle — private notes included — for queries that are always about one
 * user's own cellars, would have to be written on every bottle change, and
 * would drift from the database. A cellar is small (at most a few thousand
 * bottles), so this module loads the cellars in scope from MongoDB and
 * matches in memory, with a search index's matching rules:
 *
 *  - case and accents are ignored, and words split on anything that is not a
 *    letter or a digit ("Châteauneuf-du-Pape" is chateauneuf / du / pape);
 *  - the last word matches as a prefix while it is still being typed ("barol"
 *    finds Barolo);
 *  - typos: one from 5 letters, two from 9, a wrong first letter counting as
 *    two — "chardonay", "barollo" and "chateu margo" find their wines;
 *  - words typed apart match one written together ("chateau neuf") and one
 *    typed word matches two written apart ("pinotnoir");
 *  - several words: bottles matching all of them first, then bottles matching
 *    only the leading ones, dropping words from the end — Meilisearch's
 *    "last" matching strategy (the first word must always match);
 *  - ranking: more words matched, fewer typos, the words closer together, a
 *    more important field (FIELDS order), the requested sort, then earlier in
 *    the field and exact words over prefixes and typos.
 *
 * Facet counts come from the same pass (searchBottles) or, for a plain cellar
 * page with no search, from one grouping query (bottleFacets). Every facet
 * value is returned, with no cap per facet.
 *
 * Besides the wine and the bottle's own text, a bottle is found by its extra
 * facts (attachFacts): the published registry values of its wine and the
 * personal data entries its page shows — their values, never their key names.
 *
 * Meilisearch serves the shared wine registry and the forum (services/search).
 */
const mongoose = require('mongoose');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const WineDefinition = require('../models/WineDefinition');
const { CONSUMED_STATUSES, NOT_IN_CELLAR_STATUSES, ORDERED_STATUS } = require('../config/constants');
const { grapeSearchNames } = require('../utils/grapeDisplay');
const { PRODUCER_SORT, producerOrderKey, compareProducerOrder } = require('../utils/producerOrder');
const { editDistance } = require('../utils/textDistance');
const { publishedValuesForBottles } = require('./registryDataOps');
const { listForBottles } = require('./personalData');
const { loadTerms } = require('./sweetnessOps');
const { PAID_FIELDS, priceRangeTest, priceOrderValue } = require('./bottlePrice');
const { CATEGORY_WINE_SELECT, parseSweetnessFilter, sweetnessFilterValue } = require('./sweetnessCategory');

// Searchable fields, most important first — the order is the field ranking.
// `facts` sits below the wine's own fields and above the notes: a curated
// fact says more about the bottle than free text does.
const FIELDS = ['wineName', 'producer', 'appellation', 'countryName', 'regionName', 'grapeNames', 'type', 'facts', 'notes', 'location', 'vintage', 'otherProducers'];
const FACETS = ['type', 'countryName', 'regionName', 'appellation', 'vintage', 'countryId', 'regionId', 'grapeIds', 'sweetnessCategory'];
// 'other' = the non-wine category (WineDefinition.nonWine): a cider in the
// cellar is filtered and counted as Other, never as the type it was typed with.
const VALID_TYPES = ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified', 'other'];
// The producer order is producer, wine name and vintage together (utils/producerOrder).
const SORT_FIELDS = { name: 'wineName', createdAt: 'createdAt', vintage: 'vintage', price: 'price', rating: 'rating', [PRODUCER_SORT]: PRODUCER_SORT };

const MAX_QUERY_WORDS = 10;      // Meilisearch read at most ten query words too
// Bounds on the matching work one request can ask for:
// the edit distance is quadratic in word length, and a search runs on the one
// Node process every user shares. Without these, ten 5,000-character query
// words against notes carrying 5,000-character words cost seconds of CPU.
const MAX_QUERY_CHARS = 200;     // the query is read up to here — the MCP tool's cap, far more than anyone types
const MAX_WORD_CHARS = 32;       // a longer word, in the query or in a bottle, is read up to here
const MAX_TYPO_WORD_CHARS = 24;  // longer words match exactly or as a prefix only — no typo tolerance
const NEAR = 3;                  // words further apart than this count as not near
const FAR = NEAR + 1;            // proximity cost of words not near, or in different fields
const MAX_OCCURRENCES = 16;      // per query word per bottle — enough to rank, bounded on long notes
// Only text and list facts are searched: a number, a yes/no or a date would
// answer queries it has nothing to do with (an ABV of 13 for "13").
const FACT_TYPES = ['text', 'enum'];
// A bottle's facts are read up to this length, however many entries the
// cellar's members write on it. Any cellar role may write an entry (notes need
// an editor), and facts are charged to the kept documents like notes: at the
// notes' 5,000 a viewer's long entries could push a large cellar out of
// DOCS_MAX_BYTES and make every keystroke reload it.
const MAX_FACTS_CHARS = 1000;

const isObjectId = (v) => /^[a-f0-9]{24}$/i.test(String(v));

// ── Text ────────────────────────────────────────────────────────────────────

// Case- and accent-folded: NFKD splits "é" into "e" plus a combining mark,
// which is dropped. æ and œ are letters of their own to NFKD, so unfold them.
function fold(value) {
  return String(value)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/æ/g, 'ae')
    .replace(/œ/g, 'oe');
}

const WORD = /[\p{L}\p{N}]+/gu;
const ENDS_WITH_SEPARATOR = /[^\p{L}\p{N}]$/u;
// A comma, full stop, "!" or "?" followed by a space, or any ";", ends a
// phrase: the index moved the next word 8 positions on, so words on either
// side are never near each other ("Syrah, Merlot" in the grape list).
const HARD_SEPARATOR = /[,.!?]\s|;/;

// Words are read up to MAX_WORD_CHARS, in a query and in a bottle alike, so
// the two still compare equal.
const cut = (word) => (word.length > MAX_WORD_CHARS ? word.slice(0, MAX_WORD_CHARS) : word);

function toWords(value) {
  if (value === undefined || value === null || value === '') return [];
  return (fold(value).match(WORD) || []).map(cut);
}

// Folding can turn one character into several words (U+FDFA becomes four).
// Real text has at most one word per two characters ("a b c"), so a field
// keeps no more than that: what a kept document weighs stays within what it
// is charged for by its length (docBytes), and so does what a search
// allocates while it runs.
const wordLimit = (length) => Math.max(16, Math.ceil(length / 2));

/** Words with the positions the index gave them. */
function tokenize(value) {
  const words = [];
  const positions = [];
  if (value === undefined || value === null || value === '') return { words, positions };
  const raw = String(value);
  const text = fold(raw);
  const limit = wordLimit(raw.length);
  let end = null;
  let pos = 0;
  for (const m of text.matchAll(WORD)) {
    if (words.length === limit) break;
    if (end !== null) pos += HARD_SEPARATOR.test(text.slice(end, m.index)) ? 8 : 1;
    words.push(cut(m[0]));
    positions.push(pos);
    end = m.index + m[0].length;
  }
  return { words, positions };
}

// Filter and facet values compare the way the index compared them: trimmed
// and lower-cased, accents kept.
const facetKey = (value) => String(value).trim().normalize('NFKD').toLowerCase();

// ── Matching ────────────────────────────────────────────────────────────────

const typoBudget = (length) => (length > MAX_TYPO_WORD_CHARS ? 0 : length >= 9 ? 2 : length >= 5 ? 1 : 0);

const EXACT = { typos: 0, exact: true };
const AS_PREFIX = { typos: 0, exact: false };
const ONE_TYPO = { typos: 1, exact: false };
const TWO_TYPOS = { typos: 2, exact: false };

/** How a query element matches one word of a bottle: null, or { typos, exact }. */
function matchWord(element, word) {
  if (word === element.text) return EXACT;
  if (element.prefix && word.startsWith(element.text)) return AS_PREFIX;
  if (element.budget === 0) return null;
  const chars = Array.from(word);
  const distance = editDistance(element.chars, chars, element.budget, element.prefix);
  // A wrong first letter costs two typos, as it did in Meilisearch.
  const sameFirst = chars[0] === element.chars[0];
  if (distance === 1) return sameFirst ? ONE_TYPO : (element.budget >= 2 ? TWO_TYPOS : null);
  if (distance === 2 && sameFirst && element.budget >= 2) return TWO_TYPOS;
  return null;
}

/**
 * The query as match elements: every word, plus every run of two and three
 * consecutive words joined together, each with its typo budget (a joined run
 * gets one typo fewer per extra word) and whether it may match as a prefix
 * (it ends with the last word, and the query does not end in a separator).
 */
function parseQuery(query) {
  const raw = Array.from(String(query || '')).slice(0, MAX_QUERY_CHARS).join('');
  const words = toWords(raw).slice(0, MAX_QUERY_WORDS);
  if (words.length === 0) return null;
  const open = !ENDS_WITH_SEPARATOR.test(fold(raw));
  const elements = [];
  const add = (from, to) => {
    const text = words.slice(from, to + 1).join('');
    const chars = Array.from(text);
    elements.push({
      from,
      to,
      text,
      chars,
      prefix: open && to === words.length - 1,
      budget: Math.max(0, typoBudget(chars.length) - (to - from)),
    });
  };
  for (let i = 0; i < words.length; i++) {
    add(i, i);
    if (i + 1 < words.length) add(i, i + 1);
    if (i + 2 < words.length) add(i, i + 2);
  }
  return { words, elements };
}

/**
 * Every place a query element matches in one bottle: occurrences[e] lists
 * { field, pos, span, typos, exact }. `memo` caches word → matching elements
 * across the whole scope, so each distinct word is compared once per request.
 */
function findOccurrences(doc, parsed, memo) {
  const { elements } = parsed;
  const occurrences = elements.map(() => []);
  const push = (e, occurrence) => {
    if (occurrences[e].length < MAX_OCCURRENCES) occurrences[e].push(occurrence);
  };
  doc.fields.forEach(({ words, positions }, field) => {
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const pos = positions[i];
      let matches = memo.get(word);
      if (matches === undefined) {
        matches = [];
        elements.forEach((element, e) => {
          const m = matchWord(element, word);
          if (m) matches.push([e, m]);
        });
        memo.set(word, matches);
      }
      for (const [e, m] of matches) push(e, { field, pos, span: 1, typos: m.typos, exact: m.exact });
      // Typed as one word, written here as two adjacent ones ("pinotnoir" →
      // "pinot noir"); also a joined run ("pino tnoir" → "pinotnoir").
      // Counts one typo.
      const next = words[i + 1];
      if (next !== undefined && positions[i + 1] === pos + 1) {
        elements.forEach((element, e) => {
          if (element.text.length > word.length
            && element.text.startsWith(word) && element.text.slice(word.length) === next) {
            push(e, { field, pos, span: 2, typos: 1, exact: false });
          }
        });
      }
    }
  });
  return occurrences;
}

/**
 * Proximity of two consecutive query elements: 1 = adjacent in order, up to
 * NEAR words apart, written the other way round one more, FAR otherwise or
 * in different fields.
 */
function pairProximity(as, bs) {
  let best = FAR;
  for (const a of as) {
    for (const b of bs) {
      if (a.field !== b.field) continue;
      const aEnd = a.pos + a.span - 1;
      const d = b.pos > aEnd ? b.pos - aEnd : a.pos - b.pos + 1;
      if (d < best) best = d > NEAR ? FAR : d;
    }
  }
  return best;
}

// A word's distance from where the query puts it, in the index's buckets:
// exact up to 15, then 24, then powers of two, then coarse cost bands.
function positionCost(distance) {
  const p = distance < 16 ? distance : distance < 24 ? 24 : 2 ** Math.ceil(Math.log2(distance));
  if (p <= 1) return p;
  if (p <= 4) return 2;
  if (p <= 7) return 3;
  if (p <= 11) return 4;
  if (p <= 16) return 5;
  if (p <= 24) return 6;
  if (p <= 64) return 7;
  if (p <= 256) return 8;
  if (p <= 1024) return 9;
  return 10;
}

const startsWithWords = (words, prefix) => prefix.every((w, i) => words[i] === w);

/**
 * Rank one bottle against the query, or null when it does not match. Each
 * number mirrors one of the index's ranking rules (lower is better, except
 * `bucket`):
 *  - bucket: how many leading query words match — the "last" matching
 *    strategy drops words from the end, and the first word must match;
 *  - typos: fewest typos over a cover of those words by single words and
 *    joined runs (a run of k words costs k on top of its own typos);
 *  - proximity: consecutive covered words, see pairProximity (a joined run
 *    costs NEAR per extra word inside it);
 *  - attribute: the most important field each covered element occurs in;
 *  - position: how far each element sits from its place in the query;
 *  - exactness: 0 when a whole field is exactly the words that matched
 *    exactly, 1 when a field starts with them, else 2 + the words that did
 *    not match exactly.
 */
function rankDocument(doc, parsed, memo) {
  const occurrences = findOccurrences(doc, parsed, memo);
  const { elements } = parsed;
  const n = parsed.words.length;
  const elementTypos = (e) => {
    const own = Math.min(...occurrences[e].map((o) => o.typos));
    const runLength = elements[e].to - elements[e].from + 1;
    return runLength > 1 ? own + runLength : own;
  };
  // reach[i]: fewest typos covering words 0..i-1, with the element used last.
  const reach = new Array(n + 1).fill(null);
  reach[0] = { typos: 0, element: -1 };
  let bucket = 0;
  for (let i = 0; i < n; i++) {
    elements.forEach((element, e) => {
      if (element.to !== i || !reach[element.from] || occurrences[e].length === 0) return;
      const typos = reach[element.from].typos + elementTypos(e);
      if (!reach[i + 1] || typos < reach[i + 1].typos) reach[i + 1] = { typos, element: e };
    });
    if (reach[i + 1]) bucket = i + 1;
  }
  if (bucket === 0) return null;

  const path = [];
  for (let i = bucket; i > 0;) {
    const e = reach[i].element;
    path.unshift(e);
    i = elements[e].from;
  }
  // Every later rule looks only at the matches the typo rule kept, as the
  // index did: "france" ranks a bottle by its country "France" (no typo), not
  // by "Francs" in its name (one typo).
  const kept = path.map((e) => {
    const fewest = Math.min(...occurrences[e].map((o) => o.typos));
    return occurrences[e].filter((o) => o.typos === fewest);
  });
  let proximity = 0;
  let attribute = 0;
  let position = 0;
  const exactWords = [];
  path.forEach((e, k) => {
    const occ = kept[k];
    const element = elements[e];
    if (k > 0) proximity += pairProximity(kept[k - 1], occ);
    proximity += (element.to - element.from) * NEAR;
    attribute += Math.min(...occ.map((o) => o.field));
    position += Math.min(...occ.map((o) => positionCost(Math.abs(o.pos - element.from))));
    if (element.from === element.to && occ.some((o) => o.exact)) exactWords.push(element.text);
  });
  let exactness = 2 + (bucket - exactWords.length);
  if (exactWords.length > 0) {
    for (const { words } of doc.fields) {
      if (words.length === exactWords.length && startsWithWords(words, exactWords)) { exactness = 0; break; }
      if (exactness > 1 && words.length > exactWords.length && startsWithWords(words, exactWords)) exactness = 1;
    }
  }
  return { bucket, typos: reach[bucket].typos, proximity, attribute, position, exactness };
}

// ── Documents ───────────────────────────────────────────────────────────────

const populatedName = (ref) => (ref && typeof ref === 'object' && ref.name) || '';
const refId = (ref) => (ref ? String(ref._id || ref) : '');

/** The searchable, filterable and sortable view of one bottle. */
function buildSearchDoc(bottle, wine) {
  const w = wine || {};
  const vintage = bottle.vintage === undefined || bottle.vintage === null ? '' : String(bottle.vintage);
  const values = {
    wineName: w.name || '',
    producer: w.producer || '',
    otherProducers: (w.otherProducers || []).map((other) => other.name).join(', '),
    appellation: w.appellation || '',
    countryName: populatedName(w.country),
    regionName: populatedName(w.region),
    grapeNames: grapeSearchNames(w).join(', '),
    type: w.nonWine === true ? 'other' : (w.type || ''),
    facts: '', // attachFacts fills it when a request has text to match
    notes: bottle.notes || '',
    location: bottle.location || '',
    vintage,
  };
  return {
    id: String(bottle._id),
    values,
    fields: null, // tokenised lazily — a filter-only request never needs words
    facets: {
      type: values.type,
      countryName: values.countryName,
      regionName: values.regionName,
      appellation: values.appellation,
      vintage,
      countryId: refId(w.country),
      regionId: refId(w.region),
      grapeIds: (w.grapes || []).filter(Boolean).map(refId),
      // Worked out when the wine was loaded (loadWines): the category,
      // "not-stated", or '' for a wine with no scale, which is not counted.
      sweetnessCategory: w.sweetnessFacet || '',
    },
    sort: {
      wineName: values.wineName,
      vintage,
      price: bottle.price || 0,
      rating: bottle.rating || 0,
      createdAt: bottle.createdAt ? Math.floor(new Date(bottle.createdAt).getTime() / 1000) : 0,
    },
    // What was paid, for the price order and range (services/bottlePrice).
    paid: { price: bottle.price, currency: bottle.currency, priceSetAt: bottle.priceSetAt, purchaseDate: bottle.purchaseDate },
  };
}

// Sort order as the index kept it: numbers (and strings that read as one —
// vintages) before other strings; strings trimmed and lower-cased.
function sortKey(value) {
  if (typeof value === 'number') return { num: value, str: null };
  const s = String(value).trim();
  const num = s !== '' && /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) ? Number(s) : NaN;
  return Number.isFinite(num) ? { num, str: null } : { num: null, str: facetKey(s) };
}

function compareSortKeys(a, b) {
  if (a.num !== null && b.num !== null) return a.num - b.num;
  if (a.num !== null) return -1;
  if (b.num !== null) return 1;
  return a.str < b.str ? -1 : a.str > b.str ? 1 : 0;
}

// The requested sort: the field, its direction, how to read a document's key
// for it and how to compare two keys.
function parseSort(sort) {
  if (!sort || typeof sort !== 'string') return null;
  const desc = sort.startsWith('-');
  const field = SORT_FIELDS[desc ? sort.slice(1) : sort];
  if (!field) return null;
  const dir = desc ? -1 : 1;
  if (field === PRODUCER_SORT) {
    return { field, dir, keyOf: (doc) => producerOrderKey(doc.values), compare: (a, b) => compareProducerOrder(a, b, dir) };
  }
  return { field, dir, keyOf: (doc) => sortKey(doc.sort[field]), compare: (a, b) => compareSortKeys(a, b) * dir };
}

/**
 * How well two hits match the words typed, best first: words matched, typos,
 * proximity, the field they were found in. 0 when either has no rank (no free
 * text). compareHits puts the chosen sort after it; so does the rating sort
 * that counts drunk ratings (drunkRatings.sortByRating, from the cellar lists).
 */
function compareMatch(a, b) {
  if (!a || !b) return 0;
  return (b.bucket - a.bucket)
    || (a.typos - b.typos)
    || (a.proximity - b.proximity)
    || (a.attribute - b.attribute);
}

/**
 * The index's ranking rules, in its order: words matched, typos, proximity,
 * field — then the requested sort — then position in the field, exactness.
 * 0 means a tie (the caller breaks it by id, as the index did by its own ids).
 */
function compareHits(a, b, order) {
  const r = compareMatch(a.rank, b.rank);
  if (r) return r;
  if (order) {
    const s = order.compare(a.key, b.key);
    if (s) return s;
  }
  if (a.rank && b.rank) return (a.rank.position - b.rank.position) || (a.rank.exactness - b.rank.exactness);
  return 0;
}

// ── Scope, filters, facets ──────────────────────────────────────────────────

function scopeOf({ cellarId, cellarIds }) {
  const ids = Array.isArray(cellarIds) && cellarIds.length > 0 ? cellarIds : (cellarId ? [cellarId] : []);
  return [...new Set(ids.map(String).filter(isObjectId))];
}

function statusMatch(statusFilter) {
  if (statusFilter === 'active') return { status: { $nin: NOT_IN_CELLAR_STATUSES } };
  if (statusFilter === 'consumed') return { status: { $in: CONSUMED_STATUSES } };
  if (statusFilter === ORDERED_STATUS) return { status: ORDERED_STATUS };
  return {};
}

const splitList = (value) => String(value).split(',').map((v) => v.trim()).filter(Boolean);

/**
 * The active structural filters, one test each over a search document, with
 * the facets that test narrows: [{ facets: ['countryName', 'countryId'], test }, …].
 * A field's own counts leave its own test out (searchBottles). Values are
 * validated like the index's filter builder did: an invalid value is ignored,
 * and a list with no valid value filters nothing. The sweetness category
 * reads its own value (services/sweetnessCategory parseSweetnessFilter): one
 * with no valid word finds nothing, as on the bottle list.
 */
function filterTests({ type, countryId, regionId, appellation, grapeIds, vintage, sweetnessCategory }) {
  const tests = [];
  const setOf = (values) => (values.length > 0 ? new Set(values) : null);
  const types = type ? setOf(splitList(type).map((t) => t.toLowerCase()).filter((t) => VALID_TYPES.includes(t))) : null;
  if (types) tests.push({ facets: ['type'], test: (f) => types.has(f.type.toLowerCase()) });
  const countries = countryId ? setOf(splitList(countryId).filter(isObjectId).map((v) => v.toLowerCase())) : null;
  if (countries) tests.push({ facets: ['countryName', 'countryId'], test: (f) => countries.has(f.countryId) });
  const regions = regionId ? setOf(splitList(regionId).filter(isObjectId).map((v) => v.toLowerCase())) : null;
  if (regions) tests.push({ facets: ['regionName', 'regionId'], test: (f) => regions.has(f.regionId) });
  const grapes = Array.isArray(grapeIds) ? setOf(grapeIds.map(String).filter(isObjectId).map((v) => v.toLowerCase())) : null;
  if (grapes) tests.push({ facets: ['grapeIds'], test: (f) => f.grapeIds.some((id) => grapes.has(id)) });
  const apps = appellation ? setOf(splitList(appellation).map(facetKey)) : null;
  if (apps) tests.push({ facets: ['appellation'], test: (f) => apps.has(facetKey(f.appellation)) });
  const vintages = vintage ? setOf(splitList(vintage).filter((v) => /^[A-Za-z0-9]+$/.test(v)).map(facetKey)) : null;
  if (vintages) tests.push({ facets: ['vintage'], test: (f) => vintages.has(facetKey(f.vintage)) });
  const sweetness = parseSweetnessFilter(sweetnessCategory);
  if (sweetness) tests.push({ facets: ['sweetnessCategory'], test: (f) => sweetness.has(f.sweetnessCategory) });
  return tests;
}

/**
 * Facet counts over a set of (facets, count) entries. Values group the way
 * the index grouped them — trimmed and lower-cased, so "NV" and "Nv" are one
 * value (filters match either) — under the spelling most bottles use; empty
 * values are not counted.
 */
function countFacets(entries, names = FACETS) {
  const groups = {};
  for (const name of names) groups[name] = new Map();
  const add = (name, value, count) => {
    if (value === '' || value === undefined || value === null) return;
    const key = facetKey(value);
    if (key === '') return;
    let group = groups[name].get(key);
    if (!group) { group = { total: 0, spellings: new Map() }; groups[name].set(key, group); }
    group.total += count;
    const spelling = String(value);
    group.spellings.set(spelling, (group.spellings.get(spelling) || 0) + count);
  };
  for (const { facets, count } of entries) {
    for (const name of names) {
      if (name === 'grapeIds') new Set(facets.grapeIds).forEach((id) => add(name, id, count));
      else add(name, facets[name], count);
    }
  }
  const out = {};
  for (const name of names) {
    out[name] = {};
    for (const { total, spellings } of groups[name].values()) {
      let label = null;
      for (const [spelling, n] of spellings) if (label === null || n > spellings.get(label)) label = spelling;
      out[name][label] = total;
    }
  }
  return out;
}

/** Name → id maps for the filter modal (it shows names, filters by id). */
function facetMetaOf(wines) {
  const countries = {};
  const regions = {};
  const grapes = {};
  for (const w of wines.values()) {
    if (w.country && w.country.name && w.country._id) countries[w.country.name] = String(w.country._id);
    if (w.region && w.region.name && w.region._id) regions[w.region.name] = String(w.region._id);
    for (const g of w.grapes || []) {
      if (g && g.name && g._id) grapes[g.name] = String(g._id);
    }
  }
  return { countries, regions, grapes };
}

// The sweetness facet value of each wine, kept for as long as the term table
// copy it was read with (a minute: services/sweetnessOps) — so as stale, at
// most, as the search documents are. Reading a name costs more than a wine's
// other facets together, and a plain cellar page counts every wine of the
// cellar on every page of its scroll.
let sweetnessFacets = new WeakMap(); // term table → Map(wine id + updatedAt → value)
function sweetnessFacetOf(wine, terms) {
  let kept = sweetnessFacets.get(terms);
  if (!kept) { kept = new Map(); sweetnessFacets.set(terms, kept); }
  const key = `${wine._id}:${wine.updatedAt ? new Date(wine.updatedAt).getTime() : ''}`;
  if (!kept.has(key)) kept.set(key, sweetnessFilterValue(wine, terms));
  return kept.get(key);
}

async function loadWines(ids) {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (unique.length === 0) return new Map();
  const wines = await WineDefinition.find({ _id: { $in: unique } })
    // pendingIdentity: such a wine's registry values are not searched (attachFacts).
    // CATEGORY_WINE_SELECT is what the sweetness category reads (the terms
    // stay ids, which the term table names); updatedAt keys its kept value.
    .select(`${CATEGORY_WINE_SELECT} pendingIdentity grapes updatedAt`)
    .populate('country', 'name')
    .populate('region', 'name')
    // regionalNames feed grapeSearchNames (regional display names match too).
    .populate('grapes', 'name regionalNames')
    .lean();
  const terms = await loadTerms();
  for (const w of wines) w.sweetnessFacet = sweetnessFacetOf(w, terms);
  return new Map(wines.map((w) => [String(w._id), w]));
}

/**
 * The searchable text of a bottle's facts: each text or list value once, in
 * the order given (what comes last is what the cap cuts), apart by "; " — a
 * hard separator, so words of two facts are never near each other — up to
 * MAX_FACTS_CHARS.
 */
function factsText(facts) {
  const values = new Set();
  for (const { type, value } of facts) {
    if (!FACT_TYPES.includes(type) || typeof value !== 'string') continue;
    const v = value.trim();
    if (v) values.add(v);
  }
  const text = [...values].join('; ');
  return text.length > MAX_FACTS_CHARS ? text.slice(0, MAX_FACTS_CHARS) : text;
}

/**
 * Put each bottle's extra facts on its document: the published registry
 * values of its wine for its vintage (registryDataOps), then the personal
 * data entries its bottle page shows (personalData.listForBottles — the same
 * rule, so a shared cellar's members find each other's entries exactly where
 * they see them). The registry values come first, then the newest entries,
 * so a cut drops the oldest entries.
 *
 * A wine still pending identity contributes no registry values: its wine
 * record is open only to its creator and curators (dataForWine), and the kept
 * documents are shared by everyone who searches the cellar.
 */
async function attachFacts(docs, scope, wines) {
  if (docs.length === 0) return;
  const bottles = docs.map((d) => ({
    _id: d.id,
    cellar: d.cellar,
    wineDefinition: d.hit.wineDefinition,
    // A row stored without a vintage reads as the schema default, as the
    // bottle page reads it (Bottle.vintage defaults to 'NV').
    vintage: d.hit.vintage === undefined ? 'NV' : d.hit.vintage,
  }));
  // A skip guard: a private draft is pending identity too, so it is skipped as well.
  const pending = (b) => !!b.wineDefinition && wines?.get(b.wineDefinition)?.pendingIdentity === true;
  const [published, cellars] = await Promise.all([
    publishedValuesForBottles(bottles.filter((b) => !pending(b)), { types: FACT_TYPES }),
    // Who counts as a member is all listForBottles reads of a cellar.
    Cellar.find({ _id: { $in: scope } }).select('user members.user').lean(),
  ]);
  const personal = await listForBottles(bottles, cellars);
  for (const doc of docs) {
    const newestFirst = [...(personal.get(doc.id) || [])].reverse();
    doc.values.facts = factsText([...(published.get(doc.id) || []), ...newestFirst]);
    doc.fields = null;
  }
}

// ── The scope's documents, kept between requests ────────────────────────────
// Typing a search and scrolling through its hits ask about the same cellar
// several times a minute, and loading its bottles and wines and splitting
// every field into words is most of each request. A caller that knows the
// scope's data version passes it as `version` — routes/cellars: its owners',
// which every audited bottle, cellar and rack write moves (services/dataVersion),
// read BEFORE this load — and the built documents are reused while it still
// matches, for at most DOCS_TTL_MS: changes that bypass the audit (a registry
// wine renamed) wait that long. One Node process, like the other read caches.
//
// The extra facts follow the same rule. A personal data entry written, changed
// or deleted, also by an account erasure, moves the version of the owners of
// the cellars it shows in (personalData.personalDataViewerOwners), so the next
// search reads it. A registry value published by a curator moves no member's
// version: a search finds it within DOCS_TTL_MS.
const DOCS_TTL_MS = 60 * 1000;
// Kept across scopes up to DOCS_MAX_BYTES, least recently used going first.
// A document is charged for its text, which is what its split words weigh:
// measured ~5 KB for a bottle without notes, ~46 KB with the longest notes
// and location in ordinary words, and up to ~100 KB when they are all short
// words (an import copies its comment onto every row). The charge — 4 KB plus
// 16 bytes a character — covers that; 40 MB holds two of the largest cellars.
const DOC_BYTES_BASE = 4096;
const DOC_BYTES_PER_CHAR = 16;
const DEFAULT_DOCS_MAX_BYTES = 40 * 1024 * 1024;
let DOCS_MAX_BYTES = DEFAULT_DOCS_MAX_BYTES;
const docsCache = new Map(); // key -> { version, at, docs, wines, facts, bytes }
let bytesKept = 0;

function docBytes(doc) {
  let chars = 0;
  for (const name of FIELDS) chars += doc.values[name].length;
  return DOC_BYTES_BASE + DOC_BYTES_PER_CHAR * chars;
}

const scopeBytes = (docs) => docs.reduce((sum, doc) => sum + docBytes(doc), 0);

function forget(key) {
  const entry = docsCache.get(key);
  if (!entry) return;
  docsCache.delete(key);
  bytesKept -= entry.bytes;
}

function keepWithinBound() {
  for (const oldest of docsCache.keys()) {
    if (bytesKept <= DOCS_MAX_BYTES) break;
    forget(oldest);
  }
}

/**
 * The scope's facts, loaded once per entry and only by a request with text to
 * match: a filter-only request never loads them, also when its documents are
 * kept. Kept documents are charged again for the text they gained. A failed
 * load is not remembered — the next request tries again.
 */
function withFacts(entry, scope, key) {
  if (!entry.facts) {
    entry.facts = attachFacts(entry.docs, scope, entry.wines).then(() => {
      if (!key || docsCache.get(key) !== entry) return;
      const bytes = scopeBytes(entry.docs);
      bytesKept += bytes - entry.bytes;
      entry.bytes = bytes;
      if (bytes > DOCS_MAX_BYTES) forget(key);
      else keepWithinBound();
    }, (err) => {
      entry.facts = null;
      throw err;
    });
  }
  return entry.facts;
}

/**
 * The scope's search documents and wines. Without a `version`: loaded for
 * this request only — notes, location and facts only when there is text to
 * match. With one: kept for the next request with the same version, with
 * notes and location; facts from the first request with text (withFacts).
 */
async function loadScope(scope, statusFilter, { withText, version }) {
  const key = version === undefined ? null : `${statusFilter}|${[...scope].sort().join(',')}`;
  if (key) {
    // Expired entries go on every call, so a cellar searched once does not
    // hold its documents until something else pushes them out.
    const now = Date.now();
    for (const [k, e] of docsCache) if (now - e.at >= DOCS_TTL_MS) forget(k);
    const kept = docsCache.get(key);
    if (kept && kept.version === version && Date.now() - kept.at < DOCS_TTL_MS) {
      docsCache.delete(key); // most recently used goes last
      docsCache.set(key, kept);
      if (withText) await withFacts(kept, scope, key);
      return kept;
    }
  }
  const full = !!key || withText;
  const bottles = await Bottle.find({ cellar: { $in: scope }, ...statusMatch(statusFilter) })
    .select(`_id wineDefinition vintage ${PAID_FIELDS} rating createdAt bottleSize${full ? ' cellar notes location' : ''}`)
    .lean();
  const wines = await loadWines(bottles.map((b) => b.wineDefinition));
  const docs = bottles.map((b) => {
    const wine = b.wineDefinition ? wines.get(String(b.wineDefinition)) : null;
    const doc = buildSearchDoc(b, wine);
    // What paging and grouping need, per hit (withHits). The wine as a
    // populate would resolve it: a dangling reference is none.
    doc.hit = { id: doc.id, wineDefinition: wine ? String(wine._id) : null, vintage: b.vintage, bottleSize: b.bottleSize };
    // Whose members' personal entries show on it (attachFacts).
    if (full) doc.cellar = b.cellar ? String(b.cellar) : null;
    return doc;
  });
  const entry = { version, at: Date.now(), docs, wines, facts: null };
  // Before it is charged and kept, so the charge holds the facts' text.
  if (withText) await withFacts(entry, scope, null);
  if (key) {
    entry.bytes = scopeBytes(docs);
    if (entry.bytes <= DOCS_MAX_BYTES) {
      forget(key);
      docsCache.set(key, entry);
      bytesKept += entry.bytes;
      keepWithinBound();
    }
  }
  return entry;
}

const EMPTY_FACETS = () => countFacets([]);

/**
 * Counts keyed by the spelling the whole scope uses: a subset can favour
 * another spelling of the same value ("Nv" where the cellar says "NV"), and
 * the filter modal looks counts up by the listed (whole-scope) label.
 */
function underBaseLabels(dist, base) {
  const out = {};
  for (const name of Object.keys(dist)) {
    const labels = new Map(Object.keys(base[name] || {}).map((label) => [facetKey(label), label]));
    out[name] = {};
    for (const [label, n] of Object.entries(dist[name])) {
      const listed = labels.get(facetKey(label)) || label;
      out[name][listed] = (out[name][listed] || 0) + n;
    }
  }
  return out;
}

function emptyResult() {
  return {
    ids: [],
    total: 0,
    facetDistribution: EMPTY_FACETS(),
    baseFacetDistribution: EMPTY_FACETS(),
    facetMeta: { countries: {}, regions: {}, grapes: {} },
  };
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Search the bottles of the given cellars.
 *
 * The scope (`cellarId` or `cellarIds`) must already be access-checked by the
 * caller. No usable scope matches nothing — never every tenant's bottles.
 *
 * @param {string} query free text; '' lists every bottle that passes the filters
 * @param {object} opts
 * @param {string} [opts.statusFilter='active'] 'active' | 'consumed' | 'ordered' (on order) | 'all'
 * @param {string} [opts.type] comma-separated wine types
 * @param {string} [opts.countryId] comma-separated ids
 * @param {string} [opts.regionId] comma-separated ids
 * @param {string} [opts.appellation] comma-separated names
 * @param {string[]} [opts.grapeIds] any of these grapes
 * @param {string} [opts.vintage] comma-separated vintages
 * @param {string} [opts.sweetnessCategory] comma-separated sweetness categories
 *   (dry, off-dry, medium-sweet, sweet) and "not-stated" (services/sweetnessCategory)
 * @param {object} [opts.priceRange] services/bottlePrice readPriceRange: only bottles paid within it
 * @param {string} [opts.sort] name | producer | createdAt | vintage | price | rating, '-' for descending
 * @param {number} [opts.limit=30]
 * @param {number} [opts.offset=0]
 * @param {boolean} [opts.withFacets=true] count the facets; false skips them
 *   (and the near-miss ranking a narrowed field's own counts need) for
 *   callers that never read them (MCP search_bottles)
 * @param {boolean} [opts.withHits=false] also return `hits`: every hit in rank
 *   order as { id, wineDefinition, vintage, bottleSize } — enough to group and
 *   page the hits without loading them (routes/cellars loads only the page)
 * @param {boolean} [opts.withRanks=false] also return `ranks`: a Map of bottle
 *   id → how well it matched (compareMatch), for a caller sorting again
 * @returns {Promise<{ ids: string[], total: number, facetDistribution: object,
 *   baseFacetDistribution: object, facetMeta: object, hits?: object[],
 *   ranks?: Map<string, object|null> }>} `ids` is
 *   the ranked page; `total` counts every hit; facetDistribution counts the
 *   hits — except a field a filter narrows, which is counted with every OTHER
 *   filter and the search text but not its own (with Red and France chosen,
 *   the countries say how many red bottles each has); baseFacetDistribution
 *   counts the whole scope (what the filter modal lists).
 */
async function searchBottles(query, {
  cellarId,
  cellarIds,
  statusFilter = 'active',
  type,
  countryId,
  regionId,
  appellation,
  grapeIds,
  vintage,
  sweetnessCategory,
  priceRange = null,
  sort,
  limit = 30,
  offset = 0,
  withHits = false,
  withRanks = false,
  withFacets = true,
  version,
} = {}) {
  const scope = scopeOf({ cellarId, cellarIds });
  if (scope.length === 0) return emptyResult();

  const parsed = parseQuery(query);
  const { docs: scopeDocs, wines } = await loadScope(scope, statusFilter, { withText: !!parsed, version });
  // The price range has no pills of its own to count, so what lies outside it
  // is left out before the filters below: every count is within the range.
  const inRange = priceRange ? await priceRangeTest(scopeDocs.map((d) => d.paid), priceRange) : null;
  const docs = inRange ? scopeDocs.filter((d) => inRange(d.paid)) : scopeDocs;

  const tests = filterTests({ type, countryId, regionId, appellation, grapeIds, vintage, sweetnessCategory });
  const memo = new Map();
  const rankOf = (doc) => {
    if (!parsed) return true;
    // Split into words once per document: kept documents keep them.
    if (!doc.fields) doc.fields = FIELDS.map((name) => tokenize(doc.values[name]));
    return rankDocument(doc, parsed, memo);
  };

  // One pass: a document that passes every filter is a candidate; one that
  // fails exactly ONE filter still counts toward that field's own counts (a
  // "disjunctive" facet: each field's counts honour every OTHER filter, so with
  // Red chosen, France counts only red bottles whether it is picked or not).
  const hits = [];
  const ownEntries = tests.map(() => []);
  // Without facets, a near-miss is never needed: one failure is enough.
  const allowed = withFacets ? 1 : 0;
  for (const doc of docs) {
    let failed = -1;
    let failures = 0;
    for (let i = 0; i < tests.length && failures <= allowed; i += 1) {
      if (!tests[i].test(doc.facets)) { failed = i; failures += 1; }
    }
    if (failures > allowed) continue;
    const rank = rankOf(doc);
    if (!rank) continue;
    if (failures === 0) hits.push({ doc, rank: parsed ? rank : null });
    else ownEntries[failed].push({ facets: doc.facets, count: 1 });
  }

  const order = parseSort(sort);
  if (order?.field === 'price') {
    const valueOf = await priceOrderValue(docs.map((d) => d.paid));
    order.keyOf = (doc) => sortKey(valueOf(doc.paid) ?? 0);
  }
  const keyed = hits.map((h) => ({ ...h, key: order ? order.keyOf(h.doc) : null }));
  keyed.sort((a, b) => compareHits(a, b, order) || (a.doc.id < b.doc.id ? -1 : a.doc.id > b.doc.id ? 1 : 0));

  const start = Math.max(0, Number(offset) || 0);
  const count = Math.max(0, Number(limit) || 0);
  let facetDistribution = EMPTY_FACETS();
  let baseFacetDistribution = EMPTY_FACETS();
  if (withFacets) {
    const hitEntries = keyed.map((h) => ({ facets: h.doc.facets, count: 1 }));
    baseFacetDistribution = countFacets(scopeDocs.map((d) => ({ facets: d.facets, count: 1 })));
    facetDistribution = countFacets(hitEntries);
    tests.forEach(({ facets: names }, i) => {
      // The hits pass this field's test too: they count with the rest.
      Object.assign(facetDistribution, countFacets(hitEntries.concat(ownEntries[i]), names));
    });
    facetDistribution = underBaseLabels(facetDistribution, baseFacetDistribution);
  }
  return {
    ids: keyed.slice(start, start + count).map((h) => h.doc.id),
    total: keyed.length,
    facetDistribution,
    baseFacetDistribution,
    facetMeta: facetMetaOf(wines),
    ...(withHits ? { hits: keyed.map((h) => h.doc.hit) } : {}),
    // Each hit's match (bottle id → rank, null without free text), for a caller
    // that sorts again in memory and must keep the best matches first.
    ...(withRanks ? { ranks: new Map(keyed.map((h) => [h.doc.id, h.rank])) } : {}),
  };
}

/**
 * Facet counts for the cellars' bottles with no search or filter — the plain
 * cellar page. One grouping query instead of loading every bottle.
 *
 * @returns {Promise<{ facetDistribution: object, baseFacetDistribution: object, facetMeta: object }>}
 */
async function bottleFacets({ cellarId, cellarIds, statusFilter = 'active' } = {}) {
  const scope = scopeOf({ cellarId, cellarIds });
  if (scope.length === 0) {
    const { facetDistribution, baseFacetDistribution, facetMeta } = emptyResult();
    return { facetDistribution, baseFacetDistribution, facetMeta };
  }
  const { ObjectId } = mongoose.Types;
  const rows = await Bottle.aggregate([
    { $match: { cellar: { $in: scope.map((id) => new ObjectId(id)) }, ...statusMatch(statusFilter) } },
    { $group: { _id: { wine: '$wineDefinition', vintage: '$vintage' }, count: { $sum: 1 } } },
  ]);
  const wines = await loadWines(rows.map((r) => r._id.wine));
  const facetDistribution = countFacets(rows.map((r) => ({
    facets: buildSearchDoc({ _id: 'facet', vintage: r._id.vintage }, r._id.wine ? wines.get(String(r._id.wine)) : null).facets,
    count: r.count,
  })));
  return { facetDistribution, baseFacetDistribution: facetDistribution, facetMeta: facetMetaOf(wines) };
}

module.exports = {
  searchBottles,
  bottleFacets,
  compareMatch,
  // Exported for unit tests.
  _internal: {
    fold, toWords, tokenize, matchWord, parseQuery, rankDocument, buildSearchDoc, countFacets, underBaseLabels,
    sortKey, parseSort, compareHits, typoBudget, FIELDS, DOCS_TTL_MS,
    MAX_QUERY_CHARS, MAX_WORD_CHARS, MAX_TYPO_WORD_CHARS,
    docBytes, factsText, FACT_TYPES, MAX_FACTS_CHARS,
    forgetAllDocs: () => { docsCache.clear(); bytesKept = 0; },
    sweetnessFacetOf,
    forgetSweetnessFacets: () => { sweetnessFacets = new WeakMap(); },
    setDocsMaxBytes: (n = DEFAULT_DOCS_MAX_BYTES) => { DOCS_MAX_BYTES = n; },
    keptScopes: () => docsCache.size,
    keptBytes: () => bytesKept,
  },
};
