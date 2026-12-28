/**
 * The wine check (services/wineCheck) on REAL documents in a REAL MongoDB,
 * with the real fit behind it and only the embedding call replaced.
 *
 * WHY THIS TEST EXISTS:
 * The approve page promises a member that an add-on may ask about wines it names
 * itself, one or a list, and that asking changes nothing. The first half is what the answer
 * says of their cellars (never a deleted one or one they may only view, always
 * one they keep together with somebody, never one vintage's bottles or ratings
 * on another) and of their wishlist (whether that one wine is on it, never what
 * else a wish says and never somebody else's), which rests on the stored rows
 * and the queries over them. The second half can only be shown by the whole database:
 * every collection is hashed before and after each kind of question. The
 * matching under it creates wines, taxonomy and photo links for its other
 * callers, so "nothing" is a claim about code that knows how to write. The
 * lines of a label are the member's to throw away, so they are looked for in the
 * whole database and in the log as well.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_wine_check`, dropped before and after. Skipped without
 * it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wine-check-suite-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'wine-check-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'https://cellarion.example';

// The Meilisearch client is ESM-only (Jest cannot load it); matching falls back to MongoDB.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));
jest.mock('./embedding', () => ({
  ...jest.requireActual('./embedding'),
  embed: jest.fn(), embedSingle: jest.fn(), isEmbeddingConfigured: () => true, getEmbeddingDimension: () => 8,
}));

const crypto = require('crypto');
const mongoose = require('mongoose');
const { assertContractDb } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_wine_check'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/wineCheck.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(90000);

describeWithMongo('the wine check (real MongoDB)', () => {
  const oid = () => new mongoose.Types.ObjectId();
  const [ANNA, BEN] = [oid(), oid()];
  const [HERS, HER_OLD, BENS, BENS_OTHER] = [oid(), oid(), oid(), oid()]; // Anna may edit BENS and only view BENS_OTHER
  const TOKEN = String(oid());
  let WineDefinition; let RegistryReadDay; let WineEmbedding; let checkWine; let checkWines; let vectorStore; let embedSingle;
  const db = () => mongoose.connection.db;
  const wines = {};

  const caller = (user = ANNA) => ({
    req: { user: { id: String(user), roles: ['user'] }, apiToken: { id: TOKEN, scopes: ['wine_match'] }, headers: {}, ip: '127.0.0.1', get: () => undefined },
    userId: String(user), via: 'api',
  });
  const check = (asked, user) => checkWine(caller(user), asked);
  const bottle = (cellar, wine, over = {}) => ({
    _id: oid(), user: [BENS, BENS_OTHER].includes(cellar) ? BEN : ANNA, cellar, wineDefinition: wine._id, vintage: '2015', status: 'active', ...over,
  });
  // As it is stored, with all that must not be told.
  const wish = (wine, over = {}) => ({
    _id: oid(), user: ANNA, wineDefinition: wine._id, status: 'wanted', priority: 'high', notes: 'Vineyards of my aunt', shopUrl: 'https://caviste.example/7',
    createdAt: new Date('2025-03-04'), updatedAt: new Date('2025-03-05'), addOn: 'addon_somebody', ...over,
  });

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    const Country = require('../models/Country');
    const Region = require('../models/Region');
    const Grape = require('../models/Grape');
    WineDefinition = require('../models/WineDefinition');
    RegistryReadDay = require('../models/RegistryReadDay');
    WineEmbedding = require('../models/WineEmbedding');
    const WishlistItem = require('../models/WishlistItem');
    await Promise.all([WineDefinition, RegistryReadDay, WineEmbedding, WishlistItem, Country, Region, Grape].map((model) => model.syncIndexes()));
    ({ embedSingle } = require('./embedding'));
    vectorStore = require('./vectorStore');
    ({ checkWine, checkWines } = require('./wineCheck'));
    require('../config/contributionReview').set({ enabled: true });

    const france = await Country.create({ name: 'France', normalizedName: 'france', createdBy: BEN });
    const burgundy = await Region.create({ name: 'Burgundy', normalizedName: 'burgundy', country: france._id, createdBy: BEN });
    const { generateWineKey, uncheckedWineKey } = require('../utils/normalize');
    const make = (over) => {
      const wine = { producer: 'Domaine Exemple', country: france._id, region: burgundy._id, type: 'red', createdBy: BEN, ...over };
      const { name, producer, appellation, createdBy } = wine;
      const normalizedKey = wine.uncheckedIdentity
        ? uncheckedWineKey(name, producer, String(createdBy), appellation) : generateWineKey(name, producer, appellation);
      return WineDefinition.create({ normalizedKey, ...wine });
    };
    wines.crais = await make({ name: 'Les Crais', appellation: 'Fixin', image: '/api/uploads/processed/crais-1.webp', aiProfile: { body: 'full', flavors: ['cherry'] } });
    wines.herWaiting = await make({ name: 'Cuvée Lune', producer: 'Domaine Lune', uncheckedIdentity: true, pendingIdentity: true, createdBy: ANNA });
    wines.hisWaiting = await make({ name: 'Cuvée Soleil', producer: 'Domaine Soleil', uncheckedIdentity: true, pendingIdentity: true, createdBy: BEN });
    wines.short = await make({ name: 'Fixin Clos du Couchant', producer: 'J.F. Exemplaire', appellation: 'Fixin' });
    wines.cider = await make({ name: 'Cidre Brut', producer: 'Ferme Exemple', nonWine: true, type: undefined });
    const others = await Promise.all(Array.from({ length: 6 }, (_, i) => make({ name: `Climat ${'ABCDEF'[i]}`, producer: `Domaine ${'ABCDEF'[i]}` })));
    [wines.climat] = others;

    await db().collection('users').insertMany([
      { _id: ANNA, username: 'anna', email: 'anna@example.invalid', preferences: { ratingScale: '20' } },
      { _id: BEN, username: 'ben', email: 'ben@example.invalid' },
    ]);
    await db().collection('cellars').insertMany([
      { _id: HERS, user: ANNA, name: 'Hers', members: [], deletedAt: null },
      { _id: HER_OLD, user: ANNA, name: 'Her old one', members: [], deletedAt: new Date() },
      { _id: BENS, user: BEN, name: 'Bens', members: [{ user: ANNA, role: 'editor' }], deletedAt: null },
      { _id: BENS_OTHER, user: BEN, name: 'Bens other one', members: [{ user: ANNA, role: 'viewer' }], deletedAt: null },
    ]);
    const { crais } = wines;
    const legacy = bottle(HERS, crais, { vintage: '2018' });
    delete legacy.status; // a row older than the field
    await db().collection('bottles').insertMany([
      bottle(HERS, crais, { rating: 3, ratingScale: '5' }),
      bottle(HERS, crais),
      bottle(HERS, crais, { status: 'ordered' }),
      bottle(HERS, crais, { status: 'drank', consumedRating: 4, consumedRatingScale: '5' }),
      legacy,
      bottle(HERS, crais, { vintage: '2012', status: 'drank', consumedRating: 96, consumedRatingScale: '100' }),
      bottle(HERS, crais, { vintage: '2012', status: 'drank', rating: 3.5, ratingScale: '5' }),
      bottle(HERS, crais, { vintage: '2016', status: 'gifted', rating: 2, ratingScale: '5' }),
      bottle(HERS, crais, { vintage: '2020', status: 'ordered' }),
      bottle(HERS, crais, { vintage: '' }),
      bottle(HERS, crais, { vintage: 'NV', rating: 0, ratingScale: '5' }), // 0 is a legacy "unrated"
      bottle(HERS, crais, { vintage: 'Unknown', rating: 5, ratingScale: '5' }),
      bottle(HER_OLD, crais, { vintage: '2001', rating: 5, ratingScale: '5' }),
      bottle(BENS, crais, { vintage: '1999', rating: 5, ratingScale: '5' }),
      bottle(BENS_OTHER, crais, { vintage: '1998', rating: 1, ratingScale: '5' }),
      ...others.map((wine) => bottle(HERS, wine)),
    ]);
    // Two wishes of Anna's for one wine, one she has bought since, and one of Ben's, who shares a cellar with her.
    await db().collection('wishlistitems').insertMany([
      wish(crais, { vintage: '2018' }), wish(crais, { vintage: '2016' }), wish(crais, { vintage: '2012', status: 'bought', boughtAt: new Date('2025-04-01') }),
      wish(crais, { vintage: '1998', user: BEN }),
    ]);
    // A photo Anna scanned: the matching ties one to a waiting wine when a caller may name it.
    await db().collection('bottleimages').insertOne({ _id: wines.scan = oid(), uploadedBy: ANNA, kind: 'label-scan', wineDefinition: null });

    // The vectors: Anna's other wines and the asked one, and a label sample of 60 wines.
    const vector = (seed) => Array.from({ length: 8 }, (_, i) => Math.sin(seed * 7 + i * i));
    const embedded = (wineDefId, indexVersion, seed) => vectorStore.storeVector({
      wineDefId, vintage: 'NV', model: 'voyage-4-large', indexVersion, textHash: 'x', values: vector(seed),
    });
    await Promise.all([...others, crais].map((wine, i) => embedded(wine._id, 'v1', i)));
    await Promise.all(Array.from({ length: 60 }, (_, i) => { const id = oid(); return Promise.all([embedded(id, 'v1', 20 + i), embedded(id, 'v1-label', 20 + i)]); }));
    embedSingle.mockImplementation(async () => vector(3));
  });
  beforeEach(() => { embedSingle.mockClear(); });

  afterAll(async () => {
    require('../config/contributionReview').set({});
    vectorStore?.forget();
    if (mongoose.connection.readyState !== 1) return;
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  const NEW = { name: 'Clos Inconnu', producer: 'Domaine Nouveau', country: 'France', type: 'red' };
  const KNOWN = { name: 'Les Crais', producer: 'Domaine Exemple', country: 'France', appellation: 'Fixin' };
  // The same wine and producer from another country is never linked silently: it comes close.
  const ELSEWHERE = { name: 'Les Crais', producer: 'Domaine Exemple', country: 'Spain', type: 'red' };
  const RANK = { percentile: expect.any(Number), missing: null };
  const WINE_KEYS = ['_id', 'name', 'producer', 'otherProducers', 'appellation', 'type', 'country', 'region', 'image'];
  // What a phone reads off a label of Les Crais, and of a wine of the same house with more than the known name on it.
  const LES_CRAIS = ['DOMAINE EXEMPLE', 'LES CRAIS', 'FIXIN', '2015', 'Mis en bouteille au domaine'];
  const CRAIS_CHENES = ['DOMAINE EXEMPLE', 'LES CRAIS DE CHENE ZWYXIG', '2015'];

  test("while add-ons are the super admin's alone an add-on is told nothing of a cellar somebody shares with them, neither in the counts nor in the fit; an assistant is", async () => {
    const featureFlags = require('../config/featureFlags');
    const CARL = oid(); // owns no cellar, and may edit Anna's
    await db().collection('cellars').updateOne({ _id: HERS }, { $push: { members: { user: CARL, role: 'editor' } } });
    const asked = { wineDefinition: String(wines.crais._id) };
    const told = async (apiToken) => {
      const { req, ...who } = caller(CARL);
      const { data: { owned, rated, fit } } = await checkWine({ ...who, req: { ...req, apiToken: { ...req.apiToken, ...apiToken } } }, asked);
      return { bottles: owned.bottles, ratings: rated.vintages.length, fit };
    };
    const byAddOn = { addOn: { clientId: 'addon_deja_bu', name: 'Déjà Bu' } };
    const NOTHING = { bottles: 0, ratings: 0, fit: { percentile: null, missing: 'too_few_wines' } };
    try {
      featureFlags.set({ addOns: { state: 'superadmin' } });
      const shared = await told({});
      expect([shared.bottles > 0, shared.ratings > 0, shared.fit]).toEqual([true, true, RANK]);
      expect(await told(byAddOn)).toEqual(NOTHING);
      expect(await told({})).toEqual(shared);
      featureFlags.set({ addOns: { state: 'beta' } });
      expect(await told(byAddOn)).toEqual(shared);
    } finally {
      featureFlags.set({});
      await db().collection('cellars').updateOne({ _id: HERS }, { $pull: { members: { user: CARL } } });
    }
  });

  test('a wine by its id: what it is, where to see it, and every vintage on its own line', async () => {
    const { ok, data } = await check({ wineDefinition: String(wines.crais._id) });
    expect(ok).toBe(true);
    const { slug } = await WineDefinition.findById(wines.crais._id).select('slug').lean();
    expect(JSON.parse(JSON.stringify(data))).toEqual({
      wine: {
        _id: String(wines.crais._id), name: 'Les Crais', producer: 'Domaine Exemple', otherProducers: [], appellation: 'Fixin', type: 'red',
        country: { _id: expect.any(String), name: 'France' }, region: { _id: expect.any(String), name: 'Burgundy' },
        image: '/api/uploads/thumbs/processed/crais-1.webp.webp',
        url: `https://cellarion.example/wines/${slug}`,
      },
      candidates: [],
      // The 1999 of the cellar she edits; not the 1998 of the one she views, the 2001 of the deleted one or the gifted 2016.
      owned: {
        bottles: 7,
        onOrder: 2,
        vintages: [
          { vintage: '1999', bottles: 1, onOrder: 0 },
          { vintage: '2015', bottles: 2, onOrder: 1 },
          { vintage: '2018', bottles: 1, onOrder: 0 },
          { vintage: '2020', bottles: 0, onOrder: 1 },
          { vintage: 'NV', bottles: 2, onOrder: 0 },
          { vintage: 'Unknown', bottles: 1, onOrder: 0 },
        ],
      },
      // 3 and 4 stars are 50 and 75, their middle 62.5: 16 of 20. 96 points and 3.5 stars: 87.5 and 62.5, 17.5 of 20.
      rated: {
        ratingScale: '20',
        vintages: [
          { vintage: '1999', average: 20, count: 1 },
          { vintage: '2012', average: 17.5, count: 2 },
          { vintage: '2015', average: 16, count: 2 },
          { vintage: '2016', average: 12, count: 1 },
          { vintage: 'Unknown', average: 20, count: 1 },
        ],
      },
      wished: { onWishlist: true, vintages: ['2016', '2018'] },
      fit: RANK,
    });
    expect((await check({ newWine: KNOWN })).data).toEqual(data); // described, the same answer
  });

  test('the owner of the shared cellars is told of his own two only, in stars when no scale was chosen', async () => {
    const { data } = await check({ wineDefinition: String(wines.crais._id) }, BEN);
    expect(data.owned).toEqual({ bottles: 2, onOrder: 0, vintages: [{ vintage: '1998', bottles: 1, onOrder: 0 }, { vintage: '1999', bottles: 1, onOrder: 0 }] });
    expect(data.rated).toEqual({ ratingScale: '5', vintages: [{ vintage: '1998', average: 1, count: 1 }, { vintage: '1999', average: 5, count: 1 }] });
    expect(data.fit).toEqual({ percentile: null, missing: 'too_few_wines' });
  });

  test('the MCP tool wine_fit tells the same facts, in its own spelling', async () => {
    require('../mcp/tools/wineFit');
    const tool = require('../mcp/registry').allTools().find((t) => t.name === 'wine_fit');
    const ask = async (args) => JSON.parse((await tool.handler(args, { user: { id: String(ANNA) }, req: caller().req })).content[0].text);
    const { data: facts } = await check({ wineDefinition: String(wines.crais._id) });
    const { data } = await ask({ wine_id: String(wines.crais._id) });
    expect(data).toEqual({
      wine: { wine_id: String(wines.crais._id), name: 'Les Crais', producer: 'Domaine Exemple', type: 'red', country: 'France', region: 'Burgundy', appellation: 'Fixin', public_url: facts.wine.url },
      owned: { bottles: 7, on_order: 2, vintages: facts.owned.vintages.map(({ onOrder, ...lot }) => ({ ...lot, on_order: onOrder })) },
      rated: { rating_scale: '20', vintages: facts.rated.vintages },
      wished: { on_wishlist: true, vintages: ['2016', '2018'] },
      fit: { percentile: facts.fit.percentile },
      fit_missing: null,
      similar_at_home: [],
    });
    expect((await ask(ELSEWHERE)).data.candidates).toEqual([expect.objectContaining({ wine_id: String(wines.crais._id), score: expect.any(Number) })]);
    expect((await ask({ ...ELSEWHERE, none_of_candidates: true })).data).toMatchObject({ wine: null, owned: null, rated: null, wished: null, fit: { percentile: expect.any(Number) } });
    expect((await ask({ wine_id: String(oid()) })).error).toEqual({ code: 'not_found', message: 'Wine not found' });
  });

  describe('the wines at home that are like it', () => {
    const PEAK = Array.from({ length: 8 }, (_, i) => (i === 5 ? 10 : 0)); // what the wines below are made like
    const like = (nearly) => PEAK.map((n, i) => (i === 2 ? nearly : n));
    const alike = {};
    const withRight = (user = ANNA) => { const who = caller(user); who.req.apiToken.scopes.push('wine_similar'); return who; };
    const similarTo = async (asked, who = withRight()) => (await checkWine(who, asked)).data.similar;
    const names = (list) => list && list.map(({ wine }) => wine.name);

    beforeAll(async () => {
      const { country, region } = wines.crais;
      const rows = [['Asked', 0], ['Nearest', 1], ['Second', 2], ['Third', 3], ['Fourth', 4], ['Drunk', 0.5], ['Only seen', 0.6], ['Other colour', 0.7], ['On its way', 0.8], ['No wine', 0.9]];
      for (const [name, nearly] of rows) {
        alike[name] = await WineDefinition.create({
          name: `Plateau ${name}`, producer: `Mas ${name}`, normalizedKey: `plateau ${name}`, country, region, createdBy: BEN,
          type: name === 'Other colour' ? 'white' : 'red', nonWine: name === 'No wine' || undefined,
        });
        await vectorStore.storeVector({ wineDefId: alike[name]._id, vintage: 'NV', model: 'voyage-4-large', indexVersion: 'v1', textHash: 'x', values: like(nearly) });
      }
      const at = (name, cellar, over) => bottle(cellar, alike[name], { location: 'plateau', ...over });
      await db().collection('bottles').insertMany([
        at('Asked', HERS), at('Nearest', BENS, { vintage: '2019', rating: 4, ratingScale: '5' }), at('Nearest', BENS, { vintage: '2019' }), at('Second', HERS), at('Third', HERS), at('Fourth', HERS),
        at('Drunk', HERS, { status: 'drank' }), at('Only seen', BENS_OTHER), at('Other colour', HERS), at('On its way', HERS, { status: 'ordered' }), at('No wine', HERS),
      ]);
    });
    afterAll(() => db().collection('bottles').deleteMany({ location: 'plateau' }));

    test('three at most, the nearest first, with the bottles and ratings of each; from her cellars and the one she may edit', async () => {
      const list = await similarTo({ wineDefinition: String(alike.Asked._id) });
      // Not the asked one, one she has drunk, has on order or may only look at, nor one of another type.
      expect(names(list)).toEqual(['Plateau Nearest', 'Plateau Second', 'Plateau Third']);
      expect(JSON.parse(JSON.stringify(list[0]))).toEqual({
        wine: { _id: String(alike.Nearest._id), name: 'Plateau Nearest', producer: 'Mas Nearest', otherProducers: [], appellation: null, type: 'red', image: null, country: expect.objectContaining({ name: 'France' }), region: expect.objectContaining({ name: 'Burgundy' }), url: expect.any(String) },
        owned: { bottles: 2, onOrder: 0, vintages: [{ vintage: '2019', bottles: 2, onOrder: 0 }] },
        rated: { ratingScale: '20', vintages: [{ vintage: '2019', average: 17.5, count: 1 }] },
      });
    });

    test('one that is nearest and still not like it is not named', async () => {
      expect(await similarTo({ wineDefinition: String(wines.crais._id) })).toEqual([]);
    });

    test('a described wine is compared by its label, and once: the fit uses the same vector', async () => {
      embedSingle.mockImplementationOnce(async () => like(0.2));
      const { data } = await checkWine(withRight(), { newWine: { ...NEW, name: 'Plateau Inconnu' } });
      expect([names(data.similar), data.fit]).toEqual([['Plateau Asked', 'Plateau Nearest', 'Plateau Second'], RANK]);
      expect(embedSingle).toHaveBeenCalledTimes(1);
    });

    test('null where there is nothing to compare', async () => {
      const asked = { type: { newWine: { ...NEW, type: undefined } }, choice: { newWine: ELSEWHERE }, cider: { wineDefinition: String(wines.cider._id) }, label: { label: { lines: ['Zwyxig Riesling'] } } };
      for (const [why, wine] of Object.entries(asked)) expect([why, await similarTo(wine)]).toEqual([why, null]);
    });

    test('without the right the key is not there; an assistant is told in its own words', async () => {
      const asked = { wineDefinition: String(alike.Asked._id) };
      const { data } = await check(asked);
      expect(data).not.toHaveProperty('similar');
      const withIt = await checkWine(withRight(), asked);
      const { similar, ...rest } = withIt.data;
      expect(rest).toEqual(data);
      const [assistant] = await checkWines({ ...caller(), via: 'mcp' }, [asked]);
      expect(assistant.data.similar).toEqual(similar);
      const tool = require('../mcp/registry').allTools().find((t) => t.name === 'wine_fit');
      const told = JSON.parse((await tool.handler({ wine_id: asked.wineDefinition }, { user: { id: String(ANNA) }, req: caller().req })).content[0].text);
      expect(told.data.similar_at_home[0]).toEqual({
        wine_id: String(alike.Nearest._id), name: 'Plateau Nearest', producer: 'Mas Nearest', type: 'red', country: 'France', region: 'Burgundy', appellation: null,
        owned: { bottles: 2, on_order: 0, vintages: [{ vintage: '2019', bottles: 2, on_order: 0 }] },
        rated: { rating_scale: '20', vintages: [{ vintage: '2019', average: 17.5, count: 1 }] },
      });
    });

    test('of a list each wine has its own', async () => {
      const list = [alike.Asked, wines.crais, alike.Second].map((wine) => ({ wineDefinition: String(wine._id) }));
      const answers = await checkWines(withRight(), [...list, {}]);
      expect(answers.map(({ data }) => names(data?.similar))).toEqual([['Plateau Nearest', 'Plateau Second', 'Plateau Third'], [], ['Plateau Nearest', 'Plateau Third', 'Plateau Fourth'], undefined]);
    });
  });

  describe('the wishlist', () => {
    afterEach(() => db().collection('wishlistitems').deleteMany({ wineDefinition: wines.climat._id }));
    const wishedOf = async (rows, user) => {
      if (rows.length) await db().collection('wishlistitems').insertMany(rows.map((over) => wish(wines.climat, over)));
      return (await check({ wineDefinition: String(wines.climat._id) }, user)).data.wished;
    };
    const NOT_ON_IT = { onWishlist: false, vintages: [] };
    const NO_YEAR_KNOWN = { onWishlist: true, vintages: [] };

    test('a wine that is not on it, that was only bought, or that only somebody else wishes for', async () => {
      expect(await wishedOf([])).toEqual(NOT_ON_IT);
      expect(await wishedOf([{ status: 'bought' }, { status: 'bought', vintage: '2019' }])).toEqual(NOT_ON_IT);
      // Anna may change the cellar Ben shares with her, and that says nothing of his wishes.
      expect(await wishedOf([{ user: BEN, vintage: '2019' }])).toEqual(NOT_ON_IT);
      expect(await wishedOf([], BEN)).toEqual({ onWishlist: true, vintages: ['2019'] });
    });

    // Left out in the app, emptied there, imported from a file without a vintage, and typed.
    test.each([undefined, null, '', 'NV', 'nv', 'Unknown', 'for my aunt', '2015 or 2016', '1895'])('a wish with the vintage %j tells no year', async (vintage) => {
      expect(await wishedOf([vintage === undefined ? {} : { vintage }])).toEqual(NO_YEAR_KNOWN);
    });

    test('the years of several wishes: each once, in order, and none for the wish without one', async () => {
      expect(await wishedOf([{ vintage: '2018' }, { vintage: 'NV' }, { vintage: '1999' }, {}, { vintage: '2018' }, { vintage: '2016', status: 'bought' }]))
        .toEqual({ onWishlist: true, vintages: ['1999', '2018'] });
    });

    test('is asked anew each time, by a barcode too', async () => {
      const asked = { label: { barcode: '3012345678902' } };
      await WineDefinition.updateOne({ _id: wines.climat._id }, { $set: { barcodes: [{ code: asked.label.barcode, source: 'members' }] } });
      try {
        expect((await check(asked)).data).toMatchObject({ wine: { name: 'Climat A' }, wished: NOT_ON_IT, read: { by: 'barcode' } });
        await wishedOf([{ vintage: '2020' }]);
        expect((await check(asked)).data.wished).toEqual({ onWishlist: true, vintages: ['2020'] });
      } finally {
        await WineDefinition.updateOne({ _id: wines.climat._id }, { $unset: { barcodes: 1 } });
      }
    });

    test('nothing else of a wish is in any answer, and nothing of one for a wine that only comes close', async () => {
      for (const asked of [{ wineDefinition: String(wines.crais._id) }, { newWine: ELSEWHERE }, { newWine: NEW }, { label: { lines: LES_CRAIS } }, { label: { lines: CRAIS_CHENES } }]) {
        const { data } = await check(asked);
        expect([asked, data.wished]).toEqual([asked, data.wine ? { onWishlist: true, vintages: ['2016', '2018'] } : null]);
        const said = JSON.stringify(data);
        expect(said).not.toMatch(/aunt|caviste|addon_|"high"|2025-0|wanted|bought/);
        for (const { wine } of data.candidates) expect(Object.keys(wine)).toEqual(WINE_KEYS);
      }
    });
  });

  test('a wine the member has nothing of is owned zero times, not unknown', async () => {
    const { data } = await check({ newWine: { name: 'Climat A', producer: 'Domaine A', country: 'France' } }, BEN);
    expect(data.wine.name).toBe('Climat A');
    expect(data.owned).toEqual({ bottles: 0, onOrder: 0, vintages: [] });
    expect(data.rated).toEqual({ ratingScale: '5', vintages: [] });
  });

  test('several come close: candidates and nothing about the member; none of them: not known, with the fit of its label', async () => {
    const close = await check({ newWine: ELSEWHERE });
    expect(close.data).toEqual({ wine: null, candidates: [{ wine: expect.any(Object), score: expect.any(Number) }], owned: null, rated: null, wished: null, fit: null });
    expect(Object.keys(close.data.candidates[0].wine)).toEqual(WINE_KEYS);
    expect(embedSingle).not.toHaveBeenCalled();

    const none = await check({ newWine: { ...ELSEWHERE, confirmCreate: true } });
    expect(none.data).toEqual({ wine: null, candidates: [], owned: null, rated: null, wished: null, fit: RANK });
  });

  describe('a wine named shortly, as a menu does', () => {
    const SHORT = { name: 'Clos du Couchant', producer: 'Exemplaire', country: 'France', type: 'red' };
    const assistant = () => ({ ...caller(), via: 'mcp' });

    test('an assistant is told the likely wine with all its facts; an add-on only what the add after it would find', async () => {
      const { data } = await checkWine(assistant(), { newWine: SHORT });
      expect(data).toMatchObject({
        likely: true, candidates: [], wine: { _id: wines.short._id, name: 'Fixin Clos du Couchant', producer: 'J.F. Exemplaire' },
        owned: { bottles: 0 }, wished: { onWishlist: false },
      });
      const told = (await check({ newWine: SHORT })).data;
      expect(told.wine).toBeNull();
      expect(told).not.toHaveProperty('likely');
    });

    test('a wine that is found as it is described is not called likely', async () => {
      const { data } = await checkWine(assistant(), { newWine: { ...SHORT, name: 'Fixin Clos du Couchant', producer: 'J.F. Exemplaire', appellation: 'Fixin' } });
      expect(String(data.wine._id)).toBe(String(wines.short._id));
      expect(data).not.toHaveProperty('likely');
    });

    test('one that says more than was said is a candidate, with the fit of the wine as described', async () => {
      const { data } = await checkWine(assistant(), { newWine: { ...SHORT, name: 'Fixin' } });
      expect(data).toMatchObject({ wine: null, owned: null, wished: null, fit: { percentile: expect.any(Number) } });
      expect(data.candidates.map((c) => String(c.wine._id))).toEqual([String(wines.short._id)]);
    });

    test('none of the candidates: not looked for again, and another colour is another wine', async () => {
      for (const newWine of [{ ...SHORT, confirmCreate: true }, { ...SHORT, type: 'white' }]) {
        expect((await checkWine(assistant(), { newWine })).data).toMatchObject({ wine: null, candidates: [] });
      }
    });

    test("somebody else's waiting wine is not named", async () => {
      expect((await checkWine(assistant(), { newWine: { ...SHORT, name: 'Soleil', producer: 'Soleil' } })).data).toMatchObject({ wine: null, candidates: [] });
    });
  });

  test('a label is compared in the words of the registry', async () => {
    const { data } = await check({ newWine: { ...NEW, country: 'Frankreich', region: ' Burgundy ', grapes: ['Spätburgunder'] } });
    expect(data).toEqual({ wine: null, candidates: [], owned: null, rated: null, wished: null, fit: RANK });
    expect(embedSingle.mock.calls[0][0]).toBe(
      'Name: Clos Inconnu\nProducer: Domaine Nouveau\nType: red\nVintage: NV\nRegion: Burgundy\nCountry: France\nGrapes: Pinot Noir');
  });

  test('an unknown wine without a type, or with one nobody knows, asks for the type', async () => {
    for (const type of [undefined, 'purple']) {
      expect((await check({ newWine: { ...NEW, type } })).data.fit).toEqual({ percentile: null, missing: 'type_needed' });
    }
    expect(embedSingle).not.toHaveBeenCalled();
  });

  test('an unknown wine from a country nobody recognises is refused in the words of the add', async () => {
    const { resolveOrMintWine } = require('./wineCommit');
    const newWine = { ...NEW, country: 'Espalda' };
    const added = await resolveOrMintWine(newWine, caller().req, { via: 'api', unchecked: true });
    expect(added.error.status).toBe(400);
    expect(await check({ newWine })).toEqual({ ok: false, status: 400, body: { error: added.error.message } });
    expect(await check({ newWine: { ...NEW, country: 'Unknown' } })).toEqual({ ok: false, status: 400, body: { error: 'country is required' } });
  });

  test('a waiting wine is its creator\'s: no public page for her, and not there for anybody else', async () => {
    const byId = await check({ wineDefinition: String(wines.herWaiting._id) });
    expect(byId.data.wine).toMatchObject({ name: 'Cuvée Lune', url: null });
    expect(byId.data.fit).toEqual(RANK);
    const described = { name: 'Cuvée Lune', producer: 'Domaine Lune', country: 'France' };
    expect((await check({ newWine: described })).data.wine._id).toEqual(wines.herWaiting._id);

    const missing = { ok: false, status: 404, body: { error: 'Wine not found', code: 'wine_not_found' } };
    expect(await check({ wineDefinition: String(wines.herWaiting._id) }, BEN)).toEqual(missing);
    expect(await check({ wineDefinition: String(oid()) }, BEN)).toEqual(missing);
    expect((await check({ newWine: described }, BEN)).data).toMatchObject({ wine: null, candidates: [], owned: null });
  });

  test('a drink that is not wine has no page and is compared with nothing', async () => {
    const { data } = await check({ wineDefinition: String(wines.cider._id) });
    expect(data.wine).toMatchObject({ name: 'Cidre Brut', url: null });
    expect(data.fit).toEqual({ percentile: null, missing: 'not_available' });
    expect(embedSingle).not.toHaveBeenCalled();
  });

  describe('a label', () => {
    const SIX_AND_READ = ['wine', 'candidates', 'owned', 'rated', 'wished', 'fit', 'read'];

    test('sure: the facts of the wine as by its id, the others beside it, and what was read', async () => {
      const { data } = await check({ label: { lines: LES_CRAIS } });
      const { data: byId } = await check({ wineDefinition: String(wines.crais._id) });
      expect(Object.keys(data)).toEqual(SIX_AND_READ);
      expect(data).toEqual({ ...byId, candidates: expect.any(Array), read: { by: 'text', vintage: '2015' } });
      expect(data.candidates.map((c) => c.wine.name)).not.toContain('Les Crais');
      expect(embedSingle).not.toHaveBeenCalled();
    });

    test('not sure: wines to choose from and nothing about the member; nothing close: neither, and no fit', async () => {
      const unsure = await check({ label: { lines: CRAIS_CHENES } });
      expect(Object.keys(unsure.data)).toEqual(SIX_AND_READ);
      expect(unsure.data).toMatchObject({ wine: null, owned: null, rated: null, wished: null, fit: null, read: { by: 'text', vintage: '2015' } });
      const [{ wine, score, ...more }] = unsure.data.candidates;
      expect([wine.name, Object.keys(wine), score, more]).toEqual(['Les Crais', WINE_KEYS, expect.any(Number), {}]);

      const unknown = await check({ label: { lines: ['Zwyxig Riesling', 'Weingut Beispiel'], barcode: '3010000000099' } });
      expect(unknown).toEqual({ ok: true, data: { wine: null, candidates: [], owned: null, rated: null, wished: null, fit: null, read: { by: 'text', vintage: null } } });
      expect(embedSingle).not.toHaveBeenCalled();
    });

    test('that cannot be read is refused in words that do not repeat it', async () => {
      const id = String(wines.crais._id);
      for (const label of [
        {}, [], 'ZWYXIG', 7, true, { lines: [] }, { lines: [], barcode: '' }, { lines: 'ZWYXIG' }, { lines: ['ok', 7] }, { lines: [['ZWYXIG']] },
        { lines: { 0: 'ZWYXIG' } }, { lines: null }, { barcode: 3010000000099 }, { barcode: ['3010000000099'] }, { lines: ['ZWYXIG'], barcode: { $ne: null } },
      ]) {
        const { ok, status, body } = await check({ label });
        expect([label, ok, status, Object.keys(body)]).toEqual([label, false, 400, ['error']]);
        expect(body.error).toMatch(/^label/);
        expect(body.error).not.toMatch(/zwyxig|3010000000099/i);
      }
      // Exactly one of the three ways to name the wine.
      for (const other of [{ wineDefinition: id }, { newWine: NEW }, { wineDefinition: id, newWine: NEW }]) {
        expect(await check({ label: { lines: LES_CRAIS }, ...other })).toEqual({ ok: false, status: 400, body: { error: expect.stringMatching(/not several/) } });
      }
    });

    test('its text is in no log line and no document, sure or not, also when what stands behind it fails', async () => {
      const said = [];
      for (const method of ['log', 'info', 'warn', 'error']) jest.spyOn(console, method).mockImplementation((...args) => { said.push(args); });
      const { logger } = require('./audit');
      for (const level of ['info', 'warn', 'error']) jest.spyOn(logger, level).mockImplementation((...args) => { said.push(args); });
      const search = require('./search');
      jest.spyOn(search, 'getIsAvailable').mockReturnValue(true);
      jest.spyOn(search, 'searchLines').mockImplementation(async (queries) => { throw new Error(`refused: ${queries.join(', ')}`); });
      try {
        for (const lines of [CRAIS_CHENES, [...LES_CRAIS, 'Zwyxig'], ['ZWYXIG'], [7, 'ZWYXIG']]) await check({ label: { lines, barcode: '3010000000099' } });
        await new Promise((resolve) => { setTimeout(resolve, 200); }); // a write nobody waits for
      } finally {
        jest.restoreAllMocks();
      }
      const words = /zwyxig|3010000000099/i;
      expect(said.length).toBeGreaterThan(0); // the search that failed
      const text = (value) => JSON.stringify(value, (key, inner) => (inner instanceof Error ? { ...inner, message: inner.message, stack: inner.stack } : inner));
      expect(text(said)).not.toMatch(words);
      for (const { name } of await db().listCollections().toArray()) {
        expect([name, words.test(JSON.stringify(await db().collection(name).find({}).toArray()))]).toEqual([name, false]);
      }
    });
  });

  test('neither wine, both, or one that cannot be read: 400', async () => {
    const id = String(wines.crais._id);
    for (const [asked, error] of [
      [{}, /is required/], [undefined, /is required/], [{ wineDefinition: id, newWine: NEW }, /not several/],
      [{ wineDefinition: 'no-id' }, /Invalid/], [{ wineDefinition: { $ne: null } }, /Invalid/],
      [{ newWine: 'Les Crais' }, /must be an object/], [{ newWine: { name: 'Les Crais' } }, /country is required/],
    ]) {
      expect(await check(asked)).toEqual({ ok: false, status: 400, body: { error: expect.stringMatching(error) } });
    }
  });

  test('a fit that fails leaves the answer standing', async () => {
    jest.spyOn(require('./audit').logger, 'warn').mockImplementation(() => {});
    embedSingle.mockRejectedValueOnce(new Error('voyage down'));
    const { ok, data } = await check({ newWine: { ...NEW, name: 'Clos Nouveau' } });
    expect(ok).toBe(true);
    expect(data.fit).toEqual({ percentile: null, missing: 'not_available' });
  });

  test('a list answers of each wine what the check of that one wine does, in the order it was asked', async () => {
    const list = [
      { wineDefinition: String(wines.crais._id) }, { newWine: NEW }, { label: { lines: ['Les Crais, Domaine Exemple 2015  64'] } }, {},
      { newWine: ELSEWHERE }, { wineDefinition: String(oid()) }, null, { label: { lines: ['Zwyxig Riesling'] } }, { wineDefinition: String(wines.cider._id) },
      { wineDefinition: String(wines.crais._id) },
    ];
    const one = [];
    for (const asked of list) one.push(await check(asked));
    expect(one.map(({ ok, data }) => (ok ? data.wine?.name || data.candidates.length : null))).toEqual(['Les Crais', 0, 'Les Crais', null, 1, null, null, 0, expect.any(String), 'Les Crais']);
    expect(await checkWines(caller(), list)).toEqual(one);
  });

  test('what a program is shown of the registry is counted, a wine only its creator sees is not', async () => {
    await RegistryReadDay.deleteMany({});
    const read = async (user) => {
      const row = await RegistryReadDay.findOne({ readerKey: `user:${user}` }).lean();
      return (row ? row.wines : []).map(String);
    };
    await check({ newWine: NEW });
    await check({ wineDefinition: String(wines.herWaiting._id) });
    expect(await read(ANNA)).toEqual([]);
    await check({ wineDefinition: String(wines.cider._id) });
    await check({ newWine: ELSEWHERE }); // a candidate
    expect(await read(ANNA)).toEqual([String(wines.cider._id), String(wines.crais._id)]);

    // Of a label, the wine and every one beside it; her own waiting wine again not.
    await RegistryReadDay.deleteMany({});
    const { data } = await check({ label: { lines: LES_CRAIS } });
    expect(data.candidates.length).toBeGreaterThan(0);
    expect((await read(ANNA)).sort()).toEqual([data.wine, ...data.candidates.map((c) => c.wine)].map((wine) => String(wine._id)).sort());
    await check({ label: { lines: ['CUVÉE LUNE', 'DOMAINE LUNE'] } });
    expect(await read(ANNA)).not.toContain(String(wines.herWaiting._id));
  });

  test('NOTHING is written by a check, whatever is asked: every collection is byte for byte what it was', async () => {
    const readings = RegistryReadDay.collection.name; // the reads of the registry are counted, and that is all
    const fingerprint = async () => {
      const names = (await db().listCollections().toArray()).map(({ name }) => name).filter((name) => name !== readings).sort();
      const out = {};
      for (const name of names) {
        const docs = await db().collection(name).find({}).sort({ _id: 1 }).toArray();
        // An empty collection is Mongoose making room for a model, not something that was written.
        if (docs.length) out[name] = `${docs.length}:${crypto.createHash('sha256').update(JSON.stringify(docs)).digest('hex')}`;
      }
      return out;
    };
    const extras = { scanImageId: String(wines.scan), draft: true, category: 'other', source: 'ai' };
    const questions = [
      { wineDefinition: String(wines.crais._id) },
      { wineDefinition: String(wines.cider._id) },
      { wineDefinition: String(oid()) },
      { newWine: KNOWN },
      { newWine: { ...KNOWN, appellation: 'Fixin Premier Cru' } },
      { newWine: ELSEWHERE },
      { newWine: { ...ELSEWHERE, confirmCreate: true } },
      { newWine: { ...NEW, country: 'Slovenia', region: 'Vipava', grapes: ['Zelen'], confirmCreate: true } }, // country, region and grape all new
      { newWine: { ...NEW, country: 'Espalda' } },
      { newWine: { ...NEW, ...extras } },
      { newWine: { name: 'Cuvée Lune', producer: 'Domaine Lune', country: 'France', ...extras } }, // her own waiting wine
      { newWine: { name: 'Cuvée Soleil', producer: 'Domaine Soleil', country: 'France' } }, // somebody else's
      { newWine: { name: 'Sans Nom', country: 'France' } },
      { label: { lines: LES_CRAIS, barcode: '3010000000099' } },
      { label: { lines: CRAIS_CHENES } },
      { label: { lines: ['Zwyxig Riesling'] } },
      { label: { lines: 'ZWYXIG' } },
    ];
    const before = await fingerprint();
    expect(Object.keys(before)).toEqual(expect.arrayContaining(['bottles', 'bottleimages', 'cellars', 'users', 'winedefinitions', 'wineembeddings', 'wishlistitems']));
    for (const asked of questions) {
      await check(asked);
      await new Promise((resolve) => { setTimeout(resolve, 100); }); // a write nobody waits for
      expect({ asked, after: await fingerprint() }).toEqual({ asked, after: before });
    }
  });
});
