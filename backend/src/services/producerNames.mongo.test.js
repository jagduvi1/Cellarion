/**
 * One producer with two names (services/producerNamesOps, services/producerNames), on REAL
 * documents in a REAL MongoDB, with the tools a curator uses.
 *
 * WHY THIS TEST EXISTS:
 * An estate that was renamed is on two labels, and by its name alone every wine of it would
 * be made a second time. A wrong connection is worse: it sends the bottles of one estate to
 * the wines of another. So both are pinned: that either name finds the wine, and that nothing
 * else does; and that taking a connection back leaves everything as it was.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_producer_names`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'producer-names-suite-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'producer-names-key-0123456789abcdef';

// The Meilisearch client is ESM-only (Jest cannot load it).
jest.mock('meilisearch', () => ({ Meilisearch: class { index() { return {}; } health() { return Promise.reject(new Error('no search in this test')); } } }));
jest.mock('./embeddingJob', () => ({ reembedActiveVintages: jest.fn(async () => {}), embedSinglePair: jest.fn(async () => {}) }));
jest.mock('./indexNow', () => ({ submitUrls: jest.fn() }));

const mongoose = require('mongoose');
const { assertContractDb } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_producer_names'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/producerNames.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

const [OLD, NOW] = ['Château de Santenay', 'Philippe le Hardi'];
const SOURCE = 'https://importer.example/philippe-le-hardi';

describeWithMongo('a producer with two names (real MongoDB)', () => {
  const oid = () => new mongoose.Types.ObjectId();
  const [ANNA, CURATOR] = [oid(), oid()];
  let models; let findOrCreateWine; let findExactRegistryWine; let tools; let FRANCE;

  const ctx = (roles = ['user', 'somm'], who = CURATOR) => ({ user: { id: String(who), roles }, scopes: ['read', 'write'], req: { user: { id: String(who), roles }, headers: {}, ip: '127.0.0.1' } });
  const use = async (name, args, roles, who) => JSON.parse((await tools.find((tool) => tool.name === name).handler(args, ctx(roles, who))).content[0].text);
  const connect = (over = {}, roles, who) => use('connect_producer_names', { current_name: NOW, other_name: OLD, country: 'France', source_url: SOURCE, ...over }, roles, who);
  const add = (name, producer, over = {}) => findOrCreateWine({ name, producer, country: 'France', appellation: name.split(' ')[0], type: 'white', ...over }, String(ANNA), { confirmCreate: true });
  const stored = async () => (await models.WineDefinition.find().sort({ name: 1 }).lean()).map((w) => [w.name, w.producer]);
  const rowOf = (name) => models.WineDefinition.findOne({ name }).lean();

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    require('../app'); // every model, as the server has them
    models = Object.fromEntries(['WineDefinition', 'ProducerNames', 'Country', 'AuditLog', 'Bottle'].map((name) => [name, require(`../models/${name}`)]));
    await Promise.all(Object.values(models).map((model) => model.syncIndexes()));
    ({ findOrCreateWine } = require('./findOrCreateWine'));
    ({ findExactRegistryWine } = require('./importMatching'));
    tools = require('../mcp/registry').allTools();
    await mongoose.connection.db.collection('users').insertMany([{ _id: ANNA, username: 'anna', email: 'anna@example.org' }, { _id: CURATOR, username: 'curator', email: 'curator@example.org' }]);
    [FRANCE] = (await models.Country.insertMany(['France', 'Spain'].map((name) => ({ name, normalizedName: name.toLowerCase(), createdBy: CURATOR })))).map((row) => row._id);
  }, 180000);
  beforeEach(() => Promise.all([models.WineDefinition.deleteMany({}), models.ProducerNames.deleteMany({}), models.AuditLog.deleteMany({})]));
  afterAll(async () => {
    if (mongoose.connection.readyState !== 1) return;
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test('without a connection the two names are two producers, and the same wine is made twice', async () => {
    await add('Mercurey La Brigadière', OLD);
    expect((await add('Mercurey La Brigadière', NOW)).created).toBe(true);
  });

  test('connected, either name finds the wine, in any spelling, and a new wine gets the name of today', async () => {
    const { wine } = await add('Mercurey La Brigadière', OLD);
    const preview = await connect({ preview: true, last_vintage: 2018 });
    expect([preview.data.renamed_wines, await models.ProducerNames.countDocuments(), (await rowOf(wine.name)).producer]).toEqual([[{ wine_id: String(wine._id), name: wine.name }], 0, OLD]);

    const done = await connect({ last_vintage: 2018, note: 'Sells it as <b>one</b> estate' });
    expect(done.data).toEqual({
      producer: NOW, other_names: [{ name: OLD, kind: 'former', last_vintage: 2018, source_url: SOURCE }],
      renamed_wines: [{ wine_id: String(wine._id), name: wine.name }], possible_doubles: [],
    });
    expect(await rowOf(wine.name)).toMatchObject({ producer: NOW, otherProducers: [{ name: OLD, kind: 'former', lastVintage: 2018 }], previousSlugs: [wine.slug] });
    for (const typed of [OLD, NOW, 'CHATEAU DE SANTENAY', 'Chateau Santenay', 'Domaine du Château Philippe le Hardi']) {
      const found = await add('Mercurey La Brigadière', typed);
      expect([typed, found.created, String(found.wine._id)]).toEqual([typed, false, String(wine._id)]);
    }
    const next = await add('Santenay Clos Neuf', OLD);
    expect([next.created, next.wine.producer, next.wine.otherProducers.map((other) => other.name)]).toEqual([true, NOW, [OLD]]);
    expect(String((await findExactRegistryWine({ wineName: `${OLD} Mercurey La Brigadière`, producer: OLD, appellation: 'Mercurey', country: 'France' }))._id)).toBe(String(wine._id));
  });

  test('nobody else is touched: another estate that sounds alike, the village, and the same name in another country', async () => {
    await connect();
    for (const [producer, country] of [['Domaine de Santenay', 'France'], ['Santenay', 'France'], [OLD, 'Spain'], ['Domaine Prudhon', 'France']]) {
      const { wine } = await add(`Cuvée ${producer} ${country}`, producer, { country, appellation: '' });
      expect([producer, country, wine.producer === NOW, wine.otherProducers?.length || 0]).toEqual([producer, country, false, 0]);
    }
  });

  test('a wine that is there under both names keeps its own, and is told as a double to merge', async () => {
    const [before, now] = [(await add('Givry Blanc', OLD)).wine, (await add('Givry Blanc', NOW)).wine];
    const { data, summary } = await connect();
    expect(data.possible_doubles).toEqual([{ wine_id: String(before._id), name: 'Givry Blanc', same_as_wine_id: String(now._id) }]);
    expect(summary).toContain('kind "merge"');
    const [a, b] = await models.WineDefinition.find({ name: 'Givry Blanc' }).sort({ createdAt: 1 }).lean();
    expect([a.producer, a.otherProducers, b.producer, b.otherProducers]).toEqual([
      OLD, [{ name: NOW, kind: 'current', lastVintage: null }], NOW, [{ name: OLD, kind: 'former', lastVintage: null }],
    ]);
  });

  test('taken back, everything is as it was, also the wine that was added under the older name meanwhile', async () => {
    await add('Mercurey La Brigadière', OLD);
    await add('Pinot Noir Vieilles Vignes', NOW);
    const before = await stored();
    await connect({ last_vintage: 2018 });
    const { data } = await use('disconnect_producer_names', { other_name: OLD, country: 'France' });
    expect([data.renamed_wines.map((w) => w.name), await stored(), await models.ProducerNames.countDocuments()]).toEqual([['Mercurey La Brigadière'], before, 0]);
    expect((await models.WineDefinition.find({ otherProducers: { $exists: true } })).length).toBe(0);
    expect((await use('disconnect_producer_names', { other_name: OLD, country: 'France' })).error?.code || 'not_found').toBe('not_found');
  });

  test('sent again it corrects the year; renamed once more, all three names are one producer', async () => {
    await add('Mercurey La Brigadière', OLD);
    await connect();
    expect((await connect({ last_vintage: 2019 })).data.other_names).toEqual([{ name: OLD, kind: 'former', last_vintage: 2019, source_url: SOURCE }]);
    expect((await rowOf('Mercurey La Brigadière')).otherProducers).toEqual([{ name: OLD, kind: 'former', lastVintage: 2019 }]);
    const { data } = await connect({ current_name: 'Maison Nouvelle', other_name: NOW });
    expect([data.producer, data.other_names.map((one) => one.name), (await rowOf('Mercurey La Brigadière')).producer]).toEqual(['Maison Nouvelle', [OLD, NOW], 'Maison Nouvelle']);
    expect((await add('Mercurey La Brigadière', OLD)).created).toBe(false);
  });

  test('what is refused: no source, two spellings of one name, a year that is not over, names that belong elsewhere, too many wines, an ordinary member', async () => {
    const refusal = async (over, roles) => { const text = JSON.stringify(await connect(over, roles)); return text; };
    expect(await refusal({ source_url: 'the importer told me' })).toMatch(/link that starts with/);
    expect(await refusal({ other_name: 'Château Philippe le Hardi' })).toMatch(/two spellings of one name/);
    expect(await refusal({ last_vintage: 2999 })).toMatch(/year that is over/);
    expect(await refusal({ kind: 'also', last_vintage: 2015 })).toMatch(/Only a former name/);
    expect(await refusal({ country: 'Atlantis' })).toMatch(/No country/);
    expect(await refusal({}, ['user'])).toMatch(/forbidden|sommelier/i);
    expect(await models.ProducerNames.countDocuments()).toBe(0);

    await connect();
    expect(await refusal({ current_name: 'Domaine Prudhon' })).toMatch(/another name of \\"Philippe le Hardi\\" already/);
    expect(await refusal({ current_name: OLD, other_name: 'Domaine Prudhon' })).toMatch(/is another name of/);
    await models.WineDefinition.insertMany(Array.from({ length: 26 }, (_, i) => ({
      name: `Cuvée ${i}`, producer: 'Maison Grande', country: FRANCE, type: 'red', createdBy: ANNA, normalizedKey: `maison grande:cuvee ${i}:`, canonicalKey: `grande:cuvee ${i}:`,
    })));
    expect(await refusal({ other_name: 'Maison Grande' })).toMatch(/at most 25/);
    expect((await connect({ other_name: 'Maison Grande' }, ['user', 'somm', 'admin'])).data.renamed_wines).toHaveLength(26);
  });

  // A connection renames other people's records at once: one account does not make them without end.
  test('a curator connects a set number of names a day; a look that changes nothing and an admin are not held to it', async () => {
    const { MOST_A_DAY } = require('./producerNamesOps');
    // A curator of this test alone. The log is written after the answer, so a row of the test
    // before this one can arrive when the log is already emptied, and would count for CURATOR.
    const TODAY = oid();
    await add('Mercurey La Brigadière', OLD);
    const earlier = (count, hoursAgo) => Array.from({ length: count }, () => ({ action: 'producer_names.connect', actor: { userId: TODAY }, timestamp: new Date(Date.now() - hoursAgo * 3600000) }));
    await models.AuditLog.collection.insertMany([...earlier(MOST_A_DAY - 1, 1), ...earlier(5, 25), { ...earlier(1, 1)[0], actor: { userId: ANNA } }, { ...earlier(1, 1)[0], action: 'producer_names.disconnect' }]);
    expect((await connect({ current_name: 'Bodegas Hoy', other_name: 'Bodegas Ayer', country: 'Spain' }, undefined, TODAY)).data.producer).toBe('Bodegas Hoy');
    for (let tries = 0; tries < 60 && (await models.AuditLog.countDocuments({ action: 'producer_names.connect', 'actor.userId': TODAY })) < MOST_A_DAY + 5; tries += 1) await new Promise((r) => setTimeout(r, 50));

    expect(JSON.stringify(await connect({}, undefined, TODAY))).toMatch(new RegExp(`rate_limited.*at most ${MOST_A_DAY} names a day`));
    expect(await stored()).toEqual([['Mercurey La Brigadière', OLD]]);
    expect((await connect({ preview: true }, undefined, TODAY)).data.renamed_wines).toHaveLength(1);
    expect((await connect({}, ['user', 'somm', 'admin'], TODAY)).data.renamed_wines).toHaveLength(1);
    expect(await stored()).toEqual([['Mercurey La Brigadière', NOW]]);
  });

  test('the list tells the names with their source, and every step is in the log', async () => {
    await add('Mercurey La Brigadière', OLD);
    await connect({ note: 'One estate' });
    const { data } = await use('list_producer_names', { query: 'santenay', limit: 20, offset: 0 });
    expect(data).toEqual([expect.objectContaining({ producer: NOW, country: 'France', other_names: [expect.objectContaining({ name: OLD, source_url: SOURCE, note: 'One estate', renamed_wines: 1 })] })]);
    for (let tries = 0; tries < 60 && (await models.AuditLog.countDocuments()) < 2; tries += 1) await new Promise((r) => setTimeout(r, 50));
    expect((await models.AuditLog.distinct('action')).sort()).toEqual(expect.arrayContaining(['admin.wine.producer_consolidate', 'producer_names.connect']));
  });

  test('a producer that is corrected on a wine brings its other names along, and loses those of before', async () => {
    await connect({ last_vintage: 2018 });
    const { wine } = await add('Rully', 'Domaine Prudhon');
    wine.producer = NOW;
    await wine.save();
    expect((await rowOf('Rully')).otherProducers).toEqual([{ name: OLD, kind: 'former', lastVintage: 2018 }]);
    wine.producer = 'Domaine Prudhon';
    await wine.save();
    expect(await rowOf('Rully')).not.toHaveProperty('otherProducers');
  });
});
