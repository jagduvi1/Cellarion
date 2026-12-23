/**
 * Deferring a row of the maturity queue, against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * The queue is read from the top. A row a curator cannot settle stays pending,
 * so without a record of that every pass meets the same rows again. The order
 * rests on a sort by a field most rows lack, the count on an atomic $inc, and
 * the row's return on the WineDefinition save hook and the merge: none of it
 * shows on a mocked model. Neither does the label lookup, which joins scans,
 * photos and bottles.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_maturity_deferral`, dropped before and after. Skipped
 * without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'maturity-deferral-'.repeat(4);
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

// The merge pulls in much of the backend.
jest.setTimeout(60000);

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const DB = '/cellarion_contract_maturity_deferral';
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = DB; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/maturityDeferral.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('deferring a maturity row (real MongoDB)', () => {
  let WineDefinition; let WineVintageProfile; let BottleImage; let Bottle; let AuditLog; let ops; let country;
  const oid = () => new mongoose.Types.ObjectId();
  const CURATOR = oid(); const MEMBER = oid();
  const REQ = { user: { id: String(CURATOR), roles: ['somm'] }, headers: {} };
  const reload = (row) => WineVintageProfile.findById(row._id);
  const queue = async (filter = {}) => (await WineVintageProfile.find({ status: 'pending', ...filter }).sort(ops.QUEUE_SORT).lean()).map((r) => r.vintage);

  let n = 0;
  const mint = (name) => new WineDefinition({
    name, producer: 'Esempio Winery', type: 'red', country: country._id, normalizedKey: `esempio:${name}:${n += 1}`, createdBy: MEMBER,
  }).save();
  const pend = (wine, vintage, day) => WineVintageProfile.create({ wineDefinition: wine._id, vintage, createdAt: new Date(`2026-01-${day}T10:00:00Z`) });

  beforeAll(async () => {
    expect(new URL(URI).pathname).toBe(DB);
    await mongoose.connect(URI);
    await mongoose.connection.dropDatabase();
    const Country = require('../models/Country'); require('../models/Region'); require('../models/Grape');
    WineDefinition = require('../models/WineDefinition');
    WineVintageProfile = require('../models/WineVintageProfile');
    BottleImage = require('../models/BottleImage');
    Bottle = require('../models/Bottle');
    AuditLog = require('../models/AuditLog');
    await Promise.all([WineDefinition.syncIndexes(), WineVintageProfile.syncIndexes()]);
    ops = require('./maturityOps');
    country = await Country.create({ name: 'Italy', normalizedName: 'italy', code: 'IT', createdBy: MEMBER });
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await Promise.all([WineDefinition, WineVintageProfile, BottleImage, Bottle].map((M) => M.collection.deleteMany({})));
  });

  test('deferred rows go behind the untried ones, least recently deferred first, and are counted', async () => {
    const wine = await mint('Rosso');
    const [a, b, c] = [await pend(wine, '2019', '01'), await pend(wine, '2020', '02'), await pend(wine, '2021', '03')];
    expect(await queue()).toEqual(['2021', '2020', '2019']);

    expect(await ops.deferRow(c, 'No source', { req: REQ, via: 'mcp' })).toMatchObject({ ok: true, count: 1 });
    await ops.deferRow(b, 'Two cuvées fit', { req: REQ, via: 'mcp' });
    expect(await queue()).toEqual(['2019', '2021', '2020']);
    expect(await queue({ 'deferral.at': { $exists: false } })).toEqual(['2019']);

    expect(await ops.deferRow(await reload(c), 'Still no source', { req: REQ, via: 'mcp' })).toMatchObject({ ok: true, count: 2 });
    expect(await queue()).toEqual(['2019', '2020', '2021']);
    expect((await reload(c)).deferral).toMatchObject({ count: 2, reason: 'Still no source' });
    expect((await reload(a)).deferral?.at).toBeUndefined();

    let audit = [];
    for (let i = 0; i < 40 && audit.length < 3; i += 1) {
      audit = await AuditLog.find({ action: 'somm.maturity.defer' }).lean();
      if (audit.length < 3) await new Promise((r) => { setTimeout(r, 50); });
    }
    expect(audit).toHaveLength(3);
  });

  test('a row reviewed meanwhile is refused, and setting a window ends the deferral', async () => {
    const row = await pend(await mint('Bianco'), '2020', '01');
    await ops.deferRow(row, 'No source', { req: REQ });
    const live = await reload(row);
    await ops.applyWindow(live, { peakFrom: 2024, peakUntil: 2028 }, { actorId: CURATOR, req: REQ });
    const after = await WineVintageProfile.findById(row._id).lean();
    expect(after.status).toBe('reviewed');
    expect(after).not.toHaveProperty('deferral');
    expect(await ops.deferRow(row, 'Too late', { req: REQ })).toMatchObject({ ok: false, code: 'conflict' });
  });

  test('an edit of what the wine is brings its rows back; any other save does not', async () => {
    const wine = await mint('Riserva');
    const row = await pend(wine, '2018', '01');
    await ops.deferRow(row, 'The name fits two wines', { req: REQ });

    const doc = await WineDefinition.findById(wine._id);
    doc.communityRating = { ...(doc.communityRating || {}), count: 3 };
    await doc.save();
    expect((await reload(row)).deferral?.at).toBeInstanceOf(Date);

    doc.appellation = 'Chianti Classico';
    await doc.save();
    expect((await WineVintageProfile.findById(row._id).lean())).not.toHaveProperty('deferral');
  });

  test('a merge brings the kept record\'s rows back, the moved one included', async () => {
    const keeper = await mint('Annata'); const twin = await mint('Annata Rosso');
    const [own, moved] = [await pend(keeper, '2019', '01'), await pend(twin, '2020', '02')];
    await ops.deferRow(own, 'No photo', { req: REQ });
    await ops.deferRow(moved, 'No photo', { req: REQ });
    const { performWineMerge } = require('./wineMergeOps');
    const merged = await performWineMerge(String(twin._id), String(keeper._id), REQ);
    expect(merged.error).toBeUndefined();
    const rows = await WineVintageProfile.find({ wineDefinition: keeper._id }).lean();
    expect(rows.map((r) => r.vintage).sort()).toEqual(['2019', '2020']);
    for (const r of rows) expect(r).not.toHaveProperty('deferral');
  });

  test('labelEvidenceFor names the readable scan with its last date and any published photo, and nothing private', async () => {
    const { labelEvidenceFor } = require('./labelEvidence');
    const image = (over) => BottleImage.collection.insertOne({
      kind: 'bottle', status: 'approved', visibility: 'private', originalUrl: '/api/uploads/originals/x.webp', uploadedBy: MEMBER, createdAt: new Date(), ...over,
    }).then((r) => r.insertedId);
    const soon = new Date(Date.now() + 2 * 864e5); const later = new Date(Date.now() + 3 * 864e5); const past = new Date(Date.now() - 864e5);

    const scanned = await mint('Scanned'); const expired = await mint('Expired');
    const shown = await mint('Shown'); const onBottle = await mint('On its bottle'); const secret = await mint('Private only');
    const scan = (retainUntil) => image({ kind: 'label-scan', retainUntil });
    await WineDefinition.collection.updateOne({ _id: scanned._id }, { $set: { scanImage: await scan(soon), scanImageBack: await scan(later) } });
    await WineDefinition.collection.updateOne({ _id: expired._id }, { $set: { scanImage: await scan(past) } });
    await image({ visibility: 'public', wineDefinition: shown._id });
    const bottle = (await Bottle.collection.insertOne({ wineDefinition: onBottle._id, user: MEMBER, status: 'active' })).insertedId;
    await image({ visibility: 'public', bottle });
    await image({ wineDefinition: secret._id });

    const wines = await WineDefinition.find({}).select('scanImage scanImageBack pendingIdentity draft').lean();
    const found = await labelEvidenceFor([...wines, null]);
    expect(Object.fromEntries(found)).toEqual({
      [String(scanned._id)]: { scan: true, scanUntil: later, publicPhoto: false },
      [String(shown._id)]: { scan: false, scanUntil: null, publicPhoto: true },
      [String(onBottle._id)]: { scan: false, scanUntil: null, publicPhoto: true },
    });
    expect((await labelEvidenceFor([])).size).toBe(0);
  });
});
