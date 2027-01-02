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
const { stopsFor } = require('../services/bottlePrice');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_bottle_price'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/bottlePrice.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

describeWithMongo('prices in several currencies (real MongoDB)', () => {
  const oid = () => new mongoose.Types.ObjectId();
  const [ANNA, BEN, HOME, EURO_ONLY, DRUNK, ODD, FOREIGN, GONE] = Array.from({ length: 8 }, oid);
  let server; let base; let tool;

  // In USD at the rate of its price day: Old 40, Krona 20, Franc 33.33, Euro 62.50, Dollar 100.
  // Today's rate would make Old 20, the same as Krona: its day decides.
  const PAID = {
    Krona: [200, 'SEK'], Old: [200, 'SEK', '2020-01-10'], Franc: [30, 'CHF'], Euro: [50, 'EUR'], Dollar: [100, 'USD'], Unpriced: [undefined, 'EUR'],
  };
  const CHEAPEST_FIRST = ['Unpriced', 'Krona', 'Franc', 'Old', 'Euro', 'Dollar'];

  const fetchAs = (path, user = ANNA) => fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${jwt.sign({ id: String(user), roles: ['user'] }, process.env.JWT_SECRET)}` } });
  const get = async (path) => {
    const res = await fetchAs(path);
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
    const shared = [{ user: ANNA, role: 'viewer' }];
    await db.collection('cellars').insertMany([[HOME, ANNA], [EURO_ONLY, BEN, shared], [DRUNK, BEN, shared], [ODD, BEN, shared], [FOREIGN, BEN], [GONE, ANNA, [], new Date()]]
      .map(([_id, user, members = [], deletedAt = null], i) => ({ _id, user, name: `Cellar ${i}`, members, deletedAt })));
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
      // No rate for the yen, a bottle given away, and two that are not in the cellar.
      ...[[20, 'EUR'], [30, 'EUR'], [5000, 'JPY'], [0, 'EUR']].map((paid) => bottle(ODD, BEN, 'Uno', paid)),
      bottle(ODD, BEN, 'Due', [900, 'EUR'], { status: 'drank' }), bottle(ODD, BEN, 'Due', [1, 'EUR'], { status: 'ordered' }),
      bottle(FOREIGN, BEN, 'Uno', [7, 'EUR']), bottle(FOREIGN, BEN, 'Due', [7000, 'EUR']), bottle(GONE, ANNA, 'Uno', [3, 'EUR']),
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

    test('"include bottles without a price" keeps them beside a range, and does nothing without one', async () => {
      expect(names(await get(path('sort=price&minPrice=40&includeUnpriced=1')))).toEqual(['Unpriced', 'Euro', 'Dollar']);
      expect(names(await get(path('sort=price&maxPrice=16&includeUnpriced=1')))).toEqual(['Unpriced', 'Krona']);
      // Straight after: an answer kept for the one must not serve the other.
      for (const off of ['', '&includeUnpriced=', '&includeUnpriced=0', '&includeUnpriced[$ne]=1']) {
        expect(names(await get(path(`sort=price&minPrice=40${off}`)))).toEqual(['Euro', 'Dollar']);
      }
      expect(names(await get(path('sort=price&includeUnpriced=1')))).toEqual(CHEAPEST_FIRST);
    });

    test.each(['EUR', 'SEK', 'USD'])('the first and the last stop of the slider, in %s, keep every bottle with a price', async (currency) => {
      const { stops } = await get(`/api/cellars/multi/price-stops?cellars=${HOME}&priceCurrency=${currency}`);
      const ends = `minPrice=${stops[0]}&maxPrice=${stops[stops.length - 1]}&priceCurrency=${currency}`;
      expect(names(await get(path(`sort=price&${ends}`)))).toEqual(CHEAPEST_FIRST.slice(1));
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

  describe('the stops of the price slider (GET /api/cellars/multi/price-stops)', () => {
    const stops = (cellars, currency = 'EUR') => get(`/api/cellars/multi/price-stops?cellars=${cellars}&priceCurrency=${currency}`);

    test('are the prices of the cellar in the currency asked for, in whole units, with how many bottles have none', async () => {
      // In EUR: 16, 26.67, 32, 50, 80.
      expect(await stops(HOME)).toEqual({ stops: stopsFor([16, 26.67, 32, 50, 80]), lowest: 16, highest: 80, unpriced: 1, currency: 'EUR' });
      // In SEK: 200 twice, 333.33, 625, 1000.
      expect(await stops(HOME, 'SEK')).toEqual({ stops: stopsFor([200, 333.33, 625, 1000]), lowest: 200, highest: 1000, unpriced: 1, currency: 'SEK' });
    });

    test('a handle drawn all the way over to the other end still finds the dearest or the cheapest bottle', async () => {
      // 7 and 7,000 EUR, in CHF: the last stop is above what the dearest bottle cost, the first below the cheapest.
      const asBen = async (path) => (await fetchAs(path, BEN)).json();
      const ends = await asBen(`/api/cellars/multi/price-stops?cellars=${FOREIGN}&priceCurrency=CHF`);
      expect(ends).toEqual({ stops: stopsFor([7.88, 7875]), lowest: 7.88, highest: 7875, unpriced: 0, currency: 'CHF' });
      const found = async (q) => names(await asBen(`/api/cellars/${FOREIGN}?priceCurrency=CHF&${q}`));
      expect(await found(`minPrice=${ends.highest}`)).toEqual(['Due']);
      expect(await found(`maxPrice=${ends.lowest}`)).toEqual(['Uno']);
    });

    test('have no lowest and no highest price in a cellar without a price', async () => {
      // Without a rate for the pound no price can be compared.
      expect(await stops(EURO_ONLY, 'GBP')).toEqual({ stops: [], lowest: null, highest: null, unpriced: 2, currency: 'GBP' });
    });

    test('are in the member\'s own currency when none is named', async () => {
      expect(await get(`/api/cellars/multi/price-stops?cellars=${HOME}`)).toEqual(await stops(HOME));
    });

    test('count a price without a rate, and a bottle given away, as no price, and read only what is in the cellar', async () => {
      expect(await stops(ODD)).toEqual({ stops: stopsFor([20, 30]), lowest: 20, highest: 30, unpriced: 2, currency: 'EUR' });
      // The same bottles the filter leaves out, and the switch brings back.
      const total = async (q) => (await get(`/api/cellars/${ODD}?minPrice=20&maxPrice=30&priceCurrency=EUR${q}`)).bottles.total;
      expect([await total(''), await total('&includeUnpriced=1')]).toEqual([2, 4]);
    });

    test('cover several cellars together, also one shared with the member', async () => {
      const both = stopsFor([9, 16, 26.67, 32, 40, 50, 80]);
      expect((await stops(`${HOME},${EURO_ONLY}`)).stops).toEqual(both);
      expect((await stops(`${HOME}&cellars=${EURO_ONLY}`)).stops).toEqual(both);
    });

    test('leave out a cellar the member cannot read, as the list of several cellars does', async () => {
      for (const other of [FOREIGN, GONE, oid(), 'junk']) expect(await stops(`${HOME},${other}`)).toEqual(await stops(HOME));
      const status = async (path, user) => (await fetchAs(path, user)).status;
      for (const route of ['price-stops', 'bottles', 'history']) {
        for (const other of [FOREIGN, GONE, oid()]) expect(await status(`/api/cellars/multi/${route}?cellars=${other}`)).toBe(403);
        // A value that cannot be made a text is no cellar, and no server error.
        for (const none of ['', '?cellars=', '?cellars=junk', '?cellars[toString]=x', `?cellars[toString]=${HOME}`]) expect(await status(`/api/cellars/multi/${route}${none}`)).toBe(400);
        expect(await status(`/api/cellars/multi/${route}?cellars=${HOME}`, BEN)).toBe(403);
      }
    });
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

    test('keeps the bottles without a price when asked to, and then does not say they are left out', async () => {
      const range = { min_price: 40, currency: 'EUR', include_unpriced: true };
      expect(await found(range)).toEqual(['Dollar', 'Euro', 'Unpriced']);
      expect(await found({ ...range, query: 'unpriced' })).toEqual(['Unpriced']);
      expect(await found({ ...range, reserved: 'exclude' })).toEqual(['Dollar', 'Euro', 'Unpriced']);
      const answer = await ask('search_bottles', { status: 'active', limit: 20, offset: 0, ...range });
      expect(JSON.stringify(answer.warnings || [])).not.toMatch(/without a price/);
    });

    test('says that bottles without a price are left out, and refuses a currency it does not know', async () => {
      const args = { status: 'active', limit: 20, offset: 0, min_price: 1 };
      expect((await ask('search_bottles', args)).warnings.join(' ')).toMatch(/without a price are left out/);
      expect(JSON.stringify(await ask('search_bottles', { ...args, currency: 'XYZ' }))).toMatch(/Unsupported currency/);
    });
  });
});
