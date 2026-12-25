/**
 * editableCellars and readableCellars (utils/cellarAccess), the filters that say
 * which cellars count as a member's own and which they can see, on REAL documents
 * in a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * getCellarRole decides about one cellar that was read, the filter decides
 * which ones are read at all, and nothing but this test keeps the two of one
 * mind. A filter that is too wide tells an add-on about a cellar the member may
 * only look at, or adds a bottle to it: a cellar where the member is a viewer
 * and somebody ELSE the editor is the one a filter on two separate fields lets
 * through. And every wine check runs it, so it may never read all cellars.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_cellar_access`, dropped before and after. Skipped without
 * it.
 */
const mongoose = require('mongoose');
const { assertContractDb } = require('../openapi/contract.fixtures');
const Cellar = require('../models/Cellar');
const { editableCellars, readableCellars, getCellarRole } = require('./cellarAccess');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_cellar_access'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('utils/cellarAccess.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

describeWithMongo('editableCellars (real MongoDB)', () => {
  const [ANNA, BEN, CARL] = [1, 2, 3].map(() => new mongoose.Types.ObjectId());
  const as = (user, role) => ({ user, role });
  const CELLARS = {
    hers: { user: ANNA, members: [] },
    hersShared: { user: ANNA, members: [as(BEN, 'viewer')] },
    hersOld: { user: ANNA, members: [], deletedAt: undefined }, // a row from before the field
    hersDeleted: { user: ANNA, members: [], deletedAt: new Date() },
    edits: { user: BEN, members: [as(CARL, 'viewer'), as(ANNA, 'editor')] },
    editsDeleted: { user: BEN, members: [as(ANNA, 'editor')], deletedAt: new Date() },
    views: { user: BEN, members: [as(ANNA, 'viewer')] },
    viewsBesideAnEditor: { user: BEN, members: [as(ANNA, 'viewer'), as(CARL, 'editor')] },
    strangers: { user: BEN, members: [as(CARL, 'editor')] },
  };

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await Cellar.syncIndexes();
    await Cellar.collection.insertMany(Object.entries(CELLARS).map(([name, over]) => ({ name, deletedAt: null, ...over })), { ignoreUndefined: true });
  });
  afterAll(async () => {
    if (mongoose.connection.readyState !== 1) return;
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  const namesFor = async (userId) => (await Cellar.find(editableCellars(userId)).lean()).map(({ name }) => name).sort();

  test('finds the cellars a member owns or may edit, and no deleted, only viewed or strange one', async () => {
    expect(await namesFor(ANNA)).toEqual(['edits', 'hers', 'hersOld', 'hersShared']);
    expect(await namesFor(String(CARL))).toEqual(['strangers', 'viewsBesideAnEditor']); // an id as text, as a request has it
  });

  test('says the same as getCellarRole of every cellar that is not deleted', async () => {
    const all = await Cellar.find({ deletedAt: null }).lean();
    for (const user of [ANNA, BEN, CARL]) {
      const byRole = all.filter((cellar) => ['owner', 'editor'].includes(getCellarRole(cellar, user))).map(({ name }) => name).sort();
      expect(await namesFor(user)).toEqual(byRole);
      const seen = (await Cellar.find(readableCellars(user)).lean()).map(({ name }) => name).sort();
      expect(seen).toEqual(all.filter((cellar) => getCellarRole(cellar, user)).map(({ name }) => name).sort());
    }
  });

  test('is answered from the indexes on the owner and on the members, alone and for one cellar by its id', async () => {
    const planOf = async (filter) => JSON.stringify((await Cellar.find(filter).explain('queryPlanner')).queryPlanner.winningPlan);
    const plan = await planOf(editableCellars(ANNA));
    expect(plan).not.toContain('COLLSCAN');
    expect(plan).toMatch(/"indexName":"user_1/);
    expect(plan).toContain('"indexName":"members.user_1"');
    expect(await planOf({ _id: ANNA, ...editableCellars(ANNA) })).not.toContain('COLLSCAN');
  });
});
