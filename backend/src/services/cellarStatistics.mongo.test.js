/**
 * A cellar's statistics on a REAL MongoDB, with a purchase date MongoDB
 * cannot format.
 *
 * WHY THIS TEST EXISTS:
 * The statistics group bottles by the day their price converts at, made with
 * $dateToString from the purchase date. A purchase date is typed by a member,
 * and a year such as 20244 is a valid Date that $dateToString refuses. Left
 * unguarded, one such bottle fails the whole aggregation, and the cellar page
 * loses its statistics for every member of that cellar. The mocked route
 * suite only pins the query's shape; this one runs it. Such a bottle converts
 * at today's rate, as utils/priceDay gives it on the other pages.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_cellarstats`, dropped before and after. Skipped without it.
 */
const mongoose = require('mongoose');
require('../models/Country');
const Bottle = require('../models/Bottle');
const ExchangeRateSnapshot = require('../models/ExchangeRateSnapshot');
const { computeCellarStatistics } = require('./cellarStatistics');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_cellarstats'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/cellarStatistics.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('cellar statistics (real MongoDB)', () => {
  const cellar = new mongoose.Types.ObjectId();
  const user = new mongoose.Types.ObjectId();
  const inYear = (y) => { const d = new Date(0); d.setUTCFullYear(y, 2, 1); return d; };
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    await mongoose.connect(URI);
    if (!mongoose.connection.db.databaseName.startsWith('cellarion_contract')) throw new Error('refusing to use a database not named cellarion_contract*');
    await mongoose.connection.db.dropDatabase();
    // Today's rates are stored, so nothing is fetched from the rate service.
    await ExchangeRateSnapshot.collection.insertMany([
      { date: '2026-01-15', rates: { USD: 1, EUR: 0.5 } },
      { date: today, rates: { USD: 1, EUR: 0.8 } },
    ]);
    // Raw inserts: the dates a member's typing can leave behind.
    await Bottle.collection.insertMany([
      { cellar, user, vintage: '2015', price: 10, currency: 'EUR', purchaseDate: inYear(20244), priceSetAt: new Date('2026-01-15T10:00:00Z') },
      { cellar, user, vintage: '2016', price: 20, currency: 'EUR', purchaseDate: new Date('2026-01-15T00:00:00Z') },
      { cellar, user, vintage: '2017', price: 5, currency: 'EUR', purchaseDate: inYear(-1) },
      { cellar, user, vintage: '2018', price: 7, currency: 'USD' },
    ]);
  }, 60000);

  afterAll(async () => {
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }, 60000);

  test('a purchase date outside 0000–9999 converts at today\'s rate instead of failing the query', async () => {
    const stats = await computeCellarStatistics(cellar, 'USD');
    expect(stats.totalBottles).toBe(4);
    // 10 EUR and 5 EUR at today's 0.8, 20 EUR at its purchase day's 0.5, 7 USD as is.
    expect(stats.convertedTotal).toBeCloseTo(10 / 0.8 + 20 / 0.5 + 5 / 0.8 + 7, 6);
  });

  test('without a target currency the same bottles count too', async () => {
    const stats = await computeCellarStatistics(cellar);
    expect(stats.totalBottles).toBe(4);
    expect(stats.totalValue).toBe(42);
  });
});
