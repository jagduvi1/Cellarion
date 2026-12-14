/**
 * GET /api/bottles/:id — the "pending photo" lookup, pinned.
 *
 * The RAW frame handed to the label scanner — background, table and all —
 * must never show on a bottle page or cellar list. That frame is kept as a
 * private kind:'label-scan' row so a curator can read a misread label; it
 * carries the wine it minted and sits at status 'uploaded' with no processed
 * file, so a by-wine arm of this lookup would match it and
 * `processedUrl || originalUrl` would resolve to the raw upload served from
 * /api/uploads/originals/. The lookup must exclude label scans.
 */
const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

jest.mock('../services/search', () => ({
  indexWine: jest.fn(),
  getIsAvailable: jest.fn(() => false),
}));
jest.mock('../services/bottleLot', () => ({ findLotSiblingIds: jest.fn().mockResolvedValue([]) }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/embeddingJob', () => ({ embedSinglePair: jest.fn().mockResolvedValue(undefined), reembedActiveVintages: jest.fn() }));
jest.mock('../services/enrichmentJob', () => ({ enrichWineById: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/restockChecker', () => ({ checkRestockAlerts: jest.fn(), checkOnConsume: jest.fn() }));
jest.mock('../services/imageProcessor', () => ({ unlinkImageFiles: jest.fn() }));
jest.mock('../services/priceWarnings', () => ({ gatherPriceWarnings: jest.fn().mockResolvedValue([]) }));
jest.mock('../services/communityPrice', () => ({ getCurrentRelease: jest.fn().mockResolvedValue(null) }));
jest.mock('../services/wineVisibility', () => ({ findVisibleWine: jest.fn() }));
jest.mock('../utils/exchangeRates', () => ({ getSnapshotForDate: jest.fn().mockResolvedValue(null) }));
jest.mock('../utils/vintageProfile', () => ({ ensurePendingVintageProfile: jest.fn() }));
jest.mock('../models/Cellar', () => ({ findById: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ findById: jest.fn() }));
jest.mock('../models/Rack', () => ({ findOne: jest.fn(), updateMany: jest.fn() }));
jest.mock('../models/CellarLayout', () => ({ findOne: jest.fn() }));
jest.mock('../models/Country', () => ({}));
jest.mock('../models/Region', () => ({}));
jest.mock('../models/Grape', () => ({}));
jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn() }));
jest.mock('../models/PriceTrackingRequest', () => ({}));
jest.mock('../models/PriceTrackingSkip', () => ({}));
jest.mock('../models/BottleImage', () => ({ find: jest.fn(), findOne: jest.fn(), findById: jest.fn() }));
jest.mock('../models/WineRequest', () => ({}));
// find(): the sibling-bottle lookup — empty here.
jest.mock('../models/Bottle', () => ({ findById: jest.fn(), find: jest.fn(() => ({ select: () => ({ lean: async () => [] }) })) }));

const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const Rack = require('../models/Rack');
const BottleImage = require('../models/BottleImage');
// Loaded here, not inside app(): the router is the heaviest module in the
// tree, and requiring it inside the first test's 5 s budget times out under a
// parallel suite run.
const bottlesRouter = require('./bottles');

jest.setTimeout(20000);

const USER = '64b000000000000000000001';
const CELLAR = '64b0000000000000000000cc';
const BOTTLE = '64b0000000000000000000bb';

const selectLean = (doc) => ({ select: () => ({ lean: async () => doc }) });
const sortLean = (doc) => ({ sort: () => ({ lean: async () => doc }) });
// The own-photo lookup is find().sort().limit().lean() — a few candidates,
// chosen among in code (this bottle → same vintage → newest).
const ownPhotos = (rows) => { const q = { sort: () => q, limit: () => q, select: () => q, lean: async () => rows }; return q; };

function mkBottle(over = {}) {
  return {
    _id: BOTTLE, user: USER, cellar: CELLAR, status: 'active',
    wineDefinition: null, priceSetAt: null, defaultImage: null,
    populate: jest.fn().mockResolvedValue(undefined),
    toObject: () => ({ _id: BOTTLE, status: 'active' }),
    ...over,
  };
}

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/bottles', bottlesRouter);
  return a;
}

function getJson(a, path) {
  const token = jwt.sign({ id: USER, roles: ['user'] }, process.env.JWT_SECRET, { expiresIn: '1h' });
  return new Promise((resolve, reject) => {
    const server = http.createServer(a);
    server.listen(0, () => {
      http.get({ port: server.address().port, path, headers: { authorization: `Bearer ${token}` } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }); });
      }).on('error', (e) => { server.close(); reject(e); });
    });
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  Cellar.findById.mockResolvedValue({
    _id: CELLAR, user: USER, deletedAt: null, members: [], userColors: [],
  });
  Bottle.findById.mockResolvedValue(mkBottle());
  Rack.findOne.mockReturnValue(selectLean(null));
  BottleImage.find.mockReturnValue(ownPhotos([]));
  BottleImage.findOne.mockReturnValue(sortLean(null));
  BottleImage.findById.mockReturnValue({ lean: async () => null });
});

describe('GET /api/bottles/:id pending photo', () => {
  test('the lookup excludes label scans — the scanner\'s raw frame is curation evidence, not a bottle photo', async () => {
    const { status, body } = await getJson(app(), `/api/bottles/${BOTTLE}`);

    expect(status).toBe(200);
    expect(body.pendingImageUrl).toBeNull();
    expect(BottleImage.find).toHaveBeenCalledTimes(1);
    expect(BottleImage.find).toHaveBeenCalledWith(expect.objectContaining({
      uploadedBy: USER,
      // 'approved' is deliberate — see the cellar-list twin.
      status: { $in: ['uploaded', 'processing', 'processed', 'approved'] },
      // `$ne`, not `kind: 'bottle'` — rows older than the field have no kind.
      kind: { $ne: 'label-scan' },
    }));
  });

  test('an APPROVED own photo keeps showing on the bottle page hero', async () => {
    BottleImage.find.mockReturnValue(ownPhotos([{
      _id: 'img1', kind: 'bottle', status: 'approved', bottle: BOTTLE, visibility: 'public',
      originalUrl: null, processedUrl: '/api/uploads/processed/approved.png',
    }]));
    const res = await getJson(app(), `/api/bottles/${BOTTLE}`);
    expect(res.body.pendingImageUrl).toBe('/api/uploads/processed/approved.png');
  });

  test('a genuine bottle photo still shows — the processed file first, the original only while rembg is still running', async () => {
    BottleImage.find.mockReturnValue(ownPhotos([{
      _id: 'img1', kind: 'bottle', status: 'processing', bottle: BOTTLE,
      originalUrl: '/api/uploads/originals/x.jpg', processedUrl: null,
    }]));
    let res = await getJson(app(), `/api/bottles/${BOTTLE}`);
    expect(res.body.pendingImageUrl).toBe('/api/uploads/originals/x.jpg');

    BottleImage.find.mockReturnValue(ownPhotos([{
      _id: 'img1', kind: 'bottle', status: 'processed', bottle: BOTTLE,
      originalUrl: null, processedUrl: '/api/uploads/processed/x.png',
    }]));
    res = await getJson(app(), `/api/bottles/${BOTTLE}`);
    expect(res.body.pendingImageUrl).toBe('/api/uploads/processed/x.png');
  });
});

/**
 * Photos per vintage. The hero picks, in order:
 * this bottle's own photo, the viewer's photo of the SAME vintage, the
 * vintage's official photo (the first of that wine + vintage approved, or an
 * admin's choice), the wine's registry image (client), and only then the
 * viewer's photo of another vintage. Same order as the cellar list, so the
 * card and the page agree.
 */
describe('GET /api/bottles/:id and the photo\'s vintage', () => {
  const WINE = '64b0000000000000000000aa';
  const photo = (id, over) => ({ _id: id, kind: 'bottle', status: 'approved', originalUrl: null, processedUrl: `/api/uploads/processed/${id}.webp`, ...over });
  // Own photos (filter has uploadedBy) and published photos of the vintage
  // (the vintage-official query) come from the same find(); answer by filter.
  const answer = (own, published = []) => BottleImage.find.mockImplementation((filter) => {
    const rows = filter.uploadedBy ? own : published;
    const q = { sort: () => q, limit: () => q, select: () => q, lean: async () => rows };
    return q;
  });

  test('this bottle\'s photo first, then the same vintage; another vintage only as the last resort', async () => {
    Bottle.findById.mockResolvedValue(mkBottle({ wineDefinition: WINE, vintage: '2016' }));
    // Newest first, as the query sorts.
    answer([
      photo('newest2015', { bottle: null, vintage: '2015' }),
      photo('same2016', { bottle: null, vintage: '2016' }),
      photo('thisBottle', { bottle: BOTTLE, vintage: '2016' }),
    ]);
    let res = await getJson(app(), `/api/bottles/${BOTTLE}`);
    expect(res.body.pendingImageUrl).toBe('/api/uploads/processed/thisBottle.webp');
    expect(res.body.otherVintageImageUrl).toBeNull();

    answer([photo('newest2015', { bottle: null, vintage: '2015' }), photo('same2016', { bottle: null, vintage: '2016' })]);
    res = await getJson(app(), `/api/bottles/${BOTTLE}`);
    expect(res.body.pendingImageUrl).toBe('/api/uploads/processed/same2016.webp');

    answer([photo('newest2015', { bottle: null, vintage: '2015' })]);
    res = await getJson(app(), `/api/bottles/${BOTTLE}`);
    expect(res.body.pendingImageUrl).toBeNull();
    expect(res.body.otherVintageImageUrl).toBe('/api/uploads/processed/newest2015.webp');
  });

  test('a back-label photo never beats a front photo; it shows only as the last resort', async () => {
    Bottle.findById.mockResolvedValue(mkBottle({ wineDefinition: WINE, vintage: '2016' }));
    // The newest photo of this very bottle is its back label.
    answer([
      photo('back', { bottle: BOTTLE, vintage: '2016', side: 'back' }),
      photo('front', { bottle: BOTTLE, vintage: '2016', side: 'front' }),
    ]);
    let res = await getJson(app(), `/api/bottles/${BOTTLE}`);
    expect(res.body.pendingImageUrl).toBe('/api/uploads/processed/front.webp');

    // Only a back label of this bottle: not ahead of the vintage's or the
    // wine's picture, but still a picture when there is no other.
    answer([photo('back', { bottle: BOTTLE, vintage: '2016', side: 'back' })]);
    res = await getJson(app(), `/api/bottles/${BOTTLE}`);
    expect(res.body.pendingImageUrl).toBeNull();
    expect(res.body.otherVintageImageUrl).toBe('/api/uploads/processed/back.webp');

    // A front photo of another vintage still comes before a back label.
    answer([
      photo('back', { bottle: BOTTLE, vintage: '2016', side: 'back' }),
      photo('front2015', { bottle: null, vintage: '2015' }),
    ]);
    res = await getJson(app(), `/api/bottles/${BOTTLE}`);
    expect(res.body.otherVintageImageUrl).toBe('/api/uploads/processed/front2015.webp');
  });

  test('a sibling\'s photo whose row has no vintage tag counts as a photo of the sibling\'s vintage', async () => {
    const SIB = '64b0000000000000000000b9';
    Bottle.findById.mockResolvedValue(mkBottle({ wineDefinition: WINE, vintage: '2016' }));
    Bottle.find.mockReturnValueOnce({ select: () => ({ lean: async () => [{ _id: SIB, vintage: '2016' }] }) });
    answer([photo('sib', { bottle: SIB })]);
    const res = await getJson(app(), `/api/bottles/${BOTTLE}`);
    expect(res.body.pendingImageUrl).toBe('/api/uploads/processed/sib.webp');
  });

  test('the vintage official rides along with its credit: the first approved, by anyone; none is asked for without a usable vintage', async () => {
    Bottle.findById.mockResolvedValue(mkBottle({ wineDefinition: WINE, vintage: '2016' }));
    answer([], [
      photo('later', { wineDefinition: WINE, vintage: '2016', visibility: 'public', createdAt: '2026-05-01T00:00:00Z', credit: 'Bo' }),
      photo('first', { wineDefinition: WINE, vintage: '2016', visibility: 'public', createdAt: '2026-02-01T00:00:00Z', credit: 'Anna' }),
    ]);
    let res = await getJson(app(), `/api/bottles/${BOTTLE}`);
    const officialQuery = BottleImage.find.mock.calls.map(([f]) => f).find((f) => !f.uploadedBy);
    expect(officialQuery).toEqual({
      status: 'approved', visibility: 'public', kind: { $ne: 'label-scan' },
      wineDefinition: { $in: [WINE] }, vintage: { $in: ['2016'] },
    });
    expect(res.body.vintageImageUrl).toBe('/api/uploads/processed/first.webp');
    expect(res.body.vintageImageCredit).toBe('Anna');

    BottleImage.find.mockClear();
    Bottle.findById.mockResolvedValue(mkBottle({ wineDefinition: WINE, vintage: 'Unknown' }));
    res = await getJson(app(), `/api/bottles/${BOTTLE}`);
    expect(BottleImage.find.mock.calls.filter(([f]) => !f.uploadedBy)).toHaveLength(0);
    expect(res.body.vintageImageUrl).toBeNull();
  });
});
