/**
 * GET /api/images/bottle/:bottleId — what the uploader gets back.
 *
 * Rejecting a photo deletes the files and nulls both URLs, leaving a
 * tombstone row. Handed back to the uploader under the "your own photos, any
 * state" branch, that tombstone would make the carousel call .startsWith on
 * the null URL and the ErrorBoundary take the whole bottle page down. The
 * uploader branch must exclude rejected rows; the wine-level branch stays
 * approved + public only.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../models/BottleImage', () => ({ find: jest.fn(), findById: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../models/Bottle', () => ({ findById: jest.fn() }));
jest.mock('../models/Cellar', () => ({ findById: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ exists: jest.fn(), findById: jest.fn() }));
jest.mock('../services/imageProcessor', () => ({ processImage: jest.fn() }));
jest.mock('../services/imageSanitizer', () => ({ sanitizeImageBuffer: jest.fn() }));
jest.mock('../services/imageOps', () => ({ ingestBottleImage: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../config/upload', () => ({ upload: { single: () => (req, res, next) => next() }, ORIGINALS_DIR: '/app/uploads/originals' }));
jest.mock('../utils/cellarAccess', () => ({ getCellarRole: jest.fn(() => 'owner') }));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const BottleImage = require('../models/BottleImage');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const imagesRouter = require('./images');

const oid = (c) => c.repeat(24);
const BOTTLE = oid('b');
const CELLAR = oid('c');
const WINE = oid('a');
const USER = oid('1');

const tokenFor = (id, roles) => jwt.sign({ id, roles }, 'test-secret');

/** Chainable thenable standing in for a Mongoose Query. */
const makeQuery = (rows = []) => {
  const q = {
    sort: jest.fn(() => q),
    select: jest.fn(() => q),
    then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject),
  };
  return q;
};

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/images', imagesRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });

beforeEach(() => {
  jest.clearAllMocks();
  Bottle.findById.mockResolvedValue({ _id: BOTTLE, cellar: CELLAR, wineDefinition: WINE, defaultImage: null });
  Cellar.findById.mockResolvedValue({ _id: CELLAR });
});

const get = (path, token) =>
  fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } });

describe('the uploader branch', () => {
  test('never returns a rejected tombstone, even to the uploader', async () => {
    BottleImage.find.mockReturnValue(makeQuery([]));

    const res = await get(`/api/images/bottle/${BOTTLE}`, tokenFor(USER, ['user']));
    expect(res.status).toBe(200);

    const bottleFilter = BottleImage.find.mock.calls[0][0];
    expect(bottleFilter.bottle).toBe(BOTTLE);
    expect(bottleFilter.$or).toEqual([
      { status: 'approved', visibility: 'public' },
      { uploadedBy: USER, status: { $ne: 'rejected' } },
    ]);
  });

  test('the wine-level branch stays approved + public only', async () => {
    BottleImage.find.mockReturnValue(makeQuery([]));

    await get(`/api/images/bottle/${BOTTLE}`, tokenFor(USER, ['user']));

    const wineFilter = BottleImage.find.mock.calls[1][0];
    expect(wineFilter).toEqual({ wineDefinition: WINE, status: 'approved', visibility: 'public' });
  });

  test('a row the server returns keeps its public fields, gains `mine`, and loses reviewer/reporter identities', async () => {
    const live = { _id: oid('d'), processedUrl: '/api/uploads/processed/live.png', originalUrl: null, status: 'approved' };
    const label = { box: { x: 0.1, y: 0.5, w: 0.8, h: 0.3 }, url: '/api/uploads/labels/l.webp', source: 'auto', finder: '1', confidence: 0.9, setAt: new Date().toISOString() };
    const withIdentities = { ...live, label, uploadedBy: USER, reviewedBy: oid('e'), reviewedAt: new Date().toISOString(), reports: [{ by: oid('f') }], contentHash: 'h' };
    BottleImage.find
      .mockReturnValueOnce(makeQuery([withIdentities]))
      .mockReturnValueOnce(makeQuery([]));

    const res = await get(`/api/images/bottle/${BOTTLE}`, tokenFor(USER, ['user']));
    const body = await res.json();
    // The label crop travels as where it is, its file and who set it — not the finder's workings.
    expect(body.images).toEqual([{ ...live, label: { box: label.box, url: label.url, source: 'auto' }, mine: true }]);
    expect(body.defaultImageId).toBeNull();
  });
});

describe('a photo published on another owner\'s bottle of the same wine', () => {
  test('is listed here too, as not mine — approval links it to the wine', async () => {
    const theirs = { _id: oid('9'), processedUrl: '/api/uploads/processed/theirs.webp', originalUrl: null, status: 'approved', visibility: 'public', assignedToWine: false };
    BottleImage.find
      .mockReturnValueOnce(makeQuery([]))                                   // nothing on THIS bottle
      .mockReturnValueOnce(makeQuery([{ ...theirs, uploadedBy: oid('2') }])); // the wine-level branch

    const res = await get(`/api/images/bottle/${BOTTLE}`, tokenFor(USER, ['user']));
    const body = await res.json();

    expect(body.images).toEqual([{ ...theirs, label: null, mine: false }]);
  });
});

/**
 * Photos per vintage: the first wine-level slide
 * is the one a bottle without its own photo opens on, and a 2016 bottle
 * should open on a 2016 label when one exists. Within each half the
 * official-first, newest-first order the query returns is kept.
 */
describe('wine-level photos of the bottle\'s own vintage come first', () => {
  test('same-vintage photos lead, the official photo of another year follows, untagged rows last', async () => {
    Bottle.findById.mockResolvedValue({ _id: BOTTLE, cellar: CELLAR, wineDefinition: WINE, vintage: '2016', defaultImage: null });
    const pub = (c, over) => ({ _id: oid(c), processedUrl: `/api/uploads/processed/${c}.webp`, originalUrl: null, status: 'approved', visibility: 'public', uploadedBy: oid('2'), ...over });
    BottleImage.find
      .mockReturnValueOnce(makeQuery([]))
      .mockReturnValueOnce(makeQuery([
        pub('3', { assignedToWine: true, vintage: '2015' }),  // the wine's official photo, another year
        pub('4', { assignedToWine: false, vintage: null }),   // untagged (older than the field)
        pub('5', { assignedToWine: false, vintage: '2016' }), // this bottle's vintage
      ]));

    const res = await get(`/api/images/bottle/${BOTTLE}`, tokenFor(USER, ['user']));
    const body = await res.json();
    expect(body.images.map((i) => i._id)).toEqual([oid('5'), oid('3'), oid('4')]);
    expect(body.images[1].vintage).toBe('2015'); // the slide can say which year it shows
  });
});

describe('the vintage\'s official photo leads the bottle\'s gallery', () => {
  test('an admin\'s choice of 2016 photo comes first, ahead of an earlier 2016 photo and the wine\'s official image', async () => {
    Bottle.findById.mockResolvedValue({ _id: BOTTLE, cellar: CELLAR, wineDefinition: WINE, vintage: '2016', defaultImage: null });
    const pub = (c, over) => ({ _id: oid(c), processedUrl: `/api/uploads/processed/${c}.webp`, originalUrl: null, status: 'approved', visibility: 'public', uploadedBy: oid('2'), createdAt: '2026-01-01T00:00:00Z', ...over });
    BottleImage.find
      .mockReturnValueOnce(makeQuery([]))
      .mockReturnValueOnce(makeQuery([
        pub('3', { assignedToWine: true, vintage: null }),
        pub('4', { vintage: '2016', createdAt: '2026-02-01T00:00:00Z' }),
        pub('5', { vintage: '2016', createdAt: '2026-06-01T00:00:00Z', assignedToVintage: true }),
      ]));

    const res = await get(`/api/images/bottle/${BOTTLE}`, tokenFor(USER, ['user']));
    const body = await res.json();
    expect(body.images.map((i) => i._id)).toEqual([oid('5'), oid('4'), oid('3')]);
  });
});

// The vintage page (?scope=vintage): a label photo added through one bottle
// belongs to the vintage, so the gallery takes in every bottle of this wine
// and vintage in the same cellar — same visibility rule per photo.
describe('scope=vintage', () => {
  test('lists the photos of every bottle of the wine and vintage in this cellar', async () => {
    Bottle.findById.mockResolvedValue({ _id: BOTTLE, cellar: CELLAR, wineDefinition: WINE, vintage: '2015', defaultImage: null });
    const sibling = oid('d');
    Bottle.find = jest.fn(() => ({ select: () => ({ limit: () => ({ lean: async () => [{ _id: BOTTLE }, { _id: sibling }] }) }) }));
    BottleImage.find.mockReturnValue(makeQuery([]));

    const res = await get(`/api/images/bottle/${BOTTLE}?scope=vintage`, tokenFor(USER, ['user']));
    expect(res.status).toBe(200);
    expect(Bottle.find).toHaveBeenCalledWith({ cellar: CELLAR, wineDefinition: WINE, vintage: '2015' });
    const bottleFilter = BottleImage.find.mock.calls[0][0];
    expect(bottleFilter.bottle).toEqual({ $in: [BOTTLE, sibling] });
    expect(bottleFilter.$or).toEqual([
      { status: 'approved', visibility: 'public' },
      { uploadedBy: USER, status: { $ne: 'rejected' } },
    ]);
  });

  test('NV takes in the bottles filed under an empty or missing vintage too', async () => {
    Bottle.findById.mockResolvedValue({ _id: BOTTLE, cellar: CELLAR, wineDefinition: WINE, vintage: 'NV', defaultImage: null });
    Bottle.find = jest.fn(() => ({ select: () => ({ limit: () => ({ lean: async () => [] }) }) }));
    BottleImage.find.mockReturnValue(makeQuery([]));
    await get(`/api/images/bottle/${BOTTLE}?scope=vintage`, tokenFor(USER, ['user']));
    expect(Bottle.find.mock.calls[0][0].vintage).toEqual({ $in: ['NV', '', null] });
  });
});
