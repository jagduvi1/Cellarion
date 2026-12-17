/**
 * MCP on a self-hosted install connected to the shared registry (Registry
 * Bridge): search_registry lists the registry's wines the install does not
 * hold yet, resolve_wine offers them beside what matched here (the twin of
 * the app's label scan), and copy_registry_wine copies one in through the
 * same body as POST /api/bridge/adopt, so an assistant never has to mint a
 * bare new wine the registry already knows.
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
jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));
jest.mock('../services/indexNow', () => ({ submitUrls: jest.fn() }));
jest.mock('../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
jest.mock('../services/ownHiddenWines', () => ({ findOwnHiddenWineIds: jest.fn(async () => []), isOwnHiddenWine: jest.fn(() => false) }));
jest.mock('../services/registryBridge', () => ({
  isEnabled: jest.fn(() => true),
  registrySearch: jest.fn(async () => []),
  registryAlternatives: jest.fn(async () => []),
  adoptWine: jest.fn(),
}));

const WineDefinition = require('../models/WineDefinition');
const { logAudit } = require('../services/audit');
const { findOrCreateWine } = require('../services/findOrCreateWine');
const bridge = require('../services/registryBridge');
const { allTools } = require('./registry');
require('./tools');

const oid = (c) => c.repeat(24);
const ME = oid('a');
const RID = oid('f');
const REQ = { user: { id: ME, roles: ['user'] }, headers: {}, apiToken: { id: 't1', scopes: ['read', 'write'] } };
const CTX = { user: { id: ME, roles: ['user'] }, scopes: ['read', 'write'], req: REQ };

const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);
const registryRow = { id: RID, registryId: RID, source: 'registry', name: 'Salmos', producer: 'Torres', country: 'Spain', region: 'Catalonia', appellation: 'Priorat', type: 'red', grapes: ['Syrah'] };

beforeEach(() => {
  jest.clearAllMocks();
  bridge.isEnabled.mockReturnValue(true);
  bridge.registrySearch.mockResolvedValue([]);
  bridge.registryAlternatives.mockResolvedValue([]);
});

describe('copy_registry_wine', () => {
  test('copies a registry wine in, answers its wine_id and writes the audit row marked mcp', async () => {
    bridge.adoptWine.mockResolvedValue({ ok: true, created: true, wine: { _id: oid('w'), name: 'Salmos', producer: 'Torres', grapes: [] } });
    const res = await tool('copy_registry_wine').handler({ registry_id: RID }, CTX);
    expect(res.isError).toBeFalsy();
    const out = parse(res);
    expect(out.data.wine_id).toBe(oid('w'));
    expect(out.data.created).toBe(true);
    expect(bridge.adoptWine).toHaveBeenCalledWith(RID, ME);
    expect(logAudit).toHaveBeenCalledWith(REQ, 'wine.adopt_registry', { type: 'wine', id: oid('w') },
      expect.objectContaining({ registryId: RID, via: 'mcp' }));
  });

  test('a wine already held answers the same wine_id and writes no audit row', async () => {
    bridge.adoptWine.mockResolvedValue({ ok: true, created: false, wine: { _id: oid('w'), name: 'Salmos', grapes: [] } });
    const out = parse(await tool('copy_registry_wine').handler({ registry_id: RID }, CTX));
    expect(out.data.created).toBe(false);
    expect(logAudit).not.toHaveBeenCalled();
  });

  test.each([
    ['conflict', 'conflict'],
    ['disabled', 'not_found'],
    ['not_found', 'not_found'],
    ['unavailable', 'unavailable'],
  ])('a refused copy (%s) answers %s with the reason', async (code, mcpCode) => {
    bridge.adoptWine.mockResolvedValue({ ok: false, code });
    const res = await tool('copy_registry_wine').handler({ registry_id: RID }, CTX);
    expect(res.isError).toBe(true);
    expect(parse(res).error.code).toBe(mcpCode);
  });
});

describe('resolve_wine on a self-hosted install with the bridge', () => {
  test('no match here: the registry\'s wines come back as shared_registry with a registry_id', async () => {
    findOrCreateWine.mockResolvedValue({ wine: null, candidates: [] });
    bridge.registryAlternatives.mockResolvedValue([registryRow]);
    const out = parse(await tool('resolve_wine').handler({ name: 'Salmos', producer: 'Torres' }, CTX));
    expect(out.data.no_match).toBe(true);
    expect(out.data.shared_registry).toEqual([expect.objectContaining({ registry_id: RID, name: 'Salmos', not_on_this_install: true })]);
    expect(out.data.guidance).toMatch(/copy_registry_wine/);
    expect(bridge.registryAlternatives).toHaveBeenCalledWith(expect.objectContaining({ name: 'Salmos', producer: 'Torres' }), null);
  });

  test('a match that is a registry copy carries no shared_registry key', async () => {
    findOrCreateWine.mockResolvedValue({ wine: { _id: oid('w'), name: 'Salmos', registryId: RID, grapes: [] } });
    const out = parse(await tool('resolve_wine').handler({ name: 'Salmos', producer: 'Torres' }, CTX));
    expect(out.data.matched.wine_id).toBe(oid('w'));
    expect(out.data).not.toHaveProperty('shared_registry');
    expect(out.data.guidance).toBe('Use this wine_id in add_bottle. Do not create a new wine.');
  });
});

describe('search_registry on a self-hosted install with the bridge', () => {
  test('a signed-in caller gets the registry\'s wines this install lacks, marked not_on_this_install', async () => {
    WineDefinition.find.mockReturnValue(chain([]));
    bridge.registrySearch.mockResolvedValue([registryRow]);
    const out = parse(await tool('search_registry').handler({ query: 'salmos' }, CTX));
    expect(bridge.registrySearch).toHaveBeenCalledWith('salmos');
    expect(out.data).toEqual([expect.objectContaining({ registry_id: RID, not_on_this_install: true })]);
  });

  test('the anonymous public surface never spends this install\'s bridge quota', async () => {
    WineDefinition.find.mockReturnValue(chain([]));
    await tool('search_registry').handler({ query: 'salmos' }, { anonymous: true, scopes: [] });
    expect(bridge.registrySearch).not.toHaveBeenCalled();
  });
});
