/**
 * The wine fit (services/wineFit) on REAL rows in a REAL MongoDB: whose wines
 * are the member's set, the label sample the embedding job writes, and the
 * stored vectors it is ranked by (services/embeddingJob). Only the embedding
 * calls are replaced.
 *
 * WHY THIS TEST EXISTS:
 * All of it rests on queries over stored rows. The set decides what a member's taste
 * is: a gift, a bottle in a cellar they only look at or a wine they disliked
 * would bend it without anyone noticing, and so would leaving out the cellar
 * they keep together with somebody. The sample decides what every rank is
 * measured against, for every member, for months: it may hold no wine that is
 * not published, it must stay the same from run to run, a run must not pay for
 * texts it has, a run that fails or is stopped must keep what it paid for, and
 * its rows must never reach a search. And a wine is ranked among tasting profiles as soon as
 * its record has one, so a vector made before that would put it near the end
 * for every member: a vector must follow the record, also when the last bottle
 * of its vintage is drunk.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_wine_fit`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wine-fit-suite-'.repeat(4);

jest.mock('./embedding', () => ({
  ...jest.requireActual('./embedding'),
  embedSingle: jest.fn(), isEmbeddingConfigured: () => true, getEmbeddingDimension: () => 8,
}));

const crypto = require('crypto');
const mongoose = require('mongoose');
const aiConfig = require('../config/aiConfig');
const { assertContractDb } = require('../openapi/contract.fixtures');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const WineDefinition = require('../models/WineDefinition');
const WineEmbedding = require('../models/WineEmbedding');
const { editableCellars } = require('../utils/cellarAccess');
const { embedSingle } = require('./embedding');
const embeddingJob = require('./embeddingJob');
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
    embedSingle.mockReset();
    embedSingle.mockImplementation(async (text) => vectorOf(text));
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
    const [HERS, DELETED, EDITED, VIEWED] = [oid(), oid(), oid(), oid()];
    const BEN = oid();
    beforeEach(() => Cellar.collection.insertMany([
      { _id: HERS, user: ANNA, deletedAt: null, members: [] },
      { _id: DELETED, user: ANNA, deletedAt: new Date(), members: [] },
      { _id: EDITED, user: BEN, name: 'Edited', deletedAt: null, members: [{ user: ANNA, role: 'editor' }] },
      { _id: VIEWED, user: BEN, name: 'Viewed', deletedAt: null, members: [{ user: ANNA, role: 'viewer' }] },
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
      return (await _internal.chosenWines(editableCellars(ANNA))).map((id) => nameOf.get(id)).sort();
    };

    test('wines in the cellar, on order or drunk, in cellars she owns or may edit; never given away, sold, lost or in a cellar she only views', async () => {
      expect(await setOf({
        here: [{}, {}], ordered: [{ status: 'ordered' }], drunk: [{ status: 'drank' }], legacy: [{ status: undefined }],
        gifted: [{ status: 'gifted' }], sold: [{ status: 'sold' }], lost: [{ status: 'other' }],
        shared: [{ user: BEN, cellar: EDITED }], sharedDrunk: [{ user: BEN, cellar: EDITED, status: 'drank' }],
        inDeletedCellar: [{ cellar: DELETED }], onlyViewed: [{ user: BEN, cellar: VIEWED }], withoutWine: [{ wineDefinition: null }],
      })).toEqual(['drunk', 'here', 'legacy', 'ordered', 'shared', 'sharedDrunk']);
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
      expect(await _internal.chosenWines(editableCellars(ANNA))).toEqual(inHashOrder(ids).slice(0, 400));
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
    });

    test('its texts are label facts alone: the vintage NV and no word of the profile', async () => {
      await registry([wineRow({ appellation: 'Bandol' })]);
      await refreshLabelSample(RUN);
      expect(embedSingle.mock.calls).toEqual([['Name: Bandol\nProducer: Tempier\nType: red\nVintage: NV\nAppellation: Bandol', { model: MODEL }]]);
    });

    test('a second run embeds only what changed, and lets go of a wine that is no longer picked', async () => {
      const [first, second, third] = await registry([wineRow({ name: 'A' }), wineRow({ name: 'B' }), wineRow({ name: 'C' })]);
      await refreshLabelSample(RUN);
      expect(await refreshLabelSample(RUN)).toEqual({ wines: 3, embedded: 0 });
      expect(embedSingle).toHaveBeenCalledTimes(3);

      await WineDefinition.collection.updateOne({ _id: first._id }, { $set: { name: 'A corrected' } });
      await WineDefinition.collection.updateOne({ _id: second._id }, { $set: { nonWine: true } });
      await WineDefinition.collection.updateOne({ _id: third._id }, { $set: { 'aiProfile.body': 'light' } }); // not on the label
      expect(await refreshLabelSample(RUN)).toEqual({ wines: 2, embedded: 1 });
      expect(embedSingle).toHaveBeenCalledTimes(4);
      expect(embedSingle.mock.calls[3][0]).toContain('Name: A corrected');
      expect(wineIds(await labelRows())).toEqual([String(first._id), String(third._id)].sort());
    });

    test('a failed embedding leaves the rows as they were', async () => {
      const [first] = await registry([wineRow({ name: 'A' }), wineRow({ name: 'B' })]);
      await refreshLabelSample(RUN);
      const before = await labelRows();
      await WineDefinition.collection.updateOne({ _id: first._id }, { $set: { nonWine: true } });
      await registry([wineRow({ name: 'C' })]);
      embedSingle.mockRejectedValueOnce(new Error('voyage down'));
      await expect(refreshLabelSample(RUN)).rejects.toThrow('voyage down');
      expect(await labelRows()).toEqual(before);
    });

    test('it waits after each text for as long as the job is told to wait between its calls', async () => {
      await registry([wineRow({ name: 'A' }), wineRow({ name: 'B' }), wineRow({ name: 'C' })]);
      const at = [];
      embedSingle.mockImplementation(async (text) => { at.push(performance.now()); return vectorOf(text); });
      await refreshLabelSample({ ...RUN, delayMs: 60 });
      expect(Math.min(at[1] - at[0], at[2] - at[1])).toBeGreaterThan(55);
    });

    test('a run that fails halfway keeps what it has, and the next one embeds the rest', async () => {
      await registry(Array.from({ length: 5 }, (_, i) => wineRow({ name: `Wine ${i}` })));
      embedSingle.mockImplementation(async (text) => {
        if (embedSingle.mock.calls.length === 4) throw new Error('voyage down');
        return vectorOf(text);
      });
      await expect(refreshLabelSample(RUN)).rejects.toThrow('voyage down');
      expect(await labelRows()).toHaveLength(3);
      expect(await refreshLabelSample(RUN)).toEqual({ wines: 5, embedded: 2 });
      expect(await labelRows()).toHaveLength(5);
    });

    test('a run that is stopped embeds no more, keeps what it has and lets go of nothing', async () => {
      const [dropped] = await registry([wineRow({ name: 'Dropped' })]);
      await refreshLabelSample(RUN);
      await WineDefinition.collection.updateOne({ _id: dropped._id }, { $set: { nonWine: true } });
      await registry(Array.from({ length: 5 }, (_, i) => wineRow({ name: `Wine ${i}` })));
      embedSingle.mockClear();
      const after = (texts) => () => embedSingle.mock.calls.length >= texts;

      expect(await refreshLabelSample({ ...RUN, stopped: after(2) })).toEqual({ wines: 5, embedded: 2 });
      expect(embedSingle).toHaveBeenCalledTimes(2);
      // Stopped after its last text, it does not go on to the deletion either.
      expect(await refreshLabelSample({ ...RUN, stopped: after(5) })).toEqual({ wines: 5, embedded: 3 });
      expect(wineIds(await labelRows())).toContain(String(dropped._id));
      expect(await labelRows()).toHaveLength(6);

      expect(await refreshLabelSample(RUN)).toEqual({ wines: 5, embedded: 0 });
      expect(wineIds(await labelRows())).not.toContain(String(dropped._id));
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

  // Vectors on a line between two ways, and a sample spread evenly over it.
  const towards = (share) => [share, 1 - share, 0.1, 0.1, 0, 0, 0, 0];
  const put = (wineDefId, share) => vectorStore.storeVector({ wineDefId, vintage: '2015', ...RUN, textHash: 'x', values: towards(share) });
  const spreadSample = async () => {
    const sample = Array.from({ length: 60 }, (_, i) => wineRow({ name: `Sample ${i}` }));
    await WineDefinition.collection.insertMany(sample);
    for (const [i, wine] of sample.entries()) await put(wine._id, i / 60);
  };
  /** A member with a bottle of each of these wines, in a cellar of their own. */
  const memberWith = async (wines) => {
    const [user, cellar] = [oid(), oid()];
    await Cellar.collection.insertOne({ _id: cellar, user, deletedAt: null, members: [] });
    await WineDefinition.collection.insertMany(wines);
    await Bottle.collection.insertMany(wines.map((wine) => ({ user, cellar, wineDefinition: wine._id, status: 'active' })));
    return user;
  };

  test('from the rows to the rank: a wine like hers comes first, one unlike hers last, and a new sample counts at once', async () => {
    const hers = Array.from({ length: 6 }, () => wineRow());
    const [near, far] = [wineRow({ name: 'Near' }), wineRow({ name: 'Far' })];
    const ANNA = await memberWith(hers);
    await WineDefinition.collection.insertMany([near, far]);
    for (const wine of hers) await put(wine._id, 1);
    await spreadSample();
    await put(near._id, 0.995);
    await put(far._id, 0);

    expect(await fitFor(ANNA, near)).toEqual({ percentile: null, missing: 'not_available' }); // no sample yet
    await refreshLabelSample(RUN);
    // Her six are picked for the sample too, and left out of it again.
    expect(await fitFor(ANNA, near)).toEqual({ percentile: 100, missing: null });
    expect(await fitFor(ANNA, far)).toEqual({ percentile: 0, missing: null });
    expect(await fitFor(ANNA, hers[0])).toEqual({ percentile: 100, missing: null });
  });

  test('a vector that arrives after the first check counts for the sample at the next one', async () => {
    const [first, later] = [0, 1].map(() => Array.from({ length: 6 }, () => wineRow()));
    const ANNA = await memberWith([...first, ...later]);
    const middle = wineRow({ name: 'Middle' });
    await WineDefinition.collection.insertOne(middle);
    await put(middle._id, 0.5);
    for (const wine of first) await put(wine._id, 0);
    await spreadSample();
    await refreshLabelSample(RUN);
    expect(await fitFor(ANNA, middle)).toEqual({ percentile: 50, missing: null });

    // Her other six lie at the far end, so that nothing lies further from her wines than the middle.
    for (const wine of later) await put(wine._id, 1);
    vectorStore.forget(); // the shared copy is read again
    expect(await fitFor(ANNA, middle)).toEqual({ percentile: 0, missing: null });
  });

  describe('a stored vector follows the record of its wine', () => {
    const CONFIG = aiConfig.get();
    beforeEach(() => jest.spyOn(aiConfig, 'get').mockReturnValue({ ...CONFIG, embeddingBatchDelayMs: 0 }));
    afterEach(() => jest.restoreAllMocks());

    const run = async (mode) => {
      await embeddingJob.start({ mode });
      while (embeddingJob.getStatus().status === 'running') await new Promise((resolve) => { setTimeout(resolve, 5); });
      const { status, total, done, skipped, errors } = embeddingJob.getStatus();
      return { status, total, done, skipped, errors };
    };
    /** The vintages of the wine whose vector was made from a text that says this. */
    const vintagesSaying = async (words) => {
      const hashes = embedSingle.mock.calls.map(([text]) => text).filter((text) => text.includes(words))
        .map((text) => crypto.createHash('sha256').update(text).digest('hex'));
      return (await WineEmbedding.find({ ...RUN, textHash: { $in: hashes } }).distinct('vintage')).sort();
    };
    let wine;
    beforeEach(async () => {
      wine = wineRow({ aiProfile: null });
      await WineDefinition.collection.insertOne(wine);
      await Bottle.collection.insertMany([['2016', 'active'], ['2018', 'drank'], ['2019', 'ordered']]
        .map(([vintage, status]) => ({ user: oid(), cellar: oid(), wineDefinition: wine._id, vintage, status })));
      for (const vintage of ['2016', '2018', '2019']) await embeddingJob.embedSinglePair(wine._id, vintage); // as an add does
    });
    const write = (body) => WineDefinition.collection.updateOne({ _id: wine._id }, { $set: { aiProfile: { ...PROFILE, body } } });

    test('a new profile reaches the vectors of drunk and ordered vintages at once', async () => {
      await write('full');
      await embeddingJob.reembedActiveVintages(wine._id);
      expect(await vintagesSaying('full-bodied')).toEqual(['2016', '2018', '2019']);
      embedSingle.mockClear();
      await embeddingJob.reembedActiveVintages(wine._id);
      expect(embedSingle).not.toHaveBeenCalled();
    });

    test('an incremental run repairs the rows that missed it, and pays for nothing when all are current', async () => {
      await write('full');
      expect(await run('incremental')).toEqual({ status: 'done', total: 3, done: 3, skipped: 0, errors: 0 });
      expect(await vintagesSaying('full-bodied')).toEqual(['2016', '2018', '2019']);
      embedSingle.mockClear();
      expect(await run('incremental')).toEqual({ status: 'done', total: 3, done: 3, skipped: 3, errors: 0 });
      expect(embedSingle).not.toHaveBeenCalled();
    });

    test('a full run is about the bottles in cellars alone, and deletes the other rows', async () => {
      expect(await run('full')).toEqual({ status: 'done', total: 1, done: 1, skipped: 0, errors: 0 });
      expect(await WineEmbedding.find(RUN).distinct('vintage')).toEqual(['2016']);
    });
  });
});
