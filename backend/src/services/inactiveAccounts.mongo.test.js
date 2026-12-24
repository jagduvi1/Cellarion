/**
 * Which seat in a tasting, and which row in a tasting group, keeps an account
 * (services/inactiveAccounts), against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * An account without content is erased after 12 months instead of 24. A person
 * who only takes part in tastings holds something: their scores and notes, or
 * their place in a group and its history. A person somebody once invited does
 * not, nor one who only waited for a seat. They sit in one array of one document,
 * side by side, so only a real query shows whether they are told apart.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); skipped without it.
 */
jest.mock('./mailgun', () => ({ sendInactivityNoticeEmail: jest.fn(), EMAIL_VERIFICATION_ENABLED: true }));
jest.mock('./userDeletionJob', () => ({ eraseAccount: jest.fn() }));
jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));
jest.mock('./tripwires', () => ({ isTripwireAccount: jest.fn(async () => false) }));

const mongoose = require('mongoose');
const User = require('../models/User');
const Tasting = require('../models/Tasting');
const TastingGroup = require('../models/TastingGroup');
const ia = require('./inactiveAccounts');

jest.setTimeout(60000);

const base = process.env.CONTRACT_MONGO_URI;
const uri = base ? (() => { const u = new URL(base); u.pathname = '/cellarion_contract_inactive_accounts'; return u.toString(); })() : null;
const describeWithMongo = uri ? describe : describe.skip;
if (!uri) console.warn('services/inactiveAccounts.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

const NOW = new Date('2028-11-01T09:13:00Z');
// Unused for 13 months: past the 12 months of an empty account, well inside the 24.
const LAST_USED = new Date('2027-10-01T00:00:00Z');
const TRACKED_SINCE = new Date('2026-01-01T00:00:00Z');

describeWithMongo('a seat in a tasting (real MongoDB)', () => {
  const who = Object.fromEntries(['host', 'taster', 'invited', 'declined', 'waiting', 'nobody', 'organiser', 'member', 'asked', 'refused', 'left'].map((name) => [name, new mongoose.Types.ObjectId()]));
  const nameOf = (id) => Object.keys(who).find((name) => String(who[name]) === String(id));

  beforeAll(async () => {
    await mongoose.connect(uri);
    await mongoose.connection.dropDatabase();
    await User.collection.insertMany(Object.entries(who).map(([name, _id]) => ({
      _id, username: name, email: `${name}@example.com`, emailVerified: true, roles: ['user'], plan: 'free',
      createdAt: new Date('2026-02-01T00:00:00Z'), lastActiveAt: LAST_USED,
    })));
    // One table, and one group: everybody but `nobody` has a row in one of the two documents.
    await Tasting.collection.insertOne({
      name: 'Nebbiolo night', host: who.host, status: 'closed', wines: [], entries: [],
      tasters: [
        { _id: new mongoose.Types.ObjectId(), user: who.host, role: 'host', state: 'joined' },
        { _id: new mongoose.Types.ObjectId(), user: who.taster, role: 'taster', state: 'joined' },
        { _id: new mongoose.Types.ObjectId(), user: who.invited, role: 'taster', state: 'invited' },
        { _id: new mongoose.Types.ObjectId(), user: who.declined, role: 'taster', state: 'declined' },
        { _id: new mongoose.Types.ObjectId(), user: who.waiting, role: 'taster', state: 'waiting' },
        { _id: new mongoose.Types.ObjectId(), user: null, guestName: 'Carla', role: 'taster', state: 'joined' },
      ],
    });
    await TastingGroup.collection.insertOne({
      name: 'Tuesday Club', owner: who.organiser,
      members: Object.entries({ organiser: 'joined', member: 'joined', asked: 'invited', refused: 'declined' })
        .map(([name, state]) => ({ _id: new mongoose.Types.ObjectId(), user: who[name], state })),
      former: [{ user: who.left, leftAt: LAST_USED }],
    });
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test.each([
    ['the host', 'host', true],
    ['a taster who joined', 'taster', true],
    ['someone who never answered the invitation', 'invited', false],
    ['someone who declined it', 'declined', false],
    ['someone who waited for a seat and never sat', 'waiting', false],
    ['the organiser of a group', 'organiser', true],
    ['a member of it', 'member', true],
    ['someone who never answered its invitation', 'asked', false],
    ['someone who said no to it', 'refused', false],
    ['someone who has left it', 'left', false],
    ['someone in no tasting', 'nobody', false],
  ])('%s', async (_, name, held) => {
    expect((await ia.factsFor({ _id: who[name] }, NOW)).hasContent).toBe(held);
  });

  test('only those who sat in no tasting and are in no group are told after a year; the others have their two', async () => {
    const { decisions } = await ia.plan({ now: NOW, trackedSince: TRACKED_SINCE });
    const told = decisions.map(({ user, decision }) => [nameOf(user._id), decision.action, decision.months]).sort();
    expect(told).toEqual(['asked', 'declined', 'invited', 'left', 'nobody', 'refused', 'waiting'].map((name) => [name, 'first', 12]));
  });
});
