/**
 * What connecting does to the indexes of a database that has older ones,
 * against a REAL MongoDB: Mongoose by itself only adds the indexes a model has,
 * and leaves the ones it no longer has for the server to keep up to date.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_db`, dropped before and after. Skipped without it.
 */
const mongoose = require('mongoose');
const connectDB = require('./db');
const DiscussionReply = require('../models/DiscussionReply');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const describeWithMongo = BASE_URI ? describe : describe.skip;
if (!BASE_URI) console.warn('config/db.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

describeWithMongo('connectDB (real MongoDB)', () => {
  const before = process.env.MONGO_URI;
  const syncs = [];

  beforeAll(async () => {
    const url = new URL(BASE_URI);
    url.pathname = '/cellarion_contract_db';
    process.env.MONGO_URI = url.toString();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const sync = mongoose.Model.syncIndexes;
    jest.spyOn(mongoose.Model, 'syncIndexes').mockImplementation(function syncIndexes(...args) {
      const done = sync.apply(this, args);
      syncs.push(done);
      return done;
    });
    await mongoose.connect(process.env.MONGO_URI);
    await mongoose.connection.dropDatabase();
  });

  afterAll(async () => {
    await Promise.allSettled(syncs);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    if (before === undefined) delete process.env.MONGO_URI; else process.env.MONGO_URI = before;
    jest.restoreAllMocks();
  });

  test('the shorter index on the replies of a thread goes, and the one that gives them their numbers is there', async () => {
    await DiscussionReply.collection.createIndex({ discussion: 1, createdAt: 1 });
    await connectDB();
    await Promise.all(syncs);
    const names = (await DiscussionReply.collection.indexes()).map((index) => index.name);
    expect(names).toContain('discussion_1_createdAt_1__id_1');
    expect(names).not.toContain('discussion_1_createdAt_1');
  });
});
