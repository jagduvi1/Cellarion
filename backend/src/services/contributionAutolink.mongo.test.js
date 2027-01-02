/**
 * services/contributionAutolink on a REAL MongoDB: which contributed wines are linked to
 * the one the registry has without anyone looking, and which ones wait for an admin.
 * A wrong link here is silent, so every reason to wait has its own case. The matches are
 * key lookups with an anchored prefix, and the request is taken with a conditional write:
 * neither shows in a mocked model.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_autolink`, dropped before and after. Skipped without it.
 */
// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('./search', () => ({ indexWine: jest.fn().mockResolvedValue(undefined), removeWine: jest.fn(), getIsAvailable: () => false }));
jest.mock('./notifications', () => ({ createNotification: jest.fn().mockResolvedValue(undefined) }));

const mongoose = require('mongoose');
const { createNotification } = require('./notifications');
const { linkKnownContribution, linkWaitingContributions } = require('./contributionAutolink');
const { parseContribution, fileContribution } = require('./registryContributionIntake');
const { findOrCreateCountry } = require('./findOrCreateWine');
const { generateWineKey } = require('../utils/normalize');
const WineDefinition = require('../models/WineDefinition');
const WineRequest = require('../models/WineRequest');
const WineVintageProfile = require('../models/WineVintageProfile');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_autolink'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/contributionAutolink.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

const USER = new mongoose.Types.ObjectId();

describeWithMongo('a contributed wine the registry already has (real MongoDB)', () => {
  let france;

  beforeAll(async () => {
    await mongoose.connect(URI);
    if (!mongoose.connection.db.databaseName.startsWith('cellarion_contract')) throw new Error('refusing to use a database not named cellarion_contract*');
    await mongoose.connection.db.dropDatabase();
    await WineDefinition.syncIndexes();
    await WineVintageProfile.syncIndexes();
    france = await findOrCreateCountry('France', USER);
  }, 60000);
  afterAll(async () => {
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }, 60000);
  beforeEach(async () => {
    jest.clearAllMocks();
    await Promise.all([WineDefinition, WineRequest, WineVintageProfile].map((M) => M.deleteMany({})));
  });

  const wine = (over = {}) => {
    const w = { name: 'Clos Example', producer: 'Domaine Example', appellation: 'Morgon', type: 'red', country: france._id, createdBy: USER, ...over };
    return WineDefinition.create({ normalizedKey: generateWineKey(w.name, w.producer, w.appellation), ...w });
  };
  const contribute = async (over = {}) => {
    const body = { name: 'Clos Example', producer: 'Domaine Example', appellation: 'Morgon', type: 'red', country: 'France', ...over };
    return (await fileContribution(USER, parseContribution(body).contribution)).wineRequest;
  };
  const arrive = async (over) => {
    const request = await contribute(over);
    await linkKnownContribution(request);
    return WineRequest.findById(request._id).lean();
  };

  test('the same producer, name and appellation: linked at once, its windows wait as suggestions, no bell for the key owner', async () => {
    const known = await wine();
    const r = await arrive({ producer: 'DOMAINE EXAMPLE', country: 'Frankreich', windows: [{ vintage: '2019', peak: { from: 2024, until: 2030 } }] });
    expect(r).toMatchObject({ status: 'resolved', linkedWineDefinition: known._id, resolvedBy: null, claimedAt: null });
    expect(await WineDefinition.countDocuments()).toBe(1);
    const row = await WineVintageProfile.findOne({ wineDefinition: known._id, vintage: '2019' }).lean();
    expect(row).toMatchObject({ status: 'pending', suggestion: expect.objectContaining({ peakFrom: 2024 }) });
    expect(row.peakFrom ?? null).toBeNull();
    expect(createNotification).not.toHaveBeenCalled();
  });

  test('only one side states the appellation: linked when the registry has one wine of that name', async () => {
    const known = await wine();
    expect((await arrive({ appellation: undefined })).linkedWineDefinition).toEqual(known._id);
    const plain = await wine({ name: 'Blanc de Blancs', appellation: null, type: 'sparkling' });
    expect((await arrive({ name: 'Blanc de Blancs', appellation: 'Vin de France', type: 'sparkling' })).linkedWineDefinition).toEqual(plain._id);
  });

  test('two places, or two wines of that name: waits', async () => {
    await wine();
    expect((await arrive({ appellation: 'Fleurie' })).status).toBe('pending');
    await wine({ appellation: 'Fleurie' });
    expect((await arrive({ appellation: undefined })).status).toBe('pending');
  });

  test.each([
    ['another country', {}, { country: 'Italy' }],
    ['another type', {}, { type: 'white' }],
    ['another colour of a sparkling wine', { type: 'sparkling', colour: 'rosé' }, { type: 'sparkling', colour: 'white' }],
    ['a tier only the install states', {}, { classification: 'Riserva' }],
    ['a tier only the registry states', { classification: 'Riserva' }, {}],
    ['a wine written differently', {}, { name: 'Clos Example Vieilles Vignes' }],
  ])('%s: waits for an admin', async (_why, registry, sent) => {
    await wine(registry);
    expect((await arrive(sent)).status).toBe('pending');
  });

  test('a tier that is in the name both carry is not a difference', async () => {
    const known = await wine({ name: 'Gran Reserva', classification: 'Gran Reserva' });
    expect((await arrive({ name: 'Gran Reserva' })).linkedWineDefinition).toEqual(known._id);
  });

  test('a wine the bridge does not serve is not linked', async () => {
    await wine({ nonWine: true });
    expect((await arrive()).status).toBe('pending');
    await WineDefinition.updateMany({}, { $set: { nonWine: false, canary: true } });
    expect((await arrive({ ref: 'a'.repeat(24) })).status).toBe('pending');
  });

  test('the nightly run links a request whose wine came later, and leaves the others alone', async () => {
    const known = await contribute();
    const unknown = await contribute({ name: 'Nobody Has This' });
    const typed = await WineRequest.create({ requestType: 'new_wine', wineName: 'Clos Example', producer: 'Domaine Example', user: USER, status: 'pending' });
    await linkKnownContribution(known);
    const later = await wine();
    expect(await linkWaitingContributions()).toEqual({ looked: 2, linked: 1 });
    expect((await WineRequest.findById(known._id).lean()).linkedWineDefinition).toEqual(later._id);
    expect((await WineRequest.findById(unknown._id).lean()).status).toBe('pending');
    // A member's own request in the app is decided by an admin, as before.
    expect((await WineRequest.findById(typed._id).lean()).status).toBe('pending');
  });

  test('a request an admin is deciding is left to them', async () => {
    await wine();
    const request = await contribute();
    await WineRequest.updateOne({ _id: request._id }, { $set: { claimedAt: new Date() } });
    expect(await linkKnownContribution(request)).toBeNull();
    expect((await WineRequest.findById(request._id).lean()).status).toBe('pending');
  });
});
