/**
 * The maturity queue's rows a curator could not settle: what list_maturity_queue
 * says about them (the label there is to look at, an earlier deferral) and the
 * defer_maturity_row tool. The write itself and the order are pinned in
 * services/maturityOps.test.js and services/maturityDeferral.mongo.test.js.
 */
const chain = (result) => {
  const c = {};
  for (const m of ['populate', 'sort', 'skip', 'limit', 'select']) c[m] = jest.fn(() => c);
  c.lean = jest.fn(() => Promise.resolve(result));
  c.then = (res, rej) => Promise.resolve(result).then(res, rej);
  return c;
};

jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn(), findById: jest.fn(), countDocuments: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../models/McpActionLog', () => ({ create: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../services/labelEvidence', () => ({ labelEvidenceFor: jest.fn(async () => new Map()) }));
// The queue row's wording helpers pull in search; nothing here searches.
jest.mock('../services/search', () => ({ getIsAvailable: jest.fn(() => false), search: jest.fn(), indexWine: jest.fn() }));

const WineVintageProfile = require('../models/WineVintageProfile');
const McpActionLog = require('../models/McpActionLog');
const { logAudit } = require('../services/audit');
const { labelEvidenceFor } = require('../services/labelEvidence');
const { allTools } = require('./registry');
require('./tools/somm/maturity');

const oid = (c) => c.repeat(24);
const ME = oid('a');
const SOMM_CTX = { user: { id: ME, roles: ['somm'] }, scopes: ['read', 'write'], req: { user: { id: ME, roles: ['somm'] }, headers: {}, apiToken: { id: 't1' } } };
const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);

beforeEach(() => {
  jest.clearAllMocks();
  McpActionLog.create.mockResolvedValue({});
});

describe('a row a curator cannot settle', () => {
  const WINE = { _id: oid('f'), name: 'Barolo', producer: 'P', grapes: [] };

  test('the queue names the label to look at, and an earlier deferral with its reason as another person\'s text', async () => {
    const at = new Date('2026-03-01T10:00:00Z');
    const until = new Date('2026-03-05T10:00:00Z');
    WineVintageProfile.countDocuments.mockResolvedValueOnce(2).mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    WineVintageProfile.find.mockReturnValue(chain([
      { _id: oid('1'), vintage: '2020', status: 'pending', createdAt: at, wineDefinition: WINE },
      { _id: oid('2'), vintage: '2019', status: 'pending', createdAt: at, wineDefinition: { ...WINE, _id: oid('e') }, deferral: { at, count: 2, reason: 'No source' } },
    ]));
    labelEvidenceFor.mockResolvedValueOnce(new Map([[oid('f'), { scan: true, scanUntil: until, publicPhoto: false }]]));
    const body = parse(await tool('list_maturity_queue').handler({}, SOMM_CTX));
    expect(body.summary).toMatch(/2 pending in the maturity queue \(1 of those deferred\)/);
    expect(body.data[0].label_photos).toEqual({ label_scan: true, label_scan_until: until.toISOString(), public_photo: false });
    expect(body.data[0]).not.toHaveProperty('deferred');
    expect(body.data[0].in_queue_since).toBe(at.toISOString());
    expect(body.data[1].label_photos).toBeNull();
    expect(body.data[1].deferred).toEqual({ times: 2, last_at: at.toISOString(), reason: 'No source' });
    expect(body.written_by_others).toContain('deferred.reason');
  });

  test('deferred picks one half of the pending rows, and goes with no other status', async () => {
    WineVintageProfile.countDocuments.mockResolvedValue(0);
    WineVintageProfile.find.mockReturnValue(chain([]));
    await tool('list_maturity_queue').handler({ deferred: false }, SOMM_CTX);
    await tool('list_maturity_queue').handler({ deferred: true }, SOMM_CTX);
    expect(WineVintageProfile.find.mock.calls.map((c) => c[0])).toEqual([
      { status: 'pending', 'deferral.at': { $exists: false } },
      { status: 'pending', 'deferral.at': { $exists: true } },
    ]);
    const body = parse(await tool('list_maturity_queue').handler({ deferred: true, status: 'reviewed' }, SOMM_CTX));
    expect(body.error.code).toBe('invalid_input');
  });

  test('defer_maturity_row records the reason, is ledgered, and points at the owners the second time', async () => {
    WineVintageProfile.findById.mockReturnValue(chain({ _id: oid('1'), vintage: '2019', status: 'pending', wineDefinition: WINE }));
    WineVintageProfile.findOneAndUpdate.mockReturnValue({ lean: async () => ({ deferral: { count: 2 } }) });
    const body = parse(await tool('defer_maturity_row').handler({ profile_id: oid('1'), reason: 'Two cuvées fit' }, SOMM_CTX));
    expect(body.data).toMatchObject({ profile_id: oid('1'), vintage: '2019', deferred: { times: 2 } });
    expect(body.data.note).toMatch(/ask_bottle_owner/);
    const row = McpActionLog.create.mock.calls[0][0];
    expect(row).toMatchObject({ action: 'somm_maturity_defer', tool: 'defer_maturity_row' });
    expect(logAudit).toHaveBeenCalledWith(SOMM_CTX.req, 'somm.maturity.defer', { type: 'wine', id: oid('f') },
      expect.objectContaining({ vintage: '2019', reason: 'Two cuvées fit', via: 'mcp' }));
  });

  test('defer_maturity_row refuses a reviewed row and an unknown id', async () => {
    WineVintageProfile.findById.mockReturnValue(chain({ _id: oid('1'), vintage: '2019', status: 'reviewed', wineDefinition: WINE }));
    expect(parse(await tool('defer_maturity_row').handler({ profile_id: oid('1'), reason: 'x' }, SOMM_CTX)).error.code).toBe('conflict');
    WineVintageProfile.findById.mockReturnValue(chain(null));
    expect(parse(await tool('defer_maturity_row').handler({ profile_id: oid('1'), reason: 'x' }, SOMM_CTX)).error.code).toBe('not_found');
    expect(WineVintageProfile.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
