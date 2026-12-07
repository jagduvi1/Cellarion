/**
 * GET /api/wishlist — the search box and the type filter, through the real
 * router against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * The search runs on the joined wine inside one aggregation ($lookup of the
 * wine, its country, region and grapes), so only a real database shows what a
 * member's words find. The search reads the wine's name and producer, its
 * country, region and grapes, and the member's own notes and shop link; the
 * type filter reads the stored type code, and a drink that is not wine is
 * Other, never the type it was typed with. An item missing any of those
 * fields is still found by the others.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_wishlist`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wishlist-search-'.repeat(3);

jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/indexNow', () => ({ submitUrls: jest.fn() }));
jest.mock('../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches it.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const express = require('express');
const http = require('http');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { assertContractDb } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_wishlist'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/wishlist.search.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

const id = () => new mongoose.Types.ObjectId();
const ME = id();
const SOMEONE_ELSE = id();

// Raw documents: only the fields the list reads, and the missing ones really
// missing (no schema defaults). Each still carries the keys of its unique
// indexes (normalizedName, normalizedKey): the models build those indexes
// once connected, possibly before these inserts.
const country = { france: { _id: id(), name: 'France' }, spain: { _id: id(), name: 'Spain' } };
const region = {
  rhone: { _id: id(), name: 'Rhône Valley', normalizedName: 'rhone valley', country: country.france._id },
  rioja: { _id: id(), name: 'Rioja', normalizedName: 'rioja', country: country.spain._id },
};
const grape = {
  syrah: { _id: id(), name: 'Syrah', normalizedName: 'syrah' },
  tempranillo: { _id: id(), name: 'Tempranillo', normalizedName: 'tempranillo' },
  chardonnay: { _id: id(), name: 'Chardonnay', normalizedName: 'chardonnay' },
};

const wine = {
  hermitage: { _id: id(), normalizedKey: 'wishlist-search-1', name: 'Les Granits', producer: 'Chapoutier', type: 'red', country: country.france._id, region: region.rhone._id, grapes: [grape.syrah._id] },
  rioja: { _id: id(), normalizedKey: 'wishlist-search-2', name: 'Gran Reserva', producer: 'López de Heredia', type: 'red', country: country.spain._id, region: region.rioja._id, grapes: [grape.tempranillo._id] },
  brut: { _id: id(), normalizedKey: 'wishlist-search-3', name: 'Brut Nature', producer: 'Maison Exemple', type: 'sparkling', colour: 'rosé', country: country.france._id, grapes: [grape.chardonnay._id] },
  pink: { _id: id(), normalizedKey: 'wishlist-search-4', name: 'Pink Example', producer: 'Domaine Exemple', type: 'rosé', country: country.france._id },
  // A drink that is not wine, still carrying the type it was typed with.
  cider: { _id: id(), normalizedKey: 'wishlist-search-5', name: 'Cidre Bouché', producer: 'Ferme Exemple', type: 'red', nonWine: true },
  // No type, no place, no grapes.
  bare: { _id: id(), normalizedKey: 'wishlist-search-6', name: 'Mystery Bottle', producer: 'Somebody' },
};

let n = 0;
const item = (user, w, extra = {}) => {
  n += 1;
  return { _id: id(), user, wineDefinition: w._id, status: 'wanted', priority: 'medium', createdAt: new Date(Date.UTC(2026, 0, n)), ...extra };
};
const items = [
  item(ME, wine.hermitage, { notes: 'Tasted at the Lyon fair', shopUrl: 'https://www.bottleshop.example/granits' }),
  item(ME, wine.rioja),
  item(ME, wine.brut, { notes: 'For New Year' }),
  item(ME, wine.pink, { shopUrl: 'https://other-store.example/pink' }),
  item(ME, wine.cider),
  item(ME, wine.bare),
  // Matches nearly every search below, and is never the member's.
  item(SOMEONE_ELSE, wine.hermitage, { notes: 'Lyon New Year bottleshop', shopUrl: 'https://www.bottleshop.example/x' }),
];

describeWithMongo('wishlist search and type filter (real MongoDB)', () => {
  let server; let base;
  const token = jwt.sign({ id: String(ME), roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    const db = mongoose.connection.db;
    await db.collection('countries').insertMany(Object.values(country));
    await db.collection('regions').insertMany(Object.values(region));
    await db.collection('grapes').insertMany(Object.values(grape));
    await db.collection('winedefinitions').insertMany(Object.values(wine));
    await db.collection('wishlistitems').insertMany(items);

    const app = express();
    app.use('/api/wishlist', require('./wishlist'));
    server = http.createServer(app).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  }, 180000);

  afterAll(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  const list = async (query) => {
    const res = await fetch(`${base}/api/wishlist?${new URLSearchParams({ status: 'all', ...query })}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = await res.json();
    return { status: res.status, body };
  };
  const names = async (query) => {
    const { status, body } = await list(query);
    expect(status).toBe(200);
    expect(body.total).toBe(body.items.length);
    expect(body.items.every((it) => String(it.user) === String(ME))).toBe(true);
    return body.items.map((it) => it.wineDefinition.name).sort();
  };

  test('the search still finds the wine name and the producer', async () => {
    expect(await names({ search: 'granits' })).toEqual(['Les Granits']);
    expect(await names({ search: 'LÓPEZ' })).toEqual(['Gran Reserva']);
  });

  test('the search finds the shop link', async () => {
    expect(await names({ search: 'bottleshop' })).toEqual(['Les Granits']);
    expect(await names({ search: 'other-store.example' })).toEqual(['Pink Example']);
  });

  test('the search finds the member\'s notes, whatever the case', async () => {
    expect(await names({ search: 'lyon' })).toEqual(['Les Granits']);
    expect(await names({ search: 'new year' })).toEqual(['Brut Nature']);
  });

  test('the search finds the country', async () => {
    expect(await names({ search: 'spain' })).toEqual(['Gran Reserva']);
    expect(await names({ search: 'France' })).toEqual(['Brut Nature', 'Les Granits', 'Pink Example']);
  });

  test('the search finds the region', async () => {
    expect(await names({ search: 'rhône valley' })).toEqual(['Les Granits']);
    expect(await names({ search: 'rioja' })).toEqual(['Gran Reserva']);
  });

  test('the search finds a grape', async () => {
    expect(await names({ search: 'tempranillo' })).toEqual(['Gran Reserva']);
    expect(await names({ search: 'syrah' })).toEqual(['Les Granits']);
    expect(await names({ search: 'chardonnay' })).toEqual(['Brut Nature']);
  });

  test('an item missing notes, link, place, grapes or type is still found by what it has', async () => {
    expect(await names({ search: 'mystery' })).toEqual(['Mystery Bottle']);
    expect(await names({ search: 'somebody' })).toEqual(['Mystery Bottle']);
  });

  test('the typed words are text, never a pattern', async () => {
    expect(await names({ search: '.*' })).toEqual([]);
    expect(await names({ search: 'zzz-nothing' })).toEqual([]);
  });

  test('the type filter reads the stored type', async () => {
    expect(await names({ type: 'red' })).toEqual(['Gran Reserva', 'Les Granits']);
    expect(await names({ type: 'rosé' })).toEqual(['Pink Example']);
    expect(await names({ type: 'sparkling' })).toEqual(['Brut Nature']);
    expect(await names({ type: 'white' })).toEqual([]);
  });

  test('a drink that is not wine is Other, never the type it was typed with', async () => {
    expect(await names({ type: 'other' })).toEqual(['Cidre Bouché']);
    expect(await names({ type: 'red' })).not.toContain('Cidre Bouché');
  });

  test('the type filter and the search go together', async () => {
    expect(await names({ type: 'red', search: 'france' })).toEqual(['Les Granits']);
    expect(await names({ type: 'sparkling', search: 'new year' })).toEqual(['Brut Nature']);
    expect(await names({ type: 'rosé', search: 'lyon' })).toEqual([]);
  });

  test('the type filter keeps the status tab and pagination', async () => {
    await mongoose.connection.db.collection('wishlistitems').updateOne({ _id: items[1]._id }, { $set: { status: 'bought' } });
    try {
      expect(await names({ type: 'red', status: 'wanted' })).toEqual(['Les Granits']);
      const { body } = await list({ type: 'red', limit: '1', skip: '1' });
      expect([body.total, body.items.length, body.skip]).toEqual([2, 1, 1]);
    } finally {
      await mongoose.connection.db.collection('wishlistitems').updateOne({ _id: items[1]._id }, { $set: { status: 'wanted' } });
    }
  });

  test('an unknown type is refused, and a type sent as an object is ignored', async () => {
    const refused = await list({ type: 'red wine' });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('Invalid type filter');

    const res = await fetch(`${base}/api/wishlist?status=all&type[$ne]=red&search[$gt]=`, { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    expect((await res.json()).total).toBe(6);
  });
});
