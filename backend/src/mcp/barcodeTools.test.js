/**
 * MCP barcodes — the bottle's retail barcode through the same storage as the
 * app: resolve_wine asks the registry's barcode lookup first, add_bottle and
 * update_bottle hand the code to the shared bottle service (which stores it in
 * canonical form and teaches the registry), and a code a model typed wrong is
 * refused rather than dropped.
 */

const chain = (result) => {
  const c = {};
  for (const m of ['populate', 'sort', 'skip', 'limit', 'select']) c[m] = jest.fn(() => c);
  c.lean = jest.fn(() => Promise.resolve(result));
  c.then = (res, rej) => Promise.resolve(result).then(res, rej);
  return c;
};

jest.mock('../models/Cellar', () => ({ find: jest.fn(), findById: jest.fn() }));
jest.mock('../models/Bottle', () => ({
  find: jest.fn(), findById: jest.fn(), aggregate: jest.fn(), countDocuments: jest.fn(),
}));
jest.mock('../models/Rack', () => ({ find: jest.fn(), findOne: jest.fn(), countDocuments: jest.fn(), updateMany: jest.fn() }));
jest.mock('../models/WishlistItem', () => ({ find: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../models/JournalEntry', () => ({ find: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ find: jest.fn(), findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/WineEmbedding', () => ({ findOne: jest.fn() }));
jest.mock('../models/McpActionLog', () => ({ create: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn(), deleteOne: jest.fn(() => Promise.resolve({})) }));
jest.mock('../utils/rackGeometry', () => ({ getMaxPosition: jest.fn(() => 12) }));
jest.mock('../services/search', () => ({ getIsAvailable: jest.fn(() => false), search: jest.fn() }));
jest.mock('../services/statsService', () => ({ computeOverview: jest.fn(), buildEmptyStats: jest.fn() }));
jest.mock('../services/vectorStore', () => ({ getPoints: jest.fn(), searchSimilar: jest.fn() }));
jest.mock('../config/aiConfig', () => ({ get: jest.fn(() => ({ vectorIndex: 'v1' })) }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/indexNow', () => ({ submitUrls: jest.fn() }));
jest.mock('../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
jest.mock('../services/barcodeLookup', () => ({ lookupBarcode: jest.fn() }));
jest.mock('../services/bottleOps', () => ({
  consumeBottle: jest.fn(), restoreBottle: jest.fn(), removeFromRacks: jest.fn(),
  RESTORE_WINDOW_MS: 2 * 24 * 60 * 60 * 1000,
  addBottle: jest.fn(), updateBottleFields: jest.fn(), removeBottleCascade: jest.fn(),
  UPDATABLE_FIELDS: ['price', 'currency', 'notes', 'barcode'],
}));

const mongoose = require('mongoose');
const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const WineDefinition = require('../models/WineDefinition');
const McpActionLog = require('../models/McpActionLog');
const { findOrCreateWine } = require('../services/findOrCreateWine');
const { lookupBarcode } = require('../services/barcodeLookup');
const bottleOps = require('../services/bottleOps');
const { allTools } = require('./registry');
require('./tools');

const oid = (c) => c.repeat(24);
const ME = oid('a');
const REQ = { user: { id: ME, roles: ['user'] }, headers: {}, apiToken: { id: 't1', scopes: ['read', 'write'] } };
const CTX = { user: { id: ME, roles: ['user'] }, scopes: ['read', 'write'], req: REQ };

const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);

// A real EAN-13, and a UPC-A whose canonical EAN-13 form gains a leading 0.
const EAN = '7350074979836';
const UPC = '0 12345 67890 5';
const UPC_AS_EAN = '0012345678905';
const MISREAD = '4006381333932'; // wrong check digit

const ownCellar = () => {
  Cellar.findById.mockReturnValue(chain({ _id: oid('c'), user: ME, members: [], deletedAt: null, name: 'Mine' }));
};

beforeEach(() => {
  jest.clearAllMocks();
  McpActionLog.findOne.mockReturnValue(chain(null));
  McpActionLog.create.mockResolvedValue({});
});

describe('resolve_wine with a barcode', () => {
  test('a known barcode answers from the registry\'s barcode lookup, before any name match', async () => {
    lookupBarcode.mockResolvedValue({ wine: { _id: oid('f'), name: 'Estate Riesling', producer: 'P', grapes: [] }, vintage: null, owners: 3 });
    const body = parse(await tool('resolve_wine').handler({ barcode: EAN, name: 'Riesling', producer: 'P' }, CTX));
    expect(lookupBarcode).toHaveBeenCalledWith(EAN, { userId: ME, roles: ['user'] });
    expect(body.data.matched_by).toBe('barcode');
    expect(body.data.matched.wine_id).toBeDefined();
    expect(body.data.barcode).toEqual({ code: EAN, confirmed_by_members: 3 });
    expect(findOrCreateWine).not.toHaveBeenCalled();
  });

  test('the code is looked up in its canonical form, with the vintage and size only when the lookup knows them', async () => {
    lookupBarcode.mockResolvedValue({ wine: { _id: oid('f'), name: 'W', producer: 'P', grapes: [] }, vintage: '2019', owners: 2, bottleSize: '1500ml' });
    const body = parse(await tool('resolve_wine').handler({ barcode: UPC }, CTX));
    expect(lookupBarcode.mock.calls[0][0]).toBe(UPC_AS_EAN);
    expect(body.data.barcode).toEqual({ code: UPC_AS_EAN, confirmed_by_members: 2, vintage: '2019', bottle_size: '1500ml' });
  });

  test('an unknown barcode alone is no_match, and says to pass it on to add_bottle', async () => {
    lookupBarcode.mockResolvedValue({ wine: null });
    const body = parse(await tool('resolve_wine').handler({ barcode: EAN }, CTX));
    expect(body.data.no_match).toBe(true);
    expect(body.data.barcode).toEqual({ code: EAN, known: false });
    expect(body.data.guidance).toContain('add_bottle');
    expect(findOrCreateWine).not.toHaveBeenCalled();
  });

  test('an unknown barcode with a name falls back to the name match and reports the code as unknown', async () => {
    lookupBarcode.mockResolvedValue({ wine: null });
    findOrCreateWine.mockResolvedValue({ wine: { _id: oid('f'), name: 'Riesling', producer: 'P', grapes: [] }, created: false });
    const body = parse(await tool('resolve_wine').handler({ barcode: EAN, name: 'Riesling', producer: 'P' }, CTX));
    expect(findOrCreateWine.mock.calls[0][2]).toEqual({ matchOnly: true });
    expect(body.data.matched.wine_id).toBeDefined();
    expect(body.data).not.toHaveProperty('matched_by');
    expect(body.data.barcode).toEqual({ code: EAN, known: false });
  });

  test('a misread barcode is invalid_input; neither a barcode nor a name is invalid_input', async () => {
    expect(parse(await tool('resolve_wine').handler({ barcode: MISREAD }, CTX)).error.code).toBe('invalid_input');
    expect(parse(await tool('resolve_wine').handler({ name: 'Riesling' }, CTX)).error.code).toBe('invalid_input');
    expect(lookupBarcode).not.toHaveBeenCalled();
    expect(findOrCreateWine).not.toHaveBeenCalled();
  });

  test('without a barcode the lookup stays the name match it was', async () => {
    findOrCreateWine.mockResolvedValue({ wine: null, noMatch: true });
    const body = parse(await tool('resolve_wine').handler({ name: 'Z', producer: 'Q' }, CTX));
    expect(body.data.no_match).toBe(true);
    expect(body.data).not.toHaveProperty('barcode');
    expect(lookupBarcode).not.toHaveBeenCalled();
  });
});

describe('add_bottle with a barcode', () => {
  test('the barcode goes to the shared add, which stores and teaches it, and comes back in the answer', async () => {
    ownCellar();
    WineDefinition.findOne.mockReturnValue(chain({ _id: oid('f'), name: 'Estate Riesling', producer: 'P', grapes: [] }));
    bottleOps.addBottle.mockResolvedValue({ bottle: { _id: oid('d'), vintage: '2026', cellar: oid('c'), barcode: EAN } });
    const body = parse(await tool('add_bottle').handler({ cellar_id: oid('c'), wine_id: oid('f'), vintage: '2026', barcode: EAN }, CTX));
    expect(bottleOps.addBottle.mock.calls[0][2]).toMatchObject({ barcode: EAN });
    expect(body.data.barcode).toBe(EAN);
  });

  test('a misread barcode is refused before any wine is created or found', async () => {
    const res = await tool('add_bottle').handler(
      { cellar_id: oid('c'), new_wine: { name: 'x', producer: 'y', country: 'z', type: 'red' }, barcode: MISREAD }, CTX);
    expect(parse(res).error.code).toBe('invalid_input');
    expect(findOrCreateWine).not.toHaveBeenCalled();
    expect(bottleOps.addBottle).not.toHaveBeenCalled();
  });

  test('without a barcode the add carries none', async () => {
    ownCellar();
    WineDefinition.findOne.mockReturnValue(chain({ _id: oid('f'), name: 'Known', producer: 'P', grapes: [] }));
    bottleOps.addBottle.mockResolvedValue({ bottle: { _id: oid('d'), vintage: 'NV', cellar: oid('c') } });
    const body = parse(await tool('add_bottle').handler({ cellar_id: oid('c'), wine_id: oid('f') }, CTX));
    expect(bottleOps.addBottle.mock.calls[0][2].barcode).toBeUndefined();
    expect(body.data).not.toHaveProperty('barcode');
  });
});

describe('update_bottle with a barcode', () => {
  const ownBottle = () => {
    Bottle.findById.mockReturnValue(chain({ _id: new mongoose.Types.ObjectId(oid('d')), cellar: new mongoose.Types.ObjectId(oid('c')), status: 'active', vintage: '2026' }));
    ownCellar();
  };

  test('barcode is an updatable field, named in the description', () => {
    expect(tool('update_bottle').description).toContain('barcode');
    expect(tool('update_bottle').inputSchema.barcode).toBeDefined();
  });

  test('the code goes to the shared update (the bottle page\'s "Add barcode"), and its prev lands in the ledger for undo', async () => {
    ownBottle();
    bottleOps.updateBottleFields.mockResolvedValue({ bottle: { _id: oid('d'), cellar: oid('c') }, changes: { barcode: EAN }, prev: { barcode: null } });
    const body = parse(await tool('update_bottle').handler({ bottle_id: oid('d'), barcode: EAN }, CTX));
    expect(bottleOps.updateBottleFields.mock.calls[0][1]).toMatchObject({ barcode: EAN });
    expect(body.data.changes).toEqual({ barcode: EAN });
    expect(McpActionLog.create.mock.calls[0][0]).toMatchObject({ action: 'update', prev: { barcode: null } });
  });

  test('null clears it: the null reaches the service', async () => {
    ownBottle();
    bottleOps.updateBottleFields.mockResolvedValue({ bottle: { _id: oid('d'), cellar: oid('c') }, changes: { barcode: null }, prev: { barcode: EAN } });
    await tool('update_bottle').handler({ bottle_id: oid('d'), barcode: null }, CTX);
    expect(bottleOps.updateBottleFields.mock.calls[0][1].barcode).toBeNull();
  });

  test('the service\'s refusal of a bad code comes back as invalid_input', async () => {
    ownBottle();
    bottleOps.updateBottleFields.mockResolvedValue({ error: { status: 400, message: 'Not a valid barcode (EAN-13, EAN-8 or UPC-A)' } });
    const res = await tool('update_bottle').handler({ bottle_id: oid('d'), barcode: MISREAD }, CTX);
    expect(parse(res).error.code).toBe('invalid_input');
    expect(parse(res).error.message).toContain('barcode');
  });
});
