/**
 * What an add-on reads of a member's own (services/addOnReads, services/addOnTaste) on
 * REAL documents in a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A member ticks "see your cellars" and "see your prices, ratings and notes" apart, and
 * is promised that a summary of their taste names no wine. Whether that holds rests on
 * which rows are read and which of their fields are written out. openapi/contract.test.js
 * holds the answers to the documented keys. Here: whose cellars are in them, also while
 * only the super admin has add-ons, what of other people is left out, and what counts as
 * taste.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_add_on_reads`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'add-on-reads-suite-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'add-on-reads-key-0123456789abcdef';
process.env.FRONTEND_URL = 'https://cellarion.example';

// The Meilisearch client is ESM-only (Jest cannot load it).
jest.mock('meilisearch', () => ({ Meilisearch: class { index() { return {}; } health() { return Promise.reject(new Error('no search in this test')); } } }));

const mongoose = require('mongoose');
const { assertContractDb } = require('../openapi/contract.fixtures');
const featureFlags = require('../config/featureFlags');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_add_on_reads'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/addOnReads.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(60000);

describeWithMongo('what an add-on reads (real MongoDB)', () => {
  const oid = () => new mongoose.Types.ObjectId();
  const [ANNA, BEN] = [oid(), oid()];
  const [HERS, EDITS, VIEWS, OLD, STRANGE] = [oid(), oid(), oid(), oid(), oid()];
  const FRANCE = oid(); const ITALY = oid(); const BORDEAUX = oid(); const MERLOT = oid();
  const db = () => mongoose.connection.db;
  let reads; let tasteOf;

  const wine = (name, over = {}) => ({ _id: oid(), name, producer: `Domaine ${name}`, type: 'red', country: FRANCE, region: BORDEAUX, grapes: [MERLOT], normalizedKey: name.toLowerCase(), createdBy: BEN, ...over });
  const wines = {
    a: wine('Alpha'), b: wine('Beta'), c: wine('Gamma'), white: wine('Delta', { type: 'white', country: ITALY, region: null, grapes: [] }),
    gifted: wine('Gifted', { type: 'rosé' }), seen: wine('Seen', { type: 'sparkling' }), cider: wine('Cider', { type: null, nonWine: true }),
    held: wine('Held', { aiProfile: { body: 'light', heldAt: new Date() } }), waits: wine('Waits', { pendingIdentity: true, createdBy: ANNA }),
  };
  const bottle = (cellar, of, over = {}) => ({ _id: oid(), user: [EDITS, VIEWS].includes(cellar) ? BEN : ANNA, cellar, wineDefinition: of._id, vintage: '2015', bottleSize: '750ml', status: 'active', createdAt: new Date('2025-01-02'), ...over });
  const request = (rights, user = ANNA) => ({ user: { id: String(user) }, apiToken: { scopes: ['identity', ...rights], addOn: { clientId: 'addon_1', name: 'Planner' } } });
  const cellarsOf = async (rights = ['cellar_read']) => (await reads.inventoryFor(request(rights), [])).cellars.map(({ name, role }) => `${name}: ${role}`).sort();

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    reads = require('./addOnReads');
    ({ tasteOf } = require('./addOnTaste'));
    const cellar = (_id, name, user, members = [], over = {}) => ({ _id, name, user, members, deletedAt: null, createdAt: new Date(), ...over });
    await db().collection('users').insertMany([
      { _id: ANNA, username: 'anna', email: 'anna@example.org', preferences: { ratingScale: '5' } }, { _id: BEN, username: 'ben', email: 'ben@example.org' },
    ]);
    await db().collection('cellars').insertMany([
      cellar(HERS, 'Hers', ANNA), cellar(EDITS, 'Edits', BEN, [{ user: ANNA, role: 'editor' }]), cellar(VIEWS, 'Views', BEN, [{ user: ANNA, role: 'viewer' }]),
      cellar(OLD, 'Old', ANNA, [], { deletedAt: new Date() }), cellar(STRANGE, 'Strange', BEN),
    ]);
    await db().collection('countries').insertMany([{ _id: FRANCE, name: 'France', normalizedName: 'france' }, { _id: ITALY, name: 'Italy', normalizedName: 'italy' }]);
    await db().collection('regions').insertOne({ _id: BORDEAUX, name: 'Bordeaux', country: FRANCE, normalizedName: 'bordeaux' });
    await db().collection('grapes').insertOne({ _id: MERLOT, name: 'Merlot', normalizedName: 'merlot' });
    await db().collection('winedefinitions').insertMany(Object.values(wines));
    await db().collection('bottles').insertMany([
      bottle(HERS, wines.a, { rating: 4, ratingScale: '5', price: 30, currency: 'EUR', notes: 'For a birthday', addOn: 'addon_somebody' }), bottle(HERS, wines.a), bottle(HERS, wines.a),
      bottle(HERS, wines.b, { rating: 5, ratingScale: '5' }), bottle(EDITS, wines.c, { rating: 3, ratingScale: '5', notes: 'Written by Ben' }),
      bottle(HERS, wines.white, { status: 'drank', consumedAt: new Date('2025-06-01'), consumedRating: 2, consumedRatingScale: '5', consumedNote: 'Too warm' }),
      bottle(HERS, wines.held), bottle(HERS, wines.waits), bottle(HERS, wines.cider),
      bottle(HERS, wines.gifted, { status: 'gifted', consumedAt: new Date('2025-06-02') }), bottle(VIEWS, wines.seen), bottle(OLD, wines.seen), bottle(STRANGE, wines.seen),
    ]);
    const wish = (user, over) => ({ _id: oid(), user, wineDefinition: wines.a._id, status: 'wanted', priority: 'high', createdAt: new Date('2025-03-01'), updatedAt: new Date(), ...over });
    await db().collection('wishlistitems').insertMany([
      wish(ANNA, { vintage: '2018', notes: 'From Ben', shopUrl: 'https://shop.example/1', addOn: 'addon_somebody' }), wish(ANNA, { wineDefinition: wines.waits._id, createdAt: new Date('2025-04-01') }),
      wish(ANNA, { status: 'bought' }), wish(BEN, { notes: 'Not hers' }),
    ]);
  });
  beforeEach(() => featureFlags.set({ addOns: { state: 'beta' } }));
  afterAll(async () => {
    featureFlags.set({});
    if (mongoose.connection.readyState !== 1) return;
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test('the pictures are the public ones: never a photo the member took, not even the one they chose for the bottle', async () => {
    const photo = (name, over) => ({ _id: oid(), uploadedBy: ANNA, wineDefinition: wines.a._id, vintage: '2015', kind: 'bottle', side: 'front', status: 'approved', visibility: 'private', processedUrl: `/api/uploads/processed/${name}.webp`, createdAt: new Date(), ...over });
    const mine = photo('kitchen');
    const waits = photo('queue', { status: 'processed', visibility: 'public', wineDefinition: wines.b._id });
    const everybodys = photo('published', { uploadedBy: BEN, visibility: 'public' });
    await db().collection('bottleimages').insertMany([mine, waits, everybodys]);
    await db().collection('bottles').updateMany({ cellar: HERS, wineDefinition: wines.a._id }, { $set: { defaultImage: mine._id } });
    const setImage = (of, name) => db().collection('winedefinitions').updateOne({ _id: of._id }, { $set: { image: `/api/uploads/processed/${name}.webp` } });
    await setImage(wines.b, 'registry');
    await setImage(wines.waits, 'kitchen-of-a-waiting-wine');

    const answer = await reads.inventoryFor(request(['cellar_read', 'cellar_details']), []);
    const { bottles } = answer;
    const picturesOf = ({ _id }) => [...new Set(bottles.filter((b) => b.wine === String(_id)).map((b) => b.image))].join();
    expect(picturesOf(wines.a)).toContain('published');
    expect(picturesOf(wines.b)).toContain('registry');
    expect(picturesOf(wines.waits)).toBe('');
    expect(JSON.stringify([answer, await reads.wishlistFor(request(['wishlist_read']))])).not.toMatch(/kitchen|queue/);
  });

  test('the cellars are the ones the member can see; while only the super admin has add-ons, the ones they own', async () => {
    expect(await cellarsOf()).toEqual(['Edits: editor', 'Hers: owner', 'Views: viewer']);
    featureFlags.set({ addOns: { state: 'superadmin' } });
    expect(await cellarsOf()).toEqual(['Hers: owner']);
  });

  test('nothing of what stands behind the details, of other people or of another add-on is in the answer without cellar_details', async () => {
    const plain = JSON.stringify(await reads.inventoryFor(request(['cellar_read']), ['consumed']));
    expect(plain).not.toMatch(/birthday|Written by Ben|Too warm|EUR|addon_somebody|example\.org|"ben"|"anna"/);
    const whole = JSON.stringify(await reads.inventoryFor(request(['cellar_read', 'cellar_details']), ['consumed']));
    for (const told of ['For a birthday', 'Written by Ben', 'Too warm', 'EUR']) expect(whole).toContain(told);
    expect(whole).not.toMatch(/addon_somebody|example\.org|"ben"|"anna"/);
  });

  test('the phase of a wine without a vintage is not told for a bottle whose day of purchase an add-on may have written', async () => {
    const bought = new Date(Date.now() - 400 * 24 * 3600e3);
    const nv = (over) => bottle(HERS, wines.b, { vintage: 'NV', purchaseDate: bought, ...over });
    const rows = [nv(), nv({ addOn: 'addon_1' }), nv({ editedAddOn: 'addon_somebody' }), nv({ vintage: '2015', editedAddOn: 'addon_1' })];
    const profile = (vintage, over) => ({ _id: oid(), wineDefinition: wines.b._id, vintage, status: 'reviewed', ...over });
    await db().collection('winevintageprofiles').insertMany([
      profile('NV', { relative: true, peakFrom: 0, peakUntil: 5 }), profile('2015', { peakFrom: 2016, peakUntil: 2200 }),
    ]);
    await db().collection('bottles').insertMany(rows);
    const { bottles } = await reads.inventoryFor(request(['cellar_read']), []);
    const phases = rows.map((row) => bottles.find((b) => String(b.id) === String(row._id)).maturity);
    expect(phases).toEqual([expect.any(String), null, null, expect.any(String)]);
    await db().collection('bottles').deleteMany({ _id: { $in: rows.map((row) => row._id) } });
    await db().collection('winevintageprofiles').deleteMany({});
  });

  test('the ETag is another one for each kind of answer, and the same for the same', async () => {
    const tag = (rights, include = []) => reads.inventoryTagFor(request(rights), include);
    const tags = [await tag(['cellar_read']), await tag(['cellar_read', 'cellar_details']), await tag(['cellar_read'], ['consumed'])];
    expect(await tag(['cellar_read'])).toBe(tags[0]);
    featureFlags.set({ addOns: { state: 'superadmin' } });
    tags.push(await tag(['cellar_read']));
    expect(new Set(tags).size).toBe(4);
  });

  test('the wishlist is the member\'s own: what they still wish for, the newest first, a waiting wine without a page', async () => {
    const { total, wishes } = await reads.wishlistFor(request(['wishlist_read']));
    expect([total, wishes.map((w) => [w.wine.name, w.vintage, w.notes, w.shopUrl, w.priority])]).toEqual([2, [['Waits', null, null, null, 'high'], ['Alpha', '2018', 'From Ben', 'https://shop.example/1', 'high']]]);
    expect(wishes[0].wine.url).toBeNull();
    expect(JSON.stringify(wishes)).not.toMatch(/addon_somebody|Not hers/);
  });

  test('the taste counts each wine once, also what was drunk and what lies in a cellar they edit, and nothing given away, only seen or no wine', async () => {
    const taste = await tasteOf(String(ANNA));
    expect([taste.wines, taste.ratedWines, taste.ratingScale]).toEqual([6, 4, '5']); // Alpha, Beta, Gamma, Delta, Held, Waits
    expect(taste.types).toEqual([{ name: 'red', wines: 5, percent: 83, averageRating: 4 }, { name: 'white', wines: 1, percent: 17, averageRating: null }]);
    expect(taste.countries.map((c) => [c.name, c.wines])).toEqual([['France', 5], ['Italy', 1]]);
    expect(taste.grapes).toEqual([{ name: 'Merlot', wines: 5, percent: 83, averageRating: 4 }]);
    // A profile that is held back is nobody's to read.
    expect(taste.style.body).toEqual([]);
    expect(await tasteOf(String(oid()))).toMatchObject({ wines: 0, types: [], ratingScale: '5' });
  });
});
