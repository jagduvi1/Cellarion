/**
 * Wine vectors, kept in MongoDB and compared in memory.
 *
 * At Cellarion's size a vector database buys nothing a plain scan doesn't: a
 * cellar holds a few thousand vectors, registry-wide searches are few,
 * and comparing every vector takes milliseconds on one core. A vector index
 * only pays off at hundreds of thousands of vectors, or many searches a
 * second. So each WineEmbedding row (one per wine × vintage × model × index
 * version) carries its own vector, and searches happen here.
 *
 * Storage: int8, at the provider's full dimension (2048 for Voyage), each
 * value divided by the vector's largest |value| and scaled to ±127. A 2048
 * vector is 2 KB. Cosine ignores scale, so the row also keeps the int8
 * vector's length (`norm`) to finish the cosine at search time. At the full
 * dimension this agrees with a float search on nearly every "similar wines"
 * and free-text top-10 answer; cut to 1024 dimensions it loses too many
 * free-text results, so the full dimension stays.
 *
 * Every search scans ONE in-memory copy of all rows — registry-wide (MCP
 * "find similar" / "semantic search", restock suggestions) or scoped to some
 * wines (`wineIds`: cellar chat, restock, MCP "mine"), which only scores the
 * rows of those wines. One shared copy, not a read per search: a bulk "mark
 * as drunk" would otherwise read a big cellar's vectors once per bottle, all
 * at once, and run the process out of memory.
 *
 * The copy (about 2 KB a row) is built on first use by streaming
 * the rows, one build at a time. It is checked against the rows at most
 * every FRESH_MS — their count and newest embeddedAt, read from an index, so
 * any process's writes count — and rebuilt when they changed, so a busy
 * embedding job can't trigger a rebuild per search. A registry-wide search
 * may miss a vector written in the last half minute; a scoped one also reads
 * its wines' rows written since the copy was built, so a wine just added
 * counts at once. Dropped after 15 idle minutes.
 *
 * Beside the index the searches use lies a small one, the label sample of
 * services/wineFit (200 rows under an index version of its own). It is read
 * with rowsOf, never through the copy: there is one copy, and asking for
 * another index version replaces it.
 */

const WineEmbedding = require('../models/WineEmbedding');

const IDLE_MS = 15 * 60 * 1000;
const FRESH_MS = 30 * 1000;
// How long closeness computes before it lets other requests run.
const SLICE_MS = 8;
const ROWS_A_LOOK = 64; // rows scored between two looks at the clock

// ── Encoding ────────────────────────────────────────────────────────────────

/**
 * A float vector as stored: { vector: Buffer (int8), norm, dim }.
 * @param {ArrayLike<number>} values
 */
function encodeVector(values) {
  const dim = values.length;
  let max = 0;
  for (let i = 0; i < dim; i++) {
    const a = Math.abs(values[i]);
    if (a > max) max = a;
  }
  const out = Buffer.alloc(dim);
  const q = new Int8Array(out.buffer, out.byteOffset, dim);
  let sq = 0;
  for (let i = 0; i < dim; i++) {
    const v = max > 0 ? Math.round((values[i] / max) * 127) : 0;
    q[i] = v;
    sq += v * v;
  }
  return { vector: out, norm: Math.sqrt(sq), dim };
}

/**
 * Write a (wine, vintage) pair's fresh vector onto its row (upsert). Callers:
 * services/embeddingJob for the index the searches use, services/wineFit for
 * the label sample.
 */
async function storeVector({ wineDefId, vintage, model, indexVersion, textHash, values }) {
  const { vector, norm, dim } = encodeVector(values);
  await WineEmbedding.findOneAndUpdate(
    { wineDefinition: wineDefId, vintage, model, indexVersion },
    { $set: { vector, norm, dim, textHash, embeddedAt: new Date(), status: 'ok', errorMessage: null } },
    { upsert: true }
  );
}

// The stored bytes as int8, whether the driver handed back a Buffer or a
// bson Binary (lean reads). What is int8 already stays as it is.
function int8Of(stored) {
  if (!stored) return null;
  if (stored instanceof Int8Array) return stored;
  let bytes = null;
  if (stored instanceof Uint8Array) bytes = stored;
  else if (stored.buffer instanceof Uint8Array) {
    bytes = typeof stored.position === 'number' ? stored.buffer.subarray(0, stored.position) : stored.buffer;
  }
  return bytes ? new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
}

// A query as a unit-length Float32Array.
function unit(values) {
  let sq = 0;
  for (let i = 0; i < values.length; i++) sq += values[i] * values[i];
  const n = Math.sqrt(sq) || 1;
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = values[i] / n;
  return out;
}

// ── The in-memory copy ─────────────────────────────────────────────────────

const ROW_FIELDS = 'wineDefinition vintage norm dim +vector';

// One copy per (model, index version, dimension) — in practice one.
let registry = null;   // { key, signature, table, bytes, builtAt, checkedAt }
let building = null;   // the build in progress (one at a time)
let idleTimer = null;

async function signatureOf(filter) {
  const [count, newest] = await Promise.all([
    WineEmbedding.countDocuments(filter),
    WineEmbedding.findOne(filter).sort({ embeddedAt: -1 }).select('embeddedAt').lean(),
  ]);
  const newestMs = newest && newest.embeddedAt ? new Date(newest.embeddedAt).getTime() : 0;
  return { count, newest: newestMs, key: `${count}:${newestMs}` };
}

function touch() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { registry = null; idleTimer = null; }, IDLE_MS);
  if (idleTimer.unref) idleTimer.unref();
}

// Streams the rows straight into one packed Int8Array: the peak is the copy
// itself plus one cursor batch, not every row decoded at once.
async function build(filter, key, signature) {
  const { dim } = filter;
  let cap = signature.count + 64;
  let data = new Int8Array(cap * dim);
  let norms = new Float32Array(cap);
  const wine = [];
  const vintage = [];
  let n = 0;
  const cursor = WineEmbedding.find(filter).select(ROW_FIELDS).lean().cursor({ batchSize: 500 });
  for await (const r of cursor) {
    const v = int8Of(r.vector);
    if (!v || v.length !== dim || !(r.norm > 0)) continue;
    if (n === cap) { // rows written since the count: grow
      cap = Math.ceil(cap * 1.25) + 64;
      const d2 = new Int8Array(cap * dim); d2.set(data); data = d2;
      const n2 = new Float32Array(cap); n2.set(norms); norms = n2;
    }
    data.set(v, n * dim);
    norms[n] = r.norm;
    wine[n] = String(r.wineDefinition);
    vintage[n] = r.vintage;
    n += 1;
  }
  // `newest`: the newest embeddedAt when the build started. A scoped search
  // reads its wines' rows written after it straight from MongoDB (search).
  const table = { dim, n, data, norms, wine, vintage, newest: signature.newest };
  const now = Date.now();
  registry = { key, signature: signature.key, table, bytes: n * dim, builtAt: new Date(now), checkedAt: now };
  touch();
}

async function registryTable({ model, indexVersion, dim }) {
  const filter = { model, indexVersion, dim };
  const key = `${model}|${indexVersion}|${dim}`;
  for (;;) {
    if (registry && registry.key === key && Date.now() - registry.checkedAt < FRESH_MS) {
      touch();
      return registry.table;
    }
    if (building) { // one build at a time — wait for it, then look again
      await building.catch(() => {});
      continue;
    }
    const signature = await signatureOf(filter);
    if (registry && registry.key === key && registry.signature === signature.key) {
      registry.checkedAt = Date.now();
      touch();
      return registry.table;
    }
    if (building) continue; // another search started one meanwhile
    building = build(filter, key, signature);
    try {
      await building;
    } finally {
      building = null;
    }
  }
}

// ── Search ─────────────────────────────────────────────────────────────────

/**
 * The closest stored vectors to a query.
 *
 * @param {ArrayLike<number>} queryValues – float vector (any scale)
 * @param {object}  opts
 * @param {string}  opts.model            – embedding model the rows must come from
 * @param {string}  opts.indexVersion     – bookkeeping index version (aiConfig.vectorIndex)
 * @param {Array}   [opts.wineIds]        – only these wines (a scoped search); omitted = the registry
 * @param {number}  [opts.limit=10]
 * @param {string}  [opts.excludeWineId]  – leave this wine out (the reference of "similar")
 * @param {boolean} [opts.distinctWines]  – one hit per wine (its best-scoring vintage)
 * @param {number}  [opts.minScore]       – drop hits below this cosine
 * @returns {Promise<Array<{ wineDefinitionId: string, vintage: string, score: number }>>}
 */
async function search(queryValues, {
  model, indexVersion, wineIds = null, limit = 10, excludeWineId = null, distinctWines = false, minScore = -Infinity,
} = {}) {
  if (!queryValues || !queryValues.length) return [];
  if (Array.isArray(wineIds) && wineIds.length === 0) return [];
  const query = unit(queryValues);
  const dim = query.length;
  const table = await registryTable({ model, indexVersion, dim });
  const only = Array.isArray(wineIds) ? new Set(wineIds.map(String)) : null;
  const exclude = excludeWineId ? String(excludeWineId) : null;

  // Score only the rows in scope, a piece at a time: a member's cellar can hold thousands,
  // and a list of wines asks for each of its wines.
  let cands = [];
  let sliceStart = performance.now();
  for (let r = 0; r < table.n; r++) {
    if (r % ROWS_A_LOOK === 0 && performance.now() - sliceStart > SLICE_MS) {
      await letOthersRun();
      sliceStart = performance.now();
    }
    const w = table.wine[r];
    if ((only && !only.has(w)) || w === exclude) continue;
    const off = r * dim;
    let s = 0;
    for (let d = 0; d < dim; d++) s += table.data[off + d] * query[d];
    cands.push({ wine: w, vintage: table.vintage[r], score: s / table.norms[r] });
  }

  // A scoped search also reads its wines' rows written after the copy was
  // built, straight from MongoDB — usually none (an indexed range on
  // embeddedAt). A wine added a moment ago must count at once for its
  // owner's chat and restock check, not after the copy's next check: missing
  // it would send a false "time to restock?". A re-embedded row replaces its
  // stale score.
  if (only) {
    const recent = await WineEmbedding.find({
      model, indexVersion, dim, embeddedAt: { $gt: new Date(table.newest) }, wineDefinition: { $in: wineIds },
    }).select(ROW_FIELDS).lean();
    if (recent.length) {
      const at = new Map(cands.map((c, i) => [`${c.wine}|${c.vintage}`, i]));
      for (const row of recent) {
        const w = String(row.wineDefinition);
        const v = int8Of(row.vector);
        if (w === exclude || !v || v.length !== dim || !(row.norm > 0)) continue;
        let s = 0;
        for (let d = 0; d < dim; d++) s += v[d] * query[d];
        const c = { wine: w, vintage: row.vintage, score: s / row.norm };
        const i = at.get(`${w}|${row.vintage}`);
        if (i === undefined) { at.set(`${w}|${row.vintage}`, cands.length); cands.push(c); } else cands[i] = c;
      }
    }
  }

  cands = cands.filter((c) => c.score >= minScore);
  if (distinctWines) {
    const best = new Map(); // wine -> its best candidate
    for (const c of cands) {
      const cur = best.get(c.wine);
      if (!cur || c.score > cur.score) best.set(c.wine, c);
    }
    cands = [...best.values()];
  }
  cands.sort((a, b) => b.score - a.score);
  return cands.slice(0, Math.max(0, limit)).map((c) => ({
    wineDefinitionId: c.wine,
    vintage: c.vintage,
    score: c.score,
  }));
}

/**
 * A wine's stored vector as floats, for use as a query ("similar to this").
 * Prefers the given vintage, else the newest vintage with a vector.
 * @returns {Promise<Float32Array|null>}
 */
async function getVector(wineDefinitionId, vintage, { model, indexVersion, dim }) {
  const filter = { wineDefinition: wineDefinitionId, model, indexVersion, dim: dim || { $gt: 0 } };
  let row = vintage
    ? await WineEmbedding.findOne({ ...filter, vintage }).select('dim +vector').lean()
    : null;
  if (!row) row = await WineEmbedding.findOne(filter).sort({ vintage: -1 }).select('dim +vector').lean();
  const v = row && int8Of(row.vector);
  return v ? Float32Array.from(v) : null;
}

/** A vector as encodeVector gives it, as floats for a query. Caller: services/wineFit. */
const asQuery = (stored) => Float32Array.from(int8Of(stored));

// ── Closeness ──────────────────────────────────────────────────────────────

/**
 * The rows of a SMALL index as { wine, vector (int8), norm }, read from
 * MongoDB and never through the shared copy (see the header). Caller:
 * services/wineFit, for its label sample.
 */
async function rowsOf({ model, indexVersion, dim }) {
  const rows = await WineEmbedding.find({ model, indexVersion, dim }).select(ROW_FIELDS).lean();
  return rows
    .map((r) => ({ wine: String(r.wineDefinition), vector: int8Of(r.vector), norm: r.norm }))
    .filter((r) => r.vector && r.vector.length === dim && r.norm > 0);
}

// Each of these wines' one row in the copy: its newest vintage, as getVector
// picks it. A wine kept in thirty vintages counts once.
function rowPerWine(table, wines) {
  const rowOf = new Map();
  for (let r = 0; r < table.n; r++) {
    const wine = table.wine[r];
    if (!wines.has(wine)) continue;
    const seen = rowOf.get(wine);
    if (seen === undefined || table.vintage[r] > table.vintage[seen]) rowOf.set(wine, r);
  }
  return rowOf;
}

const vectorAt = (table, row) => ({
  vector: table.data.subarray(row * table.dim, (row + 1) * table.dim), norm: table.norms[row],
});

// The cosine of two int8 vectors. The sum fits an int32: 127 x 127 x 2048.
function cosine({ vector: a, norm: normA }, { vector: b, norm: normB }) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum = (sum + a[i] * b[i]) | 0;
  return sum / (normA * normB);
}

// One turn for all callers: every setImmediate that is due runs in the same turn
// of the event loop, so calls that each took their own would hold it together.
let turn = Promise.resolve();
const letOthersRun = () => {
  turn = turn.then(() => new Promise((resolve) => { setImmediate(resolve); }));
  return turn;
};

/**
 * How close each asked wine lies to a SET of wines: the mean cosine of its `k`
 * nearest wines of the set. One vector a wine (rowPerWine), and a wine is
 * never compared with itself, so a wine of the set can be asked about too.
 * Works in pieces of about SLICE_MS, because one call may compare 200 wines
 * with 400; calls at the same time take turns, one piece at a time. Caller:
 * services/wineFit.
 *
 * @param {Array<{ wine?: string, vector?: Int8Array|Buffer, norm?: number }>} asked
 *   `vector` and `norm` as encodeVector or rowsOf give them; without them the
 *   wine's own stored vector is asked
 * @param {string[]} wineIds – the set
 * @param {{ model: string, indexVersion: string, dim: number, k?: number }} opts
 * @returns {Promise<Array<{ score: number|null, compared: number }>>} in the
 *   order asked. `compared`: how many OTHER wines of the set have a vector;
 *   `score` is null when the asked wine has none, or `compared` is under `k`
 */
async function closeness(asked, wineIds, { model, indexVersion, dim, k = 3 }) {
  const table = await registryTable({ model, indexVersion, dim });
  const set = new Set(wineIds.map(String));
  const rowOf = rowPerWine(table, new Set([...set, ...asked.map((q) => q.wine)]));
  const members = [...set].filter((wine) => rowOf.has(wine)).map((wine) => ({ wine, ...vectorAt(table, rowOf.get(wine)) }));

  const out = [];
  let sliceStart = performance.now();
  for (const { wine, vector, norm } of asked) {
    const others = members.filter((m) => m.wine !== wine);
    let query = null;
    if (vector) query = { vector: int8Of(vector), norm };
    else if (rowOf.has(wine)) query = vectorAt(table, rowOf.get(wine));
    let score = null;
    if (query && query.vector.length === dim && others.length >= k) {
      const nearest = others.map((m) => cosine(query, m)).sort((a, b) => b - a).slice(0, k);
      score = nearest.reduce((sum, c) => sum + c, 0) / k;
    }
    out.push({ score, compared: others.length });
    if (performance.now() - sliceStart > SLICE_MS) {
      await letOthersRun();
      sliceStart = performance.now();
    }
  }
  return out;
}

/** What the admin page shows about the stored vectors and the in-memory copy. */
async function stats({ model, indexVersion }) {
  const byDim = await WineEmbedding.aggregate([
    { $match: { model, indexVersion, dim: { $gt: 0 } } },
    { $group: { _id: '$dim', rows: { $sum: 1 } } },
  ]);
  const rows = byDim.reduce((s, d) => s + d.rows, 0);
  return {
    rows,
    dims: byDim.map((d) => d._id),
    bytes: byDim.reduce((s, d) => s + d.rows * d._id, 0),
    memory: registry
      ? { rows: registry.table.n, bytes: registry.bytes, builtAt: registry.builtAt }
      : null,
  };
}

/** Drop the in-memory copy (tests; memory). */
function forget() {
  registry = null;
  building = null;
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
}

module.exports = {
  encodeVector, storeVector, search, getVector, asQuery, rowsOf, closeness, stats, forget, _internal: { int8Of, unit, FRESH_MS },
};
