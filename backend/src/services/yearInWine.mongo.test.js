/**
 * Your year in wine on a REAL MongoDB: which bottles a year holds for a
 * member far from Greenwich.
 *
 * WHY THIS TEST EXISTS:
 * A day picked in a date field is stored at noon UTC and a day from an import
 * file at midnight UTC, while a bottle logged "now" is stored as that moment.
 * The year reads the first two as calendar days and the last on the member's
 * own clock, after a database read that must be wide enough for both. The
 * unit suite pins the rule (yearReader, countAdded); this one runs the read
 * and the rule together, so a New Year's Eve bottle in Auckland and a bottle
 * imported for 1 January in New York stay in their own year and month.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_yearinwine`, dropped before and after. Skipped without it.
 */
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

// The bottle read populates the wine with its country, region and grapes.
const MODELS = path.join(__dirname, '..', 'models');
for (const file of fs.readdirSync(MODELS)) {
  if (file.endsWith('.js') && !file.endsWith('.test.js')) require(path.join(MODELS, file));
}
const User = require('../models/User');
const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const WineDefinition = require('../models/WineDefinition');
const ExchangeRateSnapshot = require('../models/ExchangeRateSnapshot');
const { computeYearInWine } = require('./yearInWine');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_yearinwine'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/yearInWine.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('your year in wine (real MongoDB)', () => {
  const id = () => new mongoose.Types.ObjectId();
  const wine = id();
  const auckland = { user: id(), cellar: id() };
  const newYork = { user: id(), cellar: id() };
  // After the year is over everywhere, so 2026 is open to both members.
  const NOW = new Date('2027-02-01T12:00:00Z');
  // A day picked in the app, a day from an import file, and a bottle logged at a moment.
  const noon = (day) => new Date(`${day}T12:00:00.000Z`);
  const midnight = (day) => new Date(`${day}T00:00:00.000Z`);
  const CREATED = new Date('2024-05-05T09:15:22.345Z');
  const drunk = (who, consumedAt, over = {}) => ({
    user: who.user, cellar: who.cellar, wineDefinition: wine, vintage: '2019',
    status: 'drank', consumedReason: 'drank', consumedAt, createdAt: CREATED, ...over,
  });
  const inCellar = (who, createdAt, over = {}) => ({
    user: who.user, cellar: who.cellar, wineDefinition: wine, vintage: '2020', status: 'active', createdAt, ...over,
  });

  beforeAll(async () => {
    await mongoose.connect(URI);
    if (!mongoose.connection.db.databaseName.startsWith('cellarion_contract')) throw new Error('refusing to use a database not named cellarion_contract*');
    await mongoose.connection.db.dropDatabase();
    // Today's rates are stored, so nothing is fetched from the rate service.
    await ExchangeRateSnapshot.collection.insertOne({ date: new Date().toISOString().slice(0, 10), rates: { USD: 1 } });
    await WineDefinition.collection.insertOne({ _id: wine, name: 'Barolo', producer: 'Vietti', type: 'red', grapes: [] });
    // Raw inserts: the stored dates are the point, and timestamps must not be rewritten.
    await User.collection.insertMany([
      { _id: auckland.user, username: 'auckland', email: 'auckland@example.test', preferences: { currency: 'USD' }, createdAt: CREATED },
      { _id: newYork.user, username: 'newyork', email: 'newyork@example.test', preferences: { currency: 'USD' }, createdAt: CREATED },
    ]);
    await Cellar.collection.insertMany([
      { _id: auckland.cellar, user: auckland.user, name: 'Auckland', deletedAt: null },
      { _id: newYork.cellar, user: newYork.user, name: 'New York', deletedAt: null },
    ]);
    await Bottle.collection.insertMany([
      // Auckland, 13 hours ahead of UTC in December.
      drunk(auckland, noon('2026-12-31')),                          // New Year's Eve, picked as a day: 2026
      drunk(auckland, noon('2027-01-01')),                          // New Year's Day: 2027
      drunk(auckland, new Date('2026-12-31T11:30:00.500Z')),        // logged at 00:30 on 1 January: 2027
      drunk(auckland, new Date('2025-12-31T11:30:00.500Z')),        // logged at 00:30 on 1 January 2026: 2026
      drunk(auckland, noon('2025-12-31')),                          // New Year's Eve the year before: 2025

      // New York, 5 hours behind UTC in winter.
      drunk(newYork, midnight('2026-01-01'), { createdAt: new Date('2026-06-01T10:00:00.300Z') }), // imported for 1 January, drunk in the year
      drunk(newYork, midnight('2026-03-01')),                       // imported for 1 March
      drunk(newYork, new Date('2027-01-01T03:00:00.500Z')),         // logged at 22:00 on New Year's Eve: 2026
      drunk(newYork, midnight('2027-01-01')),                       // imported for 1 January 2027: 2027
      drunk(newYork, midnight('2025-12-31'), { createdAt: new Date('2026-06-01T10:00:01.300Z') }), // a history logged in 2026 for 2025
      inCellar(newYork, midnight('2026-01-01')),                    // an imported adding day: 2026
      inCellar(newYork, new Date('2027-01-01T02:00:00.200Z')),      // added at 21:00 on New Year's Eve: 2026
      inCellar(newYork, midnight('2027-01-01')),                    // an imported adding day: 2027
      inCellar(newYork, new Date('2026-04-04T14:00:00.100Z'), { status: 'ordered' }), // still on its way
    ]);
  }, 60000);

  afterAll(async () => {
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }, 60000);

  const yearOf = async (who, year, timeZone) => {
    const res = await computeYearInWine({ userId: who.user, year, timeZone, now: NOW });
    expect(res.ok).toBe(true);
    return res.year;
  };
  const months = (list) => list.map((n, i) => (n ? `${i + 1}:${n}` : null)).filter(Boolean);

  test('Auckland: a New Year\'s Eve bottle stays in its year, a bottle logged after midnight is next year\'s', async () => {
    const y2026 = await yearOf(auckland, 2026, 'Pacific/Auckland');
    expect(y2026.opened.total).toBe(2);
    expect(months(y2026.drankByMonth)).toEqual(['1:1', '12:1']);

    const y2025 = await yearOf(auckland, 2025, 'Pacific/Auckland');
    expect(y2025.opened.total).toBe(1);
    expect(months(y2025.drankByMonth)).toEqual(['12:1']);
  });

  test('New York: a day imported for the 1st stays in its own month and year', async () => {
    const y2026 = await yearOf(newYork, 2026, 'America/New_York');
    expect(y2026.opened.total).toBe(3);
    expect(months(y2026.drankByMonth)).toEqual(['1:1', '3:1', '12:1']);
  });

  test('New York: what came in counts days and moments alike, without orders and without an older history', async () => {
    const y2026 = await yearOf(newYork, 2026, 'America/New_York');
    // The bottle imported and drunk in the year, and the two that are still there.
    expect(y2026.added).toEqual({ total: 3, stillInCellar: 2, net: 0 });
  });

  test('without a time zone the year is the UTC year', async () => {
    const y2026 = await yearOf(auckland, 2026, undefined);
    // The two days in 2026 UTC: New Year's Eve at noon, and the moment at 11:30 on 31 December.
    expect(y2026.opened.total).toBe(2);
    expect(months(y2026.drankByMonth)).toEqual(['12:2']);
  });
});
