/**
 * A member tells Cellarion about a wine it does not know, and a curator settles it:
 * POST /api/wines/tell and what follows from it, on the REAL app against a REAL
 * MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * Two promises are kept by what does not happen. Nobody learns that somebody else
 * told the same wine: so whatever the first member is answered, then and while it
 * waits, is held here against what the second one is, word for word. And no wine that a
 * member asked for is lost to another that only looks like it. The rest is one row, one
 * tip and one notification, whoever arrives at the same moment.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_wine_tell`, dropped before and after. Skipped without it,
 * except in CI, where a missing address is an error.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wine-tell-suite-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'wine-tell-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'http://127.0.0.1:9';
delete process.env.VOYAGE_API_KEY;

// What would spend AI money. A curator who publishes a wine asks for its profile; telling one never does.
const mockAi = jest.fn(async () => null);
jest.mock('../services/enrichmentJob', () => ({ ...jest.requireActual('../services/enrichmentJob'), enrichWineById: mockAi }));
jest.mock('../services/embeddingJob', () => ({ ...jest.requireActual('../services/embeddingJob'), reembedActiveVintages: mockAi, embedSinglePair: mockAi }));
jest.mock('../services/embedding', () => ({ ...jest.requireActual('../services/embedding'), embed: mockAi, embedSingle: mockAi }));
// The Meilisearch client is ESM-only (Jest cannot load it); a client that is never reachable.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));
// Nothing waits for the members to be told, so a test that looks at it does: with settled().
const mockSettling = [];
jest.mock('../services/wineTips', () => {
  const real = jest.requireActual('../services/wineTips');
  return { ...real, settleTips: (...args) => { const done = real.settleTips(...args); mockSettling.push(done); return done; } };
});
// The photos go to a folder of this run, and are deleted there too (beforeAll).
jest.mock('../config/upload', () => {
  const { mkdtempSync } = require('fs');
  const { join } = require('path');
  return { ...jest.requireActual('../config/upload'), SCANS_DIR: mkdtempSync(join(require('os').tmpdir(), 'cellarion-tell-')) };
});

const fs = require('fs');
const http = require('http');
const path = require('path');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const sharp = require('sharp');
const { ADDON_LIMITS } = require('../config/addOnRights');
const contributionReview = require('../config/contributionReview');
const featureFlags = require('../config/featureFlags');
const rateLimitsConfig = require('../config/rateLimits');
const { SCANS_DIR } = require('../config/upload');
const { draftWineKey } = require('../utils/normalize');
const { utcDayKey } = require('../utils/utcDay');
const { seedContractData, seedAddOn, assertContractDb } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_wine_tell'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the wine tell test needs a MongoDB');
  console.warn('routes/wineTell.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
}
jest.setTimeout(60000);

const MODELS = ['AddOnUsageDay', 'ApiToken', 'AuditLog', 'Bottle', 'BottleImage', 'Cellar', 'IdempotencyRecord', 'Notification', 'RegistryReadDay', 'WineDefinition', 'WineTip', 'WishlistItem'];

describeWithMongo('telling Cellarion about a wine (real MongoDB)', () => {
  let world; let server; let base; let models; let dave; let carol; let bob; let curator;

  // ── Requests ──────────────────────────────────────────────────────────────

  let ip = 0;
  /** One request, from an address of its own so that no limiter counts them together. */
  const call = async (method, address, { key, json, idempotencyKey } = {}) => {
    ip += 1;
    const res = await fetch(base + address, {
      method,
      headers: {
        'X-Forwarded-For': `10.7.${(ip >> 8) & 255}.${ip & 255}`,
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(json ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: json ? JSON.stringify(json) : undefined,
    });
    return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
  };
  const answer = ({ status, body }) => [status, body];
  const tell = (who, newWine, { photo, idempotencyKey } = {}) => call('POST', '/api/wines/tell', { key: who.key, json: { newWine, ...(photo ? { photo } : {}) }, idempotencyKey });
  const check = (who, json) => call('POST', '/api/wines/check', { key: who.key, json });
  const queue = async (query = 'kind=needs_check') => (await call('GET', `/api/somm/pending-wines?${query}`, { key: curator })).body;
  const listed = async () => (await queue()).wines.map((w) => [w.name, w.toldBy, w.bottleCount]);
  const settled = () => Promise.all(mockSettling.splice(0));
  const byCurator = async (method, address, json) => {
    const res = await call(method, `/api/somm/pending-wines/${address}`, { key: curator, json });
    await settled();
    return res;
  };
  const publish = (wineId, fix = {}) => byCurator('PATCH', wineId, { ...fix, identityChecked: true });
  const mergeInto = (wineId, target) => byCurator('POST', `${wineId}/merge`, { intoWineId: String(target) });

  const NEW = (name, over = {}) => ({ name, producer: 'Domaine Nouveau', country: 'France', type: 'red', ...over });
  const TOLD = (name, producer = 'Domaine Nouveau') => [201, { told: true, wine: { name, producer } }];

  // ── What is stored ────────────────────────────────────────────────────────

  const rowOf = (who, name) => models.WineDefinition.findOne({ createdBy: who._id, name }).lean();
  const tipsOf = (who) => models.WineTip.find({ user: who._id }).lean();
  const news = async (who) => (await models.Notification.find({ user: who._id, type: 'told_wine_known' }).lean()).map(({ message, link }) => [message, link]);
  const scans = () => models.BottleImage.find({ kind: 'label-scan' }).sort({ _id: 1 }).lean();
  const fileOf = (image) => path.join(SCANS_DIR, path.basename(image.originalUrl));
  /** The files that are left are those of the photos that are left. */
  const expectNoStrayFiles = async () => expect(fs.readdirSync(SCANS_DIR).sort()).toEqual((await scans()).map((image) => path.basename(image.originalUrl)).sort());
  const putBottle = (who, wineDefinition, status = 'active') => models.Bottle.create({ user: who._id, cellar: world.cellars.home._id, wineDefinition, vintage: '2020', status });
  /** Ask until the answer is one: the audit log is written after the response has gone. */
  const eventually = async (ask) => {
    for (let tries = 0; tries < 100; tries += 1) {
      const found = await ask();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('never written');
  };

  const label = (colour = '#722f37', { width = 90, height = 120, format = 'jpeg' } = {}) => sharp({ create: { width, height, channels: 3, background: colour } })[format]();
  const base64 = async (image) => (await image.toBuffer()).toString('base64');

  beforeAll(async () => {
    const { unlink } = fs.promises;
    jest.spyOn(fs.promises, 'unlink').mockImplementation((file) => unlink(path.join(SCANS_DIR, path.basename(String(file)))));
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    models = Object.fromEntries(MODELS.map((name) => [name, require(`../models/${name}`)]));
    await Promise.all(MODELS.map((name) => models[name].syncIndexes()));
    world = await seedContractData();
    await seedAddOn(world);
    const session = (user, ...roles) => jwt.sign({ id: String(user._id), roles }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const connect = async (user) => {
      const raw = models.ApiToken.generateToken();
      const rights = ['identity', 'wishlist_add', 'bottles_add', 'wine_match', 'wine_tell'];
      await models.ApiToken.create({
        user: user._id, name: 'Shelf Planner', tokenHash: models.ApiToken.hashToken(raw), scopes: rights, origin: 'oauth', audience: 'api',
        oauthClientId: world.addOn.clientId, expiresAt: new Date(Date.now() + 3600000), consent: { at: new Date(), rights, name: 'Shelf Planner' },
      });
      return { _id: user._id, email: user.email, key: raw, session: session(user, 'user') };
    };
    [dave, carol, bob] = await Promise.all([world.users.dave, world.users.carol, world.users.bob].map(connect));
    curator = session(world.users.alice, 'user', 'somm');
    // An add-on's requests are counted for its member, whatever address they come from.
    rateLimitsConfig.set({ ...rateLimitsConfig.defaults, api: { max: 100000 }, write: { max: 100000 } });
    featureFlags.set({ addOns: { state: 'everyone' } });
    server = http.createServer(require('../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  }, 180000);

  beforeEach(async () => {
    await settled();
    for (const file of fs.readdirSync(SCANS_DIR)) fs.rmSync(path.join(SCANS_DIR, file));
    const waiting = await models.WineDefinition.distinct('_id', { createdVia: 'api' });
    await Promise.all([
      models.Bottle.deleteMany({ wineDefinition: { $in: waiting } }), models.WishlistItem.deleteMany({}), models.WineTip.deleteMany({}),
      models.BottleImage.deleteMany({ kind: 'label-scan' }), models.Notification.deleteMany({}), models.AddOnUsageDay.deleteMany({}), models.RegistryReadDay.deleteMany({}),
    ]);
    await models.WineDefinition.deleteMany({ $or: [{ createdVia: 'api' }, { draft: true }] });
    mockAi.mockClear();
  });

  afterAll(async () => {
    await settled();
    featureFlags.set({});
    contributionReview.set({ enabled: true });
    rateLimitsConfig.set(rateLimitsConfig.defaults);
    fs.rmSync(SCANS_DIR, { recursive: true, force: true });
    if (server) await new Promise((r) => server.close(r));
    if (mongoose.connection.readyState === 1) {
      assertContractDb();
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  // ── What is told ──────────────────────────────────────────────────────────

  test('a wine that is told waits for a curator and is in no cellar and on no list; telling it again changes nothing', async () => {
    expect(answer(await tell(dave, NEW('Clos du Récit')))).toEqual(TOLD('Clos du Récit'));
    const row = await rowOf(dave, 'Clos du Récit');
    expect(row).toMatchObject({ pendingIdentity: true, uncheckedIdentity: true, createdVia: 'api' });
    expect(await tipsOf(dave)).toEqual([expect.objectContaining({ wineDefinition: row._id })]);
    expect([await models.Bottle.countDocuments({ wineDefinition: row._id }), await models.WishlistItem.countDocuments({ wineDefinition: row._id })]).toEqual([0, 0]);

    // The same words, and the same wine in others.
    for (const again of [NEW('Clos du Récit'), NEW('CLOS DU RECIT', { producer: 'domaine nouveau' })]) expect(answer(await tell(dave, again))).toEqual(TOLD('Clos du Récit'));
    expect(await models.WineDefinition.countDocuments({ createdBy: dave._id, createdVia: 'api' })).toBe(1);
    expect(await tipsOf(dave)).toHaveLength(1);

    // Logged once, as what this add-on did for its member.
    await tell(dave, NEW('Clos de la Suite'));
    await eventually(() => models.AuditLog.findOne({ action: 'wine.tell', 'detail.name': 'Clos de la Suite' }));
    const logged = await models.AuditLog.find({ action: 'wine.tell', 'resource.id': row._id }).lean();
    expect(logged.map(({ actor, detail }) => [String(actor.userId), detail.addOn.clientId])).toEqual([[String(dave._id), world.addOn.clientId]]);
    expect(mockAi).not.toHaveBeenCalled();
  });

  test('whoever tells a wine that another member told is answered as the first was, then and in all that follows', async () => {
    const wine = NEW('Clos des Deux');
    const photo = await base64(label());
    /** All a member can see of it, but for the ids and the times. */
    const seenBy = async (who) => {
      const answers = [
        await tell(who, wine, { photo }), await tell(who, wine),
        await check(who, { newWine: wine }), await check(who, { label: { lines: ['DOMAINE NOUVEAU', 'CLOS DES DEUX', '2019'] } }),
      ].map(answer);
      const { toldWines, uncheckedWines, images, addOnUsage } = (await call('GET', '/api/users/me/export', { key: who.session })).body;
      answers.push(toldWines, uncheckedWines, images.map((image) => image.kind), addOnUsage);
      answers.push(answer(await call('POST', '/api/wishlist', { key: who.key, json: { newWine: wine } })));
      return JSON.parse(JSON.stringify(answers).replaceAll(/"[0-9a-f]{24}"/g, '"an id"').replaceAll(/"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '"a time"'));
    };
    const first = await seenBy(carol);
    expect(first.slice(0, 3)).toEqual([TOLD('Clos des Deux'), TOLD('Clos des Deux'), [200, expect.objectContaining({ wine: expect.objectContaining({ name: 'Clos des Deux', url: null }) })]]);
    // The label finds it too: it is theirs, and nobody but them is told so.
    expect(first[3][1].wine.name).toBe('Clos des Deux');
    expect(first.slice(4, 7)).toEqual([[{ name: 'Clos des Deux', producer: 'Domaine Nouveau', toldAt: 'a time', addOn: world.addOn.clientId }], [expect.objectContaining({ name: 'Clos des Deux' })], ['label-scan']]);

    // Another member can neither find it nor see that it was asked for.
    expect((await check(bob, { newWine: wine })).body).toMatchObject({ wine: null, candidates: [] });
    expect((await check(bob, { wineDefinition: String((await rowOf(carol, 'Clos des Deux'))._id) })).status).toBe(404);

    const [carols] = await tipsOf(carol);
    const untouched = await models.WineDefinition.findById(carols.wineDefinition).lean();
    // The bookkeeping of the members differs in nothing but what they did.
    await models.AddOnUsageDay.deleteMany({});
    expect(await seenBy(bob)).toEqual(first);
    expect(await models.WineDefinition.findById(carols.wineDefinition).lean()).toEqual(untouched);
  });

  test('a wine the registry has is told back, one it may have is asked about, and nothing is kept', async () => {
    const known = await tell(dave, { name: 'Château Exemple', producer: 'Château Exemple', country: 'France', appellation: 'Pauillac' });
    expect(known.status).toBe(200);
    // A read of the registry like any other.
    expect((await models.RegistryReadDay.find({ readerKey: `user:${dave._id}` }).lean()).map(({ count, wines }) => [count, wines.map(String)])).toEqual([[1, [String(world.wines.red._id)]]]);
    expect(known.body).toEqual({ wine: (await check(dave, { wineDefinition: String(world.wines.red._id) })).body.wine });
    expect(known.body.wine.url).toEqual(expect.any(String));

    const near = { name: 'Exemple Blanc', producer: 'Domaine Exemple', country: 'France' };
    const asked = await tell(dave, near);
    expect([asked.status, Object.keys(asked.body), asked.body.candidates.map((c) => c.wine._id)]).toEqual([200, ['candidates'], [String(world.wines.white._id)]]);
    expect(await tipsOf(dave)).toEqual([]);
    expect(answer(await tell(dave, { ...near, confirmCreate: true }))).toEqual(TOLD('Blanc', 'Domaine Exemple'));

    // A private draft is the member's to publish. A curator never sees it, so there is nobody to tell.
    const draft = { name: 'Clos Secret', producer: 'Maison Privée', country: 'France' };
    await models.WineDefinition.collection.insertOne({
      ...draft, country: world.wines.red.country, type: 'red', draft: true, pendingIdentity: true, createdBy: dave._id, normalizedKey: draftWineKey(draft.name, draft.producer, String(dave._id), ''),
    });
    const own = await tell(dave, draft);
    expect([own.status, own.body.wine.name, own.body.wine.url]).toEqual([200, 'Clos Secret', null]);
    expect(await tipsOf(dave)).toHaveLength(1);
  });

  test('on a server that makes its members\' wines public at once it is one of them, and there is nobody to tell', async () => {
    contributionReview.set({ enabled: false });
    try {
      const res = await tell(dave, NEW('Clos de Confiance'), { photo: await base64(label()) });
      const row = await rowOf(dave, 'Clos de Confiance');
      expect(row.pendingIdentity).toBe(false);
      expect(answer(res)).toEqual([200, { wine: expect.objectContaining({ _id: String(row._id), url: expect.any(String) }) }]);
      expect([await tipsOf(dave), await scans()]).toEqual([[], []]);
      // One that says no producer waits here too.
      expect(answer(await tell(dave, { name: 'Clos Sans Nom', country: 'France' }))).toEqual(TOLD('Clos Sans Nom', null));
    } finally {
      contributionReview.set({ enabled: true });
    }
  });

  // One name and one maker, and a member has one row for them.
  test('another wine under the name of one they told is not said to be told: they see the one that waits', async () => {
    const first = NEW('Clos du Nom', { type: 'sparkling' });
    expect((await tell(dave, first)).status).toBe(201);
    const { _id } = await rowOf(dave, 'Clos du Nom');
    for (const other of [{ type: 'white' }, { type: undefined }, { country: 'Italy' }, { classification: 'Riserva' }, { colour: 'rosé' }]) {
      const res = await tell(dave, { ...first, ...other }, { photo: await base64(label()) });
      expect([other, res.status, res.body.wine?._id, res.body.wine?.url]).toEqual([other, 200, String(_id), null]);
    }
    expect([await models.WineDefinition.countDocuments({ createdBy: dave._id, createdVia: 'api' }), await scans()]).toEqual([1, []]);

    const georgian = (name) => ({ name, producer: 'Teliani Valley', country: 'Georgia', type: 'red' });
    expect(answer(await tell(dave, georgian('Мукузани')))).toEqual(TOLD('Мукузани', 'Teliani Valley'));
    expect((await tell(dave, georgian('Хванчкара'))).body.wine).toMatchObject({ name: 'Мукузани', url: null });
  });

  test('the same words are the same telling, whatever became of them in the row', async () => {
    // The rosé is read from the name, the country is told by its short name, and DOCG is no tier.
    for (const wine of [
      { name: 'Brut Rosé Exemplaire', producer: 'Maison Nouvelle', country: 'France', type: 'sparkling' },
      { name: 'Zinfandel Exemplaire', producer: 'Maison Nouvelle', country: 'USA', classification: 'DOCG', type: 'red' },
    ]) {
      expect([wine.name, (await tell(dave, wine)).status, (await tell(dave, wine)).status]).toEqual([wine.name, 201, 201]);
    }
    // Nor when a curator has corrected it and not published it yet.
    const wine = NEW('Clos Corrigé');
    await tell(dave, wine);
    await byCurator('PATCH', (await rowOf(dave, 'Clos Corrigé'))._id, { type: 'white' });
    expect(answer(await tell(dave, wine))).toEqual(TOLD('Clos Corrigé'));
    // A row the member made by adding the wine is told in the words of the row.
    await call('POST', '/api/wishlist', { key: dave.key, json: { newWine: NEW('Clos Déjà Voulu') } });
    expect(answer(await tell(dave, NEW('Clos Déjà Voulu')))).toEqual(TOLD('Clos Déjà Voulu'));
  });

  test('told again, it is kept as long as if it were new', async () => {
    await tell(dave, NEW('Clos de la Durée'));
    const long = new Date(Date.now() - 170 * 86400000);
    await models.WineTip.updateMany({}, { $set: { toldAt: long } });
    await tell(dave, NEW('Clos de la Durée'));
    const [tip] = await tipsOf(dave);
    expect(Date.now() - tip.toldAt).toBeLessThan(60000);
  });

  test('what cannot be told: no wine, a country there is none of, past the limits of a day', async () => {
    for (const json of [{}, { photo: 'x' }, { newWine: 'Clos' }, { newWine: { name: 'Clos' } }, { newWine: NEW('Clos', { country: 'Atlantis' }) }]) {
      expect([json, (await call('POST', '/api/wines/tell', { key: dave.key, json })).status]).toEqual([json, 400]);
    }
    const spend = (counters) => models.AddOnUsageDay.updateOne({ user: dave._id, clientId: world.addOn.clientId, day: utcDayKey() }, { $set: { adds: 0, newWines: 0, ...counters } }, { upsert: true });
    await spend({ newWines: ADDON_LIMITS.newWinesPerDay - 1 });
    expect((await tell(dave, NEW('Le Dernier'))).status).toBe(201);
    const over = await tell(dave, NEW('Un de Trop'));
    expect([over.status, over.body.code, over.body.limit]).toEqual([429, 'new_wine_limit', ADDON_LIMITS.newWinesPerDay]);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    // One that was told is not a new one.
    expect((await tell(dave, NEW('Le Dernier'))).status).toBe(201);
    await spend({ adds: ADDON_LIMITS.addsPerDay });
    expect((await tell(dave, NEW('Le Dernier'))).body.code).toBe('addon_daily_limit');
    expect(await models.WineDefinition.countDocuments({ createdBy: dave._id, createdVia: 'api' })).toBe(1);
  });

  test('a member with as many wines waiting as may wait tells no new one until a curator has done some', async () => {
    const { toldWaiting } = ADDON_LIMITS;
    await tell(dave, NEW('Clos Premier'));
    const [{ words }] = await tipsOf(dave);
    const others = Array.from({ length: toldWaiting - 2 }, () => ({ user: dave._id, wineDefinition: new mongoose.Types.ObjectId(), toldAt: new Date(), words }));
    await models.WineTip.insertMany(others);
    expect((await tell(dave, NEW('Clos Dernier'))).status).toBe(201);

    const send = () => tell(dave, NEW('Clos de Trop'), { idempotencyKey: 'tell-suite-0000003' });
    const over = await send();
    expect([over.status, over.body, over.headers.get('retry-after')]).toEqual([429, { error: expect.stringContaining(String(toldWaiting)), code: 'told_wines_waiting', limit: toldWaiting }, null]);
    expect(await rowOf(dave, 'Clos de Trop')).toBeNull();
    // One of those that wait can be told again, one the registry has is told back, and another member tells what they like.
    expect((await tell(dave, NEW('Clos Premier'))).status).toBe(201);
    expect((await tell(dave, { name: 'Ardoise', producer: 'Roche et Fils', country: 'France' })).status).toBe(200);
    expect((await tell(carol, NEW('Clos de Trop'))).status).toBe(201);

    await publish((await rowOf(dave, 'Clos Premier'))._id);
    expect((await send()).status).toBe(201);
  });

  test('one add-on cannot take every place of the others: it has fewer than the member', async () => {
    const { toldWaitingPerAddOn: most } = ADDON_LIMITS;
    await tell(dave, NEW('Clos Premier'));
    const [{ words, addOn }] = await tipsOf(dave);
    expect(addOn).toBe(world.addOn.clientId);
    const waiting = (count, over) => models.WineTip.insertMany(Array.from({ length: count }, () => ({ user: dave._id, wineDefinition: new mongoose.Types.ObjectId(), toldAt: new Date(), words, ...over })));
    await waiting(5, { addOn: 'addon_other' });
    await waiting(most - 2, { addOn });
    expect((await tell(dave, NEW('Clos Dernier'))).status).toBe(201);
    const over = await tell(dave, NEW('Clos de Trop'));
    expect([over.status, over.body.code, over.body.limit]).toEqual([429, 'told_wines_waiting', most]);
  });

  test('a request sent again under its Idempotency-Key is answered once', async () => {
    const send = () => tell(dave, NEW('Clos de la Clé'), { idempotencyKey: 'tell-suite-0000001' });
    const first = await send();
    const again = await send();
    expect([again.headers.get('idempotent-replayed'), answer(again)]).toEqual(['true', answer(first)]);
    expect(await models.AddOnUsageDay.findOne({ user: dave._id }).lean()).toMatchObject({ adds: 1, newWines: 1 });
  });

  // ── The photo ─────────────────────────────────────────────────────────────

  describe('the photo of the label', () => {
    test('is kept as a label scan of the row: upright, at most 2048 px, without what the phone wrote in it', async () => {
      const withPlace = label('#722f37', { width: 2600, height: 1300 }).withExif({ IFD0: { Make: 'A phone' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '57/1 42/1 0/1' } }).withMetadata({ orientation: 6 });
      const photo = await base64(withPlace);
      expect((await sharp(Buffer.from(photo, 'base64')).metadata()).exif).toBeDefined();
      expect((await tell(dave, NEW('Clos de l\'Image'), { photo })).status).toBe(201);

      const [image] = await scans();
      const row = await rowOf(dave, 'Clos de l\'Image');
      expect(image).toMatchObject({ kind: 'label-scan', visibility: 'private', side: 'front', uploadedBy: dave._id, wineDefinition: row._id, bottle: null, retainUntil: null });
      expect(row.scanImage).toEqual(image._id);
      const kept = await sharp(fs.readFileSync(fileOf(image))).metadata();
      expect([kept.format, kept.width, kept.height, kept.exif, kept.orientation]).toEqual(['webp', 1024, 2048, undefined, undefined]);
      expect((await queue()).wines[0]).toMatchObject({ scanImageId: String(image._id) });
    });

    test('the first one stays, also when two come at the same moment; one that comes later is taken when there is none', async () => {
      const [red, white] = await Promise.all([base64(label()), base64(label('#f3e5ab'))]);
      await tell(dave, NEW('Clos Sans Image'));
      await tell(dave, NEW('Clos Sans Image'), { photo: red });
      const [first] = await scans();
      await tell(dave, NEW('Clos Sans Image'), { photo: white });
      expect((await rowOf(dave, 'Clos Sans Image')).scanImage).toEqual(first._id);
      expect(await scans()).toHaveLength(1);

      const both = await Promise.all([red, white].map((photo) => tell(carol, NEW('Clos Pressé'), { photo })));
      expect(both.map(answer)).toEqual([TOLD('Clos Pressé'), TOLD('Clos Pressé')]);
      // No photo is left that nothing points at, for no sweep would find it.
      const own = await models.BottleImage.find({ uploadedBy: carol._id, kind: 'label-scan' }).lean();
      expect(own.map((image) => image._id)).toEqual([(await rowOf(carol, 'Clos Pressé')).scanImage]);
      await expectNoStrayFiles();
    });

    test('a new one brings a wine back whose label was said to name no producer, and takes the place of the old one', async () => {
      const nameless = { name: 'Vin Anonyme', country: 'France' };
      await tell(dave, nameless, { photo: await base64(label()) });
      const { _id, scanImage } = await rowOf(dave, 'Vin Anonyme');
      await byCurator('PATCH', _id, { identityUnavailable: true });
      // Told once more, there is nothing new to look at.
      await tell(dave, nameless);
      expect((await queue()).wines).toEqual([]);

      expect(answer(await tell(dave, nameless, { photo: await base64(label('#f3e5ab')) }))).toEqual(TOLD('Vin Anonyme', null));
      const [image, ...others] = await scans();
      expect([others, String(image._id) === String(scanImage)]).toEqual([[], false]);
      expect((await queue()).wines.map((w) => [w._id, w.scanImageId])).toEqual([[String(_id), String(image._id)]]);
      await expectNoStrayFiles();
    });

    test('anything that is no photo of a label is refused before the wine is made', async () => {
      const gif = await base64(label('#722f37', { format: 'gif' }));
      // Opened, 17 megapixels of one colour, in a few kilobytes.
      const huge = await base64(label('#722f37', { width: 4100, height: 4100, format: 'png' }).png({ compressionLevel: 9, palette: true }));
      expect(huge.length).toBeLessThan(600 * 1024);
      // An object that says it holds four billion bytes.
      for (const [what, photo] of Object.entries({ text: 'not a photo', empty: '', gif, huge, number: 5, list: [1, 2], object: { length: 4e9 }, data: 'data:image/jpeg;base64,/9j/4AAQ' })) {
        const res = await call('POST', '/api/wines/tell', { key: dave.key, json: { newWine: NEW('Never Told'), photo } });
        expect([what, ...answer(res)]).toEqual([what, 400, { error: 'The photo of the label must be a JPEG, PNG or WebP image.', code: 'label_photo_invalid' }]);
      }
      expect(await rowOf(dave, 'Never Told')).toBeNull();

      const sized = (bytes) => tell(dave, NEW('Never Told'), { photo: Buffer.alloc(bytes).toString('base64') });
      expect([(await sized(600 * 1024)).status, (await sized(700 * 1024)).status]).toEqual([400, 413]);
    });
  });

  // ── The curators ──────────────────────────────────────────────────────────

  describe('the curators\' queue', () => {
    test('lists a wine that several told once and says how many they are, never who', async () => {
      for (const who of [dave, carol, bob]) await tell(who, NEW('Clos Demandé'));
      for (const who of [dave, carol]) await tell(who, NEW('Clos Rouge et Blanc'));
      await tell(bob, NEW('Clos Rouge et Blanc', { type: 'white' }));
      const { wines, uncheckedTotal, total } = await queue();
      expect(wines.map((w) => [w.name, w.type, w.toldBy])).toEqual([['Clos Demandé', 'red', 3], ['Clos Rouge et Blanc', 'red', 2], ['Clos Rouge et Blanc', 'white', 1]]);
      expect([uncheckedTotal, total, await require('../services/pendingWineOps').countWaitingForCheck()]).toEqual([3, 3, 3]);
      for (const who of [dave, carol, bob]) expect(JSON.stringify(wines)).not.toContain(String(who._id));
    });

    // The registry's key is the same for each pair. A wrong join would delete one member's wine.
    test.each([
      ['a name in letters the key leaves out', { name: 'Мукузани', producer: 'Teliani Valley', country: 'Georgia' }, { name: 'Хванчкара' }],
      ['a Prädikat', NEW('Riesling Mosel', { classification: 'Kabinett', type: 'white' }), { classification: 'Auslese' }],
      ['a Riserva and the plain wine', NEW('Barolo', { country: 'Italy', classification: 'Riserva' }), { classification: undefined }],
      ['a rosé and a white', NEW('Brut Exemplaire', { type: 'sparkling', colour: 'rosé' }), { colour: 'white' }],
      ['one that does not say its colour', NEW('Brut Exemplaire', { type: 'sparkling', colour: 'rosé' }), { colour: undefined }],
      ['one that does not say its type', NEW('Clos du Type'), { type: undefined }],
      ['the country', NEW('Clos du Pays'), { country: 'Italy' }],
    ])('two wines that differ by %s are two entries, and publishing one leaves the other', async (_what, one, other) => {
      await tell(dave, one);
      await tell(carol, { ...one, ...other });
      const { wines } = await queue();
      expect(wines.map((w) => w.toldBy)).toEqual([1, 1]);
      // The curator can tell them apart.
      const seen = ({ name, type, colour, classification, countryName }) => JSON.stringify([name, type, colour, classification, countryName]);
      expect(seen(wines[0])).not.toBe(seen(wines[1]));
      expect((await publish(wines[0]._id)).body.promoted).toBe(true);
      expect([(await news(dave)).length, await news(carol)]).toEqual([1, []]);
      expect((await queue()).wines.map((w) => [w._id, w.toldBy])).toEqual([[wines[1]._id, 1]]);
    });

    test('two that share only a name are two wines when neither says who makes it', async () => {
      for (const who of [dave, carol]) await tell(who, { name: 'Vin de la Maison', country: 'France' });
      expect(await listed()).toEqual([['Vin de la Maison', 1, 0], ['Vin de la Maison', 1, 0]]);
    });

    test('after the wines in a cellar and before the ones nobody waits for, most asked for first', async () => {
      const add = async (who, name, status) => {
        await call('POST', '/api/wishlist', { key: who.key, json: { newWine: NEW(name) } });
        const row = await rowOf(who, name);
        if (status) await putBottle(who, row._id, status);
        return row;
      };
      await add(dave, 'Bu Hier', 'drank');
      await tell(dave, NEW('Demandé Une Fois'));
      for (const who of [dave, carol]) await tell(who, NEW('Demandé Deux Fois'));
      await add(dave, 'En Cave', 'active');
      expect(await listed()).toEqual([['En Cave', 0, 1], ['Demandé Deux Fois', 2, 0], ['Demandé Une Fois', 1, 0], ['Bu Hier', 0, 1]]);
      // By pages too.
      const pages = await Promise.all([1, 2].map(async (page) => (await queue(`kind=needs_check&limit=2&page=${page}`)).wines.map((w) => w.name)));
      expect(pages).toEqual([['En Cave', 'Demandé Deux Fois'], ['Demandé Une Fois', 'Bu Hier']]);
    });

    test('a member\'s row with a bottle speaks for the ones who told the wine, unless only they have a photo', async () => {
      await tell(carol, NEW('Clos du Partage'));
      await tell(dave, NEW('Clos du Partage'));
      const daves = await rowOf(dave, 'Clos du Partage');
      await putBottle(dave, daves._id);
      expect((await queue()).wines.map((w) => [w._id, w.toldBy])).toEqual([[String(daves._id), 2]]);

      await tell(bob, NEW('Clos du Partage'), { photo: await base64(label()) });
      expect((await queue()).wines.map((w) => [w.toldBy, w.bottleCount, !!w.scanImageId])).toEqual([[3, 1, false], [3, 0, true]]);
    });

    test('a row that nobody told stays listed beside them: it is no telling, though nothing holds it but a wish', async () => {
      await call('POST', '/api/wishlist', { key: bob.key, json: { newWine: NEW('Clos du Vœu') } });
      await tell(dave, NEW('Clos du Vœu'), { photo: await base64(label()) });
      const rows = [await rowOf(dave, 'Clos du Vœu'), await rowOf(bob, 'Clos du Vœu')].map((row) => String(row._id));
      expect((await queue()).wines.map((w) => w._id).sort()).toEqual(rows.sort());
    });

    test('a wine that was told is listed also while its only bottle is among the deleted ones', async () => {
      await tell(dave, NEW('Clos Supprimé'));
      const { _id } = await rowOf(dave, 'Clos Supprimé');
      await require('../models/DeletedBottle').collection.insertOne({ user: dave._id, wineDefinition: _id, deletedAt: new Date() });
      try {
        expect(await listed()).toEqual([['Clos Supprimé', 1, 0]]);
        await models.WineTip.deleteMany({});
        expect(await listed()).toEqual([]);
      } finally {
        await require('../models/DeletedBottle').deleteMany({ wineDefinition: _id });
      }
    });
  });

  describe('once a curator has settled it', () => {
    test('each who told it hears so once, and the rows and photos that were there for the telling are gone', async () => {
      const photo = await base64(label());
      await tell(carol, NEW('Clos Atendu', { type: undefined }), { photo });
      await tell(bob, NEW('Clos Atendu', { type: undefined }), { photo });
      // One who has a bottle by now: their row stays for the curator.
      await tell(dave, NEW('Clos Atendu', { type: undefined }));
      const daves = await rowOf(dave, 'Clos Atendu');
      await putBottle(dave, daves._id);

      // The name was misspelled by all, and the curator puts it right.
      const first = (await queue()).wines.find((w) => w.scanImageId);
      expect((await publish(first._id, { name: 'Clos Attendu', type: 'red' })).body).toMatchObject({ promoted: true });
      const told = [['Cellarion knows Domaine Nouveau — Clos Attendu now. Thank you for telling us.', `/wines/${first._id}`]];
      for (const who of [carol, bob, dave]) expect(await news(who)).toEqual(told);
      expect(await models.WineTip.countDocuments()).toBe(0);

      const left = await models.WineDefinition.find({ createdVia: 'api' }).sort({ _id: 1 }).lean();
      expect(left.map((w) => [w.name, w.pendingIdentity]).sort()).toEqual([['Clos Atendu', true], ['Clos Attendu', false]]);
      expect(left.find((w) => w.pendingIdentity)._id).toEqual(daves._id);
      // The photo of the wine that is public now has a week; the other one went with its row.
      expect((await scans()).map((image) => [String(image.wineDefinition), image.retainUntil > new Date()])).toEqual([[first._id, true]]);
      expect((await eventually(() => models.AuditLog.findOne({ action: 'wine.told_settled_delete' }).lean())).actor.userId).toEqual(world.users.alice._id);

      // The registry answers now, for all of them.
      for (const who of [carol, dave]) expect((await check(who, { newWine: NEW('Clos Attendu') })).body.wine._id).toBe(first._id);
      // Dave's row is merged as any member's, and he does not hear it twice.
      expect((await mergeInto(daves._id, first._id)).body.bottlesMoved).toBe(1);
      expect(await news(dave)).toEqual(told);
    });

    test('merging one into a wine of the registry answers all who told it in the same words', async () => {
      for (const who of [dave, carol]) await tell(who, NEW('Le Grand Exemple'));
      const { wines: [first] } = await queue();
      expect((await mergeInto(first._id, world.wines.red._id)).status).toBe(200);
      for (const who of [dave, carol]) expect((await news(who)).map(([, link]) => link)).toEqual([`/wines/${world.wines.red._id}`]);
      expect([await models.WineTip.countDocuments(), await models.WineDefinition.countDocuments({ createdVia: 'api' })]).toEqual([0, 0]);
    });

    test('nobody hears of a fix that publishes nothing, or of a wine of another colour or country than theirs', async () => {
      await tell(dave, NEW('Clos à Corriger'));
      await byCurator('PATCH', (await rowOf(dave, 'Clos à Corriger'))._id, { appellation: 'Fixin' });
      expect([await news(dave), (await tipsOf(dave)).length]).toEqual([[], 1]);

      await tell(dave, NEW('Clos des Couleurs'));
      await tell(carol, NEW('Clos des Couleurs', { type: 'white' }));
      await tell(bob, NEW('Clos des Couleurs', { country: 'Italy' }));
      await publish((await rowOf(dave, 'Clos des Couleurs'))._id);
      expect([(await news(dave)).length, await news(carol), await news(bob)]).toEqual([1, [], []]);
      expect((await listed()).filter(([name]) => name === 'Clos des Couleurs').map(([, toldBy]) => toldBy)).toEqual([1, 1]);
    });

    test('one who wishes for the wine as well hears of it, and the wish keeps their row', async () => {
      for (const who of [dave, carol]) await tell(who, NEW('Clos du Souhait'));
      await call('POST', '/api/wishlist', { key: carol.key, json: { newWine: NEW('Clos du Souhait') } });
      await publish((await rowOf(dave, 'Clos du Souhait'))._id);
      expect((await news(carol)).length).toBe(1);
      expect((await models.WishlistItem.findOne({ user: carol._id }).lean()).wineDefinition).toEqual((await rowOf(carol, 'Clos du Souhait'))._id);
    });

    test('the curator\'s answer does not wait for all of them to be told', async () => {
      for (const who of [dave, carol]) await tell(who, NEW('Clos Patientant'));
      const { insertMany } = models.Notification;
      let go;
      const held = new Promise((resolve) => { go = resolve; });
      const spy = jest.spyOn(models.Notification, 'insertMany').mockImplementation(async (...args) => { await held; return insertMany.apply(models.Notification, args); });
      try {
        const res = await Promise.race([
          call('PATCH', `/api/somm/pending-wines/${(await rowOf(dave, 'Clos Patientant'))._id}`, { key: curator, json: { identityChecked: true } }),
          new Promise((resolve) => { setTimeout(resolve, 5000, { body: { promoted: 'no answer' } }); }),
        ]);
        expect([res.body.promoted, await news(dave), await news(carol)]).toEqual([true, [], []]);
      } finally {
        go();
        await settled();
        spy.mockRestore();
      }
      expect([(await news(dave)).length, (await news(carol)).length]).toEqual([1, 1]);
    });

    test('where a restart cut it off, the night\'s job goes on: also for those who told it before it was corrected', async () => {
      for (const who of [dave, carol, bob]) await tell(who, NEW('Clos Coupé'));
      const spy = jest.spyOn(models.WineTip, 'deleteOne').mockRejectedValueOnce(new Error('the server stops'));
      await publish((await rowOf(dave, 'Clos Coupé'))._id, { name: 'Clos Recoupé' });
      spy.mockRestore();
      expect(await models.Notification.countDocuments({})).toBe(0);
      await require('../services/uncheckedWineSweepJob').runUncheckedWineSweep({ now: new Date(Date.now() + 2 * 86400000) });
      for (const who of [dave, carol, bob]) expect((await news(who)).length).toBe(1);
      expect(await models.WineDefinition.countDocuments({ name: 'Clos Coupé' })).toBe(0);
    });

    test('a member hears of a wine once, by however many names they told it', async () => {
      for (const name of ['Le Grand Vin', 'Le Vin Exemple', 'Le Rouge Exemple']) await tell(dave, NEW(name));
      const { performWineMerge } = require('../services/wineMergeOps');
      const merge = async (name) => performWineMerge(String((await rowOf(dave, name))._id), String(world.wines.red._id), null);
      await Promise.all(['Le Grand Vin', 'Le Vin Exemple'].map(merge));
      await settled();
      await merge('Le Rouge Exemple');
      await settled();
      expect([(await news(dave)).length, await tipsOf(dave)]).toEqual([1, []]);
    });

    test('a member who publishes a private draft of their own settles nothing for the others', async () => {
      await tell(carol, NEW('Clos du Brouillon'));
      const draft = { name: 'Clos du Brouillon', producer: 'Domaine Nouveau' };
      const { insertedId } = await models.WineDefinition.collection.insertOne({
        ...draft, country: world.wines.red.country, type: 'red', grapes: [], draft: true, pendingIdentity: true, createdBy: dave._id, normalizedKey: draftWineKey(draft.name, draft.producer, String(dave._id), ''),
      });
      const published = await call('POST', `/api/wine-drafts/${insertedId}/publish`, { key: dave.session, json: {} });
      expect(published.status).toBe(200);
      await settled();
      expect(await rowOf(dave, 'Clos du Brouillon')).toMatchObject({ draft: false, pendingIdentity: false });
      expect([await news(carol), (await tipsOf(carol)).length, (await rowOf(carol, 'Clos du Brouillon')).pendingIdentity]).toEqual([[], 1, true]);
    });

    test('a drink that turned out to be no wine is no news, public or not', async () => {
      await tell(dave, NEW('Cidre Doux'));
      const { _id } = await rowOf(dave, 'Cidre Doux');
      await models.WineDefinition.updateOne({ _id }, { $set: { nonWine: true, pendingIdentity: false, uncheckedIdentity: false } });
      await require('../services/wineTips').settleTips(_id);
      expect([await news(dave), (await tipsOf(dave)).length]).toEqual([[], 1]);
    });

    test('two waiting rows that an admin makes one keep one tip for each who told, and show neither the other\'s words', async () => {
      await tell(dave, NEW('Clos Un'));
      await tell(carol, NEW('Clos Deux'));
      await tell(carol, NEW('Clos Un'));
      const [daves, carols, carolsUn] = [await rowOf(dave, 'Clos Un'), await rowOf(carol, 'Clos Deux'), await rowOf(carol, 'Clos Un')];
      const { performWineMerge } = require('../services/wineMergeOps');
      for (const row of [carols, carolsUn]) await performWineMerge(String(row._id), String(daves._id), null);
      const tips = await models.WineTip.find().lean();
      expect(tips.map((tip) => [String(tip.user), String(tip.wineDefinition)]).sort()).toEqual([dave, carol].map((who) => [String(who._id), String(daves._id)]).sort());
      expect(await listed()).toEqual([['Clos Un', 2, 0]]);
      const { toldWines } = (await call('GET', '/api/users/me/export', { key: carol.session })).body;
      expect(toldWines).toEqual([{ name: null, producer: null, toldAt: expect.any(String), addOn: world.addOn.clientId }]);
    });
  });

  // ── The same moment ───────────────────────────────────────────────────────

  describe('at the same moment', () => {
    /** Let something happen between the row and the tip of the next telling. */
    const justBeforeTheTip = (happens) => {
      const { updateOne } = models.WineTip;
      const spy = jest.spyOn(models.WineTip, 'updateOne').mockImplementationOnce(async (...args) => {
        await happens(args[0].wineDefinition);
        spy.mockRestore();
        return updateOne.apply(models.WineTip, args);
      });
    };

    test('two members: a row and a tip each, and one wine for the curators', async () => {
      const both = await Promise.all([dave, carol].map((who) => tell(who, NEW('Clos Simultané'))));
      expect(both.map(answer)).toEqual([TOLD('Clos Simultané'), TOLD('Clos Simultané')]);
      expect(await listed()).toEqual([['Clos Simultané', 2, 0]]);
    });

    test('one member, more wines than may still wait: only as many as there is room for', async () => {
      await tell(dave, NEW('Clos Premier'));
      const [{ words }] = await tipsOf(dave);
      await models.WineTip.insertMany(Array.from({ length: ADDON_LIMITS.toldWaiting - 3 }, () => ({ user: dave._id, wineDefinition: new mongoose.Types.ObjectId(), toldAt: new Date(), words })));
      const all = await Promise.all(['Un', 'Deux', 'Trois', 'Quatre', 'Cinq'].map((nth) => tell(dave, NEW(`Clos ${nth} Ensemble`))));
      expect(all.map(({ status }) => status).sort()).toEqual([201, 201, 429, 429, 429]);
    });

    test('one member, several times: one row and one tip', async () => {
      const all = await Promise.all(Array.from({ length: 5 }, () => tell(dave, NEW('Clos Répété'))));
      expect(all.map(answer)).toEqual(all.map(() => TOLD('Clos Répété')));
      expect([await models.WineDefinition.countDocuments({ createdBy: dave._id, createdVia: 'api' }), (await tipsOf(dave)).length]).toEqual([1, 1]);
    });

    test('a curator publishes the wine: the member is told that it is known, and no tip or photo stays behind', async () => {
      justBeforeTheTip((id) => publish(id));
      const res = await tell(dave, NEW('Clos Publié à Temps'), { photo: await base64(label()) });
      await settled();
      const row = await rowOf(dave, 'Clos Publié à Temps');
      expect([res.status, res.body]).toEqual([200, { wine: expect.objectContaining({ _id: String(row._id), url: expect.any(String) }) }]);
      expect([await tipsOf(dave), await scans(), (await news(dave)).length]).toEqual([[], [], 1]);
    });

    test('the row is swept or merged: the same request, sent again under its key, is applied', async () => {
      const send = () => tell(dave, NEW('Clos Balayé'), { idempotencyKey: 'tell-suite-0000002' });
      justBeforeTheTip((id) => models.WineDefinition.deleteOne({ _id: id }));
      expect((await send()).status).toBe(409);
      expect(answer(await send())).toEqual(TOLD('Clos Balayé'));

      justBeforeTheTip((id) => mergeInto(id, world.wines.red._id));
      expect((await tell(dave, NEW('Clos Balayé'))).status).toBe(409);
      // The tip of a row that is gone goes with the night's sweep.
      await require('../services/wineTips').settleLeftTips();
      expect(await tipsOf(dave)).toEqual([]);
    });

    test('the row goes while the photo is put on it: the photo goes too', async () => {
      const { findOneAndUpdate } = models.WineDefinition;
      const spy = jest.spyOn(models.WineDefinition, 'findOneAndUpdate').mockImplementationOnce((...args) => ({ select: () => ({ lean: async () => {
        spy.mockRestore();
        const before = await findOneAndUpdate.apply(models.WineDefinition, args).lean();
        await models.WineDefinition.deleteOne({ _id: args[0]._id });
        return before;
      } }) }));
      expect((await tell(dave, NEW('Clos Disparu'), { photo: await base64(label()) })).status).toBe(409);
      expect(await scans()).toEqual([]);
      await expectNoStrayFiles();
    });

    test('an admin merges the row: its photo gets a deadline on the public wine, also one that came while the photos were moved', async () => {
      const { performWineMerge } = require('../services/wineMergeOps');
      const photo = await base64(label());
      await tell(carol, NEW('Clos Fusionné'), { photo });
      await tell(dave, NEW('Clos en Fusion'));
      const merge = async (who, name) => performWineMerge(String((await rowOf(who, name))._id), String(world.wines.red._id), null);
      await merge(carol, 'Clos Fusionné');
      await settled();

      const { updateMany } = models.BottleImage;
      const spy = jest.spyOn(models.BottleImage, 'updateMany').mockImplementationOnce(async (...args) => {
        const moved = await updateMany.apply(models.BottleImage, args);
        expect((await tell(dave, NEW('Clos en Fusion'), { photo })).status).toBe(201);
        return moved;
      });
      await merge(dave, 'Clos en Fusion');
      spy.mockRestore();
      await settled();
      expect((await scans()).map((image) => [String(image.wineDefinition), image.retainUntil > new Date()])).toEqual([[String(world.wines.red._id), true], [String(world.wines.red._id), true]]);
      expect([(await news(dave)).length, (await news(carol)).length]).toEqual([1, 1]);
    });

    test('a photo that arrives while the curator reads the row gets its deadline all the same', async () => {
      await tell(dave, NEW('Clos en Lecture'));
      const { loadPendingWine, applyPendingFix } = require('../services/pendingWineOps');
      const { wine } = await loadPendingWine((await rowOf(dave, 'Clos en Lecture'))._id);
      await tell(dave, NEW('Clos en Lecture'), { photo: await base64(label()) });
      expect((await applyPendingFix(wine, { identityChecked: true }, String(world.users.alice._id))).promoted).toBe(true);
      await settled();
      expect((await scans()).map((image) => image.retainUntil > new Date())).toEqual([true]);
    });

    test('two who settle it at once bring the news once', async () => {
      await tell(dave, NEW('Clos Deux Fois'));
      const { _id } = await rowOf(dave, 'Clos Deux Fois');
      await models.WineDefinition.updateOne({ _id }, { $set: { pendingIdentity: false, uncheckedIdentity: false } });
      const { settleTips, settleLeftTips } = require('../services/wineTips');
      await Promise.all([settleTips(_id), settleTips(_id), settleLeftTips()]);
      expect((await news(dave)).length).toBe(1);
    });
  });

  // ── Afterwards ────────────────────────────────────────────────────────────

  test('a wine that the member adds after telling it is the same row', async () => {
    await tell(dave, NEW('Clos Acheté'));
    const { _id } = await rowOf(dave, 'Clos Acheté');
    const wish = await call('POST', '/api/wishlist', { key: dave.key, json: { newWine: NEW('Clos Acheté') } });
    const bottle = await call('POST', '/api/bottles', { key: dave.key, json: { cellar: String(world.cellars.daves._id), newWine: NEW('Clos Acheté') } });
    for (const res of [wish, bottle]) expect([res.status, res.body.wine]).toEqual([201, expect.objectContaining({ _id: String(_id), created: false, waitsForCheck: true })]);
    expect(await listed()).toEqual([['Clos Acheté', 1, 1]]);
    // And the bottle does not count as another telling, nor end the first.
    expect(await tipsOf(dave)).toHaveLength(1);
  });

  test('the sweep leaves a wine that is told and takes it, with its photo, when the tip has lapsed', async () => {
    const { runUncheckedWineSweep } = require('../services/uncheckedWineSweepJob');
    await tell(dave, NEW('Clos Oublié'), { photo: await base64(label()) });
    const tomorrow = { now: new Date(Date.now() + 2 * 86400000) };
    await runUncheckedWineSweep(tomorrow);
    expect(await rowOf(dave, 'Clos Oublié')).toMatchObject({ uncheckedIdentity: true });

    const lapses = (await models.WineTip.collection.indexes()).find((index) => index.expireAfterSeconds);
    expect([lapses.key, lapses.expireAfterSeconds]).toEqual([{ toldAt: 1 }, 180 * 86400]);
    await models.WineTip.deleteMany({});
    await runUncheckedWineSweep(tomorrow);
    expect([await rowOf(dave, 'Clos Oublié'), await scans(), await news(dave)]).toEqual([null, [], []]);
  });

  test('one that names no producer goes in the same way on a server that does not check its members\' wines', async () => {
    const { runUncheckedWineSweep } = require('../services/uncheckedWineSweepJob');
    const tomorrow = { now: new Date(Date.now() + 2 * 86400000) };
    contributionReview.set({ enabled: false });
    try {
      await tell(dave, { name: 'Clos Sans Nom', country: 'France' }, { photo: await base64(label()) });
      expect(await rowOf(dave, 'Clos Sans Nom')).toMatchObject({ pendingIdentity: true });
      await runUncheckedWineSweep(tomorrow);
      expect(await rowOf(dave, 'Clos Sans Nom')).not.toBeNull();
      await models.WineTip.deleteMany({});
      await runUncheckedWineSweep(tomorrow);
      expect([await rowOf(dave, 'Clos Sans Nom'), await scans()]).toEqual([null, []]);
    } finally {
      contributionReview.set({ enabled: true });
    }
  });

  test('a wine that became public some other way is told by the night\'s sweep, and one that is no wine by nobody', async () => {
    const { settleLeftTips } = require('../services/wineTips');
    for (const name of ['Clos Autrement', 'Cidre Fermier', 'Clos Patient']) await tell(dave, NEW(name));
    await models.WineDefinition.updateOne({ name: 'Clos Autrement' }, { $set: { pendingIdentity: false, uncheckedIdentity: false } });
    await models.WineDefinition.updateOne({ name: 'Cidre Fermier' }, { $set: { nonWine: true } });
    await settleLeftTips();
    expect((await news(dave)).map(([message]) => message)).toEqual([expect.stringContaining('Clos Autrement')]);
    expect((await tipsOf(dave)).map((tip) => tip.wineDefinition)).toEqual([(await rowOf(dave, 'Clos Patient'))._id]);
  });

  // Last: it erases a member.
  test('with the account go the tip, the row and the photo, and what others told stays as it is', async () => {
    const photo = await base64(label());
    for (const who of [bob, dave]) await tell(who, NEW('Clos du Départ'), { photo });
    const daves = await rowOf(dave, 'Clos du Départ');
    const { purgeUserData } = require('../services/userDataRegistry');
    await purgeUserData(String(bob._id), bob.email);

    expect([await tipsOf(bob), await rowOf(bob, 'Clos du Départ')]).toEqual([[], null]);
    expect(await models.WineDefinition.find({ name: 'Clos du Départ' }).lean()).toEqual([daves]);
    expect((await scans()).map((image) => image.uploadedBy)).toEqual([dave._id]);
    expect(await listed()).toEqual([['Clos du Départ', 1, 0]]);
  });

  test('telling never reached for a paid model', async () => {
    await tell(dave, NEW('Clos Gratuit'), { photo: await base64(label()) });
    await check(dave, { newWine: NEW('Clos Gratuit') });
    expect(mockAi).not.toHaveBeenCalled();
  });
});
