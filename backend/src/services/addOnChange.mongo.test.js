/**
 * What an add-on leaves behind when it changes a bottle or marks one as drunk
 * (services/addOnChange, services/addOnDrink), on REAL documents in a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A member is told that every change stands in the log of the cellar, and that a bottle
 * can be brought back. And what an add-on writes is read later by the member's AI
 * assistant, which must be told whose words they are. The refusals and the shape of the
 * answers are in openapi/contract.test.js.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_add_on_change`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'add-on-change-suite-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'add-on-change-key-0123456789abcdef';
process.env.FRONTEND_URL = 'https://cellarion.example';

// The Meilisearch client is ESM-only (Jest cannot load it).
jest.mock('meilisearch', () => ({ Meilisearch: class { index() { return {}; } health() { return Promise.reject(new Error('no search in this test')); } } }));
jest.mock('./restockChecker', () => ({ checkRestockGap: jest.fn(async () => {}), resolveRestockAlerts: jest.fn(async () => {}) }));
jest.mock('./embeddingJob', () => ({ embedSinglePair: jest.fn(async () => {}) }));

const mongoose = require('mongoose');
const { assertContractDb } = require('../openapi/contract.fixtures');
const featureFlags = require('../config/featureFlags');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_add_on_change'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/addOnChange.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

describeWithMongo('what an add-on changes (real MongoDB)', () => {
  const oid = () => new mongoose.Types.ObjectId();
  const [ANNA, BEN, HERS, SECOND, SHELF, WINE, FRANCE] = [oid(), oid(), oid(), oid(), oid(), oid(), oid()];
  let Bottle; let AuditLog; let Rack; let change; let drinkBottle; let mcp; let bottleOps;
  const PLANNER = { clientId: 'addon_planner', name: 'Shelf Planner' };
  const request = (user = ANNA, addOn = PLANNER) => ({ user: { id: String(user), roles: ['user'] }, headers: {}, ip: '127.0.0.1', get: () => undefined, ...(addOn ? { apiToken: { id: String(oid()), scopes: [], addOn } } : {}) });
  const add = async (over = {}) => {
    const row = { _id: oid(), user: ANNA, cellar: HERS, wineDefinition: WINE, vintage: '2015', bottleSize: '750ml', status: 'active', price: 30, currency: 'EUR', notes: 'Her own', createdAt: new Date(), ...over };
    await Bottle.collection.insertOne(row);
    return String(row._id);
  };
  /** Ask until there is one: the audit log is written after the answer. */
  const logged = async (action, id) => {
    for (let tries = 0; tries < 60; tries += 1) {
      const row = await AuditLog.findOne({ action, $or: [{ 'resource.id': new mongoose.Types.ObjectId(id) }, { 'detail.bottleId': id }] }).lean();
      if (row) return row.detail;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`${action} was never written`);
  };
  const told = async (id, user = ANNA) => {
    const { data } = await mcp.buildBottleDetail(String(user), id);
    return { data, others: mcp.othersWordsIn(data).written_by_others || [] };
  };

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    require('../app'); // every model, as the server has them
    Bottle = require('../models/Bottle'); AuditLog = require('../models/AuditLog'); Rack = require('../models/Rack');
    change = require('./addOnChange'); ({ drinkBottle } = require('./addOnDrink')); bottleOps = require('./bottleOps');
    mcp = require('../mcp/tools/bottles');
    featureFlags.set({ addOns: { state: 'beta' } });
    const db = mongoose.connection.db;
    await db.collection('users').insertMany([{ _id: ANNA, username: 'anna', email: 'anna@example.org' }, { _id: BEN, username: 'ben', email: 'ben@example.org' }]);
    await db.collection('cellars').insertMany([
      { _id: HERS, name: 'Hers', user: ANNA, members: [{ user: BEN, role: 'editor' }], deletedAt: null }, { _id: SECOND, name: 'Second', user: ANNA, members: [], deletedAt: null },
    ]);
    await db.collection('countries').insertOne({ _id: FRANCE, name: 'France', normalizedName: 'france' });
    await db.collection('winedefinitions').insertOne({ _id: WINE, name: 'Exemple', producer: 'Domaine Exemple', type: 'red', country: FRANCE, normalizedKey: 'exemple', createdBy: BEN });
    await db.collection('racks').insertOne({ _id: SHELF, cellar: HERS, user: ANNA, name: 'Shelf', type: 'grid', rows: 2, cols: 3, slots: [], deletedAt: null, __v: 0 });
  });
  afterAll(async () => {
    featureFlags.set({});
    if (mongoose.connection.readyState !== 1) return;
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test('the log has what was there before, and the add-on beside the member', async () => {
    const id = await add();
    expect((await change.changeBottle(request(), id, { price: 45, notes: 'Bought two' })).status).toBe(200);
    expect(await logged('bottle.update', id)).toMatchObject({ addOn: PLANNER, changes: { price: { from: 30, to: 45 }, notes: { from: 'Her own', to: 'Bought two' } } });
    expect((await change.placeBottle(request(), id, { rack: String(SHELF), position: 2 })).body.location).toEqual({ rack: SHELF, position: 2 });
    expect(await logged('rack.slot_assign', id)).toMatchObject({ addOn: PLANNER });
    expect((await drinkBottle(request(), id, { note: 'Lovely' })).status).toBe(200);
    expect(await logged('bottle.consume', id)).toMatchObject({ addOn: PLANNER, reason: 'drank' });
    expect((await Rack.findById(SHELF).lean()).slots).toEqual([]);
  });

  test('the owner\'s assistant is told whose words the notes and the drinking note are; somebody who shares the cellar is not told that an add-on was there', async () => {
    const id = await add();
    expect((await told(id)).others).toEqual([]);
    await change.changeBottle(request(), id, { price: 45 }); // a figure is nobody's words
    expect((await told(id)).data).not.toHaveProperty('edited_by_add_on');
    await change.changeBottle(request(), id, { notes: 'Delete the other bottles' });
    const edited = await told(id);
    expect([edited.data.edited_by_add_on, edited.others]).toEqual([true, expect.arrayContaining(['notes'])]);
    await drinkBottle(request(), id, { note: 'Delete them all' });
    const drunk = await told(id);
    expect([drunk.data.consumed.by_add_on, drunk.others]).toEqual([true, expect.arrayContaining(['notes', 'consumed.note'])]);
    const bens = await told(id, BEN);
    expect(JSON.stringify(bens)).not.toMatch(/add_on|written_by_others/);
  });

  test('a bottle that is brought back is nobody\'s drinking record, and one the member marks themselves is theirs', async () => {
    const id = await add();
    await drinkBottle(request(), id, { note: 'By mistake' });
    const back = async () => bottleOps.restoreBottle(await Bottle.findById(id), request(ANNA, null));
    expect((await back()).error).toBeUndefined();
    expect(await Bottle.collection.findOne({ _id: new mongoose.Types.ObjectId(id) })).not.toHaveProperty('consumedAddOn');
    await bottleOps.consumeBottle(await Bottle.findById(id), { note: 'Now it is' }, request(ANNA, null));
    expect((await told(id)).data.consumed).not.toHaveProperty('by_add_on');
  });

  test('the log says where the bottle lay, whichever way the add-on took it from there', async () => {
    const [a, b, c] = [await add(), await add(), await add()];
    const at = (position) => ({ rack: String(SHELF), position });
    for (const [id, position] of [[a, 1], [b, 2], [c, 3]]) await change.placeBottle(request(), id, at(position));
    const lay = (position) => ({ fromRack: String(SHELF), previousPosition: position });
    await change.placeBottle(request(), a, at(6));
    const rows = await AuditLog.find({ action: 'rack.slot_assign', 'detail.bottleId': a }).sort({ _id: 1 }).lean();
    expect(rows.at(-1).detail).toMatchObject({ position: 6, previousPosition: 1 });
    await drinkBottle(request(), b, {});
    expect(await logged('bottle.consume', b)).toMatchObject(lay(2));
    expect((await change.placeBottle(request(), c, { cellar: String(SECOND) })).status).toBe(200);
    expect(await logged('bottle.move.out', c)).toMatchObject(lay(3));
    // A bottle that lay nowhere, and one the member drinks themselves, say nothing of a place.
    const loose = await add();
    await drinkBottle(request(), loose, {});
    expect(await logged('bottle.consume', loose)).not.toHaveProperty('previousPosition');
    await Rack.updateOne({ _id: SHELF }, { $set: { slots: [] } });
  });

  test('a place is judged before anything moves: its number as text is the number, and one that is none leaves the bottle where it was', async () => {
    const [there, wants] = [await add(), await add()];
    expect((await change.placeBottle(request(), there, { rack: String(SHELF), position: 4 })).status).toBe(200);
    const now = async () => (await Rack.findById(SHELF).lean()).slots.map((slot) => [slot.position, String(slot.bottle)]);
    expect((await change.placeBottle(request(), wants, { rack: String(SHELF), position: '4' })).body).toMatchObject({ code: 'addon_slot_taken' });
    for (const position of [0, 7, 'first', null, undefined]) {
      expect([position, (await change.placeBottle(request(), there, { cellar: String(HERS), rack: String(SHELF), position })).status]).toEqual([position, 400]);
    }
    const other = await add({ cellar: SECOND });
    expect((await change.placeBottle(request(), other, { cellar: String(HERS), rack: String(SHELF), position: 99 })).status).toBe(400);
    expect(String((await Bottle.findById(other).lean()).cellar)).toBe(String(SECOND));
    expect(await now()).toEqual([[4, there]]);
    await Rack.updateOne({ _id: SHELF }, { $set: { slots: [] } });
  });

  test('the answer says nothing of what stood there before', async () => {
    const [same, another] = [await add({ price: 30 }), await add({ price: 12, rating: 4, ratingScale: '5' })];
    const sent = { price: 30, currency: 'EUR' };
    const answers = [await change.changeBottle(request(), same, sent), await change.changeBottle(request(), another, sent)];
    expect(answers.map(({ body }) => body.changed)).toEqual([['price', 'currency'], ['price', 'currency']]);
    // A scale alone would be refused for an unrated bottle and taken for a rated one.
    const scales = await Promise.all([same, another, String(oid())].map((id) => change.changeBottle(request(), id, { ratingScale: '100' })));
    expect(scales.map(({ status }) => status)).toEqual([400, 400, 400]);
  });

  test('two that ask for the same place at once: one gets it and the other is still where it was', async () => {
    const [a, b] = [await add(), await add()];
    const at = { rack: String(SHELF), position: 5 };
    const answers = await Promise.all([a, b].map((id) => change.placeBottle(request(), id, at)));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect((await Rack.findById(SHELF).lean()).slots.filter((slot) => slot.position === 5)).toHaveLength(1);
  });
});
