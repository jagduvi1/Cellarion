/**
 * Background batch embedding job.
 *
 * Creates / refreshes the vector of a (WineDefinition, vintage) pair on its
 * WineEmbedding row (services/vectorStore searches them).
 *
 * Only one job can run at a time. The job state is kept in memory and exposed
 * via getStatus() for the admin dashboard.
 *
 * Modes
 * ------
 * incremental (default) – every pair with an active bottle, and every pair
 *                         that has a row already; skips those whose vector is
 *                         up to date (same model, indexVersion, textHash and
 *                         dimension)
 * full                  – re-embed every pair with an active bottle in place,
 *                         then delete the rows this run didn't write (old
 *                         models, pairs no longer in any cellar). Search keeps
 *                         working throughout: each row keeps its old vector
 *                         until its new one is written.
 *
 * Either run ends by bringing the label sample up to date (services/wineFit
 * refreshLabelSample): one more call for each of its texts that changed. A stop
 * (requestStop) ends that too, before the next call.
 *
 * Throttle
 * ---------
 * embeddingBatchDelayMs from aiConfig is slept between each Voyage AI call to
 * stay within the free-tier 3 RPM limit. The embedding service itself retries
 * on 429, providing a second line of defence.
 */

const crypto = require('crypto');
const aiConfig = require('../config/aiConfig');
const { embedSingle, buildEmbeddingText, isEmbeddingConfigured, getEmbeddingDimension } = require('./embedding');
const { storeVector } = require('./vectorStore');
const { refreshLabelSample } = require('./wineFit');
const WineEmbedding = require('../models/WineEmbedding');
const Bottle = require('../models/Bottle');
const WineDefinition = require('../models/WineDefinition');

// ── In-memory job state ────────────────────────────────────────────────────

let job = {
  status: 'idle',       // 'idle' | 'running' | 'stopping' | 'done' | 'error'
  mode: null,
  model: null,
  indexVersion: null,
  total: 0,
  done: 0,
  skipped: 0,
  errors: 0,
  startedAt: null,
  finishedAt: null,
  lastError: null
};

let stopRequested = false;

function getStatus() {
  return { ...job };
}

function requestStop() {
  if (job.status === 'running') {
    stopRequested = true;
    job.status = 'stopping';
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// A row is current when its text, status and vector all match what the
// active provider would produce now. A row without a vector (not migrated, or
// written by an old version) or of another dimension (provider/model switch)
// is stale.
function isCurrent(row, textHash) {
  return !!row && row.textHash === textHash && row.status === 'ok' && row.dim === getEmbeddingDimension();
}

/**
 * Gather every unique (wineDefinitionId, vintage) pair from active Bottle docs.
 * The full run deletes the rows of every other pair.
 */
async function collectPairs() {
  const rows = await Bottle.aggregate([
    { $match: { status: 'active' } },
    { $group: { _id: { wineDefinition: '$wineDefinition', vintage: '$vintage' } } },
    { $project: { _id: 0, wineDefinition: '$_id.wineDefinition', vintage: '$_id.vintage' } }
  ]);
  return rows;
}

/**
 * What an incremental run looks at: the active pairs, and the pairs that have a
 * row. A wine that was drunk or is on order has a vector too, and searches and
 * fits read it, so it must follow the wine's record like any other.
 */
async function collectPairsWithRows(index) {
  const [active, stored] = await Promise.all([
    collectPairs(),
    WineEmbedding.find(index).select('wineDefinition vintage').lean(),
  ]);
  const pairs = new Map([...active, ...stored].map((pair) => [`${pair.wineDefinition}|${pair.vintage}`, pair]));
  return [...pairs.values()];
}

function endAsStopped() {
  job.status = 'idle';
  job.finishedAt = new Date().toISOString();
  console.log('[embeddingJob] Stopped by request');
}

// A failure here is shown with the run's other errors and does not undo the
// run: the vectors are written, and the next run goes on with the sample.
async function updateLabelSample(options) {
  try {
    const { wines, embedded } = await refreshLabelSample(options);
    console.log(`[embeddingJob] Label sample: ${wines} wines, ${embedded} embedded`);
  } catch (err) {
    job.errors++;
    job.lastError = `label sample: ${err.message}`;
    console.error('[embeddingJob] Label sample failed:', err.message);
  }
}

// ── Main job logic ─────────────────────────────────────────────────────────

/**
 * Start the batch embedding job.
 *
 * @param {object} opts
 * @param {'incremental'|'full'} [opts.mode='incremental']
 */
async function start({ mode = 'incremental' } = {}) {
  if (job.status === 'running' || job.status === 'stopping') {
    throw new Error('A job is already running');
  }
  // A broken embedding config (e.g. EMBEDDING_PROVIDER=openai without
  // EMBEDDING_DIMENSION) would fail every pair — say so up front.
  if (!isEmbeddingConfigured()) {
    throw new Error('Embedding provider is not configured — set VOYAGE_API_KEY, or EMBEDDING_BASE_URL/EMBEDDING_MODEL/EMBEDDING_DIMENSION for EMBEDDING_PROVIDER=openai');
  }

  const cfg = aiConfig.get();

  stopRequested = false;
  job = {
    status: 'running',
    mode,
    model: cfg.embeddingModel, // provider-resolved by aiConfig.get()
    indexVersion: cfg.vectorIndex,
    total: 0,
    done: 0,
    skipped: 0,
    errors: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    lastError: null
  };

  // Run asynchronously — don't await here so the HTTP response returns immediately
  runJob(cfg).catch(err => {
    job.status = 'error';
    job.lastError = err.message;
    job.finishedAt = new Date().toISOString();
    console.error('[embeddingJob] Unexpected error:', err);
  });
}

async function runJob(cfg) {
  // cfg.embeddingModel is provider-resolved by aiConfig.get(), so the
  // WineEmbedding bookkeeping records the model that actually embedded.
  const { embeddingModel: model, vectorIndex, embeddingBatchDelayMs } = cfg;

  try {
    // Full mode re-embeds every row in place; the rows it didn't write are
    // deleted once it completes (below) — stale records from a previous model
    // (e.g. after switching voyage-4-lite -> voyage-4-large) and pairs no
    // longer in any cellar. Until then every row keeps its old vector, so
    // search never goes empty mid-rebuild.
    const runStartedAt = new Date();
    const neverEmbedded = new Set(); // wines skipped as pending/canary/gone

    const pairs = job.mode === 'full'
      ? await collectPairs()
      : await collectPairsWithRows({ model, indexVersion: vectorIndex });
    job.total = pairs.length;
    console.log(`[embeddingJob] Starting ${job.mode} job: ${job.total} pairs, model=${model}, index=${vectorIndex}`);

    for (const { wineDefinition: wineDefId, vintage } of pairs) {
      if (stopRequested) return endAsStopped();

      try {
        // Fetch the WineDefinition with populated refs
        const wine = await WineDefinition.findById(wineDefId)
          .populate('country', 'name')
          .populate('region', 'name')
          // regionalNames feed buildEmbeddingText's regional grape labels.
          .populate('grapes', 'name regionalNames')
          .lean();

        // A pendingIdentity wine is never embedded: its text would be
        // "<name> — " with no producer and often a misplaced region, so it
        // would pollute semantic search AND the similar-wines graph with a row
        // strangers must not see anyway. The promoting write re-embeds
        // (reembedActiveVintages), which is when the pair genuinely enters.
        // A canary is never embedded either: it must not become anyone's
        // "similar wine".
        // A quarantined non-wine neither: the registry does not show it, so
        // neither may semantic search.
        if (!wine || wine.pendingIdentity === true || wine.canary === true || wine.nonWine === true) {
          neverEmbedded.add(String(wineDefId));
          job.skipped++;
          job.done++;
          continue;
        }

        const text = buildEmbeddingText(wine, vintage);
        const textHash = sha256(text);

        // In incremental mode, skip if the vector is already current
        if (job.mode === 'incremental') {
          const existing = await WineEmbedding.findOne({
            wineDefinition: wineDefId,
            vintage,
            model,
            indexVersion: vectorIndex
          }).select('textHash status dim').lean();
          if (isCurrent(existing, textHash)) {
            job.skipped++;
            job.done++;
            continue;
          }
        }

        // Embed, then write the vector onto the row
        const values = await embedSingle(text, { model });
        await storeVector({ wineDefId, vintage, model, indexVersion: vectorIndex, textHash, values });

        job.done++;
      } catch (err) {
        job.errors++;
        job.done++;
        job.lastError = err.message;
        console.error(`[embeddingJob] Error embedding (${wineDefId}, ${vintage}):`, err.message);

        // Mark as error in DB so admins can see which ones failed. A row that
        // already has a vector keeps it — searchable as before, and re-embedded
        // by the next run (the emptied textHash makes it stale).
        try {
          await WineEmbedding.findOneAndUpdate(
            { wineDefinition: wineDefId, vintage, model, indexVersion: vectorIndex },
            {
              $set: {
                textHash: '',
                embeddedAt: new Date(),
                status: 'error',
                errorMessage: err.message,
              },
              $setOnInsert: {
                wineDefinition: wineDefId,
                vintage,
                model,
                indexVersion: vectorIndex,
              },
            },
            { upsert: true }
          );
        } catch (_) { /* non-critical */ }
      }

      // Throttle between calls to respect Voyage free-tier RPM
      await sleep(embeddingBatchDelayMs);
    }

    // A completed full run: the rows it didn't write are stale (another
    // model, a pair no longer in any cellar, a wine that must not be
    // embedded) and are deleted here, with no outage for search. Except a
    // pair that became active DURING the run, after the snapshot above: its
    // vector was already current, so embedSinglePair left the row as it was.
    if (job.mode === 'full') {
      const activeNow = new Set((await collectPairs()).map((p) => `${p.wineDefinition}|${p.vintage}`));
      const unwritten = await WineEmbedding.find({ indexVersion: vectorIndex, embeddedAt: { $lt: runStartedAt } })
        .select('_id wineDefinition vintage model').lean();
      const stale = unwritten
        .filter((r) => !(r.model === model
          && activeNow.has(`${r.wineDefinition}|${r.vintage}`)
          && !neverEmbedded.has(String(r.wineDefinition))))
        .map((r) => r._id);
      for (let i = 0; i < stale.length; i += 1000) {
        await WineEmbedding.deleteMany({ _id: { $in: stale.slice(i, i + 1000) } });
      }
      if (stale.length) console.log(`[embeddingJob] Full mode — removed ${stale.length} rows this run did not rewrite`);
    }

    await updateLabelSample({
      model, indexVersion: vectorIndex, delayMs: embeddingBatchDelayMs, stopped: () => stopRequested,
    });
    if (stopRequested) return endAsStopped();

    job.status = 'done';
    job.finishedAt = new Date().toISOString();
    console.log(`[embeddingJob] Finished: ${job.done} processed, ${job.skipped} skipped, ${job.errors} errors`);
  } catch (err) {
    job.status = 'error';
    job.lastError = err.message;
    job.finishedAt = new Date().toISOString();
    throw err;
  }
}

// ── Real-time single-pair embedding ───────────────────────────────────────

/**
 * Embed a single (wineDefinition, vintage) pair immediately.
 * Designed to be called fire-and-forget from the bottle creation / update
 * routes — errors are caught and logged, never thrown to the caller.
 *
 * Skips silently when:
 *  - the embedding provider is not configured
 *  - the pair already has an up-to-date embedding (same textHash + status ok)
 *
 * @param {string|object} wineDefId  – WineDefinition _id (string or ObjectId)
 * @param {string}        vintage    – e.g. '2019' or 'NV'
 */
async function embedSinglePair(wineDefId, vintage) {
  if (!isEmbeddingConfigured()) return;
  // Intentionally NOT skipped while a batch job runs: a batch snapshots its
  // (wine, vintage) list at start, so a just-added pair isn't covered by it.
  // The textHash check below makes a redundant re-embed a cheap no-op.

  const cfg = aiConfig.get();
  if (!cfg.chatEnabled) return;

  const { embeddingModel: model, vectorIndex } = cfg;

  try {
    const wine = await WineDefinition.findById(wineDefId)
      .populate('country', 'name')
      .populate('region', 'name')
      // regionalNames feed buildEmbeddingText's regional grape labels.
      .populate('grapes', 'name regionalNames')
      .lean();

    // Same rule as the batch loop: never embed a pending-identity row. This is
    // the fire-and-forget call every bottle add makes, so without it the very
    // add that mints a pending wine would immediately index it for semantic
    // search — the one surface that would leak it to strangers.
    if (!wine || wine.pendingIdentity === true || wine.canary === true || wine.nonWine === true) return;

    const text = buildEmbeddingText(wine, vintage);
    const textHash = sha256(text);

    // Skip if already embedded and current
    const existing = await WineEmbedding.findOne({
      wineDefinition: wineDefId,
      vintage,
      model,
      indexVersion: vectorIndex
    }).select('textHash status dim').lean();
    if (isCurrent(existing, textHash)) return;

    // The row keeps its old vector until the new one is written, so a failed
    // Voyage call below never leaves the wine missing from search.
    const values = await embedSingle(text, { model });
    await storeVector({ wineDefId, vintage, model, indexVersion: vectorIndex, textHash, values });

    console.log(`[embeddingJob] Real-time embedded: ${wine.name} ${vintage}`);
  } catch (err) {
    // Non-fatal — the batch job will retry on next run. Constant format string:
    // vintage is user-entered free text (Bottle.vintage), so it must stay out of
    // console.warn's format-string position (CodeQL js/tainted-format-string).
    console.warn('[embeddingJob] Real-time embed failed (%s, %s):', String(wineDefId), String(vintage), err.message);
  }
}

/**
 * Re-embed every ACTIVE vintage of one wine, and every other vintage that has
 * a row (drunk, or on order) — the follow-through for any write that changes
 * what buildEmbeddingText produces, or which bottles the wine has: a curator's
 * correction, services/enrichmentJob, a merge, an undo. Without it the stored
 * vector keeps matching on the OLD profile until the next batch run, so a wrong
 * character the curator fixed would live on in semantic search.
 * Best-effort by design: embedding lag must never fail a curation write.
 * Never throws.
 */
async function reembedActiveVintages(wineDefId) {
  try {
    const { embeddingModel: model, vectorIndex } = aiConfig.get();
    const [active, stored] = await Promise.all([
      Bottle.distinct('vintage', { wineDefinition: wineDefId, status: 'active' }),
      WineEmbedding.distinct('vintage', { wineDefinition: wineDefId, model, indexVersion: vectorIndex }),
    ]);
    for (const vintage of new Set([...active, ...stored])) await embedSinglePair(wineDefId, vintage);
  } catch (err) {
    console.warn(`[embeddingJob] re-embed after correction failed (${wineDefId}):`, err.message);
  }
}

module.exports = { start, requestStop, getStatus, embedSinglePair, reembedActiveVintages };
