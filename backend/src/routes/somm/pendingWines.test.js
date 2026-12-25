/**
 * /api/somm/pending-wines — the REST half of the pending-identity queue.
 *
 * Pins the ROUTE MATRIX (a plain user is 403, somm and admin are 200), the
 * ANONYMISATION contract (no creator identity ever leaves the server — the
 * #930 rule, and this payload also travels over MCP), the refusal to edit a row
 * that is no longer pending (409, not 404 — the id is real), the audit event,
 * and the promotion follow-through: a completed identity must (re)enter
 * Meilisearch, be re-embedded, and re-seed its maturity rows, because it was
 * excluded from all three while pending.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../../models/WineDefinition', () => ({
  find: jest.fn(),
  findById: jest.fn(),
  findOne: jest.fn(),
  countDocuments: jest.fn(),
  distinct: jest.fn(),
  aggregate: jest.fn(),
  populate: jest.fn(async (docs) => docs),
}));
// The merge of a queue row into a published wine re-points every model that
// references a wine; its own behaviour is pinned in
// services/uncheckedWines.mongo.test.js against a real database.
jest.mock('../../services/wineMergeOps', () => ({ performWineMerge: jest.fn() }));
jest.mock('../../models/BottleImage', () => ({ find: jest.fn() }));
jest.mock('../../models/Bottle', () => ({ find: jest.fn(), distinct: jest.fn(), collection: { name: 'bottles' } }));
jest.mock('../../models/Cellar', () => ({ distinct: jest.fn() }));
jest.mock('../../models/DeletedBottle', () => ({ distinct: jest.fn() }));
jest.mock('../../models/Country', () => ({ findOne: jest.fn() }));
jest.mock('../../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../../services/search', () => ({
  indexWine: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../services/embeddingJob', () => ({
  reembedActiveVintages: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../services/indexNow', () => ({ submitUrls: jest.fn() }));
jest.mock('../../utils/vintageProfile', () => ({
  ensurePendingVintageProfile: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../services/findOrCreateWine', () => ({
  findOrCreateRegion: jest.fn().mockResolvedValue({ _id: 'region-1' }),
}));
// The write path's cross-field pre-flight (a producer that is really a region /
// grape / placeholder is refused). Its own gating is pinned in
// services/pendingWineOps.identityGates.test.js; here it must simply not reach
// for the taxonomy collections.
jest.mock('../../services/crossFieldScan', () => ({
  detectCrossFieldForValues: jest.fn().mockResolvedValue(null),
}));
// Same reason: the appellation a curator writes is resolved against the curated
// registry, and that lookup must not reach the real Appellation collection here.
// The resolve itself is pinned in services/pendingWineOps.identityGates.test.js.
jest.mock('../../services/appellationResolve', () => ({
  resolveCanonicalAppellation: jest.fn(async (v) => v),
}));
// What members told has a suite of its own on a real MongoDB (routes/wineTell.mongo.test.js); here nobody told anything.
jest.mock('../../services/wineTips', () => ({ toldInQueue: jest.fn(async (notHeld) => ({ toldBy: new Map(), notHeld, twins: [] })), settleTips: jest.fn() }));
jest.mock('../../services/wineProfileOps', () => ({
  resolveGrapeIdsStrict: jest.fn(),
  GRAPES_MAX: 20,
  GRAPE_NAME_MAX: 200,
  WINE_TYPES: ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'],
}));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const WineDefinition = require('../../models/WineDefinition');
const BottleImage = require('../../models/BottleImage');
const Bottle = require('../../models/Bottle');
const Cellar = require('../../models/Cellar');
const DeletedBottle = require('../../models/DeletedBottle');
const Country = require('../../models/Country');
const { logAudit } = require('../../services/audit');
const searchService = require('../../services/search');
const { reembedActiveVintages } = require('../../services/embeddingJob');
const { ensurePendingVintageProfile } = require('../../utils/vintageProfile');
const { resolveGrapeIdsStrict } = require('../../services/wineProfileOps');
const { performWineMerge } = require('../../services/wineMergeOps');
const router = require('./pendingWines');

const oid = (c) => c.repeat(24);
const W1 = oid('a');
const CREATOR = oid('9');
const SCAN = oid('5');
const IMG = oid('6');
const BOTTLE = oid('7');

const tokenFor = (roles) => jwt.sign({ id: oid('1'), roles }, 'test-secret');

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/somm/pending-wines', router);
  // Stands in for the app's central error handler.
  app.use((err, _req, res, _next) => res.status(500).json({ error: 'central handler' }));
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });

const leanChain = (rows) => {
  const chain = {
    sort: jest.fn(() => chain),
    skip: jest.fn(() => chain),
    limit: jest.fn(() => chain),
    populate: jest.fn(() => chain),
    select: jest.fn(() => chain),
    lean: jest.fn().mockResolvedValue(rows),
  };
  return chain;
};

const WINE_ROW = {
  _id: W1,
  name: 'Kaefferkopf',
  producer: '',
  appellation: null,
  region: { name: 'Alsace' },
  country: { name: 'France' },
  grapes: [{ name: 'Riesling' }],
  type: 'white',
  createdAt: new Date('2026-08-11T09:00:00Z'),
  createdVia: 'ui',
  createdBy: CREATOR,          // must NOT reach the payload
  scanImage: SCAN,
};

/** A savable wine doc whose save() runs the real promotion rule. */
const wineDoc = (over = {}) => {
  const doc = {
    _id: W1,
    name: 'Kaefferkopf',
    producer: '',
    appellation: null,
    type: 'white',
    country: 'country-1',
    region: null,
    grapes: [],
    slug: 'kaefferkopf',
    pendingIdentity: true,
    ...over,
  };
  doc.save = jest.fn(async () => {
    // Mirror the model hook: a real producer + name promotes.
    if (doc.pendingIdentity && doc.producer && doc.producer.trim() && doc.name) {
      doc.pendingIdentity = false;
    }
    return doc;
  });
  return doc;
};

beforeEach(() => {
  jest.clearAllMocks();
  WineDefinition.find.mockReturnValue(leanChain([WINE_ROW]));
  WineDefinition.countDocuments.mockResolvedValue(1);
  Bottle.find.mockReturnValue(leanChain([{ _id: BOTTLE, wineDefinition: W1 }]));
  Bottle.distinct.mockResolvedValue(['2019']);
  // No deleted cellar and no recently deleted bottle: nothing is left out.
  Cellar.distinct.mockResolvedValue([]);
  DeletedBottle.distinct.mockResolvedValue([]);
  BottleImage.find.mockImplementation((q) => {
    // Two different queries: the bottle-photo lookup ($or) and the scan lookup.
    if (q && q.$or) return leanChain([{ _id: IMG, bottle: BOTTLE, originalUrl: '/api/uploads/originals/x.jpg' }]);
    return leanChain([{ _id: SCAN, originalUrl: '/api/uploads/originals/scan.jpg' }]);
  });
  resolveGrapeIdsStrict.mockResolvedValue({ ok: true, ids: ['g1'], names: ['Riesling'] });
  Country.findOne.mockResolvedValue({ _id: 'country-1' });
});

const get = (token, qs = '') => fetch(`${baseUrl}/api/somm/pending-wines${qs}`, {
  headers: { Authorization: `Bearer ${token}` },
});
const patch = (token, id, body) => fetch(`${baseUrl}/api/somm/pending-wines/${id}`, {
  method: 'PATCH',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

describe('auth matrix', () => {
  test('a plain user is 403 on both verbs', async () => {
    const token = tokenFor(['user']);
    expect((await get(token)).status).toBe(403);
    expect((await patch(token, W1, { producer: 'X' })).status).toBe(403);
  });

  test('no token is 401', async () => {
    expect((await fetch(`${baseUrl}/api/somm/pending-wines`)).status).toBe(401);
  });

  test.each([['somm'], ['admin']])('%s gets the queue', async (role) => {
    expect((await get(tokenFor([role]))).status).toBe(200);
  });
});

describe('GET — projection and anonymisation', () => {
  test('returns the wine, its images and its bottle count — and NO creator', async () => {
    const res = await get(tokenFor(['somm']));
    const body = await res.json();

    expect(body.wines).toHaveLength(1);
    const row = body.wines[0];
    expect(row).toMatchObject({
      name: 'Kaefferkopf',
      producer: null,             // '' surfaces as null, never an empty quoted string
      regionName: 'Alsace',
      countryName: 'France',
      grapeNames: ['Riesling'],
      createdVia: 'ui',
      bottleCount: 1,
      scanImageId: String(SCAN),
    });
    expect(row.bottleImageIds).toEqual([String(IMG)]);

    // The privacy line of the feature, asserted on the SERIALIZED payload so a
    // future field rename cannot sneak an identity through.
    const raw = JSON.stringify(body);
    expect(raw).not.toContain(CREATOR);
    expect(raw).not.toMatch(/createdBy|username|email/i);
  });

  test('createdVia filter is applied from the static allowlist only', async () => {
    await get(tokenFor(['somm']), '?createdVia=import');
    expect(WineDefinition.find).toHaveBeenCalledWith(
      expect.objectContaining({ pendingIdentity: true, createdVia: 'import' }));

    jest.clearAllMocks();
    WineDefinition.find.mockReturnValue(leanChain([]));
    WineDefinition.countDocuments.mockResolvedValue(0);
    await get(tokenFor(['somm']), '?createdVia=' + encodeURIComponent('{"$ne":null}'));
    expect(WineDefinition.find).toHaveBeenCalledWith(
      { pendingIdentity: true, identityUnavailable: { $ne: true }, draft: { $ne: true }, nonWine: { $ne: true } });
  });

  test('rows dispositioned "no producer on the label" are excluded, and ?includeUnavailable=1 shows them', async () => {
    await get(tokenFor(['somm']));
    expect(WineDefinition.find).toHaveBeenCalledWith(
      { pendingIdentity: true, identityUnavailable: { $ne: true }, draft: { $ne: true }, nonWine: { $ne: true } });

    jest.clearAllMocks();
    WineDefinition.find.mockReturnValue(leanChain([]));
    WineDefinition.countDocuments.mockResolvedValue(0);
    await get(tokenFor(['somm']), '?includeUnavailable=1');
    expect(WineDefinition.find).toHaveBeenCalledWith({ pendingIdentity: true, draft: { $ne: true }, nonWine: { $ne: true } });
  });
});

describe('GET — wines nobody holds while their bottles can be restored', () => {
  test('they are left out of the page and every figure, and notHeldTotal counts them', async () => {
    const LEFT_OUT = oid('b');
    Cellar.distinct.mockResolvedValue([oid('c')]);
    WineDefinition.distinct.mockResolvedValue([LEFT_OUT]);
    // First the wines in the deleted cellar, then the ones held elsewhere: none.
    Bottle.distinct.mockResolvedValueOnce([LEFT_OUT]).mockResolvedValueOnce([]);

    const body = await (await get(tokenFor(['somm']))).json();

    expect(body.notHeldTotal).toBe(1);
    const filters = [WineDefinition.find, WineDefinition.countDocuments].flatMap((fn) => fn.mock.calls.map(([q]) => q));
    expect(filters).toHaveLength(6);
    for (const q of filters) expect(q).toMatchObject({ pendingIdentity: true, _id: { $nin: [LEFT_OUT] } });
  });

  test('with nothing left out the figure is 0', async () => {
    expect((await (await get(tokenFor(['somm']))).json()).notHeldTotal).toBe(0);
  });

  test('a failed read goes to the central error handler', async () => {
    Cellar.distinct.mockRejectedValue(new Error('database gone'));
    const res = await get(tokenFor(['somm']));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'central handler' });
  });
});

describe('PATCH — fix, promote, audit', () => {
  test('completing producer + name promotes and runs the whole follow-through', async () => {
    const doc = wineDoc();
    WineDefinition.findById.mockResolvedValue(doc);

    const res = await patch(tokenFor(['somm']), W1, {
      producer: 'Cave de Kaysersberg', name: 'Kaefferkopf', countryName: 'France',
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.promoted).toBe(true);
    expect(body.wine.pendingIdentity).toBe(false);
    expect(doc.producer).toBe('Cave de Kaysersberg');
    // normalizedKey regenerated from the completed identity — this is what
    // moves the row out of the pending key namespace.
    expect(doc.normalizedKey).toBe('cave de kaysersberg:kaefferkopf:');

    // Everything the row was excluded from while pending, let back in:
    expect(searchService.indexWine).toHaveBeenCalledWith(W1);
    expect(reembedActiveVintages).toHaveBeenCalledWith(W1);
    expect(ensurePendingVintageProfile).toHaveBeenCalledWith(W1, '2019');
  });

  test('a partial fix that leaves the producer empty does NOT promote', async () => {
    const doc = wineDoc();
    WineDefinition.findById.mockResolvedValue(doc);

    const res = await patch(tokenFor(['somm']), W1, { appellation: 'Kaefferkopf' });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.promoted).toBe(false);
    expect(searchService.indexWine).not.toHaveBeenCalled();
  });

  test('the audit event carries the field diff and the promotion outcome', async () => {
    WineDefinition.findById.mockResolvedValue(wineDoc());

    await patch(tokenFor(['admin']), W1, { producer: 'Cave de Kaysersberg' });

    expect(logAudit).toHaveBeenCalledWith(
      expect.anything(),
      'wine.pending_fix',
      { type: 'wine', id: W1 },
      expect.objectContaining({
        fields: ['producer'],
        promoted: true,
        diff: expect.objectContaining({ producer: { from: null, to: 'Cave de Kaysersberg' } }),
      }),
    );
  });

  test('a wine that is no longer pending is a 409, not a 404 — the id IS real', async () => {
    WineDefinition.findById.mockResolvedValue(wineDoc({ pendingIdentity: false, producer: 'X' }));

    const res = await patch(tokenFor(['somm']), W1, { producer: 'Y' });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/not in the pending-identity queue/);
  });

  test('a missing wine is a 404', async () => {
    WineDefinition.findById.mockResolvedValue(null);
    expect((await patch(tokenFor(['somm']), W1, { producer: 'Y' })).status).toBe(404);
  });

  test('an empty patch is a 400', async () => {
    expect((await patch(tokenFor(['somm']), W1, {})).status).toBe(400);
  });

  test('producer cannot be EMPTIED — this queue exists to fill it', async () => {
    const res = await patch(tokenFor(['somm']), W1, { producer: '   ' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/cannot be emptied/);
  });

  test('an unknown country is a 400 and mints nothing', async () => {
    Country.findOne.mockResolvedValue(null);
    WineDefinition.findById.mockResolvedValue(wineDoc());

    const res = await patch(tokenFor(['somm']), W1, { producer: 'Cave de Kaysersberg',countryName: 'Atlantis' });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Unknown country/);
  });

  test('an unknown grape is a 400 — varieties are never minted from this queue', async () => {
    resolveGrapeIdsStrict.mockResolvedValue({ ok: false, unmatched: ['Nonsensegrape'] });
    WineDefinition.findById.mockResolvedValue(wineDoc());

    const res = await patch(tokenFor(['somm']), W1, { producer: 'Cave de Kaysersberg',grapeNames: ['Nonsensegrape'] });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Not in the grape taxonomy/);
  });

  /**
   * "No producer on the label" — a REVERSIBLE queue disposition, not a
   * promotion. Some bottles genuinely print no producer; promoting one would
   * wreck deduplication (producer is 45% of the composite score).
   */
  test('identityUnavailable rides the same PATCH and does NOT promote', async () => {
    const doc = wineDoc();
    WineDefinition.findById.mockResolvedValue(doc);

    const res = await patch(tokenFor(['somm']), W1, { identityUnavailable: true });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.promoted).toBe(false);
    expect(body.wine.identityUnavailable).toBe(true);
    expect(body.wine.pendingIdentity).toBe(true);
    expect(logAudit).toHaveBeenCalledWith(
      expect.anything(), 'wine.pending_fix', { type: 'wine', id: doc._id },
      expect.objectContaining({ fields: ['identityUnavailable'], promoted: false })
    );
  });

  test('a non-boolean disposition is a 400', async () => {
    WineDefinition.findById.mockResolvedValue(wineDoc());
    const res = await patch(tokenFor(['somm']), W1, { identityUnavailable: 'yes' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/must be true or false/);
  });

  test('a duplicate-identity save is a 409 telling the curator to merge', async () => {
    const doc = wineDoc();
    doc.save = jest.fn(async () => { const e = new Error('dup'); e.code = 11000; throw e; });
    WineDefinition.findById.mockResolvedValue(doc);

    const res = await patch(tokenFor(['somm']), W1, { producer: 'Cave de Kaysersberg' });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/merge them instead/);
  });
});

/**
 * The wines from a member's cellar file that wait for a curator's check ride
 * the same queue: a filter lists only them, a duplicate refusal names the wine
 * it collided with, and a row that IS a published wine is merged into it.
 */
describe('wines waiting for a check', () => {
  const TWIN = oid('b');
  const merge = (token, id, body) => fetch(`${baseUrl}/api/somm/pending-wines/${id}/merge`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const leanDoc = (doc) => ({ select: () => ({ lean: async () => doc }) });

  test('?kind=needs_check lists only them, the deferred ones last and bottles in a cellar first in each, and the envelope counts them', async () => {
    WineDefinition.aggregate.mockResolvedValue([{ ...WINE_ROW, producer: 'Cave de Kaysersberg', uncheckedIdentity: true, createdVia: 'import' }]);

    const body = await (await get(tokenFor(['somm']), '?kind=needs_check')).json();

    // The order itself is pinned against a real database in
    // services/pendingWineCellarOrder.mongo.test.js.
    const pipeline = WineDefinition.aggregate.mock.calls[0][0];
    expect(pipeline[0].$match).toMatchObject({ pendingIdentity: true, uncheckedIdentity: true });
    expect(pipeline.find((st) => st.$sort).$sort).toEqual({ deferredRank: 1, wanted: -1, 'checkDeferral.at': 1, createdAt: 1, _id: 1 });
    expect(WineDefinition.find).not.toHaveBeenCalled();
    expect(body.wines[0]).toMatchObject({ unchecked: true, producer: 'Cave de Kaysersberg' });
    expect(body.uncheckedTotal).toBe(1);
  });

  test('an unknown kind is ignored: both halves, newest first', async () => {
    const chain = leanChain([WINE_ROW]);
    WineDefinition.find.mockReturnValue(chain);
    await get(tokenFor(['somm']), '?kind=everything');
    expect(WineDefinition.find.mock.calls[0][0].uncheckedIdentity).toBeUndefined();
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
  });

  test('a check that duplicates a published wine is a 409 that names it', async () => {
    const doc = wineDoc({ producer: 'Cave de Kaysersberg', uncheckedIdentity: true });
    doc.save = jest.fn(async () => { const e = new Error('dup'); e.code = 11000; throw e; });
    WineDefinition.findById.mockResolvedValue(doc);
    WineDefinition.findOne.mockReturnValue(leanDoc({ _id: TWIN, name: 'Kaefferkopf', producer: 'Cave de Kaysersberg', pendingIdentity: false }));

    const res = await patch(tokenFor(['somm']), W1, { identityChecked: true });

    expect(res.status).toBe(409);
    expect((await res.json()).duplicate).toEqual({
      wineId: TWIN, name: 'Kaefferkopf', producer: 'Cave de Kaysersberg', appellation: null, published: true, nonWine: false,
    });
  });

  test('POST /:id/merge moves the row onto the published wine', async () => {
    const row = wineDoc({ producer: 'Cave de Kaysersberg', uncheckedIdentity: true });
    WineDefinition.findById.mockResolvedValueOnce(row); // the queue row
    WineDefinition.findOne.mockReturnValue(leanDoc({ _id: TWIN, name: 'Kaefferkopf', producer: 'Cave de Kaysersberg', pendingIdentity: false })); // the target
    performWineMerge.mockResolvedValue({ bottlesMoved: 3, target: { _id: TWIN, name: 'Kaefferkopf', producer: 'Cave de Kaysersberg' } });

    const res = await merge(tokenFor(['somm']), W1, { intoWineId: TWIN });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ mergedWineId: W1, intoWineId: TWIN, bottlesMoved: 3 });
    expect(performWineMerge).toHaveBeenCalledWith(W1, TWIN, expect.anything());
    // The target is looked up by the validated id string, compared for equality.
    expect(WineDefinition.findOne).toHaveBeenCalledWith({ _id: { $eq: TWIN } });
    // The vintages still in a cellar get their maturity row on the target.
    expect(ensurePendingVintageProfile).toHaveBeenCalledWith(TWIN, '2019');
  });

  test('the target must be a published wine: a pending one is a 409 and nothing moves', async () => {
    WineDefinition.findById.mockResolvedValueOnce(wineDoc({ producer: 'Cave de Kaysersberg', uncheckedIdentity: true }));
    WineDefinition.findOne.mockReturnValue(leanDoc({ _id: TWIN, name: 'Kaefferkopf', pendingIdentity: true }));

    const res = await merge(tokenFor(['somm']), W1, { intoWineId: TWIN });

    expect(res.status).toBe(409);
    expect(performWineMerge).not.toHaveBeenCalled();
  });

  test('only a row of the queue is merged away; a plain user is refused', async () => {
    WineDefinition.findById.mockResolvedValueOnce(wineDoc({ producer: 'Cave de Kaysersberg', pendingIdentity: false }));
    expect((await merge(tokenFor(['admin']), W1, { intoWineId: TWIN })).status).toBe(409);

    WineDefinition.findById.mockResolvedValueOnce(wineDoc({ uncheckedIdentity: true }));
    expect((await merge(tokenFor(['somm']), W1, {})).status).toBe(400);

    // An id that is not a plain string never reaches the query.
    WineDefinition.findById.mockResolvedValueOnce(wineDoc({ uncheckedIdentity: true }));
    expect((await merge(tokenFor(['somm']), W1, { intoWineId: { $ne: null } })).status).toBe(400);
    expect(WineDefinition.findOne).not.toHaveBeenCalled();

    expect((await merge(tokenFor(['user']), W1, { intoWineId: TWIN })).status).toBe(403);
    expect(performWineMerge).not.toHaveBeenCalled();
  });
});

describe('a wine waiting for a check, through the REST fix', () => {
  test('a fix without the check says the wine is still waiting, not that it lacks a producer', async () => {
    WineDefinition.findById.mockResolvedValue(wineDoc({ producer: 'Cave de Kaysersberg', uncheckedIdentity: true }));
    // The model hook keeps such a row pending; mirror it.
    const doc = await WineDefinition.findById();
    doc.save = jest.fn(async () => doc);

    const res = await patch(tokenFor(['somm']), W1, { appellation: 'Alsace Grand Cru' });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.promoted).toBe(false);
    expect(body.message).toMatch(/still waiting for a check/);
  });

  test('"no producer on the label" is refused for a wine that has a producer', async () => {
    WineDefinition.findById.mockResolvedValue(wineDoc({ producer: 'Cave de Kaysersberg', uncheckedIdentity: true }));

    const res = await patch(tokenFor(['somm']), W1, { identityUnavailable: true });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/has a producer/);
  });
});
