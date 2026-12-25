/**
 * Seed data for the API contract test (openapi/contract.test.js): a small,
 * complete world written through the real Mongoose models into a throwaway
 * database, so every documented endpoint answers from real queries.
 *
 * Two members: `alice` (the caller) owns "Home" with a wine fridge (cabinet)
 * and a grid rack, and is an editor of `bob`'s "Shared" cellar. Bottles cover
 * the states a client meets: placed in each rack type, a free-text place, one
 * waiting on a wine request, drunk and on order. One API token per scope;
 * the climate and lights tokens belong to a device each.
 */
const mongoose = require('mongoose');
const User = require('../models/User');
const Country = require('../models/Country');
const Region = require('../models/Region');
const Grape = require('../models/Grape');
const SweetnessTerm = require('../models/SweetnessTerm');
const WineDefinition = require('../models/WineDefinition');
const WineVintageProfile = require('../models/WineVintageProfile');
const WineRequest = require('../models/WineRequest');
const Cellar = require('../models/Cellar');
const Rack = require('../models/Rack');
const Bottle = require('../models/Bottle');
const PersonalDataKey = require('../models/PersonalDataKey');
const PersonalDataEntry = require('../models/PersonalDataEntry');
const Notification = require('../models/Notification');
const ApiToken = require('../models/ApiToken');
const OAuthClient = require('../models/OAuthClient');
const ClimateDevice = require('../models/ClimateDevice');
const LightController = require('../models/LightController');
const ExchangeRateSnapshot = require('../models/ExchangeRateSnapshot');
const { API_AUDIENCE, REGISTRABLE_SCOPES } = require('../config/addOnRights');

const PASSWORD = 'Contract-Test-Passw0rd!';
const PHOTO = (n) => `/api/uploads/processed/0000000${n}-aaaa-4bbb-8ccc-dddddddddddd.webp`;

async function token(user, name, scopes, extra = {}) {
  const raw = ApiToken.generateToken();
  const doc = await ApiToken.create({ user: user._id, name, tokenHash: ApiToken.hashToken(raw), scopes, ...extra });
  return { raw, doc };
}

/** Seed everything; returns the ids and raw tokens the test needs. */
async function seedContractData() {
  const year = new Date().getUTCFullYear();

  // The day's exchange rates, so no request ever reaches the rate API.
  await ExchangeRateSnapshot.create({
    date: new Date().toISOString().slice(0, 10),
    rates: { USD: 1, EUR: 0.92, SEK: 10.5, GBP: 0.79 },
    fetchedAt: new Date(),
  });

  const alice = await User.create({ username: 'alice', email: 'alice@contract.test', password: PASSWORD });
  const bob = await User.create({ username: 'bob', email: 'bob@contract.test', password: PASSWORD });
  // No cellars at all: the empty answers.
  const carol = await User.create({ username: 'carol', email: 'carol@contract.test', password: PASSWORD });

  const france = await Country.create({ name: 'France', normalizedName: 'france', createdBy: alice._id });
  const pauillac = await Region.create({ name: 'Pauillac', normalizedName: 'pauillac', country: france._id, createdBy: alice._id });
  const cab = await Grape.create({ name: 'Cabernet Sauvignon', normalizedName: 'cabernet sauvignon', createdBy: alice._id });
  const merlot = await Grape.create({ name: 'Merlot', normalizedName: 'merlot', createdBy: alice._id });
  const sauvignon = await Grape.create({ name: 'Sauvignon Blanc', normalizedName: 'sauvignon blanc', createdBy: alice._id });

  // The red carries a sweetness style (the term it is known by, named by its
  // producer, with the page), so that documented shape is exercised too; the
  // white carries a label term and no style.
  const dry = await SweetnessTerm.create({ name: 'dry', scale: 'still', band: 'dry', system: 'EU 2019/33 Annex III A (en)', reviewedAt: new Date() });
  const red = await WineDefinition.create({
    name: 'Château Exemple', producer: 'Château Exemple', type: 'red',
    sweetnessStyle: { term: dry._id, source: 'producer', url: 'https://www.example.com/chateau-exemple/wines' },
    country: france._id, region: pauillac._id, appellation: 'Pauillac', grapes: [cab._id, merlot._id],
    normalizedKey: 'chateau exemple|chateau exemple|pauillac', createdBy: alice._id, image: PHOTO(1),
    aiProfile: {
      body: 'full', acidity: 'medium', sweetness: 'dry', tannin: 'high',
      flavors: ['blackcurrant', 'cedar', 'graphite'], foodPairings: ['lamb', 'aged cheese'],
      description: 'Never sent to integrations.',
    },
  });
  // One wine carries a label sweetness term, so the documented shape is
  // exercised on every wine read (the red stays without one: the null case).
  const trocken = await SweetnessTerm.create({ name: 'trocken', scale: 'still', band: 'dry', system: 'EU 2019/33 Annex III A (de)', reviewedAt: new Date() });
  const white = await WineDefinition.create({
    name: 'Exemple Blanc', producer: 'Domaine Exemple', type: 'white',
    country: france._id, grapes: [sauvignon._id], labelSweetness: trocken._id,
    normalizedKey: 'exemple blanc|domaine exemple|#sw=trocken', createdBy: alice._id,
  });

  // A reviewed drink window for the red 2015 (the bottle has none of its own).
  await WineVintageProfile.create({
    wineDefinition: red._id, vintage: '2015', status: 'reviewed',
    earlyFrom: 2022, peakFrom: year - 1, peakUntil: year + 6, lateUntil: year + 12,
  });

  const home = await Cellar.create({ name: 'Home', user: alice._id, description: 'The basement' });
  const shared = await Cellar.create({ name: 'Shared', user: bob._id, members: [{ user: alice._id, role: 'editor' }] });

  const pendingRequest = await WineRequest.create({
    user: alice._id, wineName: 'Unlisted Cuvée', producer: 'Small Grower', status: 'pending',
  });

  const common = { user: alice._id, cellar: home._id };
  const b1 = await Bottle.create({
    ...common, wineDefinition: red._id, vintage: '2015', bottleSize: '750ml',
    price: 350, currency: 'SEK', rating: 92, ratingScale: '100',
    notes: 'For a birthday', purchaseDate: new Date(Date.UTC(2024, 4, 1)), purchaseLocation: 'Wine shop',
  });
  const b2 = await Bottle.create({ ...common, wineDefinition: red._id, vintage: '2018', bottleSize: '750ml', price: 39, currency: 'EUR' });
  const b3 = await Bottle.create({ ...common, wineDefinition: white._id, vintage: '2022', bottleSize: '750ml', location: 'Kitchen, box 3' });
  const b4 = await Bottle.create({ ...common, wineDefinition: null, pendingWineRequest: pendingRequest._id, vintage: '2020', bottleSize: '1500ml' });
  const drunk = await Bottle.create({
    ...common, wineDefinition: white._id, vintage: '2019', status: 'drank',
    consumedAt: new Date(), consumedReason: 'drank',
  });
  const ordered = await Bottle.create({ ...common, wineDefinition: red._id, vintage: '2020', status: 'ordered' });
  const consumable = await Bottle.create({ ...common, wineDefinition: white._id, vintage: '2023', bottleSize: '750ml' });
  // Its own window says it is past its peak: the urgency ladder lists it.
  const late = await Bottle.create({
    ...common, wineDefinition: white._id, vintage: '2016', bottleSize: '750ml', price: 20, currency: 'EUR',
    drinkFrom: 2017, peakFrom: 2018, peakUntil: year - 2, drinkTo: year + 1,
  });
  // Text fields an edit cleared: they come back as null.
  const cleared = await Bottle.create({
    ...common, wineDefinition: white._id, vintage: '2017', location: null, notes: null, purchaseLocation: null,
  });
  const bobs = await Bottle.create({ user: bob._id, cellar: shared._id, wineDefinition: white._id, vintage: '2021' });

  // A wine fridge: 2 shelves × 3 bottles; and a 2 × 3 grid.
  const fridge = await Rack.create({
    cellar: home._id, user: alice._id, name: 'Wine fridge', type: 'cabinet', rows: 2, cols: 3,
    typeConfig: { shelfRows: [1, 1] }, shelfOneAt: 'bottom', slots: [{ position: 5, bottle: b1._id }],
  });
  const grid = await Rack.create({
    cellar: home._id, user: alice._id, name: 'Grid', type: 'grid', rows: 2, cols: 3,
    slots: [{ position: 4, bottle: b2._id }],
  });
  // A wall of two boxes: an X of three bottles a pile, and two shelves of
  // three. Position 5 is the second bottle of the X's left pile.
  const wall = await Rack.create({
    cellar: home._id, user: alice._id, name: 'Cellar wall', type: 'wall', rows: 1, cols: 2,
    typeConfig: { boxes: [{ x: 0, y: 0, w: 1, h: 1, kind: 'x', perSection: 3 }, { x: 1, y: 0, w: 1, h: 1, kind: 'shelves', rows: 2, cols: 3 }] },
    slots: [{ position: 5, bottle: cleared._id }],
  });

  // Personal data: one bottle-level entry, one wine-level entry by a member.
  const closure = await PersonalDataKey.create({ user: alice._id, name: 'Closure', nameKey: 'closure', type: 'text' });
  const abv = await PersonalDataKey.create({ user: bob._id, name: 'ABV', nameKey: 'abv', type: 'decimal', unit: '%' });
  await PersonalDataEntry.create({ author: alice._id, key: closure._id, targetType: 'bottle', bottle: b1._id, value: 'cork' });
  await PersonalDataEntry.create({ author: bob._id, key: abv._id, targetType: 'wine', wineDefinition: white._id, value: 13.5 });

  await Notification.create({ user: alice._id, type: 'restock_alert', title: 'Restock Suggestion', message: 'Time to restock?', link: '/restock' });
  await Notification.create({ user: alice._id, type: 'restock_alert', title: 'Older one', message: 'Read already', link: '/restock', read: true });

  const tokens = {
    read: await token(alice, 'contract read', ['read']),
    consume: await token(alice, 'contract consume', ['consume']),
    write: await token(alice, 'contract write', ['write']),
    climate: await token(alice, 'contract climate', ['climate']),
    // A climate token whose device is gone: ingest answers 404.
    climateOrphan: await token(alice, 'contract climate orphan', ['climate']),
    lights: await token(alice, 'contract lights', ['lights']),
    // A lights token whose controller is gone: its routes answer 404.
    lightsOrphan: await token(alice, 'contract lights orphan', ['lights']),
    revoked: await token(alice, 'contract revoked', ['read'], { revokedAt: new Date() }),
    selfRevoke: await token(alice, 'contract self-revoke', ['read']),
    bobRead: await token(bob, 'bob read', ['read']),
    bobWrite: await token(bob, 'bob write', ['write']),
    carolRead: await token(carol, 'carol read', ['read']),
  };
  await ClimateDevice.create({ user: alice._id, name: 'Fridge sensor', token: tokens.climate.doc._id, cellar: home._id });
  const rackLights = await LightController.create({ user: alice._id, name: 'Rack lights', token: tokens.lights.doc._id, cellar: home._id });

  return {
    users: { alice, bob, carol },
    cellars: { home, shared },
    racks: { fridge, grid, wall },
    wines: { red, white },
    bottles: { b1, b2, b3, b4, drunk, ordered, consumable, late, cleared, bobs },
    controllers: { rackLights },
    tokens,
  };
}

/**
 * An add-on and the keys its members gave it, on top of seedContractData and
 * for the contract test alone: `dave` allowed every right and `erin` only
 * `identity`; `carol`, who has no cellar, allowed every right too. The rows are
 * what the sign-in leaves behind (routes/addOnCalls.mongo.test.js goes the whole
 * way through it).
 *
 * Dave owns "Dave's" with six wines and edits an empty cellar of bob's. Of his
 * `ardoise` he has three bottles, one on order and one he drank and rated.
 */
async function seedAddOn(world) {
  const { bob, carol } = world.users;
  const dave = await User.create({ username: 'dave', email: 'dave@contract.test', password: PASSWORD });
  const erin = await User.create({ username: 'erin', email: 'erin@contract.test', password: PASSWORD });
  const daves = await Cellar.create({ name: 'Dave\'s', user: dave._id });
  const bobAndDaves = await Cellar.create({ name: 'Bob and Dave', user: bob._id, members: [{ user: dave._id, role: 'editor' }] });

  const wines = {};
  for (const name of ['Ardoise', 'Basalte', 'Calcaire', 'Dolomie', 'Granit', 'Schiste']) {
    wines[name.toLowerCase()] = await WineDefinition.create({
      name, producer: 'Roche et Fils', type: 'red', country: world.wines.red.country,
      normalizedKey: `${name.toLowerCase()}|roche et fils|`, createdBy: bob._id,
    });
  }
  const bottle = (wine, vintage, more = {}) => ({ user: dave._id, cellar: daves._id, wineDefinition: wine._id, vintage, ...more });
  const { ardoise, ...others } = wines;
  await Bottle.create([
    bottle(ardoise, '2015', { rating: 4, ratingScale: '5' }), bottle(ardoise, '2015', { rating: 5, ratingScale: '5' }), bottle(ardoise, 'NV'),
    bottle(ardoise, '2018', { status: 'ordered' }),
    bottle(ardoise, '2012', { status: 'drank', consumedRating: 3, consumedRatingScale: '5' }),
    ...Object.values(others).map((wine) => bottle(wine, '2020')),
  ]);

  const client = await OAuthClient.create({
    clientId: OAuthClient.generateAddOnClientId(), clientName: 'Shelf Planner', redirectUris: ['https://planner.example/callback'],
    audience: API_AUDIENCE, scopes: [...REGISTRABLE_SCOPES], memberIdSalt: OAuthClient.generateMemberIdSalt(),
  });
  const key = (user, rights, extra = {}) => token(user, client.clientName, rights, {
    origin: 'oauth', audience: API_AUDIENCE, oauthClientId: client.clientId, expiresAt: new Date(Date.now() + 3600000),
    consent: { at: new Date(), rights, name: client.clientName }, ...extra,
  });
  const every = ['identity', ...REGISTRABLE_SCOPES];
  Object.assign(world.users, { dave, erin });
  Object.assign(world.cellars, { daves, bobAndDaves });
  Object.assign(world.tokens, {
    addOn: await key(dave, every),
    addOnIdentityOnly: await key(erin, ['identity']),
    addOnCellarOnly: await key(dave, ['identity', 'cellar_read']),
    addOnNewcomer: await key(carol, every),
    addOnExpired: await key(dave, every, { expiresAt: new Date(Date.now() - 1000) }),
    addOnSelfRevoke: await key(dave, every),
  });
  world.addOn = { clientId: client.clientId, wines };
}

/** A vector turned away from the one all of dave's wines have, by this many degrees. */
function vectorAt(degrees) {
  const { getEmbeddingDimension } = require('../services/embedding');
  const angle = (degrees * Math.PI) / 180;
  const vector = new Array(getEmbeddingDimension()).fill(0);
  vector[0] = Math.cos(angle);
  vector[1] = Math.sin(angle);
  return vector;
}

async function storeVectors(rows, indexSuffix = '') {
  const { storeVector } = require('../services/vectorStore');
  const { embeddingModel: model, vectorIndex } = require('../config/aiConfig').get();
  for (const [wineDefId, degrees] of rows) {
    await storeVector({ wineDefId, vintage: 'NV', model, indexVersion: vectorIndex + indexSuffix, textHash: 'contract', values: vectorAt(degrees) });
  }
}

/** The vectors the embedding job makes of dave's wines (services/embeddingJob), all of them the same. */
const seedWineVectors = (world) => storeVectors(Object.values(world.addOn.wines).map((wine) => [wine._id, 0]));

/**
 * The sample a fit is measured with (services/wineFit refreshLabelSample): 60
 * wines, each a degree and a half further from dave's than the one before. So a
 * wine 14 degrees away is closer than 51 of them, 85 of 100.
 */
async function seedLabelSample() {
  const sample = Array.from({ length: 60 }, (_, i) => [new mongoose.Types.ObjectId(), (i + 1) * 1.5]);
  await storeVectors(sample);
  await storeVectors(sample, '-label');
}

/** Refuse to touch anything but a throwaway contract database. */
function assertContractDb(conn = mongoose.connection) {
  if (!/^cellarion_contract/.test(conn.name || '')) {
    throw new Error(`Contract tests only run against a cellarion_contract* database, not "${conn.name}"`);
  }
}

module.exports = { seedContractData, seedAddOn, seedWineVectors, seedLabelSample, vectorAt, assertContractDb, PASSWORD };
