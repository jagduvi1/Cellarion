/**
 * Registry copies on a REAL MongoDB: the registry's slug a copy keeps, and the
 * sitemap's filter that leaves copies out.
 *
 * WHY THIS TEST EXISTS:
 * A copy's public page names the registry's page as canonical by the slug the
 * copy keeps (services/registryCopy), and the install's sitemap leaves copies
 * out with a `$nor` over the "is a copy" filter (routes/sitemap.js). The
 * mocked suites only pin the SHAPE of that filter; this one runs it against
 * real documents, including the keyless ones only a raw insert makes: a wine
 * with no registry fields at all must stay listed, and so must a copy the
 * registry removed. Adoption and refresh run through the real models; only
 * the transport to the registry is a stand-in.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_registrycopy`, dropped before and after. Skipped without it.
 */
jest.mock('./registryBridgeClient', () => ({
  isEnabled: jest.fn(() => true),
  config: jest.fn(() => ({ url: 'https://registry.example' })),
  fetchWine: jest.fn(), search: jest.fn(), changes: jest.fn(), me: jest.fn(),
  forwardCorrection: jest.fn(), forwardValue: jest.fn(), forwardRequest: jest.fn(),
  transportState: jest.fn(() => ({ enabled: true, reason: null })),
}));
// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('./search', () => ({ indexWine: jest.fn().mockResolvedValue(undefined), removeWine: jest.fn() }));
jest.mock('./registryDataOps', () => ({ invalidateVocabCache: jest.fn() }));

const mongoose = require('mongoose');
const client = require('./registryBridgeClient');
const bridge = require('./registryBridge');
const { registryCopyFilter, registryPageUrl } = require('./registryCopy');
const { WINE_FILTER } = require('../routes/sitemap');
const WineDefinition = require('../models/WineDefinition');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_registrycopy'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/registryCopy.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

const USER = new mongoose.Types.ObjectId();
const registryWine = (id, over = {}) => ({
  id, slug: 'bodega-ejemplo-tinto', producer: 'Bodega Ejemplo', name: 'Tinto', type: 'red', appellation: null, classification: null,
  region: null, country: 'Spain', grapes: [], image: null, imageCredit: null, lwin: null,
  profile: null, windows: [], values: [],
  ...over,
});

describeWithMongo('registry copies (real MongoDB)', () => {
  beforeAll(async () => {
    await mongoose.connect(URI);
    if (!mongoose.connection.db.databaseName.startsWith('cellarion_contract')) throw new Error('refusing to use a database not named cellarion_contract*');
    await mongoose.connection.db.dropDatabase();
  }, 60000);

  afterAll(async () => {
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }, 60000);

  beforeEach(() => { jest.clearAllMocks(); bridge._reset(); client.isEnabled.mockReturnValue(true); });

  test('an adopted copy keeps the registry\'s slug, and a refresh after a rename there moves it', async () => {
    const RID = 'c'.repeat(23) + '1';
    client.fetchWine.mockResolvedValue(registryWine(RID));
    expect((await bridge.adoptWine(RID, USER)).ok).toBe(true);
    let stored = await WineDefinition.findOne({ registryId: RID }).lean();
    expect(stored.registrySlug).toBe('bodega-ejemplo-tinto');
    expect(registryPageUrl(stored)).toBe('https://registry.example/wines/bodega-ejemplo-tinto');

    client.changes.mockResolvedValue({ changed: [{ id: RID }], removed: [], checked: 1, failed: false });
    client.fetchWine.mockResolvedValue(registryWine(RID, { name: 'Tinto Reserva', slug: 'bodega-ejemplo-tinto-reserva' }));
    await bridge.refreshHeld({ now: new Date() });
    stored = await WineDefinition.findOne({ registryId: RID }).lean();
    expect(stored.registrySlug).toBe('bodega-ejemplo-tinto-reserva');
  });

  test('the sitemap lists wines made here and removed copies, never a live copy', async () => {
    await WineDefinition.deleteMany({});
    // Raw inserts: no schema defaults, so a key can be missing altogether.
    await WineDefinition.collection.insertMany([
      { name: 'made here, no registry keys at all' },
      { name: 'made here, registry keys null', registryId: null, registryRemovedAt: null },
      { name: 'copy', registryId: 'c'.repeat(24), registrySlug: 'x', registryRemovedAt: null },
      { name: 'copy without the removed key', registryId: 'd'.repeat(24) },
      { name: 'removed copy', registryId: 'e'.repeat(24), registryRemovedAt: new Date('2026-11-01') },
      { name: 'quarantined', nonWine: true },
      { name: 'half-identified', pendingIdentity: true },
    ]);
    const listed = (await WineDefinition.find(WINE_FILTER).select('name').lean()).map((w) => w.name).sort();
    expect(listed).toEqual(['made here, no registry keys at all', 'made here, registry keys null', 'removed copy']);
    expect(await WineDefinition.countDocuments(WINE_FILTER)).toBe(3);

    const copies = (await WineDefinition.find(registryCopyFilter()).select('name').lean()).map((w) => w.name).sort();
    expect(copies).toEqual(['copy', 'copy without the removed key']);
  });
});
