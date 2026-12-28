/**
 * One price in one currency, whoever reads it: what the editor's picker offers
 * for a wine is what the menu prints for it while it has no price of its own.
 * And a list whose symbol says another currency than the one stored
 * (services/wineListCurrency) — with the real routes on a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A wine bought for 300 SEK was offered as 300 to a list in euros, which then
 * printed €300. The conversion is a sum over an aggregation, by the currency
 * stored on each bottle and on the list, so only real rows show both ends.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_winelistcurrency`, dropped before and after. Skipped
 * without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wine-list-currency-'.repeat(3);

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_winelistcurrency'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/wineLists.currency.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

jest.setTimeout(60000);

const oid = () => new mongoose.Types.ObjectId();
const [OWNER, CELLAR] = [oid(), oid()];
const [ALDER, BIRCH, CEDAR] = [oid(), oid(), oid()];
const today = () => new Date().toISOString().slice(0, 10);

describeWithMongo('the currency of a wine list (real MongoDB)', () => {
  let Models; let matchCurrencyToSymbol; let server; let baseUrl;

  const get = async (url) => {
    const headers = { Authorization: `Bearer ${jwt.sign({ id: String(OWNER), roles: ['user'] }, process.env.JWT_SECRET)}` };
    const res = await fetch(`${baseUrl}/api/wine-lists${url}`, { headers });
    expect(res.status).toBe(200);
    return res.json();
  };
  const entry = (wine) => ({ wine, vintage: '2019', bottleSize: '750ml', listPrice: null, byGlass: false });
  const newList = async (layout, over = {}) => {
    const made = {
      _id: oid(), cellar: CELLAR, user: OWNER, name: 'Spring menu', language: 'en', structureMode: 'auto', isPublished: true,
      shareToken: `token-${oid()}`, autoGrouping: { groupBy: 'type', levels: ['type'], withinGroup: 'name' },
      autoGroupEntries: [ALDER, BIRCH, CEDAR].map(entry),
      sections: [], layout, branding: {}, createdAt: new Date(), updatedAt: new Date('2026-01-02'), __v: 3, ...over,
    };
    await Models.WineList.collection.insertOne(made);
    return made;
  };
  /** What the picker offers, by wine; `query` is what the editor adds to the address. */
  const offered = async (query) => Object.fromEntries((await get(`/cellar-wines?cellar=${CELLAR}${query}`)).map((w) => [w.wine.name, w.avgPrice]));
  /** What guests read, by wine. */
  const printed = async ({ shareToken }) => Object.fromEntries(
    (await get(`/public/${shareToken}`)).sections.flatMap((s) => s.wines).map((w) => [w.name, w.price]));
  const stored = ({ _id }) => Models.WineList.collection.findOne({ _id });

  beforeAll(async () => {
    await mongoose.connect(URI, { autoIndex: false });
    if (!mongoose.connection.db.databaseName.startsWith('cellarion_contract')) throw new Error('refusing to use a database not named cellarion_contract*');
    await mongoose.connection.db.dropDatabase();
    Models = Object.fromEntries(['WineList', 'Cellar', 'Bottle', 'User', 'WineDefinition', 'Country', 'ExchangeRateSnapshot'].map((name) => [name, require(`../models/${name}`)]));
    ({ matchCurrencyToSymbol } = require('../services/wineListCurrency'));
    const app = express();
    app.use(express.json());
    app.use('/api/wine-lists/public', require('./wineListPublic'));
    app.use('/api/wine-lists', require('./wineLists'));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  }, 120000);

  afterAll(async () => {
    if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }, 60000);

  beforeEach(async () => {
    await Promise.all(Object.values(Models).map((m) => m.collection.deleteMany({})));
    const italy = oid();
    await Models.Country.collection.insertOne({ _id: italy, name: 'Italy', normalizedName: 'italy' });
    await Models.User.collection.insertOne({ _id: OWNER, username: 'olivia', email: 'olivia@example.com', roles: ['user'] });
    await Models.Cellar.collection.insertOne({ _id: CELLAR, name: 'Cedar room', user: OWNER, members: [], deletedAt: null, __v: 0 });
    await Models.WineDefinition.collection.insertMany([[ALDER, 'Alder'], [BIRCH, 'Birch'], [CEDAR, 'Cedar']]
      .map(([_id, name]) => ({ _id, name, type: 'red', country: italy, normalizedKey: name.toLowerCase() })));
    const bottle = (wine, price, currency) => ({ _id: oid(), user: OWNER, cellar: CELLAR, wineDefinition: wine, vintage: '2019', bottleSize: '750ml', status: 'active', price, currency, createdAt: new Date() });
    await Models.Bottle.collection.insertMany([
      bottle(ALDER, 300, 'SEK'), // one other currency
      bottle(BIRCH, 20, 'EUR'), bottle(BIRCH, 400, 'SEK'), // two
      bottle(CEDAR, 50, 'XXX'), // one without a rate
    ]);
    // For yesterday and tomorrow too: a run over midnight asks for no rates of its own.
    const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    await Models.ExchangeRateSnapshot.collection.insertMany([-1, 0, 1].map((n) => ({ date: day(n), rates: { USD: 1, EUR: 0.5, SEK: 5, GBP: 0.25 }, fetchedAt: new Date() })));
    expect(await Models.ExchangeRateSnapshot.countDocuments({ date: today() })).toBe(1);
  });

  test.each([
    ['EUR', '€', { Alder: 30, Birch: 30, Cedar: null }],
    ['SEK', 'kr', { Alder: 300, Birch: 300, Cedar: null }],
    ['USD', '$', { Alder: 60, Birch: 60, Cedar: null }],
  ])('a list in %s: the picker offers what the menu prints', async (currency, currencySymbol, prices) => {
    const list = await newList({ currency, currencySymbol });
    expect(await offered(`&currency=${currency}`)).toEqual(prices);
    expect(await printed(list)).toEqual(prices);
  });

  test('asked without a currency, or with something that is none, it says what each wine was bought for', async () => {
    const asBought = { Alder: 300, Birch: null, Cedar: 50 };
    expect(await offered('')).toEqual(asBought);
    expect(await offered('&currency=')).toEqual(asBought);
    expect(await offered('&currency=EUR&currency=SEK')).toEqual(asBought);
  });

  describe('a list whose symbol says another currency than the one stored', () => {
    test('prints pounds beside £ and euros beside € from then on', async () => {
      const pounds = await newList({ currency: 'USD', currencySymbol: '£' });
      const euros = await newList({ currency: 'SEK', currencySymbol: '€' });
      expect(await printed(pounds)).toMatchObject({ Alder: 60 }); // dollars, with a £ in front
      expect(await matchCurrencyToSymbol()).toBe(2);
      expect(await printed(pounds)).toMatchObject({ Alder: 15 });
      expect(await printed(euros)).toMatchObject({ Alder: 30 });
      expect(await matchCurrencyToSymbol()).toBe(0);
    });

    test('nothing else of it changes, its version and date neither', async () => {
      const list = await newList({ currency: 'USD', currencySymbol: '£', hidePrices: true }, { autoGroupEntries: [{ ...entry(ALDER), listPrice: 45 }] });
      await matchCurrencyToSymbol();
      expect(await stored(list)).toEqual({ ...list, layout: { ...list.layout, currency: 'GBP' } });
    });

    test('a symbol of several countries says nothing, and a list that fits is left alone', async () => {
      const lists = [];
      for (const [currency, currencySymbol] of [['CAD', '$'], ['SEK', '$'], ['EUR', 'kr'], ['JPY', '¥'], ['EUR', '€'], ['GBP', '£'], ['CHF', 'Fr.'], ['USD', undefined]]) {
        lists.push(await newList({ currency, ...(currencySymbol ? { currencySymbol } : {}) }));
      }
      expect(await matchCurrencyToSymbol()).toBe(0);
      for (const list of lists) expect(await stored(list)).toEqual(list);
    });
  });
});
