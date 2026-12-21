/**
 * An admin edit that promotes a pending wine runs the promotion follow-through.
 *
 * The model's pre-validate hook promotes a pending wine on any save() that
 * completes its identity. The curator's fix and draft publish then run
 * services/pendingWineOps.runPromotionFollowThrough (search, embeddings,
 * enrichment, the wine's rows in the maturity queue). The admin PUT and POST
 * /:id/strip-producer save too, so they must run it as well, or a wine they
 * promote never reaches the sommelier's maturity queue.
 *
 * The save mock plays the hook: it clears pendingIdentity when the test says
 * this save promotes. Mock style follows wines.reenrichOnEdit.test.js.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../../models/WineDefinition', () => {
  const ctor = jest.fn();
  ctor.find = jest.fn(); ctor.findById = jest.fn(); ctor.findOne = jest.fn(); ctor.countDocuments = jest.fn();
  ctor.bulkWrite = jest.fn(); ctor.updateMany = jest.fn(); ctor.updateOne = jest.fn();
  return ctor;
});
jest.mock('../../models/Bottle', () => ({ aggregate: jest.fn(), countDocuments: jest.fn(), distinct: jest.fn() }));
jest.mock('../../models/BottleImage', () => ({}));
jest.mock('../../models/WineVintageProfile', () => ({}));
jest.mock('../../models/WineVintagePrice', () => ({}));
jest.mock('../../models/WineReport', () => ({}));
jest.mock('../../models/Review', () => ({}));
jest.mock('../../models/Discussion', () => ({}));
jest.mock('../../models/DiscussionReply', () => ({}));
jest.mock('../../models/WineEmbedding', () => ({}));
jest.mock('../../models/WineNotDuplicate', () => ({ find: jest.fn() }));
jest.mock('../../models/WineList', () => ({}));
jest.mock('../../models/WishlistItem', () => ({}));
jest.mock('../../models/PriceTrackingRequest', () => ({}));
jest.mock('../../models/PriceTrackingSkip', () => ({}));
jest.mock('../../models/CommunityWinePrice', () => ({}));
jest.mock('../../models/JournalEntry', () => ({}));
jest.mock('../../models/Recommendation', () => ({}));
jest.mock('../../models/RestockAlert', () => ({}));
jest.mock('../../models/WineRequest', () => ({}));
jest.mock('../../models/Country', () => ({ findById: jest.fn() }));
jest.mock('../../services/vectorStore', () => ({}));
jest.mock('../../services/imageProcessor', () => ({ unlinkImageFiles: jest.fn() }));
jest.mock('../../services/embeddingJob', () => ({ embedSinglePair: jest.fn() }));
jest.mock('../../services/search', () => ({ indexWine: jest.fn(), removeWine: jest.fn() }));
jest.mock('../../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../../services/indexNow', () => ({ submitUrls: jest.fn() }));
jest.mock('../../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
jest.mock('../../services/enrichmentJob', () => ({
  reenrichAfterRecordEdit: jest.fn(),
  enrichWineById: jest.fn(),
  releaseHeldProfile: jest.fn().mockResolvedValue(true),
  profileInputsSnapshot: jest.requireActual('../../services/enrichmentJob').profileInputsSnapshot,
}));
jest.mock('../../services/crossFieldScan', () => ({ detectBlockingProducerIssue: jest.fn(async () => null) }));
jest.mock('../../services/appellationResolve', () => ({ resolveCanonicalAppellation: jest.fn(async (v) => v) }));
jest.mock('../../services/pendingWineOps', () => ({ runPromotionFollowThrough: jest.fn(async () => {}) }));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const WineDefinition = require('../../models/WineDefinition');
const { runPromotionFollowThrough } = require('../../services/pendingWineOps');
const adminWinesRouter = require('./wines');

const WINE_ID = '64b0000000000000000000c1';
const adminToken = () => jwt.sign({ id: '64b000000000000000000001', roles: ['admin'] }, 'test-secret');

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin/wines', adminWinesRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });

const send = (method, path, body) => fetch(`${baseUrl}/api/admin/wines/${WINE_ID}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken()}` },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

// `promotes`: whether this save completes the identity (what the model's
// pre-validate hook decides in the real model).
const mkWine = ({ pending, promotes, ...over }) => {
  const wine = {
    _id: WINE_ID, name: 'Saint-Émilion', producer: 'Enclos de la Collégiale', appellation: 'Saint-Émilion',
    type: 'red', draft: false, pendingIdentity: pending, aiProfile: null, slug: 'saint-emilion', ...over,
  };
  wine.save = jest.fn(async () => { if (promotes) wine.pendingIdentity = false; return wine; });
  wine.populate = jest.fn().mockResolvedValue(wine);
  return wine;
};

beforeEach(() => {
  jest.clearAllMocks();
  WineDefinition.find.mockReturnValue({ select() { return this; }, limit() { return this; }, lean: async () => [] });
});

describe('PUT /:id', () => {
  test('an edit that promotes a pending wine runs the follow-through once, after the save', async () => {
    const wine = mkWine({ pending: true, promotes: true });
    WineDefinition.findById.mockResolvedValue(wine);

    const res = await send('PUT', '', { name: 'Saint-Émilion', producer: 'Enclos de la Collégiale', type: 'red' });
    expect(res.status).toBe(200);
    expect(runPromotionFollowThrough).toHaveBeenCalledTimes(1);
    expect(runPromotionFollowThrough).toHaveBeenCalledWith(wine);
    expect(wine.save.mock.invocationCallOrder[0]).toBeLessThan(runPromotionFollowThrough.mock.invocationCallOrder[0]);
  });

  test('an edit of a wine that stays pending does not run it', async () => {
    WineDefinition.findById.mockResolvedValue(mkWine({ pending: true, promotes: false }));
    const res = await send('PUT', '', { name: 'Saint-Émilion', producer: 'Enclos de la Collégiale', type: 'red' });
    expect(res.status).toBe(200);
    expect(runPromotionFollowThrough).not.toHaveBeenCalled();
  });

  test('an edit of a published wine does not run it', async () => {
    WineDefinition.findById.mockResolvedValue(mkWine({ pending: false, promotes: false }));
    const res = await send('PUT', '', { name: 'Saint-Émilion', producer: 'Enclos de la Collégiale', type: 'red' });
    expect(res.status).toBe(200);
    expect(runPromotionFollowThrough).not.toHaveBeenCalled();
  });
});

describe('POST /:id/strip-producer', () => {
  test('a rename that promotes a pending wine runs the follow-through', async () => {
    const wine = mkWine({ pending: true, promotes: true, name: 'Keller Riesling Kabinett', producer: 'Keller' });
    WineDefinition.findById.mockResolvedValue(wine);

    const res = await send('POST', '/strip-producer');
    expect(res.status).toBe(200);
    expect(wine.name).toBe('Riesling Kabinett');
    expect(runPromotionFollowThrough).toHaveBeenCalledWith(wine);
  });

  test('a rename of a published wine does not run it', async () => {
    WineDefinition.findById.mockResolvedValue(mkWine({ pending: false, promotes: false, name: 'Keller Riesling Kabinett', producer: 'Keller' }));
    const res = await send('POST', '/strip-producer');
    expect(res.status).toBe(200);
    expect(runPromotionFollowThrough).not.toHaveBeenCalled();
  });
});
