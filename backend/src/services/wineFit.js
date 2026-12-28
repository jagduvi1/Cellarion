/**
 * How well a wine fits a member: how close it lies to the wines they choose.
 *
 * The wines a member has, has on order or has drunk, in cellars they own or may
 * edit, are their set, less the wines rated below 3 of 5 stars. A cellar two
 * people keep together holds the wines both of them choose, under whichever
 * account it is; one the member may only view is somebody else's choice
 * (utils/cellarAccess editableCellars, or the filter the caller gives). The
 * closeness of a wine is the mean cosine of the three nearest of the set
 * (services/vectorStore closeness). It says little on its own, so the answer
 * is a rank: the share of a fixed sample of registry wines that lies further
 * away from the same set.
 *
 * It is NOT a predicted rating: how near a wine lies does not tell how the
 * member will rate it. Never call it a score, a rating or points.
 *
 * A stored vector is made of a wine's facts AND its tasting profile, and a
 * wine known only by its label has no profile, so the two do not compare: a
 * wine picked at random would rank far below 50. The sample therefore
 * has two vectors for each of its wines: the stored one, for a wine with a
 * profile, and one made of its label facts alone, for every other wine. The
 * second is written by the embedding job (refreshLabelSample) and never by a
 * request.
 */
const crypto = require('crypto');
const aiConfig = require('../config/aiConfig');
const { CONSUMED_STATUSES } = require('../config/constants');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const WineDefinition = require('../models/WineDefinition');
const WineEmbedding = require('../models/WineEmbedding');
const { editableCellars } = require('../utils/cellarAccess');
const { bottleRating } = require('../utils/ratingUtils');
const { sleep } = require('../utils/fetchRetry');
const { utcDayKey } = require('../utils/utcDay');
const { logger } = require('./audit');
const { getDataVersion } = require('./dataVersion');
const { embedSingle, buildEmbeddingText, isEmbeddingConfigured, getEmbeddingDimension } = require('./embedding');
const vectorStore = require('./vectorStore');

// The member's set.
const MIN_WINES = 5;    // fewer than this many other wines say nothing about a taste
const MAX_WINES = 400;  // each of them is compared with the whole sample
const LIKED = 50;       // 3 of 5 stars, normalised (utils/ratingUtils)
const LEFT_UNTASTED = CONSUMED_STATUSES.filter((status) => status !== 'drank'); // gifted, sold, lost

// The sample a rank is taken from.
const SAMPLE_SIZE = 200;
const MIN_SAMPLE = 50;  // sample wines left once the member's set is taken out
const STEP = 5;         // 200 wines place a rank to within a few points, so it is told in steps

// What is remembered, all of it in memory.
const MINUTE = 60 * 1000;
// The data version (services/dataVersion) moves when the member changes a bottle,
// when anybody does in a cellar they own, and when a cellar is shared with them,
// taken back, deleted or gives them another role. It does not move when somebody
// else changes a bottle in a cellar they edit but do not own, nor when a wine or
// its vector is corrected: that counts once this age is up. For a rank that is
// good enough. What must be exact, the bottles and the ratings of the asked wine,
// is read anew for every question (services/wineCheck).
const MEMBER_TTL_MS = 30 * MINUTE;
const MAX_MEMBERS = 200;
const LABEL_TTL_MS = 60 * MINUTE;
const MAX_LABELS = 600;
const PAUSE_MS = MINUTE;           // nothing is embedded for so long after the provider failed
const REFUSED_TEXT = [400, 413, 422]; // the provider's answers about one text, not about itself
const LABELS_PER_DAY = 300;        // new label texts embedded for one member in a UTC day: of a wine list, half can be unknown

const members = new Map();       // user id -> { stamp, at, wines, samples }; `stamp` holds the cellars too
const labelVectors = new Map();  // hash of model, index and text -> { at, vector }
let embeddedToday = { day: '', byUser: new Map() };
let pausedUntil = 0;

const notCompared = (missing) => ({ percentile: null, missing });
const hashOf = (algorithm, text) => crypto.createHash(algorithm).update(text).digest('hex');
const mean = (numbers) => numbers.reduce((sum, n) => sum + n, 0) / numbers.length;

// The same picks every time, spread evenly over the registry: a sample by
// date or by place in the id order would move whenever a wine is added.
function inHashOrder(ids) {
  return ids.map((id) => [hashOf('sha1', String(id)), id]).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, id]) => id);
}

function remember(map, key, value, max) {
  map.delete(key);
  if (map.size >= max) map.delete(map.keys().next().value); // the oldest entry
  map.set(key, value);
  return value;
}

// ── The texts ──────────────────────────────────────────────────────────────

// Only what a label tells, whatever else the wine's row holds. No producer is
// an empty line in every text, and the vintage is always NV.
const labelFacts = ({ name, producer, type, region, country, grapes, appellation, classification }) => (
  { name, producer: producer || '', type, region, country, grapes, appellation, classification });
const labelText = (wine) => buildEmbeddingText(labelFacts(wine), 'NV');

/** Whether the wine's tasting profile is part of its stored vector's text; a held or never written one is not. */
const hasProfile = (wine) => buildEmbeddingText({ ...labelFacts(wine), aiProfile: wine.aiProfile }, 'NV') !== labelText(wine);

// ── The indexes ────────────────────────────────────────────────────────────

const indexFor = (model, indexVersion) => ({ model, indexVersion, dim: getEmbeddingDimension() });
const labelIndexFor = (index) => ({ ...index, indexVersion: `${index.indexVersion}-label` });

// ── The member's side ──────────────────────────────────────────────────────

async function chosenWines(cellarFilter) {
  const cellars = await Cellar.find(cellarFilter).distinct('_id');
  const bottles = await Bottle.find({ cellar: { $in: cellars }, wineDefinition: { $ne: null }, status: { $nin: LEFT_UNTASTED } })
    .select('wineDefinition status rating ratingScale consumedRating consumedRatingScale').lean();
  const ratings = new Map();
  for (const bottle of bottles) {
    const wine = String(bottle.wineDefinition);
    if (!ratings.has(wine)) ratings.set(wine, []);
    const rating = bottleRating(bottle);
    if (rating !== null) ratings.get(wine).push(rating);
  }
  const chosen = [...ratings].filter(([, given]) => given.length === 0 || mean(given) >= LIKED).map(([wine]) => wine);
  return chosen.length > MAX_WINES ? inHashOrder(chosen).slice(0, MAX_WINES) : chosen;
}

/** The member's set and, once worked out, how close each sample wine lies to it. */
function memberOf(userId, cellarFilter, { model, indexVersion }) {
  // The version is read before the wines are: a change that lands while they
  // load then counts at the next check.
  const stamp = `${getDataVersion(userId)}|${model}|${indexVersion}|${JSON.stringify(cellarFilter)}`;
  const known = members.get(userId);
  if (known && known.stamp === stamp && Date.now() - known.at < MEMBER_TTL_MS) return known;
  return remember(members, userId, { stamp, at: Date.now(), wines: chosenWines(cellarFilter), samples: {} }, MAX_MEMBERS);
}

async function measureSample(member, kind, index) {
  const chosen = await member.wines;
  const sample = (await vectorStore.rowsOf(labelIndexFor(index))).filter(({ wine }) => !chosen.includes(wine));
  const asked = kind === 'profile' ? sample.map(({ wine }) => ({ wine })) : sample;
  const measured = await vectorStore.closeness(asked, chosen, index);
  return measured.map(({ score }) => score).filter((score) => score !== null);
}

/**
 * The closeness of the sample's wines to the member's set. Kept as a promise,
 * so that checks at once share one, and by how many of the member's wines had a
 * vector: a vector that arrives moves no data version, and a wine compared with
 * more of them than the sample was would rank far too close.
 */
function sampleFor(member, kind, withVector, index) {
  const key = `${kind}|${withVector}`;
  if (!member.samples[key]) member.samples[key] = measureSample(member, kind, index);
  return member.samples[key];
}

// ── A wine without a stored vector ─────────────────────────────────────────

function mayEmbed(userId) {
  const day = utcDayKey(new Date());
  if (embeddedToday.day !== day) embeddedToday = { day, byUser: new Map() };
  const used = embeddedToday.byUser.get(userId) || 0;
  if (used >= LABELS_PER_DAY) return false;
  embeddedToday.byUser.set(userId, used + 1);
  return true;
}

/**
 * The vector of a label, or null when none may be made now. It is never
 * stored: the text may be an add-on's words or a wine that waits for a check,
 * and a row in the index would make every search rebuild the shared copy.
 */
async function labelVector(userId, text, { model, indexVersion }) {
  const key = hashOf('sha256', `${model}|${indexVersion}|${text}`);
  const known = labelVectors.get(key);
  if (known && Date.now() - known.at < LABEL_TTL_MS) return known.vector;
  if (Date.now() < pausedUntil || !mayEmbed(userId)) return null;
  // No retries: they wait for minutes, and the member waits for this answer.
  const vector = embedSingle(text, { model, maxRetries: 0 }).then(vectorStore.encodeVector);
  remember(labelVectors, key, { at: Date.now(), vector }, MAX_LABELS);
  try {
    return await vector;
  } catch (err) {
    labelVectors.delete(key);
    if (!REFUSED_TEXT.includes(err.status)) pausedUntil = Date.now() + PAUSE_MS;
    throw err;
  }
}

// ── The answer ─────────────────────────────────────────────────────────────

function percentileOf(score, sample) {
  const further = sample.filter((s) => s < score).length + sample.filter((s) => s === score).length / 2;
  return Math.round((100 * further) / sample.length / STEP) * STEP;
}

/** The index the wines are compared in now. Callers: here and services/wineSimilar. */
function currentIndex() {
  const { embeddingModel, vectorIndex } = aiConfig.get();
  return indexFor(embeddingModel, vectorIndex);
}

/**
 * What a wine is looked up with: its stored vector, or one made of what its label says.
 * Null when it has neither: no type is known, or no more may be made now. Caller:
 * services/wineSimilar.
 */
async function vectorFor(userId, wine, index) {
  const stored = wine._id ? await vectorStore.getVector(wine._id, null, index) : null;
  if (stored) return stored;
  const label = wine.type ? await labelVector(userId, labelText(wine), index) : null;
  return label && vectorStore.asQuery(label.vector);
}

async function measure(userId, wine, cellarFilter) {
  if (!isEmbeddingConfigured()) return notCompared('not_available');
  const index = currentIndex();
  const id = wine._id ? String(wine._id) : null;

  const member = memberOf(userId, cellarFilter, index);
  const chosen = await member.wines;
  const others = chosen.filter((other) => other !== id);
  if (others.length < MIN_WINES) return notCompared('too_few_wines');

  const [stored] = await vectorStore.closeness([{ wine: id }], others, index);
  if (stored.compared < MIN_WINES) return notCompared('not_available');
  const kind = stored.score !== null && hasProfile(wine) ? 'profile' : 'label';
  const withVector = stored.compared + (stored.score !== null && chosen.includes(id) ? 1 : 0);
  const sample = await sampleFor(member, kind, withVector, index);
  if (sample.length < MIN_SAMPLE) return notCompared('not_available');
  if (stored.score !== null) return { percentile: percentileOf(stored.score, sample), missing: null };

  // Every text of the sample names a type. One that does not lies far from all
  // of them, and a wine picked at random would rank near 20 in place of 50. The
  // caller can say the type of a described wine, not of a registry row.
  if (!wine.type) return notCompared(id ? 'not_available' : 'type_needed');
  // Asked for last, so that no embedding is paid for an answer that cannot come.
  const label = await labelVector(userId, labelText(wine), index);
  if (!label) return notCompared('not_available');
  const [{ score }] = await vectorStore.closeness([{ wine: id, ...label }], others, index);
  return score === null ? notCompared('not_available') : { percentile: percentileOf(score, sample), missing: null };
}

/**
 * How close a wine lies to the wines a member chooses, as a rank from 0 to
 * 100 in steps of 5: 90 = closer than 90 % of a fixed sample of the registry,
 * about 50 = no closer than a wine picked at random. Caller:
 * services/wineCheck, for POST /api/wines/check and the MCP tool wine_fit.
 * Never throws: a fit that cannot be worked out is logged and told as missing.
 *
 * @param {string} userId
 * @param {object} wine – a registry wine with country, region and grapes
 *   populated, or the same fields of a wine known from its label (no _id)
 * @param {object} [cellarFilter] – the cellars whose wines are the member's set
 * @returns {Promise<{ percentile: number|null, missing: null|'too_few_wines'|'type_needed'|'not_available' }>}
 */
async function fitFor(userId, wine, cellarFilter = editableCellars(userId)) {
  try {
    return await measure(String(userId), wine, cellarFilter);
  } catch (err) {
    members.delete(String(userId)); // it may hold the failed promise: work it out again next time
    logger.warn({ err: err.message, wine: wine._id ? String(wine._id) : null }, 'The fit of a wine could not be worked out');
    return notCompared('not_available');
  }
}

// ── The sample ─────────────────────────────────────────────────────────────

let sampleKnown = { key: '', at: 0, ids: [] };

/** The ids of the sample's wines, which has at least MIN_SAMPLE once the embedding job has run. Caller: services/wineSimilar. */
async function sampleWines(index) {
  const key = JSON.stringify(index);
  if (sampleKnown.key !== key || Date.now() - sampleKnown.at > MEMBER_TTL_MS || sampleKnown.ids.length < MIN_SAMPLE) {
    sampleKnown = { key, at: Date.now(), ids: (await WineEmbedding.distinct('wineDefinition', labelIndexFor(index))).map(String) };
  }
  return sampleKnown.ids;
}

// Published wines with a stored vector and a written tasting profile, the
// SAMPLE_SIZE first in hash order. Read in batches: nearly every wine
// qualifies, so the first one or two are enough.
async function pickSample(index) {
  const ids = inHashOrder(await WineEmbedding.distinct('wineDefinition', index));
  const picked = [];
  for (let i = 0; i < ids.length && picked.length < SAMPLE_SIZE; i += SAMPLE_SIZE) {
    const batch = ids.slice(i, i + SAMPLE_SIZE);
    const wines = await WineDefinition.find({
      _id: { $in: batch }, pendingIdentity: { $ne: true }, nonWine: { $ne: true }, canary: { $ne: true },
    }).populate('country', 'name').populate('region', 'name').populate('grapes', 'name regionalNames').lean();
    const byId = new Map(wines.map((wine) => [String(wine._id), wine]));
    picked.push(...batch.map((id) => byId.get(String(id))).filter((wine) => wine && hasProfile(wine)));
  }
  return picked.slice(0, SAMPLE_SIZE);
}

/**
 * Bring the label sample up to date: pick its wines, embed the label texts
 * that are new or changed, and delete the rows of wines no longer picked. One
 * text a request, as the job does for every other: a self-hosted endpoint may
 * take no more. The rows are WineEmbedding rows under an index version of their
 * own, so no search meets them. Caller: services/embeddingJob, at the end of a
 * run. Throws when an embedding fails. After that, and when it is stopped, what
 * is stored by then stays, no row is deleted, and the next run goes on from there.
 *
 * @param {{ model: string, indexVersion: string, delayMs?: number, stopped?: () => boolean }} opts
 *   `delayMs`: the wait after each embedding (aiConfig embeddingBatchDelayMs);
 *   `stopped`: asked before each text and before the deletion
 * @returns {Promise<{ wines: number, embedded: number }>} the wines picked, and
 *   the texts embedded now
 */
async function refreshLabelSample({ model, indexVersion, delayMs = 0, stopped = () => false }) {
  const index = indexFor(model, indexVersion);
  const label = labelIndexFor(index);
  const sample = (await pickSample(index)).map((wine) => {
    const text = labelText(wine);
    return { wineDefId: wine._id, text, textHash: hashOf('sha256', text) };
  });
  const stored = await WineEmbedding.find(label).select('wineDefinition textHash').lean();
  const storedHash = new Map(stored.map((row) => [String(row.wineDefinition), row.textHash]));
  const stale = sample.filter(({ wineDefId, textHash }) => storedHash.get(String(wineDefId)) !== textHash);
  const result = { wines: sample.length, embedded: 0 };
  for (const { wineDefId, text, textHash } of stale) {
    if (stopped()) return result;
    const values = await embedSingle(text, { model });
    await vectorStore.storeVector({ wineDefId, vintage: 'NV', model, indexVersion: label.indexVersion, textHash, values });
    result.embedded += 1;
    await sleep(delayMs);
  }
  if (stopped()) return result;
  await WineEmbedding.deleteMany({
    indexVersion: label.indexVersion,
    $or: [{ model: { $ne: model } }, { wineDefinition: { $nin: sample.map(({ wineDefId }) => wineDefId) } }],
  });
  members.clear(); // what was measured against the old sample
  return result;
}

/** Forget everything kept in memory (tests). */
function forget() {
  members.clear();
  labelVectors.clear();
  sampleKnown = { key: '', at: 0, ids: [] };
  embeddedToday = { day: '', byUser: new Map() };
  pausedUntil = 0;
}

module.exports = {
  fitFor, currentIndex, vectorFor, sampleWines, MIN_SAMPLE, refreshLabelSample, forget, _internal: { chosenWines, labelText },
};
