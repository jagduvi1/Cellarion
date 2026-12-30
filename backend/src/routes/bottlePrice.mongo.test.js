/**
 * What was paid for bottles in several currencies, as the member's lists filter
 * and order it: the real routes and the MCP tools against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * Every list has a path of its own to its bottles (an aggregation, a find with
 * a sort, the search, the history, the assistant's tool), and MongoDB orders a
 * price as a bare number. One path that is forgotten puts 200 kronor above 50
 * euro again, on that page only. So each path answers the same question here.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_bottle_price`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bottle-price-suite-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'bottle-price-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';

// The Meilisearch client is ESM-only (Jest cannot load it); cellar search does not use it.
jest.mock('meilisearch', () => ({ Meilisearch: class { index() { return {}; } health() { return Promise.reject(new Error('no search in this test')); } } }));

const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_bottle_price'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/bottlePrice.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

describeWithMongo('prices in several currencies (real MongoDB)', () => {
  const oid = () => new mongoose.Types.ObjectId();
  const [ANNA, BEN, HOME, EURO_ONLY, DRUNK] = Array.from({ length: 5 }, oid);
  let server; let base; let tool;

  // In USD at the rate of its price day: Old 40, Krona 20, Franc 33.33, Euro 62.50, Dollar 100.
  // Today's rate would make Old 20, the same as Krona: its day decides.
  const PAID = {
    Krona: [200, 'SEK'], Old: [200, 'SEK', '2020-01-10'], Franc: [30, 'CHF'], Euro: [50, 'EUR'], Dollar: [100, 'USD'], Unpriced: [undefined, 'EUR'],
  };
  const CHEAPEST_FIRST = ['Unpriced', 'Krona', 'Franc', 'Old', 'Euro', 'Dollar'];

  const get = async (path) => {
    const res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${jwt.sign({ id: String(ANNA), roles: ['user'] }, process.env.JWT_SECRET)}` } });
    expect(res.status).toBe(200);
    return res.json();
  };
  const nameOf = (b) => b.wineDefinition?.name || b.wine?.name;
  /** The wines of a list's answer in order, cards or bottles. */
  const names = (body) => (body.bottles.items || body.bottles).flatMap((i) => i.bottles || [i]).map(nameOf);
  const ask = async (name, args) => {
    const user = { id: String(ANNA), roles: ['user'] };
    return JSON.parse((await tool(name).handler(args, { user, scopes: ['read'], req: { user, headers: {}, ip: '127.0.0.1', get: () => undefined } })).content[0].text);
  };

  // Every way a list of bottles in the cellar is read.
  const LISTS = {
    'the cellar page': (q) => `/api/cellars/${HOME}?group=1&${q}`,
    'the cellar without cards': (q) => `/api/cellars/${HOME}?${q}`,
    'the cellar page with a wine filter': (q) => `/api/cellars/${HOME}?group=1&type=red&${q}`,
    'the cellar page with a rating range': (q) => `/api/cellars/${HOME}?group=1&minRating=1&${q}`,
    'several cellars together': (q) => `/api/cellars/multi/bottles?cellars=${HOME}&group=1&${q}`,
    'several cellars with a wine filter': (q) => `/api/cellars/multi/bottles?cellars=${HOME}&type=red&${q}`,
    'all bottles (GET /api/bottles)': (q) => `/api/bottles?${q}`,
  };

  beforeAll(async () => {
    await mongoose.connect(URI);
    if (!mongoose.connection.db.databaseName.startsWith('cellarion_contract')) throw new Error('refusing to use a database not named cellarion_contract*');
    await mongoose.connection.dropDatabase();
    const app = express();
    app.use(express.json());
    app.use('/api/cellars', require('./cellars'));
    app.use('/api/bottles', require('./bottles'));
    const { allTools } = require('../mcp/registry');
    require('../mcp/tools');
    tool = (name) => allTools().find((t) => t.name === name);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;

    const db = mongoose.connection.db;
    const italy = oid();
    const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    await db.collection('users').insertMany([[ANNA, 'anna'], [BEN, 'ben']].map(([_id, username]) => ({ _id, username, email: `${username}@example.org`, roles: ['user'], preferences: { currency: 'EUR' } })));
    await db.collection('countries').insertOne({ _id: italy, name: 'Italy', normalizedName: 'italy' });
    await db.collection('cellars').insertMany([[HOME, ANNA], [EURO_ONLY, BEN], [DRUNK, BEN]].map(([_id, user], i) => ({ _id, user, name: `Cellar ${i}`, members: i ? [{ user: ANNA, role: 'viewer' }] : [], deletedAt: null })));
    // Yesterday and tomorrow too: a run over midnight asks for no rates of its own.
    const rates = { USD: 1, EUR: 0.8, SEK: 10, CHF: 0.9 };
    await db.collection('exchangeratesnapshots').insertMany([
      ...[-1, 0, 1].map((n) => ({ date: day(n), rates, fetchedAt: new Date() })),
      { date: '2020-01-10', rates: { ...rates, SEK: 5 }, fetchedAt: new Date() },
    ]);
    const wines = Object.fromEntries([...Object.keys(PAID), 'Uno', 'Due'].map((name) => [name, oid()]));
    await db.collection('winedefinitions').insertMany(Object.entries(wines).map(([name, _id]) => ({ _id, name, producer: 'Cantina Esempio', type: 'red', country: italy, normalizedKey: name.toLowerCase(), createdBy: ANNA })));
    let at = 0;
    const bottle = (cellar, user, name, [price, currency, paidOn], over = {}) => ({
      _id: oid(), user, cellar, wineDefinition: wines[name], vintage: '2019', bottleSize: '750ml', status: 'active', rating: 4, ratingScale: '5',
      ...(price === undefined ? {} : { price }), currency, ...(paidOn ? { purchaseDate: new Date(paidOn) } : {}), createdAt: new Date(Date.UTC(2026, 0, 1, 0, at++)), ...over,
    });
    await db.collection('bottles').insertMany([
      ...Object.entries(PAID).map(([name, paid]) => bottle(HOME, ANNA, name, paid)),
      bottle(EURO_ONLY, BEN, 'Uno', [40, 'EUR']), bottle(EURO_ONLY, BEN, 'Due', [9, 'EUR']),
      ...Object.entries(PAID).map(([name, paid]) => bottle(DRUNK, BEN, name, paid, { status: 'drank', consumedReason: 'drank', consumedAt: new Date('2026-01-05') })),
    ]);
  });
  afterAll(async () => {
    if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  describe.each(Object.entries(LISTS))('%s', (_name, path) => {
    test('orders by what was paid, not by the bare number', async () => {
      expect(names(await get(path('sort=price')))).toEqual(CHEAPEST_FIRST);
      expect(names(await get(path('sort=-price')))).toEqual([...CHEAPEST_FIRST].reverse());
    });

    test('pages through that order without a gap', async () => {
      const pages = [];
      for (const skip of [0, 2, 4]) pages.push(...names(await get(path(`sort=price&limit=2&skip=${skip}`))));
      expect(pages).toEqual(CHEAPEST_FIRST);
    });

    test('a range takes both bounds, converts, and leaves out what has no price', async () => {
      // In EUR: Krona 16, Franc 26.67, Old 32, Euro 50, Dollar 80.
      expect(names(await get(path('sort=price&minPrice=26.67&maxPrice=50&priceCurrency=EUR')))).toEqual(['Franc', 'Old', 'Euro']);
      expect(names(await get(path('sort=price&minPrice=500&priceCurrency=SEK')))).toEqual(['Euro', 'Dollar']);
      expect(names(await get(path('sort=price&maxPrice=16&priceCurrency=EUR')))).toEqual(['Krona']);
    });

    test('without a currency the range is in the one the member chose', async () => {
      expect(names(await get(path('sort=price&minPrice=40')))).toEqual(['Euro', 'Dollar']);
    });

    test('a bound that is no amount is no bound', async () => {
      for (const q of ['minPrice=', 'minPrice=abc', 'maxPrice=-5', 'minPrice[$gt]=1']) {
        expect(names(await get(path(`sort=price&${q}`)))).toEqual(CHEAPEST_FIRST);
      }
    });
  });

  test('the totals and the counts beside the filters are of the bottles in the range', async () => {
    const { bottles, facets, baseFacets } = await get(`/api/cellars/${HOME}?group=1&minPrice=40`);
    expect(bottles).toMatchObject({ total: 2, bottleTotal: 2 });
    expect(facets.type).toEqual({ red: 2 });
    expect(baseFacets.type).toEqual({ red: 6 }); // what can be chosen stays the whole cellar
  });

  test('a cellar in one currency is ordered as it is', async () => {
    expect(names(await get(`/api/cellars/${EURO_ONLY}?group=1&sort=price`))).toEqual(['Due', 'Uno']);
    expect(names(await get(`/api/cellars/${EURO_ONLY}?group=1&sort=-price`))).toEqual(['Uno', 'Due']);
  });

  test('the history orders by what was paid', async () => {
    const history = async (sort) => names(await get(`/api/cellars/${DRUNK}/history?limit=20&sort=${sort}`));
    expect(await history('price')).toEqual(CHEAPEST_FIRST);
    expect(await history('-price')).toEqual([...CHEAPEST_FIRST].reverse());
  });

  describe('the assistant (search_bottles)', () => {
    const found = async (args) => (await ask('search_bottles', { status: 'active', limit: 20, offset: 0, ...args })).data.map(nameOf).sort();

    test('finds the bottles in a range, alone, with a text and with "not reserved"', async () => {
      const range = { min_price: 26, max_price: 50, currency: 'EUR' };
      expect(await found(range)).toEqual(['Euro', 'Franc', 'Old']);
      expect(await found({ ...range, query: 'franc' })).toEqual(['Franc']);
      expect(await found({ ...range, reserved: 'exclude' })).toEqual(['Euro', 'Franc', 'Old']);
      expect(await found({ min_price: 40 })).toEqual(['Dollar', 'Euro']); // the member's own currency
    });

    test('says that bottles without a price are left out, and refuses a currency it does not know', async () => {
      const args = { status: 'active', limit: 20, offset: 0, min_price: 1 };
      expect((await ask('search_bottles', args)).warnings.join(' ')).toMatch(/without a price are left out/);
      expect(JSON.stringify(await ask('search_bottles', { ...args, currency: 'XYZ' }))).toMatch(/Unsupported currency/);
    });
  });
});
