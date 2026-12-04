/**
 * The kind of a Registry key on a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * Keys written before kinds existed have no `kind` field, and they are
 * install keys. The key route counts each kind against its own cap with
 * `{ kind: 'app' }` and `{ kind: { $ne: 'app' } }`; the mocked route suite only
 * pins that filter's SHAPE. This one runs it against real rows, including a
 * keyless one only a raw insert makes, and checks how a loaded key reads.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_bridgekeykind`, dropped before and after. Skipped without it.
 */
const mongoose = require('mongoose');
const BridgeKey = require('./BridgeKey');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_bridgekeykind'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('models/BridgeKey.kind.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('BridgeKey kinds (real MongoDB)', () => {
  const user = new mongoose.Types.ObjectId();
  const row = (over) => ({ user, name: 'k', keyHash: new mongoose.Types.ObjectId().toString(), prefix: 'cbr_12345678', revokedAt: null, ...over });

  beforeAll(async () => {
    await mongoose.connect(URI);
    if (!mongoose.connection.db.databaseName.startsWith('cellarion_contract')) throw new Error('refusing to use a database not named cellarion_contract*');
    await mongoose.connection.db.dropDatabase();
    // Raw inserts: no schema default, so the oldest key has no kind at all.
    await BridgeKey.collection.insertMany([
      row({ name: 'written before kinds' }),
      row({ name: 'install', kind: 'install' }),
      row({ name: 'app', kind: 'app', appUrl: 'https://tasting.example/' }),
      row({ name: 'revoked app', kind: 'app', revokedAt: new Date() }),
    ]);
  }, 60000);

  afterAll(async () => {
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }, 60000);

  test('the cap filters count a keyless key as an install key', async () => {
    expect(await BridgeKey.countDocuments({ user, revokedAt: null, kind: { $ne: 'app' } })).toBe(2);
    expect(await BridgeKey.countDocuments({ user, revokedAt: null, kind: 'app' })).toBe(1);
  });

  test('a loaded keyless key reads as an install key, hydrated or lean', async () => {
    const doc = await BridgeKey.findOne({ name: 'written before kinds' });
    expect(doc.kind).toBe('install');
    const lean = await BridgeKey.findOne({ name: 'written before kinds' }).lean();
    expect(lean.kind).toBeUndefined();
    expect(BridgeKey.kindOf(lean)).toBe('install');
    expect(BridgeKey.kindOf(await BridgeKey.findOne({ name: 'app' }).lean())).toBe('app');
  });

  test('a kind outside the list is refused', async () => {
    await expect(BridgeKey.create(row({ kind: 'robot' }))).rejects.toThrow(/kind/);
  });
});
