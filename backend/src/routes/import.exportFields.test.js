/**
 * POST /api/bottles/import/confirm — the fields a Cellarion export carries
 * beyond a bottle's wine, price and place: the retail barcode, the shop's
 * link, the occasion, the reservation, the opened (Coravin / preservation)
 * state, and the colour of a sparkling, dessert or fortified wine the row
 * mints. A file written in the export's format (our
 * own data.json, or another tool's conversion) must not lose them on the way
 * through the bottle import; "Import a cellar" keeps them through the same
 * helper (services/importedBottleFields).
 *
 * Real router + real requireAuth (HS256 test tokens); models, search, the
 * AI layer and the barcode registry are mocked (the harness of
 * import.confirm.test.js and import.nonWineHint.test.js).
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/search', () => ({
  getIsAvailable: () => false,
  search: async () => ({ ids: [] }),
  indexWine: jest.fn(),
}));
jest.mock('../services/labelScan', () => ({ identifyWineFromText: jest.fn() }));
jest.mock('../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
jest.mock('../services/barcodeRegistry', () => ({ learnBarcodesSoon: jest.fn() }));
jest.mock('../middleware/aiBurstLimiter', () => (req, res, next) => next());
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../utils/exchangeRates', () => ({
  getOrCreateDailySnapshot: jest.fn().mockResolvedValue(null),
}));
jest.mock('../utils/vintageProfile', () => ({
  ensurePendingVintageProfile: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../models/Cellar', () => ({ findById: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ findById: jest.fn(), find: jest.fn() }));
jest.mock('../services/wineVisibility', () => ({
  wineVisibilityFilter: () => ({}),
  findVisibleWine: (id) => require('../models/WineDefinition').findById(id),
}));
jest.mock('../models/Country', () => ({ findOne: jest.fn() }));
jest.mock('../models/ImportSession', () => ({}));
jest.mock('../models/ImportArchive', () => ({ create: jest.fn(() => Promise.resolve({})) }));
jest.mock('../models/WishlistItem', () => ({ findOne: jest.fn(), create: jest.fn() }));
jest.mock('../models/Rack', () => {
  const model = { find: jest.fn(() => ({ select: () => ({ lean: async () => [] }) })) };
  model.RACK_TYPES = ['grid'];
  return model;
});
jest.mock('../models/Bottle', () => {
  const instances = [];
  function Bottle(data) {
    Object.assign(this, data);
    this._id = `bottle-${instances.length}`;
    this.save = jest.fn().mockResolvedValue(this);
    instances.push(this);
  }
  Bottle.__instances = instances;
  return Bottle;
});
jest.mock('../models/WineRequest', () => {
  const instances = [];
  function WineRequest(data) {
    Object.assign(this, data);
    this._id = `winereq-${instances.length}`;
    this.save = jest.fn().mockResolvedValue(this);
    instances.push(this);
  }
  WineRequest.__instances = instances;
  WineRequest.findOne = jest.fn().mockResolvedValue(null);
  return WineRequest;
});

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const Cellar = require('../models/Cellar');
const WineDefinition = require('../models/WineDefinition');
const Bottle = require('../models/Bottle');
const { findOrCreateWine } = require('../services/findOrCreateWine');
const { learnBarcodesSoon } = require('../services/barcodeRegistry');
const importRouter = require('./import');

const USER_ID = '64b000000000000000000001';
const CELLAR_ID = '64b0000000000000000000bb';
const WINE_ID = '64b0000000000000000000cc';
const EAN = '4006381333931';

function confirm(items) {
  const app = express();
  app.use(express.json());
  app.use('/api/bottles/import', importRouter);
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const payload = JSON.stringify({ cellarId: CELLAR_ID, items });
      const token = jwt.sign({ id: USER_ID, roles: ['user'] }, 'test-secret', { algorithm: 'HS256', expiresIn: '1h' });
      const req = http.request(
        {
          port: server.address().port,
          path: '/api/bottles/import/confirm',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
            authorization: `Bearer ${token}`,
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) });
          });
        }
      );
      req.on('error', (e) => { server.close(); reject(e); });
      req.write(payload);
      req.end();
    });
  });
}

const matched = (extra = {}) => ({ wineDefinition: WINE_ID, vintage: '2018', ...extra });

beforeEach(() => {
  jest.clearAllMocks();
  Bottle.__instances.length = 0;
  Cellar.findById.mockResolvedValue({ _id: CELLAR_ID, name: 'Main', user: USER_ID, members: [], deletedAt: null });
  WineDefinition.findById.mockResolvedValue({ _id: WINE_ID, name: 'Test Wine', producer: 'Test Prod' });
});

describe('the barcode', () => {
  test('lands on the bottle in its canonical form, matched and requested wines alike', async () => {
    const res = await confirm([
      matched({ barcode: '400 6381 33393 1' }),
      { requestWine: true, wineName: 'Mystery', producer: 'Someone', vintage: '2019', barcode: '036000291452' },
    ]);

    expect(res.status).toBe(200);
    expect(res.body.created).toBe(2);
    expect(Bottle.__instances[0].barcode).toBe(EAN);
    expect(Bottle.__instances[1].barcode).toBe('0036000291452');
  });

  test('teaches the registry the codes the import brought in', async () => {
    await confirm([matched({ barcode: EAN }), matched()]);

    expect(learnBarcodesSoon).toHaveBeenCalledTimes(1);
    const [codes, context] = learnBarcodesSoon.mock.calls[0];
    expect(codes.filter(Boolean)).toEqual([EAN]);
    expect(context).toEqual({ via: 'import' });
  });

  test('a code that is not a public GTIN is dropped and the bottle still imports', async () => {
    const res = await confirm([matched({ barcode: '4006381333932' })]);

    expect(res.body.created).toBe(1);
    expect(res.body.errors).toEqual([]);
    expect(Bottle.__instances[0].barcode).toBeUndefined();
  });
});

describe('the opened state', () => {
  test('an open bottle keeps when it was opened, how it is kept and what was poured', async () => {
    const res = await confirm([matched({
      openedAt: '2026-11-30T19:00:00.000Z',
      preservationMethod: 'coravin',
      pours: [{ at: '2026-11-30T19:05:00.000Z', ml: 125 }, { ml: 0 }],
    })]);

    expect(res.body.created).toBe(1);
    const bottle = Bottle.__instances[0];
    expect(bottle.openedAt).toEqual(new Date('2026-11-30T19:00:00.000Z'));
    expect(bottle.preservationMethod).toBe('coravin');
    expect(bottle.pours).toEqual([{ at: new Date('2026-11-30T19:05:00.000Z'), ml: 125 }]);
  });

  test('a bottle imported on order is not open', async () => {
    const res = await confirm([matched({ onOrder: true, openedAt: '2026-11-30T19:00:00.000Z' })]);

    expect(res.body.created).toBe(1);
    expect(Bottle.__instances[0].status).toBe('ordered');
    expect(Bottle.__instances[0].openedAt).toBeUndefined();
  });

  test('an unreadable date is dropped and the bottle still imports', async () => {
    const res = await confirm([matched({ openedAt: 'last week', preservationMethod: 'coravin' })]);

    expect(res.body.created).toBe(1);
    expect(Bottle.__instances[0].openedAt).toBeUndefined();
    expect(Bottle.__instances[0].preservationMethod).toBeUndefined();
  });
});

describe('the occasion, shop link and reservation', () => {
  const kept = { occasion: 'Our anniversary', purchaseUrl: 'https://shop.example/b', reservedFor: 'Anna', reservedUntil: 2030 };

  test('land on the bottle, matched and requested wines alike', async () => {
    const res = await confirm([
      matched(kept),
      { requestWine: true, wineName: 'Mystery', producer: 'Someone', vintage: '2019', ...kept },
    ]);

    expect(res.body.created).toBe(2);
    for (const bottle of Bottle.__instances) expect(bottle).toMatchObject(kept);
  });

  test('a link that is not http(s) and a year out of range are dropped; the bottle still imports', async () => {
    const res = await confirm([matched({ purchaseUrl: 'javascript:alert(1)', reservedFor: 'Anna', reservedUntil: 1800 })]);

    expect(res.body.created).toBe(1);
    const bottle = Bottle.__instances[0];
    expect(bottle.purchaseUrl).toBeUndefined();
    expect(bottle.reservedUntil).toBeUndefined();
    expect(bottle.reservedFor).toBe('Anna');
  });
});

describe('the colour of a wine the row mints', () => {
  test('a sparkling rosé is minted with its colour', async () => {
    findOrCreateWine.mockResolvedValue({ wine: { _id: WINE_ID, name: 'Brut Rosé', producer: 'Maison Fictive' }, created: true });

    const res = await confirm([{
      aiWine: { name: 'Brut Rosé', producer: 'Maison Fictive', country: 'France', type: 'sparkling', colour: 'rosé' },
      wineName: 'Brut Rosé', producer: 'Maison Fictive', vintage: 'NV',
    }]);

    expect(res.body.created).toBe(1);
    expect(findOrCreateWine.mock.calls[0][0]).toEqual(expect.objectContaining({ type: 'sparkling', colour: 'rosé' }));
  });
});

test('a row without these fields leaves them unset', async () => {
  const res = await confirm([matched()]);

  expect(res.body.created).toBe(1);
  const bottle = Bottle.__instances[0];
  expect(bottle.barcode).toBeUndefined();
  expect(bottle.openedAt).toBeUndefined();
  expect(bottle.pours).toBeUndefined();
  expect(bottle.purchaseUrl).toBeUndefined();
  expect(bottle.reservedFor).toBeUndefined();
  expect(bottle.reservedUntil).toBeUndefined();
});
