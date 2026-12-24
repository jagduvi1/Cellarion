/**
 * Guessing in a tasting: reading a guess (or an answer) that was sent, and
 * working out what a guess earns.
 *
 * A host turns on the fields the tasters guess (config/tastings GUESS_FIELDS),
 * each with its points. What a wine IS — its answer — comes from the registry
 * and the bottle when the wine joins the flight, and the host can correct it.
 *
 * What earns points:
 *   wine         the right wine of the line-up: all, for every glass of a wine
 *                that is poured twice (services/tastingLineup)
 *   country      the right country: all
 *   region       the right region: all; another region of the right country: half
 *   appellation  the same appellation, however it was spelled and with or
 *                without its tier (DOCG, AOC, AVA …): all
 *   grape        the share of the varieties that match, counted against the
 *                longer of the two lists: Nebbiolo for a Nebbiolo is all, one
 *                right of a three-grape blend a third
 *   vintage      the year: all; within two years: half
 *   producer     the same producer, however it was written: all
 *   price        within 15%: all; within 30%: half. Judged in the tasting's
 *                currency: a price on record in another one is no answer
 * A field the wine has no answer for earns nobody anything, and says so. So does
 * every field of a wine whose bottle was faulty (services/tastingFaulty): what is
 * in the glass is then no fair question.
 *
 * Pure but for the taxonomy lists handed in (services/tastingVocabulary).
 * Read by services/tastingEntryOps (a guess being saved), tastingOps (an
 * answer being set) and tastingGuessTable (points, once a wine is revealed).
 */
const { normalizeString, normalizeAppellation, normalizeAppellationKey, normalizeProducerKey } = require('../utils/normalize');
const { parseAndValidateVintage, isValidId, scalarOf } = require('../utils/validation');
const { plainText } = require('../utils/plainText');
const { GUESS_FIELDS, GUESS_POINTS, LIMITS } = require('../config/tastings');
const { round2 } = require('./tastingTally');

const fail = (message) => ({ error: message });
const text = (raw, what) => {
  if (raw === undefined || raw === null) return { value: '' };
  if (typeof raw !== 'string') return fail(`${what} must be text`);
  const value = plainText(raw, LIMITS.labelText);
  return value === null ? fail(`${what} too long (max ${LIMITS.labelText} characters)`) : { value };
};
// A year or a price arrives as text or as a number (scalarOf); a body value of
// any other kind is refused before anything is made of it.
const vintageOf = (raw) => {
  if (raw === undefined || raw === null) return { value: '' };
  const sent = scalarOf(raw);
  if (sent === undefined) return fail('vintage must be a year, "NV" or "Unknown"');
  if (String(sent).trim() === '') return { value: '' };
  const parsed = parseAndValidateVintage(sent);
  return parsed.ok ? { value: parsed.value } : fail(parsed.error);
};
const priceOf = (raw) => {
  if (raw === undefined || raw === null || raw === '') return { value: null };
  const sent = scalarOf(raw);
  const value = sent === undefined ? NaN : Number(sent);
  return Number.isFinite(value) && value >= 0 && value < 1e7 ? { value } : fail('price must be a number');
};

// One country, region or grape, named by id (as the vocabulary gave it) or by
// name. A name the taxonomy does not have is kept as text: a host must be
// able to answer with a grape the lists lack, and a wrong guess is still a guess.
function named(raw, byId, byName) {
  if (raw === undefined || raw === null || raw === '') return { value: null };
  const input = typeof raw === 'string' ? { name: raw } : raw;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('must be { id } or { name }');
  if (input.id !== undefined && input.id !== null) {
    const row = isValidId(input.id) ? byId.get(input.id.toLowerCase()) : null;
    if (!row) return fail('unknown id');
    return { value: row };
  }
  const name = text(input.name, 'name');
  if (name.error) return name;
  if (!name.value) return { value: null };
  if (name.value.length > 100) return fail('name too long (max 100 characters)');
  return { value: byName.get(normalizeString(name.value)) || { id: null, name: name.value } };
}
const stored = (row) => (row ? { id: row.id || null, name: row.name } : null);
const storedRegion = (row) => (row ? { id: row.id || null, name: row.name, country: row.country || null } : null);

function grapesOf(raw, vocab) {
  if (raw === undefined || raw === null) return { value: [] };
  if (!Array.isArray(raw)) return fail('grapes must be a list');
  if (raw.length > 20) return fail('too many grapes');
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const one = named(item, vocab.grapeById, vocab.grapeByName);
    if (one.error) return fail(`grapes: ${one.error}`);
    if (!one.value) continue;
    const key = one.value.id || normalizeString(one.value.name);
    if (!seen.has(key)) { seen.add(key); out.push(stored(one.value)); }
  }
  return { value: out };
}

/**
 * A taster's guess as sent ({ wine, grapes, country, region, appellation,
 * vintage, producer, price }), checked and in the shape the model stores.
 * `lineup` is the tasting's wines ({ _id, pick }): a 'wine' guess names one
 * by its pick key and is kept as that wine's id.
 * → { guess } | { error }. A guess with nothing in it is null.
 */
function parseGuess(raw, vocab, lineup) {
  if (raw === null) return { guess: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('guess must be an object');
  const grapes = grapesOf(raw.grapes, vocab);
  if (grapes.error) return grapes;
  if (grapes.value.length > LIMITS.guessGrapes) return fail(`A guess names at most ${LIMITS.guessGrapes} grapes`);
  const country = named(raw.country, vocab.countryById, vocab.countryByName);
  if (country.error) return fail(`country: ${country.error}`);
  const region = named(raw.region, vocab.regionById, vocab.regionByName);
  if (region.error) return fail(`region: ${region.error}`);
  const appellation = text(raw.appellation, 'appellation');
  if (appellation.error) return appellation;
  const producer = text(raw.producer, 'producer');
  if (producer.error) return producer;
  const vintage = vintageOf(raw.vintage);
  if (vintage.error) return vintage;
  const price = priceOf(raw.price);
  if (price.error) return price;
  let wine = null;
  if (raw.wine !== undefined && raw.wine !== null && raw.wine !== '') {
    const key = typeof raw.wine === 'string' ? raw.wine.toLowerCase() : '';
    const picked = /^[a-f0-9]{32}$/.test(key) ? (lineup || []).find((w) => w.pick === key) : null;
    if (!picked) return fail('wine must be a wine of this tasting');
    wine = picked._id;
  }
  const guess = {
    wine,
    grapes: grapes.value,
    country: stored(country.value),
    region: storedRegion(region.value),
    appellation: appellation.value,
    vintage: vintage.value,
    producer: producer.value,
    price: price.value,
  };
  return { guess: isEmptyGuess(guess) ? null : guess };
}

/** Has this guess nothing in it? */
function isEmptyGuess(guess) {
  return !guess || !(guess.wine || guess.grapes?.length || guess.country || guess.region
    || guess.appellation || guess.vintage || guess.producer || (guess.price !== null && guess.price !== undefined));
}

/**
 * Is a taster done with a glass? Once they scored it or guessed at it. Where the
 * tasting has a grid (`grid`) only once they scored it: there the grid comes
 * first, then the guess, and the score last, so somebody who has given the first
 * two is still at it. Where the wines are ranked (`ranked`) only once it has its
 * place: an order counts when it is whole. A reveal that did not wait for a
 * score or a place that is still to come would lose it for good, while the name
 * of somebody who means to give none only stands in the question the host is
 * asked.
 */
function isDone(entry, { ranked = false, grid = false } = {}) {
  const given = (value) => value !== null && value !== undefined;
  if (!entry) return false;
  return given(entry.rank) || (!ranked && (given(entry.score) || (!grid && !isEmptyGuess(entry.guess))));
}

/**
 * The part of a wine's answer a host sent, checked; only the fields present
 * change. → { answer: { …fields to set } } | { error }
 */
function parseAnswer(raw, vocab) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('answer must be an object');
  const answer = {};
  if (raw.country !== undefined) {
    const country = named(raw.country, vocab.countryById, vocab.countryByName);
    if (country.error) return fail(`country: ${country.error}`);
    answer.country = stored(country.value);
  }
  if (raw.region !== undefined) {
    const region = named(raw.region, vocab.regionById, vocab.regionByName);
    if (region.error) return fail(`region: ${region.error}`);
    answer.region = storedRegion(region.value);
  }
  if (raw.grapes !== undefined) {
    const grapes = grapesOf(raw.grapes, vocab);
    if (grapes.error) return grapes;
    answer.grapes = grapes.value;
  }
  for (const [key, read] of [['appellation', (v) => text(v, 'appellation')], ['producer', (v) => text(v, 'producer')], ['vintage', vintageOf], ['price', priceOf]]) {
    if (raw[key] === undefined) continue;
    const parsed = read(raw[key]);
    if (parsed.error) return parsed;
    answer[key] = parsed.value;
  }
  return { answer };
}

/** The guess fields a host sent ([{ field, points? }]), checked. → { guessFields } | { error } */
function parseGuessFields(raw) {
  if (!Array.isArray(raw)) return fail('guessFields must be a list');
  const seen = new Set();
  const guessFields = [];
  for (const item of raw) {
    const field = item && typeof item === 'object' ? item.field : item;
    if (!GUESS_FIELDS.includes(field)) return fail(`guessFields: each field must be one of ${GUESS_FIELDS.join(', ')}`);
    if (seen.has(field)) continue;
    seen.add(field);
    const points = item && typeof item === 'object' && item.points !== undefined ? item.points : GUESS_POINTS.standard;
    if (typeof points !== 'number' || !Number.isFinite(points) || points < 0 || points > GUESS_POINTS.max) {
      return fail(`guessFields: points must be a number from 0 to ${GUESS_POINTS.max}`);
    }
    guessFields.push({ field, points });
  }
  // In the fixed order, whatever order they were sent in.
  guessFields.sort((a, b) => GUESS_FIELDS.indexOf(a.field) - GUESS_FIELDS.indexOf(b.field));
  return { guessFields };
}

// ── What a guess earns ──────────────────────────────────────────────────────

const sameNamed = (a, b) => Boolean(a && b && (a.id && b.id ? String(a.id) === String(b.id) : normalizeString(a.name) === normalizeString(b.name)));
const yearOf = (vintage) => (/^\d{4}$/.test(String(vintage || '')) ? Number(vintage) : null);
// Every screen at a table asks for the points of every guess again each time the
// tasting moves, and a table names the same few dozen producers and appellations:
// what a text comes to is remembered, by the text alone, and the one remembered
// longest goes when there are too many.
const REMEMBERED = 5000;
function remembering(keyOf) {
  const known = new Map();
  return (text) => {
    if (known.has(text)) return known.get(text);
    const key = keyOf(text);
    if (known.size >= REMEMBERED) known.delete(known.keys().next().value);
    known.set(text, key);
    return key;
  };
}
const producerKey = remembering((producer) => normalizeProducerKey(producer) || normalizeString(producer));
// The registry's own canonical form: "Barolo DOCG" and "Barolo" are one appellation.
const appellationKey = remembering((appellation) => normalizeAppellationKey(normalizeAppellation(appellation)));
const sameProducer = (a, b) => Boolean(producerKey(a) && producerKey(a) === producerKey(b));
const sameCurrency = (a, b) => String(a || '').toUpperCase() === String(b || '').toUpperCase();

/**
 * The share (0 to 1) of a field's points this guess earns, or null when the
 * wine has no answer for it. `currency` is the tasting's: the tasters guess a
 * price in it, so a price on record in another currency is no answer. `row` is
 * the wine's row of the line-up, the wines that are the same as it with itself
 * among them: a "which wine" guess that names any of them is right.
 */
function shareOf(field, wine, guess, currency, row = [wine]) {
  const answer = wine.answer || {};
  const g = guess || {};
  switch (field) {
    case 'wine':
      return g.wine && row.some((same) => String(same._id) === String(g.wine)) ? 1 : 0;
    case 'country':
      return answer.country ? Number(sameNamed(answer.country, g.country)) : null;
    case 'region': {
      if (!answer.region) return null;
      if (sameNamed(answer.region, g.region)) return 1;
      const country = answer.region.country || answer.country?.id;
      return g.region && g.region.country && country && String(g.region.country) === String(country) ? 0.5 : 0;
    }
    case 'appellation':
      if (!answer.appellation) return null;
      return g.appellation && appellationKey(g.appellation) === appellationKey(answer.appellation) ? 1 : 0;
    case 'grape': {
      const wanted = answer.grapes || [];
      if (!wanted.length) return null;
      const given = g.grapes || [];
      const hits = given.filter((grape) => wanted.some((w) => sameNamed(w, grape))).length;
      return hits / Math.max(wanted.length, given.length || 1);
    }
    case 'vintage': {
      if (!answer.vintage) return null;
      if (!g.vintage) return 0;
      if (String(g.vintage) === String(answer.vintage)) return 1;
      const [a, b] = [yearOf(answer.vintage), yearOf(g.vintage)];
      return a !== null && b !== null && Math.abs(a - b) <= 2 ? 0.5 : 0;
    }
    case 'producer':
      if (!answer.producer) return null;
      return g.producer && sameProducer(answer.producer, g.producer) ? 1 : 0;
    case 'price': {
      if (answer.price === null || answer.price === undefined || !(answer.price > 0)) return null;
      if (!sameCurrency(answer.currency, currency)) return null;
      if (g.price === null || g.price === undefined) return 0;
      const off = Math.abs(g.price - answer.price) / answer.price;
      return off <= 0.15 ? 1 : off <= 0.3 ? 0.5 : 0;
    }
    default:
      return null;
  }
}

/**
 * What one guess earns on one wine of a tasting whose prices are in
 * `currency`; `row` is the wine's row of the line-up, as in shareOf.
 * → { points, of, fields: { [field]: { points, of, known } } }: `of` is what
 * could be earned, and a field the wine has no answer for is in neither sum
 * (known: false), like all of them where its bottle was faulty.
 */
function scoreGuess(guessFields, wine, guess, currency, row) {
  const fields = {};
  let points = 0;
  let of = 0;
  for (const { field, points: worth } of guessFields || []) {
    const share = wine.faulty ? null : shareOf(field, wine, guess, currency, row);
    if (share === null) {
      fields[field] = { points: 0, of: 0, known: false };
      continue;
    }
    fields[field] = { points: round2(worth * share), of: worth, known: true };
    points += worth * share;
    of += worth;
  }
  return { points: round2(points), of: round2(of), fields };
}

module.exports = { parseGuess, parseAnswer, parseGuessFields, isEmptyGuess, isDone, scoreGuess, shareOf, sameCurrency };
