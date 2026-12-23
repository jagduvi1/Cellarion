/**
 * The update pipelines against a REAL MongoDB: failed sign-ins, Cellar Cred,
 * the account-erasure scrub and counters, the daily invitation budget.
 *
 * WHY THIS TEST EXISTS:
 * Mongoose refuses an update given as an array unless the call says
 * `updatePipeline: true`: the call itself throws. The unit tests of these
 * functions mock the model, so they pass without the option, and the callers
 * log the error or drop it: accounts would stop locking and scores would stop
 * moving with nothing to show for it. Here the pipelines run, and what they
 * stored is read back.
 *
 * Three pipelines are covered elsewhere: the owner's answer window
 * (ownerInquiryOps.answerWindow.mongo.test.js), the seat a guest claims
 * (tastingPeopleOps.mongo.test.js), and the registry import, whose bulkWrite
 * takes a pipeline without the option
 * (routes/champagneCru.writePaths.mongo.test.js).
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_update_pipelines`, dropped before and after. Skipped
 * without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'update-pipelines-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'pipelines-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';

const mongoose = require('mongoose');

jest.setTimeout(60000);

const DB = '/cellarion_contract_update_pipelines';
const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = DB; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/updatePipelines.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('update pipelines (real MongoDB)', () => {
  let User; let AuditLog; let Review; let ReviewVote; let Follow; let TastingInviteBudget; let REGISTRY;
  const oid = () => new mongoose.Types.ObjectId();
  const stored = (Model, _id) => Model.collection.findOne({ _id });
  const entryFor = (Model) => REGISTRY.find((e) => e.model === Model);

  // Raw inserts: a row as it is stored, with none of the schema's defaults.
  const newUser = async (fields = {}) => {
    const _id = oid();
    await User.collection.insertOne({ _id, username: `u${_id}`, email: `${_id}@example.invalid`, ...fields });
    return _id;
  };

  beforeAll(async () => {
    expect(new URL(URI).pathname).toBe(DB);
    await mongoose.connect(URI);
    await mongoose.connection.dropDatabase();
    User = require('../models/User');
    AuditLog = require('../models/AuditLog');
    Review = require('../models/Review');
    ReviewVote = require('../models/ReviewVote');
    Follow = require('../models/Follow');
    TastingInviteBudget = require('../models/TastingInviteBudget');
    ({ REGISTRY } = require('./userDataRegistry'));
    for (const Model of [User, AuditLog, Review, ReviewVote, Follow, TastingInviteBudget]) await Model.syncIndexes();
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  describe('failed sign-ins', () => {
    const { recordLoginFailure, isAccountLockedNow } = require('../utils/loginAttempts');
    const { threshold, durationMs } = require('../config/rateLimits').get().accountLockout;

    test('guesses sent at the same moment are all counted, and the account locks once', async () => {
      const user = await newUser();
      const now = Date.now();

      const early = await Promise.all(Array.from({ length: threshold - 1 }, () => recordLoginFailure(user, now)));
      expect(early.some((r) => r.lockedNow || r.alreadyLocked)).toBe(false);
      expect((await stored(User, user)).failedLoginAttempts).toMatchObject({ count: threshold - 1, lockedUntil: null });
      expect(await isAccountLockedNow(user, now)).toBe(false);

      const late = await Promise.all([1, 2, 3].map(() => recordLoginFailure(user, now)));
      expect(late.filter((r) => r.lockedNow)).toEqual([{ lockedNow: true, alreadyLocked: false, shouldSendEmail: true }]);
      expect(late.filter((r) => r.alreadyLocked)).toHaveLength(2);
      expect((await stored(User, user)).failedLoginAttempts).toMatchObject({ count: threshold, lockedUntil: new Date(now + durationMs) });
      expect(await isAccountLockedNow(user, now)).toBe(true);
    });
  });

  describe('Cellar Cred', () => {
    const { POINT_VALUES, incrementCred, decrementCred } = require('../utils/cellarCred');
    const points = POINT_VALUES.wine_request_approved;
    const cred = async (user) => (await stored(User, user)).contribution;

    test('an award is added to the total and its category, and taking back more than was given stops at 0', async () => {
      const user = await newUser();
      await incrementCred(user, 'wine_request_approved');
      expect(await cred(user)).toMatchObject({ totalScore: points, categories: { curator: points }, specialty: 'curator' });

      await decrementCred(user, 'wine_request_approved', 5);
      expect(await cred(user)).toMatchObject({ totalScore: 0, categories: { curator: 0 }, specialty: null });
    });
  });

  describe('account erasure', () => {
    test('audit rows about the account lose its id, name and address; another person who acted keeps theirs', async () => {
      const [gone, admin] = [oid(), oid()];
      const about = { type: 'user', id: gone };
      const [signIn, byAdmin, other] = [oid(), oid(), oid()];
      const detail = { email: 'gone@example.invalid', username: 'gone', reason: 'kept' };
      await AuditLog.collection.insertMany([
        { _id: signIn, action: 'auth.login', resource: about, actor: { userId: null, ipAddress: '192.0.2.1' }, userAgent: 'Theirs', detail },
        { _id: byAdmin, action: 'admin.user.update', resource: about, actor: { userId: admin, ipAddress: '192.0.2.2' }, userAgent: 'Admin', detail },
        { _id: other, action: 'auth.login', resource: { type: 'user', id: admin }, actor: { userId: null, ipAddress: '192.0.2.3' }, userAgent: 'Other', detail },
      ]);

      await entryFor(AuditLog).postPurge({ userId: gone });

      const first = await stored(AuditLog, signIn);
      expect(first).toMatchObject({ resource: { type: 'user', id: null }, actor: { ipAddress: null }, detail: { reason: 'kept' } });
      expect(first).not.toHaveProperty('userAgent');
      expect(Object.keys(first.detail)).toEqual(['reason']);
      expect(await stored(AuditLog, byAdmin)).toMatchObject({
        resource: { id: null }, actor: { userId: admin, ipAddress: '192.0.2.2' }, userAgent: 'Admin', detail: { reason: 'kept' },
      });
      expect(await stored(AuditLog, other)).toMatchObject({ resource: { id: admin }, actor: { ipAddress: '192.0.2.3' }, userAgent: 'Other', detail });
    });

    test('like and follower counts go down with the account, and a count that had drifted ends at 0', async () => {
      const gone = await newUser();
      const drifted = await newUser({ followersCount: 0, followingCount: 0 });
      const right = await newUser({ followersCount: 3, followingCount: 2 });
      const [low, fair] = [oid(), oid()];
      await Review.collection.insertMany([{ _id: low, author: right, likesCount: -1 }, { _id: fair, author: right, likesCount: 4 }]);
      await ReviewVote.collection.insertMany([{ user: gone, review: low }, { user: gone, review: fair }]);
      await Follow.collection.insertMany([drifted, right].flatMap((m) => [{ follower: gone, following: m }, { follower: m, following: gone }]));

      await entryFor(ReviewVote).purge({ userId: gone });
      await entryFor(Follow).purge({ userId: gone });

      expect((await stored(Review, low)).likesCount).toBe(0);
      expect((await stored(Review, fair)).likesCount).toBe(3);
      expect(await stored(User, drifted)).toMatchObject({ followersCount: 0, followingCount: 0 });
      expect(await stored(User, right)).toMatchObject({ followersCount: 2, followingCount: 1 });
      expect(await ReviewVote.countDocuments()).toBe(0);
      expect(await Follow.countDocuments()).toBe(0);
    });
  });

  describe('the daily invitation budget', () => {
    const { reserveInvitations } = require('./tastingInviteBudget');
    const { invitesPerDay } = require('../config/tastings').LIMITS;
    const DAY = 24 * 60 * 60 * 1000;

    test('grants what is left of the day, then nothing, and the whole again a day later', async () => {
      const host = oid();
      const now = new Date();
      expect(await reserveInvitations(host, invitesPerDay - 1, now)).toMatchObject({ members: invitesPerDay - 1 });
      expect(await reserveInvitations(host, 5, now)).toMatchObject({ members: 1 });
      expect(await reserveInvitations(host, 5, now)).toBeNull();
      expect(await reserveInvitations(host, 5, new Date(now.getTime() + DAY + 1))).toMatchObject({ members: 5 });
      expect(await TastingInviteBudget.countDocuments({ user: host })).toBe(1);
    });
  });
});
