/**
 * MCP write tools — registry-integrity + write-safety invariants.
 *
 * Pins the two-step contract (resolve_wine → add_bottle), the soft-zone
 * conflict that stops an AI minting near-duplicates, provenance stamping +
 * wine.create audit, ledger rows (REAL ObjectId refs — the masking-bug rule),
 * idempotency replay, and scope gating (read sees resolve_wine but never
 * add/update; write sees them all).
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
jest.mock('../services/search', () => ({
  getIsAvailable: jest.fn(() => false), search: jest.fn(),
}));
jest.mock('../services/statsService', () => ({ computeOverview: jest.fn(), buildEmptyStats: jest.fn() }));
jest.mock('../services/vectorStore', () => ({ getPoints: jest.fn(), searchSimilar: jest.fn() }));
jest.mock('../config/aiConfig', () => ({ get: jest.fn(() => ({ vectorIndex: 'v1' })) }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/indexNow', () => ({ submitUrls: jest.fn() }));
jest.mock('../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
jest.mock('../services/bottleOps', () => ({
  consumeBottle: jest.fn(), restoreBottle: jest.fn(), removeFromRacks: jest.fn(),
  RESTORE_WINDOW_MS: 2 * 24 * 60 * 60 * 1000,
  addBottle: jest.fn(), updateBottleFields: jest.fn(), removeBottleCascade: jest.fn(),
  UPDATABLE_FIELDS: ['price', 'currency', 'notes', 'occasion', 'rating', 'ratingScale', 'drinkFrom', 'drinkTo'],
}));

const mongoose = require('mongoose');
const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const WineDefinition = require('../models/WineDefinition');
const McpActionLog = require('../models/McpActionLog');
const { logAudit } = require('../services/audit');
const { findOrCreateWine } = require('../services/findOrCreateWine');
const bottleOps = require('../services/bottleOps');
const { allTools, toolsForScopes } = require('./registry');
require('./tools');

const oid = (c) => c.repeat(24);
const ME = oid('a');
const STRANGER = oid('b');
const REQ = { user: { id: ME, roles: ['user'] }, headers: {}, apiToken: { id: 't1', scopes: ['read', 'write'] } };
const CTX = { user: { id: ME }, scopes: ['read', 'write'], req: REQ };

const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);

const ownCellar = () => {
  Cellar.findById.mockReturnValue(chain({ _id: oid('c'), user: ME, members: [], deletedAt: null, name: 'Mine' }));
};

beforeEach(() => {
  jest.clearAllMocks();
  McpActionLog.findOne.mockReturnValue(chain(null));
  McpActionLog.create.mockResolvedValue({});
});

describe('scope gating', () => {
  test('write tools carry write scope; resolve_wine is read; read tokens never see add/update', () => {
    expect(tool('resolve_wine').scope).toBe('read');
    expect(tool('add_bottle').scope).toBe('write');
    expect(tool('update_bottle').scope).toBe('write');
    const readNames = toolsForScopes(['read']).map((t) => t.name);
    expect(readNames).toContain('resolve_wine');
    expect(readNames).not.toContain('add_bottle');
    const writeNames = toolsForScopes(['write']).map((t) => t.name);
    expect(writeNames).toEqual(expect.arrayContaining(['add_bottle', 'update_bottle', 'get_source_info']));
    expect(writeNames).not.toContain('consume_bottle'); // write ≠ consume
  });
});

describe('resolve_wine', () => {
  test('is a pure lookup (matchOnly) and maps all three outcomes', async () => {
    findOrCreateWine.mockResolvedValue({ wine: { _id: oid('f'), name: 'Barolo', producer: 'X', grapes: [] }, created: false });
    let body = parse(await tool('resolve_wine').handler({ name: 'Barolo', producer: 'X' }, CTX));
    expect(body.data.matched.wine_id).toBeDefined();
    expect(findOrCreateWine.mock.calls[0][2]).toEqual({ matchOnly: true });

    findOrCreateWine.mockResolvedValue({ wine: null, candidates: [{ wine: { _id: oid('f'), name: 'B', producer: 'X', grapes: [] }, score: 0.9 }] });
    body = parse(await tool('resolve_wine').handler({ name: 'B', producer: 'X' }, CTX));
    expect(body.data.candidates[0].score).toBe(0.9);

    findOrCreateWine.mockResolvedValue({ wine: null, noMatch: true });
    body = parse(await tool('resolve_wine').handler({ name: 'Z', producer: 'Q' }, CTX));
    expect(body.data.no_match).toBe(true);
  });
});

describe('add_bottle', () => {
  test('requires exactly one of wine_id / new_wine', async () => {
    expect(parse(await tool('add_bottle').handler({ cellar_id: oid('c') }, CTX)).error.code).toBe('invalid_input');
    expect(parse(await tool('add_bottle').handler(
      { cellar_id: oid('c'), wine_id: oid('f'), new_wine: { name: 'x', producer: 'y', country: 'z', type: 'red' } }, CTX
    )).error.code).toBe('invalid_input');
  });

  // The new wine was created before addBottle refused the currency.
  test('an unsupported currency → invalid_input before any wine work', async () => {
    const res = await tool('add_bottle').handler(
      { cellar_id: oid('c'), new_wine: { name: 'x', producer: 'y', country: 'z', type: 'red' }, currency: 'PLN' }, CTX);
    expect(parse(res).error.code).toBe('invalid_input');
    expect(findOrCreateWine).not.toHaveBeenCalled();
    expect(bottleOps.addBottle).not.toHaveBeenCalled();
  });

  test('foreign cellar → not_found before any wine work', async () => {
    Cellar.findById.mockReturnValue(chain({ _id: oid('c'), user: STRANGER, members: [], deletedAt: null }));
    const res = await tool('add_bottle').handler({ cellar_id: oid('c'), wine_id: oid('f') }, CTX);
    expect(parse(res).error.code).toBe('not_found');
    expect(findOrCreateWine).not.toHaveBeenCalled();
    expect(bottleOps.addBottle).not.toHaveBeenCalled();
  });

  test('soft-zone candidates → conflict listing wine_ids; nothing created', async () => {
    ownCellar();
    findOrCreateWine.mockResolvedValue({
      wine: null,
      candidates: [{ wine: { _id: oid('f'), name: 'Close Wine', producer: 'P' }, score: 0.9 }],
    });
    const res = await tool('add_bottle').handler(
      { cellar_id: oid('c'), new_wine: { name: 'Close Wine', producer: 'P', country: 'France', type: 'red' } }, CTX);
    const body = parse(res);
    expect(body.error.code).toBe('conflict');
    expect(body.error.message).toContain(oid('f'));
    expect(bottleOps.addBottle).not.toHaveBeenCalled();
  });

  test('new wine: provenance createdVia mcp + sibling matching ON + wine.create audit + ledger add', async () => {
    ownCellar();
    findOrCreateWine.mockResolvedValue({
      wine: { _id: oid('f'), name: 'New Wine', producer: 'P', grapes: [] }, created: true,
    });
    bottleOps.addBottle.mockResolvedValue({ bottle: { _id: new mongoose.Types.ObjectId(oid('d')), vintage: '2019', cellar: oid('c') } });
    const res = await tool('add_bottle').handler({
      cellar_id: oid('c'),
      new_wine: { name: 'New Wine', producer: 'P', country: 'France', type: 'red' },
      confirm_new_wine: true,
      vintage: '2019',
      idempotency_key: 'k-add',
    }, CTX);
    const body = parse(res);
    expect(body.data.wine_created).toBe(true);

    const opts = findOrCreateWine.mock.calls[0][2];
    expect(opts).toMatchObject({ confirmCreate: true, skipSiblingMatch: false, createdVia: 'mcp' });
    expect(logAudit).toHaveBeenCalledWith(REQ, 'wine.create',
      { type: 'wine', id: oid('f') }, expect.objectContaining({ via: 'mcp' }));
    // Keyed ledger writes complete the pending claim (claim-first, M2).
    const [lQuery, lUpdate] = McpActionLog.findOneAndUpdate.mock.calls.at(-1);
    expect(lQuery).toEqual({ user: ME, tool: 'add_bottle', idempotencyKey: 'k-add', pending: true });
    expect(lUpdate.$set).toMatchObject({ tokenId: 't1', action: 'add', idempotencyKey: 'k-add', pending: false });
    expect(bottleOps.addBottle.mock.calls[0][3]).toBe(REQ); // audit/SSE attribution rides the real req
  });

  test('existing wine_id: no findOrCreateWine call, no wine.create audit', async () => {
    ownCellar();
    // findOne, not findById: the wine_id branch goes through
    // services/wineVisibility, so a stranger's pending row is not_found.
    WineDefinition.findOne.mockReturnValue(chain({ _id: oid('f'), name: 'Known', producer: 'P', grapes: [] }));
    bottleOps.addBottle.mockResolvedValue({ bottle: { _id: oid('d'), vintage: 'NV', cellar: oid('c') } });
    const body = parse(await tool('add_bottle').handler({ cellar_id: oid('c'), wine_id: oid('f') }, CTX));
    expect(body.data.wine_created).toBe(false);
    expect(findOrCreateWine).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalledWith(expect.anything(), 'wine.create', expect.anything(), expect.anything());
  });

  test('idempotent replay short-circuits everything', async () => {
    // Claim-first replay (prior-audit M2): the atomic upsert reports the key
    // as already existing and completed — the stored envelope comes back.
    McpActionLog.findOneAndUpdate.mockResolvedValueOnce({
      lastErrorObject: { updatedExisting: true },
      value: { pending: false, result: { summary: 'Added once', data: { bottle_id: oid('d') } } },
    });
    const body = parse(await tool('add_bottle').handler(
      { cellar_id: oid('c'), wine_id: oid('f'), idempotency_key: 'k-add' }, CTX));
    expect(body.summary).toBe('Added once');
    expect(Cellar.findById).not.toHaveBeenCalled();
    expect(bottleOps.addBottle).not.toHaveBeenCalled();
  });
});

describe('update_bottle', () => {
  const ownBottle = () => {
    Bottle.findById.mockReturnValue(chain({ _id: new mongoose.Types.ObjectId(oid('d')), cellar: new mongoose.Types.ObjectId(oid('c')), status: 'active', vintage: '2019' }));
    ownCellar();
  };

  test('changes + prev land in the ledger; no-change is a fast path without a ledger row', async () => {
    ownBottle();
    bottleOps.updateBottleFields.mockResolvedValue({ bottle: { _id: oid('d'), cellar: oid('c') }, changes: { price: 30 }, prev: { price: 25 } });
    let body = parse(await tool('update_bottle').handler({ bottle_id: oid('d'), price: 30 }, CTX));
    expect(body.data.changes).toEqual({ price: 30 });
    const row = McpActionLog.create.mock.calls[0][0];
    expect(row).toMatchObject({ action: 'update', prev: { price: 25 } });

    McpActionLog.create.mockClear();
    bottleOps.updateBottleFields.mockResolvedValue({ bottle: { _id: oid('d') }, changes: {}, prev: {} });
    body = parse(await tool('update_bottle').handler({ bottle_id: oid('d'), price: 30 }, CTX));
    expect(body.data.changes).toEqual({});
    expect(McpActionLog.create).not.toHaveBeenCalled();
  });

  test('no-change WITH an idempotency_key releases the claim so a same-key retry re-runs instead of busy (audit M11)', async () => {
    ownBottle();
    bottleOps.updateBottleFields.mockResolvedValue({ bottle: { _id: oid('d') }, changes: {}, prev: {} });
    const body = parse(await tool('update_bottle').handler({ bottle_id: oid('d'), price: 30, idempotency_key: 'k7' }, CTX));
    expect(body.data.changes).toEqual({});
    expect(McpActionLog.create).not.toHaveBeenCalled();
    // The pending claim stub must not be stranded — it would turn every
    // same-key retry into `busy` until CLAIM_STALE_MS.
    expect(McpActionLog.deleteOne).toHaveBeenCalledWith({ user: ME, tool: 'update_bottle', idempotencyKey: 'k7', pending: true });
  });

  test('foreign bottle → not_found, service untouched', async () => {
    Bottle.findById.mockReturnValue(chain({ _id: oid('d'), cellar: oid('c') }));
    Cellar.findById.mockReturnValue(chain({ _id: oid('c'), user: STRANGER, members: [], deletedAt: null }));
    const res = await tool('update_bottle').handler({ bottle_id: oid('d'), price: 30 }, CTX);
    expect(parse(res).error.code).toBe('not_found');
    expect(bottleOps.updateBottleFields).not.toHaveBeenCalled();
  });

  test('reservation fields map snake→camel into the shared service (set AND null-clear)', async () => {
    ownBottle();
    bottleOps.updateBottleFields.mockResolvedValue({
      bottle: { _id: oid('d'), cellar: oid('c') },
      changes: { reservedFor: "Elias's 18th", reservedUntil: 2034 },
      prev: { reservedFor: null, reservedUntil: null },
    });
    await tool('update_bottle').handler(
      { bottle_id: oid('d'), reserved_for: "Elias's 18th", reserved_until: 2034 }, CTX);
    expect(bottleOps.updateBottleFields.mock.calls[0][1]).toMatchObject({
      reservedFor: "Elias's 18th", reservedUntil: 2034,
    });

    bottleOps.updateBottleFields.mockClear();
    ownBottle();
    bottleOps.updateBottleFields.mockResolvedValue({
      bottle: { _id: oid('d'), cellar: oid('c') },
      changes: { reservedFor: null, reservedUntil: null },
      prev: { reservedFor: "Elias's 18th", reservedUntil: 2034 },
    });
    await tool('update_bottle').handler(
      { bottle_id: oid('d'), reserved_for: null, reserved_until: null }, CTX);
    // Explicit nulls must survive the mapping — they mean CLEAR, not "absent".
    const fields = bottleOps.updateBottleFields.mock.calls[0][1];
    expect(fields.reservedFor).toBeNull();
    expect(fields.reservedUntil).toBeNull();
  });
});

describe('add_bottle — private drafts (2026-09-12)', () => {
  test('draft:true with new_wine rides into findOrCreateWine, is audited as a draft, and the envelope says so', async () => {
    ownCellar();
    findOrCreateWine.mockResolvedValue({
      wine: { _id: oid('f'), name: 'Draft Wine', producer: 'P', grapes: [], draft: true, pendingIdentity: true }, created: true, draft: true,
    });
    bottleOps.addBottle.mockResolvedValue({ bottle: { _id: oid('d'), vintage: '2019', cellar: oid('c') } });
    const body = parse(await tool('add_bottle').handler({
      cellar_id: oid('c'), new_wine: { name: 'Draft Wine', producer: 'P', country: 'France', type: 'red' }, draft: true, vintage: '2019',
    }, CTX));
    expect(findOrCreateWine.mock.calls[0][2]).toMatchObject({ draft: true, allowPending: true, createdVia: 'mcp' });
    expect(body.data.wine_draft).toBe(true);
    expect(body.data.wine_pending_identity).toBeUndefined();
    expect(body.summary).toContain('private draft');
    expect(logAudit).toHaveBeenCalledWith(REQ, 'wine.create', { type: 'wine', id: oid('f') }, expect.objectContaining({ via: 'mcp', draft: true }));
    expect(logAudit).not.toHaveBeenCalledWith(REQ, 'wine.create', expect.anything(), expect.objectContaining({ pendingIdentity: true }));
  });

  test('draft:true with an existing wine_id is refused; without the flag nothing changes', async () => {
    ownCellar();
    const body = parse(await tool('add_bottle').handler({ cellar_id: oid('c'), wine_id: oid('f'), draft: true }, CTX));
    expect(body.error.code).toBe('invalid_input');
    expect(bottleOps.addBottle).not.toHaveBeenCalled();

    findOrCreateWine.mockResolvedValue({ wine: { _id: oid('f'), name: 'New Wine', producer: 'P', grapes: [] }, created: true });
    bottleOps.addBottle.mockResolvedValue({ bottle: { _id: oid('d'), vintage: '2019', cellar: oid('c') } });
    const plain = parse(await tool('add_bottle').handler({ cellar_id: oid('c'), new_wine: { name: 'New Wine', producer: 'P', country: 'France', type: 'red' } }, CTX));
    expect(findOrCreateWine.mock.calls[0][2]).toMatchObject({ draft: false });
    expect(plain.data.wine_draft).toBeUndefined();
  });
});

// The same write token reaches REST POST /api/bottles, whose new wines wait
// for a check (services/apiNewWines); an AI's new wines are held alike.
describe('add_bottle — a new wine waits for a curator\'s check', () => {
  const NEW = { name: 'Cuvée Lune', producer: 'Domaine Exemple', country: 'France', type: 'red' };
  const add = async (wine) => {
    ownCellar();
    findOrCreateWine.mockResolvedValue({ wine: { _id: oid('f'), grapes: [], ...wine }, created: true });
    bottleOps.addBottle.mockResolvedValue({ bottle: { _id: oid('d'), vintage: '2019', cellar: oid('c') } });
    return parse(await tool('add_bottle').handler({ cellar_id: oid('c'), new_wine: NEW, vintage: '2019' }, CTX));
  };
  const createDetail = () => logAudit.mock.calls.find((c) => c[1] === 'wine.create')[3];

  test('where the server reviews contributions the mint is held, and the answer says who sees the wine', async () => {
    const body = await add({ name: NEW.name, producer: NEW.producer, pendingIdentity: true, uncheckedIdentity: true });
    expect(findOrCreateWine.mock.calls[0][2]).toMatchObject({ unchecked: true, createdVia: 'mcp' });
    expect(body.data.wine_waiting_for_check).toBe(true);
    expect(body.data.note).toMatch(/other members do not until a curator has checked it/);
    // Its producer is there: not the "could not be identified" case.
    expect(body.data.wine_pending_identity).toBeUndefined();
    expect(body.summary).toMatch(/other members see it once a curator has checked it/);
    expect(createDetail()).toMatchObject({ via: 'mcp', unchecked: true });
    expect(createDetail().pendingIdentity).toBeUndefined();
  });

  test('a held wine without a producer is the "filed for completion" case, and the audit says both', async () => {
    const body = await add({ name: NEW.name, producer: '', pendingIdentity: true, uncheckedIdentity: true });
    expect(body.data.wine_pending_identity).toBe(true);
    expect(body.data.wine_waiting_for_check).toBeUndefined();
    expect(createDetail()).toMatchObject({ pendingIdentity: true, unchecked: true });
  });

  test('a server that does not review contributions publishes the new wine as it is made', async () => {
    const review = jest.spyOn(require('../config/contributionReview'), 'isOn').mockReturnValue(false);
    try {
      const body = await add({ name: NEW.name, producer: NEW.producer, slug: 'domaine-exemple-cuvee-lune' });
      expect(findOrCreateWine.mock.calls[0][2]).toMatchObject({ unchecked: false });
      expect(body.data.wine_waiting_for_check).toBeUndefined();
      expect(body.summary).toMatch(/new registry wine created/);
      expect(createDetail().unchecked).toBeUndefined();
    } finally {
      review.mockRestore();
    }
  });
});

// An MCP mint announces its public page to IndexNow like the REST mint does
// (services/wineCommit.announceMintedWine). A pending row or a draft has no
// public page, so it is never announced.
describe('add_bottle — IndexNow for a minted wine', () => {
  const { submitUrls } = require('../services/indexNow');
  const add = async (wine, created = true) => {
    ownCellar();
    findOrCreateWine.mockResolvedValue({ wine: { grapes: [], ...wine }, created });
    bottleOps.addBottle.mockResolvedValue({ bottle: { _id: oid('d'), vintage: '2019', cellar: oid('c') } });
    return parse(await tool('add_bottle').handler({
      cellar_id: oid('c'), new_wine: { name: wine.name, producer: 'P', country: 'France', type: 'red' }, confirm_new_wine: true, vintage: '2019',
    }, CTX));
  };

  test('a published mint is announced at its public page', async () => {
    const body = await add({ _id: oid('f'), name: 'New Wine', producer: 'P', slug: 'new-wine' });
    expect(body.data.wine_created).toBe(true);
    expect(submitUrls).toHaveBeenCalledWith('/wines/new-wine');
  });

  test('a pending mint and a draft are not announced', async () => {
    await add({ _id: oid('f'), name: 'Half Read', producer: '', pendingIdentity: true });
    await add({ _id: oid('f'), name: 'Draft Wine', producer: 'P', draft: true, pendingIdentity: true });
    expect(submitUrls).not.toHaveBeenCalled();
  });

  test('a wine that already existed is not announced', async () => {
    await add({ _id: oid('f'), name: 'Known', producer: 'P', slug: 'known' }, false);
    expect(submitUrls).not.toHaveBeenCalled();
  });
});
