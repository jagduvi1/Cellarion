/**
 * Deferring a wine that waits for a curator's check, against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * The needs_check queue is read from the top. A wine a curator cannot settle
 * stays waiting, so without a record of that every pass from the top met the
 * same unsettled wines and never reached the ones behind them. The fix is a
 * sort on a field that is missing on most rows (an ascending sort puts a
 * missing value before every date) and an atomic $inc: query semantics a
 * mocked model cannot show.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_deferral`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'deferral-wines-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'deferral-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const mongoose = require('mongoose');

// The resolver and the promotion follow-through pull in much of the backend.
jest.setTimeout(60000);

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_deferral'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/pendingWineDeferral.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('deferring a wine that waits for a check (real MongoDB)', () => {
  let WineDefinition; let AuditLog; let findOrCreateWine; let ops;
  const oid = () => new mongoose.Types.ObjectId();
  const [ANNA, BEN, CARL, CURATOR] = Array.from({ length: 4 }, oid);
  const IMPORT = { unchecked: true, allowPending: true, createdVia: 'import' };
  const CURATOR_REQ = { user: { id: String(CURATOR), roles: ['somm'] }, headers: {} };
  const reload = (id) => WineDefinition.findById(id);
  const waitingOrder = async () => (await ops.queryPendingWines({ kind: 'needs_check', limit: 50 })).rows.map((r) => String(r._id));

  let oldest; let middle; let newest; let producerless;

  const mintAt = async (identity, userId, createdAt, opts = IMPORT) => {
    const res = await findOrCreateWine({ ...identity }, String(userId), opts);
    // Explicit ages: three mints inside one millisecond would otherwise tie.
    await mongoose.connection.collection('winedefinitions').updateOne({ _id: res.wine._id }, { $set: { createdAt } });
    return String(res.wine._id);
  };

  beforeAll(async () => {
    expect(new URL(URI).pathname).toBe('/cellarion_contract_deferral');
    await mongoose.connect(URI);
    await mongoose.connection.dropDatabase();
    require('../models/Country'); require('../models/Region'); require('../models/Grape');
    WineDefinition = require('../models/WineDefinition');
    AuditLog = require('../models/AuditLog');
    await WineDefinition.syncIndexes();
    ({ findOrCreateWine } = require('./findOrCreateWine'));
    ops = require('./pendingWineOps');

    oldest = await mintAt({ name: 'Cellar', producer: 'Esempio Wine Cellars', country: 'Italy', type: 'red' }, ANNA, new Date('2026-01-01T10:00:00Z'));
    middle = await mintAt({ name: 'Reserve', producer: 'Altro Winery', country: 'Italy', type: 'red' }, BEN, new Date('2026-01-02T10:00:00Z'));
    newest = await mintAt({ name: 'Rosso di Collina', producer: 'Terza Cantina', country: 'Italy', type: 'red' }, CARL, new Date('2026-01-03T10:00:00Z'));
    // Pending for a missing producer, not waiting for a check.
    producerless = await mintAt({ name: 'Vino Senza Nome', producer: 'Unknown', country: 'Italy', type: 'red' }, CARL,
      new Date('2025-12-01T10:00:00Z'), { allowPending: true, createdVia: 'ui' });
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  test('before anyone defers, the waiting wines are listed oldest first', async () => {
    expect(await waitingOrder()).toEqual([oldest, middle, newest]);
    const { rows } = await ops.queryPendingWines({ kind: 'needs_check', limit: 50 });
    expect(rows.every((r) => r.checkDeferral === null)).toBe(true);
  });

  test('a deferred wine moves behind every wine nobody has deferred, with its reason on the row', async () => {
    const res = await ops.deferPendingCheck(await reload(oldest), '  The producer makes three   Cabernets; the file does not say which ', { req: CURATOR_REQ, via: 'mcp' });
    expect(res).toMatchObject({ ok: true, count: 1 });

    expect(await waitingOrder()).toEqual([middle, newest, oldest]);
    const { rows } = await ops.queryPendingWines({ kind: 'needs_check', limit: 50 });
    const row = rows.find((r) => String(r._id) === oldest);
    expect(row.checkDeferral).toMatchObject({ count: 1, reason: 'The producer makes three Cabernets; the file does not say which' });
    expect(row.checkDeferral.at).toBeInstanceOf(Date);
    // The wine itself is untouched: still hidden, still waiting.
    expect(await reload(oldest)).toMatchObject({ pendingIdentity: true, uncheckedIdentity: true, name: 'Cellar' });
  });

  test('the deferred wines come round least recently deferred first, and a repeat is counted', async () => {
    await ops.deferPendingCheck(await reload(middle), 'No source names this cuvée', { req: CURATOR_REQ });
    expect(await waitingOrder()).toEqual([newest, oldest, middle]);

    const again = await ops.deferPendingCheck(await reload(oldest), 'Still not settled', { req: CURATOR_REQ });
    expect(again).toMatchObject({ ok: true, count: 2 });
    expect(await waitingOrder()).toEqual([newest, middle, oldest]);
    expect((await reload(oldest)).checkDeferral).toMatchObject({ count: 2, reason: 'Still not settled' });
  });

  test('the deferred wines can be listed on their own, and are counted', async () => {
    const only = await ops.queryPendingWines({ kind: 'needs_check', deferred: true, limit: 50 });
    expect(only.rows.map((r) => String(r._id))).toEqual([middle, oldest]);
    expect(only.deferredTotal).toBe(2);
    const untried = await ops.queryPendingWines({ kind: 'needs_check', deferred: false, limit: 50 });
    expect(untried.rows.map((r) => String(r._id))).toEqual([newest]);
  });

  test('the other half of the queue and the mixed list keep their order', async () => {
    const identity = (await ops.queryPendingWines({ kind: 'needs_identity', limit: 50 })).rows.map((r) => String(r._id));
    expect(identity).toEqual([producerless]);
    const all = (await ops.queryPendingWines({ limit: 50 })).rows.map((r) => String(r._id));
    expect(all).toEqual([newest, middle, oldest, producerless]);
  });

  test('every deferral is audited with its reason', async () => {
    let rows = [];
    for (let i = 0; i < 40 && rows.length < 3; i++) {
      rows = await AuditLog.find({ action: 'wine.check_deferred' }).sort({ timestamp: 1 }).lean();
      if (rows.length < 3) await new Promise((r) => setTimeout(r, 50));
    }
    expect(rows.map((r) => [String(r.resource.id), r.detail.count])).toEqual([[oldest, 1], [middle, 1], [oldest, 2]]);
    expect(rows[0].detail).toMatchObject({ via: 'mcp', reason: 'The producer makes three Cabernets; the file does not say which' });
    expect(String(rows[0].actor.userId)).toBe(String(CURATOR));
  });

  test('a reason is required and bounded', async () => {
    const wine = await reload(newest);
    expect(await ops.deferPendingCheck(wine, '   ')).toMatchObject({ ok: false, code: 'invalid_input' });
    expect(await ops.deferPendingCheck(wine, undefined)).toMatchObject({ ok: false, code: 'invalid_input' });
    expect(await ops.deferPendingCheck(wine, { $set: 'x' })).toMatchObject({ ok: false, code: 'invalid_input' });
    expect(await ops.deferPendingCheck(wine, 'x'.repeat(ops.DEFER_REASON_MAX + 1))).toMatchObject({ ok: false, code: 'invalid_input' });
    expect((await reload(newest)).checkDeferral?.at).toBeUndefined();
  });

  test('a wine from an unreadable label is not deferred: it is worked from its label or its owners', async () => {
    const res = await ops.deferPendingCheck(await reload(producerless), 'Cannot read it');
    expect(res).toMatchObject({ ok: false, code: 'conflict' });
    expect((await reload(producerless)).checkDeferral?.at).toBeUndefined();
  });

  test('a waiting wine from a file with no producer is deferred like any waiting wine', async () => {
    const fileRow = await mintAt({ name: 'Rosso Senza Firma', producer: 'Unknown', country: 'Italy', type: 'red' }, ANNA, new Date('2026-01-04T10:00:00Z'));
    expect(await reload(fileRow)).toMatchObject({ producer: '', uncheckedIdentity: true, pendingIdentity: true });
    expect(await ops.deferPendingCheck(await reload(fileRow), 'No producer in the file')).toMatchObject({ ok: true, count: 1 });
    await WineDefinition.deleteOne({ _id: fileRow });
  });

  test('a wine checked meanwhile is not deferred', async () => {
    const stale = await reload(newest);
    const checked = await ops.applyPendingFix(await reload(newest), { identityChecked: true }, String(CURATOR));
    expect(checked).toMatchObject({ ok: true, promoted: true });

    expect(await ops.deferPendingCheck(stale, 'Too late')).toMatchObject({ ok: false, code: 'conflict' });
    expect((await reload(newest)).checkDeferral?.at).toBeUndefined();
  });

  test('publishing a deferred wine removes the deferral with it', async () => {
    const res = await ops.applyPendingFix(await reload(middle), { identityChecked: true }, String(CURATOR));
    expect(res).toMatchObject({ ok: true, promoted: true });
    const row = await mongoose.connection.collection('winedefinitions').findOne({ _id: new mongoose.Types.ObjectId(middle) });
    expect(row).toMatchObject({ pendingIdentity: false, uncheckedIdentity: false });
    expect(row.checkDeferral).toBeUndefined();
    expect(await waitingOrder()).toEqual([oldest]);
  });
});
