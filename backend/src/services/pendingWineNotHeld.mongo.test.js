/**
 * The curators' waiting list leaves a wine out while nobody holds a bottle of
 * it and one can still be restored, against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A deleted cellar keeps its bottles for the restore window, and a bulk delete
 * keeps its bottles in "Recently deleted". A waiting wine with no other bottle
 * has no owner to ask, so curators set the same wine aside pass after pass.
 * Which wines those are comes from set queries over cellars, bottles and
 * deleted bottles, and has to agree between the page and every total: a mocked
 * model shows neither.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_notheld`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'notheld-wines-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'notheld-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const mongoose = require('mongoose');

jest.setTimeout(60000);

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_notheld'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/pendingWineNotHeld.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('waiting wines whose only bottles can still be restored (real MongoDB)', () => {
  let WineDefinition; let Cellar; let Bottle; let DeletedBottle; let findOrCreateWine; let ops;
  const oid = () => new mongoose.Types.ObjectId();
  const OWNER = oid();
  let live; let deleted;

  // name → wine id, so a failure names the wine that is wrongly in or out.
  const wines = new Map();
  let clock = Date.parse('2026-01-01T10:00:00Z');

  const mint = async (name, { producer = 'Esempio Cantina', unchecked = true, set = {} } = {}) => {
    const res = await findOrCreateWine({ name, producer, country: 'Italy', type: 'red' }, String(OWNER), {
      allowPending: true, createdVia: 'import', ...(unchecked ? { unchecked: true } : {}),
    });
    clock += 60000;
    await WineDefinition.collection.updateOne({ _id: res.wine._id }, { $set: { createdAt: new Date(clock), ...set } });
    wines.set(name, res.wine._id);
  };
  const bottle = (name, cellar, status = 'active') => Bottle.collection.insertOne({
    user: OWNER, cellar, wineDefinition: wines.get(name), vintage: '2019', status, createdAt: new Date(),
  });
  const trash = (name) => DeletedBottle.create({
    user: OWNER, cellar: live, deletedBy: OWNER, bottleId: oid(), wineDefinition: wines.get(name), batchId: oid(),
    snapshot: { bottle: {} }, purgeAt: new Date(Date.now() + 86400000),
  });

  const list = async (opts = {}) => {
    const res = await ops.queryPendingWines({ limit: 50, ...opts });
    return { ...res, names: res.rows.map((r) => r.name).sort() };
  };

  const LISTED_CHECK = ['Senza Bottiglie', 'Bevuto in Cantina Viva', 'In Due Cantine', 'Cestino e Cantina', 'Cantina Sconosciuta'].sort();
  const LISTED_IDENTITY = ['Etichetta Illeggibile'];
  const LEFT_OUT = [
    'Solo Cantina Eliminata', 'Eliminata e Bevuto', 'Rimandato in Cantina Eliminata', 'Solo Cestino',
    'Illeggibile in Cantina Eliminata', 'Senza Produttore in Cantina Eliminata',
  ].sort();

  beforeAll(async () => {
    expect(new URL(URI).pathname).toBe('/cellarion_contract_notheld');
    await mongoose.connect(URI);
    await mongoose.connection.dropDatabase();
    require('../models/Country'); require('../models/Region'); require('../models/Grape');
    WineDefinition = require('../models/WineDefinition');
    Cellar = require('../models/Cellar');
    Bottle = require('../models/Bottle');
    DeletedBottle = require('../models/DeletedBottle');
    for (const model of [WineDefinition, Cellar, Bottle, DeletedBottle]) await model.syncIndexes();
    ({ findOrCreateWine } = require('./findOrCreateWine'));
    ops = require('./pendingWineOps');

    live = (await Cellar.create({ name: 'Viva', user: OWNER }))._id;
    deleted = (await Cellar.create({ name: 'Eliminata', user: OWNER, deletedAt: new Date() }))._id;

    await mint('Senza Bottiglie');
    await mint('Bevuto in Cantina Viva');
    await bottle('Bevuto in Cantina Viva', live, 'drank');
    await bottle('Bevuto in Cantina Viva', deleted);
    await mint('In Due Cantine');
    await bottle('In Due Cantine', live);
    await bottle('In Due Cantine', deleted);
    await mint('Cestino e Cantina');
    await bottle('Cestino e Cantina', live);
    await trash('Cestino e Cantina');
    await mint('Cantina Sconosciuta');
    await bottle('Cantina Sconosciuta', oid());
    await bottle('Cantina Sconosciuta', deleted);
    await mint('Etichetta Illeggibile', { producer: '', unchecked: false });
    await bottle('Etichetta Illeggibile', live);

    await mint('Solo Cantina Eliminata');
    await bottle('Solo Cantina Eliminata', deleted);
    await mint('Eliminata e Bevuto');
    await bottle('Eliminata e Bevuto', deleted, 'drank');
    await mint('Rimandato in Cantina Eliminata');
    await bottle('Rimandato in Cantina Eliminata', deleted);
    await ops.deferPendingCheck(await WineDefinition.findById(wines.get('Rimandato in Cantina Eliminata')), 'No source names this cuvée');
    await mint('Solo Cestino');
    await trash('Solo Cestino');
    await mint('Illeggibile in Cantina Eliminata', { producer: '', unchecked: false });
    await bottle('Illeggibile in Cantina Eliminata', deleted);
    await mint('Senza Produttore in Cantina Eliminata', { producer: '', unchecked: false, set: { identityUnavailable: true } });
    await bottle('Senza Produttore in Cantina Eliminata', deleted);

    // Never on the list, so never counted as left out of it either.
    await mint('Bozza', { set: { draft: true } });
    await bottle('Bozza', deleted);
    await mint('Birra', { set: { nonWine: true } });
    await bottle('Birra', deleted);
    await mint('Pubblicato', { set: { pendingIdentity: false, uncheckedIdentity: false } });
    await bottle('Pubblicato', deleted);
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  test('a wine whose every bottle is in a deleted cellar or recently deleted is not listed; one with any other bottle, or none at all, is', async () => {
    const all = await list({ includeUnavailable: true });
    expect(all.names).toEqual([...LISTED_CHECK, ...LISTED_IDENTITY].sort());
    expect(all.total).toBe(LISTED_CHECK.length + LISTED_IDENTITY.length);
  });

  test('the wines left out are exactly the pending ones with a way back, and are counted apart', async () => {
    const byId = new Map([...wines].map(([name, id]) => [String(id), name]));
    expect((await ops.findNotHeldPendingIds()).map((id) => byId.get(String(id))).sort()).toEqual(LEFT_OUT);
    expect((await list()).notHeldTotal).toBe(LEFT_OUT.length);
  });

  test('no other total counts them', async () => {
    expect(await list()).toMatchObject({
      total: 6, pendingTotal: 6, uncheckedTotal: 5, deferredTotal: 0, unavailableTotal: 0,
    });
  });

  test('the figure shown above the list counts the waiting wines the list shows, not the ones it leaves out', async () => {
    expect(await ops.countWaitingForCheck()).toBe(LISTED_CHECK.length);
    expect(await ops.countWaitingForCheck()).toBe((await list({ kind: 'needs_check' })).total);
  });

  test('both halves of the queue and the deferred list leave them out, with the same count of them', async () => {
    const check = await list({ kind: 'needs_check' });
    expect(check).toMatchObject({ names: LISTED_CHECK, total: 5, notHeldTotal: LEFT_OUT.length });
    const identity = await list({ kind: 'needs_identity' });
    expect(identity).toMatchObject({ names: LISTED_IDENTITY, total: 1, notHeldTotal: LEFT_OUT.length });
    const deferred = await list({ kind: 'needs_check', deferred: true });
    expect(deferred).toMatchObject({ names: [], total: 0, notHeldTotal: LEFT_OUT.length });
    expect(await list({ createdVia: 'import' })).toMatchObject({ total: 6, notHeldTotal: LEFT_OUT.length });
  });

  test.each([[undefined, 6], ['needs_check', 5]])('paging one by one (kind %s) reaches exactly `total` wines, none of them left out', async (kind, expected) => {
    const seen = [];
    for (let offset = 0; ; offset += 1) {
      const page = await list({ limit: 1, offset, kind });
      expect(page.total).toBe(expected);
      if (!page.rows.length) break;
      seen.push(page.rows[0].name);
    }
    expect(seen).toHaveLength(expected);
    expect(new Set(seen).size).toBe(expected);
    expect(seen.filter((name) => LEFT_OUT.includes(name))).toEqual([]);
  });

  test('a left-out wine can still be opened by id', async () => {
    const id = wines.get('Solo Cantina Eliminata');
    expect((await list()).names).not.toContain('Solo Cantina Eliminata');
    expect(await ops.loadPendingWine(String(id))).toMatchObject({ ok: true });
  });

  test('restoring the cellar lists its wines again, and deleting it leaves them out again', async () => {
    const before = await list();
    expect(before.names).not.toContain('Solo Cantina Eliminata');
    await Cellar.updateOne({ _id: deleted }, { $set: { deletedAt: null } });
    try {
      const restored = await list();
      expect(restored.names).toEqual(expect.arrayContaining([
        'Solo Cantina Eliminata', 'Eliminata e Bevuto', 'Rimandato in Cantina Eliminata', 'Illeggibile in Cantina Eliminata',
      ]));
      expect(restored).toMatchObject({ notHeldTotal: 1, deferredTotal: 1, unavailableTotal: 1 });
    } finally {
      await Cellar.updateOne({ _id: deleted }, { $set: { deletedAt: new Date() } });
    }
    expect((await list()).names).toEqual(before.names);
  });

  test('restoring a recently deleted bottle lists its wine again', async () => {
    expect((await list()).names).not.toContain('Solo Cestino');
    await DeletedBottle.deleteOne({ wineDefinition: wines.get('Solo Cestino') });
    await bottle('Solo Cestino', live);
    const restored = await list();
    expect(restored.names).toContain('Solo Cestino');
    expect(restored.notHeldTotal).toBe(LEFT_OUT.length - 1);
  });
});
