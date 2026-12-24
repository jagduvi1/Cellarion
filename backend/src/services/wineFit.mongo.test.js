/**
 * The wine fit (services/wineFit) on REAL rows in a REAL MongoDB: whose wines
 * are the member's set, and the label sample the embedding job writes. Only
 * the embedding calls are replaced.
 *
 * WHY THIS TEST EXISTS:
 * Both rest on queries over stored rows. The set decides what a member's taste
 * is: a gift, a bottle in somebody else's cellar or a wine they disliked would
 * bend it without anyone noticing. The sample decides what every rank is
 * measured against, for every member, for months: it may hold no wine that is
 * not published, it must stay the same from run to run, a run must not pay for
 * texts it has, and its rows must never reach a search.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_wine_fit`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wine-fit-suite-'.repeat(4);

jest.mock('./embedding', () => ({
  ...jest.requireActual('./embedding'),
  embed: jest.fn(), embedSingle: jest.fn(), isEmbeddingConfigured: () => true, getEmbeddingDimension: () => 8,
}));

const crypto = require('crypto');
const mongoose = require('mongoose');
const { assertContractDb } = require('../openapi/contract.fixtures');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const WineDefinition = require('../models/WineDefinition');
const WineEmbedding = require('../models/WineEmbedding');
const { embed } = require('./embedding');
const vectorStore = require('./vectorStore');
const { fitFor, refreshLabelSample, forget, _internal } = require('./wineFit');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_wine_fit'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/wineFit.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

const MODEL = 'voyage-4-large';
const RUN = { model: MODEL, indexVersion: 'v1' };
const LABEL = { model: MODEL, indexVersion: 'v1-label' };
const oid = () => new mongoose.Types.ObjectId();
const sha1 = (id) => crypto.createHash('sha1').update(String(id)).digest('hex');
const inHashOrder = (ids) => ids.map(String).sort((a, b) => (sha1(a) < sha1(b) ? -1 : 1));
// A vector of 8 numbers for a text, the same for the same text.
const vectorOf = (text) => [...crypto.createHash('sha256').update(text).digest().subarray(0, 8)].map((b) => b - 128);

describeWithMongo('the wine fit (real MongoDB)', () => {
  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await Promise.all([Bottle, Cellar, WineDefinition, WineEmbedding].map((model) => model.syncIndexes()));
  });
  beforeEach(async () => {
    await Promise.all([Bottle, Cellar, WineDefinition, WineEmbedding].map((model) => model.collection.deleteMany({})));
    forget();
    vectorStore.forget();
    embed.mockReset();
    embed.mockImplementation(async (texts) => texts.map(vectorOf));
  });
  afterAll(async () => {
    vectorStore.forget();
    if (mongoose.connection.readyState !== 1) return;
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  const PROFILE = { body: 'full', flavors: ['cherry'], foodPairings: [] };
  const wineRow = (over = {}) => {
    const _id = over._id || oid();
    return { _id, normalizedKey: String(_id), name: 'Bandol', producer: 'Tempier', type: 'red', aiProfile: PROFILE, ...over };
  };
  /** Wines with a stored vector, as the embedding job leaves them. */
  const registry = async (rows) => {
    await WineDefinition.collection.insertMany(rows);
    for (const { _id } of rows) {
      await vectorStore.storeVector({ wineDefId: _id, vintage: '2015', ...RUN, textHash: 'x', values: vectorOf(String(_id)) });
    }
    return rows;
  };

  describe("the member's set", () => {
    const ANNA = oid();
    const [HERS, DELETED, SHARED] = [oid(), oid(), oid()];
    beforeEach(() => Cellar.collection.insertMany([
      { _id: HERS, user: ANNA, deletedAt: null, members: [] },
      { _id: DELETED, user: ANNA, deletedAt: new Date(), members: [] },
      { _id: SHARED, user: oid(), deletedAt: null, members: [{ user: ANNA, role: 'editor' }] },
    ]));
    /** The wines of the set out of `cases`, by name: { name: [bottles of that wine] }. */
    const setOf = async (cases) => {
      const nameOf = new Map();
      const bottles = Object.entries(cases).flatMap(([name, list]) => {
        const wine = oid();
        nameOf.set(String(wine), name);
        return list.map((bottle) => ({ user: ANNA, cellar: HERS, wineDefinition: wine, status: 'active', ...bottle }));
      });
      await Bottle.collection.insertMany(bottles);
      return (await _internal.chosenWines(String(ANNA))).map((id) => nameOf.get(id)).sort();
    };

    test('wines in her cellar, on order or drunk, in cellars she owns; never given away, sold, lost or somebody else\'s', async () => {
      expect(await setOf({
        here: [{}, {}], ordered: [{ status: 'ordered' }], drunk: [{ status: 'drank' }], legacy: [{ status: undefined }],
        gifted: [{ status: 'gifted' }], sold: [{ status: 'sold' }], lost: [{ status: 'other' }],
        inDeletedCellar: [{ cellar: DELETED }], inSharedCellar: [{ cellar: SHARED }], withoutWine: [{ wineDefinition: null }],
      })).toEqual(['drunk', 'here', 'legacy', 'ordered']);
    });

    test('a wine she rated below 3 of 5 stars on average is out, whatever scale she used', async () => {
      expect(await setOf({
        unrated: [{}],
        three: [{ rating: 3, ratingScale: '5' }],
        low: [{ rating: 2.9, ratingScale: '5' }],
        lowOf20: [{ status: 'drank', consumedRating: 14, consumedRatingScale: '20' }],
        lowOf100: [{ rating: 81, ratingScale: '100' }],
        mixedGood: [{ rating: 2, ratingScale: '5' }, { rating: 4, ratingScale: '5' }, {}],
        mixedBad: [{ rating: 2, ratingScale: '5' }, { rating: 3.5, ratingScale: '5' }, {}],
      })).toEqual(['mixedGood', 'three', 'unrated']);
    });

    test('of more than 400 wines the same 400 every time, picked by the hash of their id', async () => {
      const ids = Array.from({ length: 450 }, oid);
      await Bottle.collection.insertMany(ids.map((wineDefinition) => ({ user: ANNA, cellar: HERS, wineDefinition, status: 'active' })));
      expect(await _internal.chosenWines(String(ANNA))).toEqual(inHashOrder(ids).slice(0, 400));
    });
  });

  describe('the label sample', () => {
    const labelRows = () => WineEmbedding.find(LABEL).select('+vector').sort({ wineDefinition: 1 }).lean();
    const wineIds = (rows) => rows.map((row) => String(row.wineDefinition)).sort();

    test('the 200 published wines with a written profile and a vector that come first by the hash of their id', async () => {
      const good = await registry(Array.from({ length: 205 }, (_, i) => wineRow({ name: `Wine ${i}` })));
      const kept = inHashOrder(good.map((w) => w._id)).slice(0, 200);
      // Everything that may not be in the sample, made to come first by its hash.
      const early = () => { for (;;) { const id = oid(); if (sha1(id) < sha1(kept[0])) return id; } };
      await registry([
        wineRow({ _id: early(), pendingIdentity: true }), wineRow({ _id: early(), pendingIdentity: true, draft: true }),
        wineRow({ _id: early(), nonWine: true }), wineRow({ _id: early(), canary: true }),
        wineRow({ _id: early(), aiProfile: null }),
        wineRow({ _id: early(), aiProfile: { body: null, flavors: [], foodPairings: [], heldAt: new Date() } }), // held back
      ]);
      await WineDefinition.collection.insertOne(wineRow({ _id: early() })); // no vector

      expect(await refreshLabelSample(RUN)).toEqual({ wines: 200, embedded: 200 });
      const rows = await labelRows();
      expect(wineIds(rows)).toEqual([...kept].sort());
      expect(rows[0]).toMatchObject({ vintage: 'NV', dim: 8, status: 'ok' });
      expect(embed).toHaveBeenCalledTimes(1);
    });

    test('its texts are label facts alone: the vintage NV and no word of the profile', async () => {
      await registry([wineRow({ appellation: 'Bandol' })]);
      await refreshLabelSample(RUN);
      expect(embed).toHaveBeenCalledWith(['Name: Bandol\nProducer: Tempier\nType: red\nVintage: NV\nAppellation: Bandol'], { model: MODEL });
    });

    test('a second run embeds only what changed, and lets go of a wine that is no longer picked', async () => {
      const [first, second, third] = await registry([wineRow({ name: 'A' }), wineRow({ name: 'B' }), wineRow({ name: 'C' })]);
      await refreshLabelSample(RUN);
      expect(await refreshLabelSample(RUN)).toEqual({ wines: 3, embedded: 0 });
      expect(embed).toHaveBeenCalledTimes(1);

      await WineDefinition.collection.updateOne({ _id: first._id }, { $set: { name: 'A corrected' } });
      await WineDefinition.collection.updateOne({ _id: second._id }, { $set: { nonWine: true } });
      await WineDefinition.collection.updateOne({ _id: third._id }, { $set: { 'aiProfile.body': 'light' } }); // not on the label
      expect(await refreshLabelSample(RUN)).toEqual({ wines: 2, embedded: 1 });
      expect(embed.mock.calls[1][0]).toEqual([expect.stringContaining('Name: A corrected')]);
      expect(wineIds(await labelRows())).toEqual([String(first._id), String(third._id)].sort());
    });

    test('a failed embedding leaves the rows as they were', async () => {
      const [first] = await registry([wineRow({ name: 'A' }), wineRow({ name: 'B' })]);
      await refreshLabelSample(RUN);
      const before = await labelRows();
      await WineDefinition.collection.updateOne({ _id: first._id }, { $set: { nonWine: true } });
      await registry([wineRow({ name: 'C' })]);
      embed.mockRejectedValueOnce(new Error('voyage down'));
      await expect(refreshLabelSample(RUN)).rejects.toThrow('voyage down');
      expect(await labelRows()).toEqual(before);
    });

    test('a new model replaces the sample; the vectors the searches use are not touched', async () => {
      await registry([wineRow({ name: 'A' })]);
      await refreshLabelSample(RUN);
      const row = await WineEmbedding.findOne(RUN).select('+vector').lean();
      await vectorStore.storeVector({ wineDefId: row.wineDefinition, vintage: '2015', model: 'voyage-5', indexVersion: 'v1', textHash: 'x', values: vectorOf('new') });
      await refreshLabelSample({ model: 'voyage-5', indexVersion: 'v1' });
      expect(await WineEmbedding.find({ indexVersion: 'v1-label' }).distinct('model')).toEqual(['voyage-5']);
      expect(await WineEmbedding.findOne(RUN).select('+vector').lean()).toEqual(row);
    });

    test('no search meets a row of the sample', async () => {
      const [wine] = await registry([wineRow()]);
      await refreshLabelSample(RUN);
      const label = (await labelRows())[0];
      const hits = await vectorStore.search(vectorOf(_internal.labelText(wine)), { ...RUN, limit: 10 });
      expect(label.wineDefinition).toEqual(wine._id);
      expect(hits).toEqual([expect.objectContaining({ wineDefinitionId: String(wine._id), vintage: '2015' })]);
      expect(await vectorStore.stats(RUN)).toMatchObject({ rows: 1 });
    });
  });

  test('from the rows to the rank: a wine like hers comes first, one unlike hers last, and a new sample counts at once', async () => {
    const ANNA = oid();
    const cellar = oid();
    await Cellar.collection.insertOne({ _id: cellar, user: ANNA, deletedAt: null, members: [] });
    // Her wines point one way; the sample's lie spread between that way and the other.
    const towards = (share) => [share, 1 - share, 0.1, 0.1, 0, 0, 0, 0];
    const put = async (wineDefId, share) => vectorStore.storeVector({ wineDefId, vintage: '2015', ...RUN, textHash: 'x', values: towards(share) });
    const hers = Array.from({ length: 6 }, () => wineRow());
    const sample = Array.from({ length: 60 }, (_, i) => wineRow({ name: `Sample ${i}` }));
    const [near, far] = [wineRow({ name: 'Near' }), wineRow({ name: 'Far' })];
    await WineDefinition.collection.insertMany([...hers, ...sample, near, far]);
    await Bottle.collection.insertMany(hers.map((wine) => ({ user: ANNA, cellar, wineDefinition: wine._id, status: 'active' })));
    for (const wine of hers) await put(wine._id, 1);
    for (const [i, wine] of sample.entries()) await put(wine._id, i / 60);
    await put(near._id, 0.995);
    await put(far._id, 0);

    expect(await fitFor(ANNA, near)).toEqual({ percentile: null, missing: 'not_available' }); // no sample yet
    await refreshLabelSample(RUN);
    // Her six are picked for the sample too, and left out of it again.
    expect(await fitFor(ANNA, near)).toEqual({ percentile: 100, missing: null });
    expect(await fitFor(ANNA, far)).toEqual({ percentile: 0, missing: null });
    expect(await fitFor(ANNA, hers[0])).toEqual({ percentile: 100, missing: null });
  });
});
