/**
 * Public vocabulary MCP tools (#985 Slice B) — get_wine_public_data,
 * suggest_wine_public_value, propose_registry_key, review_registry_data.
 *
 * Pins: scope split; delegation to the SHARED registryDataOps service; the
 * role gate on review_registry_data (somm+admin since 2026-08-23); and the one-row-per-decision rule.
 */

jest.mock('../services/registryDataOps', () => ({
  dataForWine: jest.fn(), suggestValue: jest.fn(), proposeKey: jest.fn(),
  listReviewQueues: jest.fn(), decideKey: jest.fn(), decideValue: jest.fn(),
  updateKey: jest.fn(), removeKey: jest.fn(),
}));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../models/McpActionLog', () => ({ create: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../services/bottleOps', () => ({
  consumeBottle: jest.fn(), restoreBottle: jest.fn(), removeFromRacks: jest.fn(),
  RESTORE_WINDOW_MS: 2 * 24 * 60 * 60 * 1000,
  addBottle: jest.fn(), updateBottleFields: jest.fn(), removeBottleCascade: jest.fn(),
  UPDATABLE_FIELDS: ['price', 'currency', 'notes', 'occasion', 'rating', 'ratingScale', 'drinkFrom', 'drinkTo'],
}));

const ops = require('../services/registryDataOps');
const { allTools } = require('./registry');
require('./tools');

const oid = (c) => c.repeat(24);
const ME = oid('a');
const WINE = oid('b');
const KEY = oid('c');
const USER_CTX = { user: { id: ME, roles: ['user'] }, scopes: ['read', 'write'], req: { user: { id: ME }, headers: {} } };
const ADMIN_CTX = { user: { id: ME, roles: ['admin'] }, scopes: ['read', 'write'], req: { user: { id: ME }, headers: {} } };
const SOMM_CTX = { user: { id: ME, roles: ['somm'] }, scopes: ['read', 'write'], req: { user: { id: ME }, headers: {} } };

const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);

beforeEach(() => jest.clearAllMocks());

test('scopes: read for the getter, write for the rest; admin tool is STRUCTURALLY gated', () => {
  expect(tool('get_wine_public_data').scope).toBe('read');
  expect(tool('suggest_wine_public_value').scope).toBe('write');
  expect(tool('propose_registry_key').scope).toBe('write');
  expect(tool('review_registry_data').scope).toBe('write');
  // requireRole makes the tool invisible to connections without the role
  // (the registry filters on it). Sommeliers gained it on 2026-08-23: public
  // wine data is wine data, and admin-only made the project owner the
  // bottleneck on a queue ordinary users feed.
  expect(tool('review_registry_data').requireRole).toEqual(['somm', 'admin']);
});

test('get_wine_public_data passes roles (visibility) and surfaces any-pending + mine', async () => {
  ops.dataForWine.mockResolvedValue({
    ok: true,
    fields: [
      { key: { _id: KEY, name: 'ABV', type: 'decimal', unit: '%', enumOptions: null }, value: 13.5, contributedBy: 'kurt', hasPendingSuggestion: false, mySuggestion: null },
      { key: { _id: oid('e'), name: 'Organic', type: 'boolean', unit: null, enumOptions: null }, value: null, contributedBy: null, hasPendingSuggestion: true, mySuggestion: { value: true } },
    ],
  });
  const res = await tool('get_wine_public_data').handler({ wine_id: WINE }, USER_CTX);
  const body = parse(res);
  expect(ops.dataForWine).toHaveBeenCalledWith(WINE, ME, { roles: USER_CTX.user.roles });
  expect(body.data.fields[0]).toMatchObject({ key: 'ABV', value: 13.5, suggestion_pending: false });
  // Who contributed a value is stored, never told to a reader —
  // not even if an older service layer were still to hand the name over. The
  // FIELD stays, always null: docs/mcp-versioning.md forbids removing a
  // response field in place, and it was nullable from the start.
  expect(body.data.fields[0]).toHaveProperty('contributed_by', null);
  expect(body.data.fields[1]).toHaveProperty('contributed_by', null);
  expect(JSON.stringify(body)).not.toMatch(/kurt/);
  expect(body.data.fields[1]).toMatchObject({ value: null, suggestion_pending: true, my_pending_suggestion: true });
});

test('suggest_wine_public_value delegates and maps limit → rate_limited', async () => {
  ops.suggestValue.mockResolvedValue({ ok: true, value: { _id: oid('9'), key: { name: 'ABV', unit: '%' }, value: 13.5 } });
  await tool('suggest_wine_public_value').handler({ wine_id: WINE, key_id: KEY, value: 13.5 }, USER_CTX);
  expect(ops.suggestValue).toHaveBeenCalledWith(ME,
    expect.objectContaining({ wineId: WINE, keyId: KEY, value: 13.5 }),
    { via: 'mcp', req: USER_CTX.req });

  ops.suggestValue.mockResolvedValue({ ok: false, code: 'limit', message: 'cap' });
  const res = await tool('suggest_wine_public_value').handler({ wine_id: WINE, key_id: KEY, value: 13.5 }, USER_CTX);
  expect(parse(res).error.code).toBe('rate_limited');
});

describe('suggest_wine_public_value and its source', () => {
  const filed = { ok: true, value: { _id: oid('9'), key: { name: 'ABV', unit: '%' }, value: 13.5, vintage: '2019' } };

  test('a suggestion with no source at all is filed, with a warning that it will likely be rejected', async () => {
    ops.suggestValue.mockResolvedValue(filed);
    const body = parse(await tool('suggest_wine_public_value').handler({ wine_id: WINE, key_id: KEY, value: 13.5, vintage: '2019', reason: '  ' }, USER_CTX));
    expect(body.data.status).toBe('suggested');
    expect(body.warnings).toHaveLength(1);
    expect(body.warnings[0]).toMatch(/No source given/);
  });

  test('a reason or an evidence_url is enough to file without the warning', async () => {
    ops.suggestValue.mockResolvedValue(filed);
    const withReason = parse(await tool('suggest_wine_public_value').handler({ wine_id: WINE, key_id: KEY, value: 13.5, vintage: '2019', reason: 'back label photo' }, USER_CTX));
    const withUrl = parse(await tool('suggest_wine_public_value').handler({ wine_id: WINE, key_id: KEY, value: 13.5, vintage: '2019', evidence_url: 'https://example.org/sheet-2019.pdf' }, USER_CTX));
    expect(withReason).not.toHaveProperty('warnings');
    expect(withUrl).not.toHaveProperty('warnings');
  });

  test('the description tells the model that a value typical for the appellation is a guess', () => {
    const d = tool('suggest_wine_public_value').description;
    expect(d).toMatch(/SOURCE RULE/);
    expect(d).toMatch(/typical for\s+the appellation/);
    expect(d).toMatch(/do not file it/);
  });
});

test('propose_registry_key delegates with the full definition', async () => {
  ops.proposeKey.mockResolvedValue({ ok: true, key: { _id: KEY, name: 'ABV', type: 'decimal' } });
  await tool('propose_registry_key').handler({
    name: 'ABV', type: 'decimal', unit: '%', rationale: 'Alcohol strength matters.',
  }, USER_CTX);
  expect(ops.proposeKey).toHaveBeenCalledWith(ME,
    expect.objectContaining({ name: 'ABV', type: 'decimal', unit: '%' }),
    { via: 'mcp', req: USER_CTX.req });
});

describe('review_registry_data', () => {
  test('no ids → both queues', async () => {
    ops.listReviewQueues.mockResolvedValue({ ok: true, keys: [], values: [] });
    const res = await tool('review_registry_data').handler({}, ADMIN_CTX);
    expect(parse(res).data.proposed_keys).toEqual([]);
    expect(parse(res).data.suggested_values).toEqual([]);
  });

  test('decides one row per call; the SERVICE owns the decision vocabulary', async () => {
    ops.decideKey.mockResolvedValue({ ok: true, key: { _id: KEY, name: 'ABV', status: 'accepted' } });
    await tool('review_registry_data').handler({ key_id: KEY, decision: 'accept' }, ADMIN_CTX);
    expect(ops.decideKey).toHaveBeenCalledWith(ME, KEY, 'accept', undefined, { req: ADMIN_CTX.req });

    const both = await tool('review_registry_data').handler({ key_id: KEY, value_id: oid('9'), decision: 'accept' }, ADMIN_CTX);
    expect(both.isError).toBe(true);

    // Wrong per-kind verb: delegated to the service, whose invalid → invalid_input
    ops.decideValue.mockResolvedValue({ ok: false, code: 'invalid', message: "decision must be 'publish' or 'reject'" });
    const wrongVocab = await tool('review_registry_data').handler({ value_id: oid('9'), decision: 'accept' }, ADMIN_CTX);
    expect(parse(wrongVocab).error.code).toBe('invalid_input');
    expect(ops.decideValue).toHaveBeenCalledWith(ME, oid('9'), 'accept', undefined, { req: ADMIN_CTX.req });
  });
});

// ---------------------------------------------------------------------------
// Sommeliers review public wine data. The queue is fed by ordinary users;
// gated to admin alone, the project owner would clear it by hand — the same
// bottleneck somm-owned wine data exists to remove.
// ---------------------------------------------------------------------------
// Discussion #1778: a field made the wrong way (ABV as text) needs a way back,
// over MCP as on the admin page, for the same roles that decide keys.
describe('update_registry_key / remove_registry_key', () => {
  test('gated like review_registry_data; removing is marked destructive', () => {
    for (const name of ['update_registry_key', 'remove_registry_key']) {
      expect(tool(name).scope).toBe('write');
      expect(tool(name).requireRole).toEqual(['somm', 'admin']);
    }
    expect(tool('remove_registry_key').annotations.destructiveHint).toBe(true);
  });

  test('update passes the new definition and says how many values changed form', async () => {
    ops.updateKey.mockResolvedValue({
      ok: true, converted: 2, prev: { type: 'text', unit: null, enumOptions: null },
      key: { _id: KEY, name: 'ABV', type: 'decimal', unit: '%' },
    });
    const res = await tool('update_registry_key').handler({ key_id: KEY, type: 'decimal', unit: '%' }, SOMM_CTX);
    expect(ops.updateKey).toHaveBeenCalledWith(ME, KEY, { type: 'decimal', unit: '%', enumOptions: undefined }, { req: SOMM_CTX.req });
    const body = parse(res);
    expect(body.summary).toBe('Key "ABV" is now decimal (%) — 2 value(s) stored in the new form');
    expect(body.data.previous).toEqual({ type: 'text', unit: null, enumOptions: null });
  });

  test('a value that does not fit comes back as a conflict carrying the service message', async () => {
    ops.updateKey.mockResolvedValue({ ok: false, code: 'in_use', message: '1 value of "ABV" does not fit a decimal field: …' });
    const res = await tool('update_registry_key').handler({ key_id: KEY, type: 'decimal' }, ADMIN_CTX);
    expect(parse(res).error).toMatchObject({ code: 'conflict', message: expect.stringContaining('does not fit') });
  });

  test('remove takes values only when asked', async () => {
    ops.removeKey.mockResolvedValue({ ok: false, code: 'in_use', message: '"ABV" holds 3 published values.' });
    expect(parse(await tool('remove_registry_key').handler({ key_id: KEY }, ADMIN_CTX)).error.code).toBe('conflict');
    expect(ops.removeKey).toHaveBeenLastCalledWith(ME, KEY, { removeValues: false, req: ADMIN_CTX.req });

    ops.removeKey.mockResolvedValue({ ok: true, key: { _id: KEY, name: 'ABV', status: 'rejected' }, removed: { published: 3, suggested: 0 } });
    const res = await tool('remove_registry_key').handler({ key_id: KEY, remove_values: true }, ADMIN_CTX);
    expect(ops.removeKey).toHaveBeenLastCalledWith(ME, KEY, { removeValues: true, req: ADMIN_CTX.req });
    expect(parse(res).summary).toBe('Removed "ABV" from the vocabulary with 3 published value(s) and 0 waiting suggestion(s)');
  });
});

describe('sommelier access to the review queues', () => {
  const { toolsForScopes } = require('./registry');

  test('the tool is visible to somm and admin, invisible to a plain user', () => {
    const named = (roles) => toolsForScopes(['read', 'write'], roles).map((t) => t.name);
    expect(named(['somm'])).toContain('review_registry_data');
    expect(named(['admin'])).toContain('review_registry_data');
    expect(named(['user'])).not.toContain('review_registry_data');
  });

  test('a somm can list both queues', async () => {
    ops.listReviewQueues.mockResolvedValue({ keys: [], values: [] });
    const res = await tool('review_registry_data').handler({}, SOMM_CTX);
    expect(parse(res).error).toBeUndefined();
    expect(ops.listReviewQueues).toHaveBeenCalled();
  });

  test('a somm can publish a suggested VALUE — ordinary wine curation', async () => {
    ops.decideValue.mockResolvedValue({ ok: true, value: { _id: oid('9'), status: 'published' } });
    const res = await tool('review_registry_data').handler(
      { value_id: oid('9'), decision: 'publish' }, SOMM_CTX);
    expect(parse(res).error).toBeUndefined();
    expect(ops.decideValue).toHaveBeenCalled();
  });

  test('a somm can accept a proposed KEY — the vocabulary decision, guided by the description', async () => {
    ops.decideKey.mockResolvedValue({ ok: true, key: { _id: KEY, name: 'ABV', status: 'accepted' } });
    const res = await tool('review_registry_data').handler(
      { key_id: KEY, decision: 'accept' }, SOMM_CTX);
    expect(parse(res).error).toBeUndefined();
    expect(ops.decideKey).toHaveBeenCalled();
  });

  test('the description tells the reviewer the two queues are judged differently', () => {
    const d = tool('review_registry_data').description;
    expect(d).toMatch(/JUDGE THE TWO QUEUES DIFFERENTLY/);
    expect(d).toMatch(/what the registry TRACKS AT ALL/);
    expect(d).not.toMatch(/ADMIN only/);
  });
});

// ---------------------------------------------------------------------------
// Per-vintage overrides: the vintage rides through unchanged on
// read and suggest, and the reviewer's "publish as wine default" reaches the
// service ONLY when asked for — the plain call shape is untouched.
// ---------------------------------------------------------------------------
describe('vintage slots over MCP', () => {
  test('get_wine_public_data passes the vintage and reports which layer answered', async () => {
    ops.dataForWine.mockResolvedValue({ ok: true, vintage: '2023', fields: [{
      key: { _id: oid('c'), name: 'ABV', type: 'decimal', unit: '%', enumOptions: null },
      value: 14, resolvedFrom: 'vintage', resolvedVintage: '2023', wineValue: 13.5,
      overrides: [{ vintage: '2023', value: 14 }], contributedBy: 'akki',
      hasPendingSuggestion: false, mySuggestion: { value: 14.5, status: 'suggested', vintage: '2023' },
    }] });
    const res = await tool('get_wine_public_data').handler({ wine_id: oid('b'), vintage: '2023' }, USER_CTX);
    expect(ops.dataForWine).toHaveBeenCalledWith(oid('b'), ME, { roles: ['user'], vintage: '2023' });
    const body = parse(res);
    expect(body.data.vintage).toBe('2023');
    expect(body.data.fields[0]).toMatchObject({
      value: 14, applies_to: '2023', wine_value: 13.5, overrides: [{ vintage: '2023', value: 14 }],
      my_pending_suggestion: 14.5, my_pending_suggestion_vintage: '2023',
    });
  });

  test('a wine-wide answer is labelled "all vintages"', async () => {
    ops.dataForWine.mockResolvedValue({ ok: true, vintage: null, fields: [{
      key: { _id: oid('c'), name: 'ABV', type: 'decimal', unit: '%', enumOptions: null },
      value: 13.5, resolvedFrom: 'wine', resolvedVintage: null, wineValue: 13.5, overrides: [],
      contributedBy: 'kurt', hasPendingSuggestion: false, mySuggestion: null,
    }] });
    const res = await tool('get_wine_public_data').handler({ wine_id: oid('b') }, USER_CTX);
    expect(parse(res).data.fields[0].applies_to).toBe('all vintages');
  });

  test('suggest_wine_public_value forwards the vintage and names the slot in its reply', async () => {
    ops.suggestValue.mockResolvedValue({ ok: true, value: { _id: oid('9'), key: { name: 'ABV' }, value: 14, vintage: '2023', status: 'suggested' } });
    const res = await tool('suggest_wine_public_value').handler({ wine_id: oid('b'), key_id: oid('c'), value: 14, vintage: '2023' }, USER_CTX);
    expect(ops.suggestValue).toHaveBeenCalledWith(ME,
      expect.objectContaining({ wineId: oid('b'), keyId: oid('c'), value: 14, vintage: '2023' }),
      { via: 'mcp', req: USER_CTX.req });
    expect(res.content[0].text).toMatch(/for vintage 2023/);
    expect(parse(res).data.vintage).toBe('2023');
  });

  test('review_registry_data passes asWineDefault only when asked, and says which slot it published', async () => {
    ops.decideValue.mockResolvedValue({ ok: true, value: { _id: oid('9'), status: 'published', value: 14, vintage: null } });
    const widened = await tool('review_registry_data').handler({ value_id: oid('9'), decision: 'publish', as_wine_default: true }, ADMIN_CTX);
    expect(ops.decideValue).toHaveBeenLastCalledWith(ME, oid('9'), 'publish', undefined, { req: ADMIN_CTX.req, asWineDefault: true });
    expect(widened.content[0].text).toMatch(/for all vintages/);

    ops.decideValue.mockResolvedValue({ ok: true, value: { _id: oid('9'), status: 'published', value: 14, vintage: '2023' } });
    const plain = await tool('review_registry_data').handler({ value_id: oid('9'), decision: 'publish' }, ADMIN_CTX);
    expect(ops.decideValue).toHaveBeenLastCalledWith(ME, oid('9'), 'publish', undefined, { req: ADMIN_CTX.req });
    expect(plain.content[0].text).toMatch(/for vintage 2023/);
  });

  test('the queue listing exposes each row\'s slot and the wine-wide value a vintage row diverges from', async () => {
    ops.listReviewQueues.mockResolvedValue({ ok: true, keys: [], values: [
      { _id: oid('5'), key: { name: 'ABV' }, value: 14, vintage: '2023', wineDefault: 13.5, wineDefinition: { producer: 'Valli', name: 'Pinot' } },
      { _id: oid('6'), key: { name: 'ABV' }, value: 13, vintage: null, wineDefinition: { producer: 'Valli', name: 'Pinot' } },
    ] });
    const res = await tool('review_registry_data').handler({}, ADMIN_CTX);
    const rows = parse(res).data.suggested_values;
    expect(rows[0]).toMatchObject({ vintage: '2023', wine_default: 13.5 });
    expect(rows[1].vintage).toBeNull();
    expect(rows[1]).not.toHaveProperty('wine_default');
  });
});

describe('idempotency', () => {
  const McpActionLog = require('../models/McpActionLog');
  beforeEach(() => { McpActionLog.create.mockReset(); McpActionLog.findOneAndUpdate.mockReset(); });

  test('suggest_wine_public_value and propose_registry_key record ledger rows; a same-key retry replays', async () => {
    ops.suggestValue.mockResolvedValue({ ok: true, value: { _id: 'v1', vintage: '2019', key: { name: 'ABV' }, value: 13.5 } });
    await tool('suggest_wine_public_value').handler({ wine_id: WINE, key_id: KEY, value: 13.5, vintage: '2019' }, USER_CTX);
    expect(McpActionLog.create).toHaveBeenCalledWith(expect.objectContaining({ tool: 'suggest_wine_public_value', action: 'suggest_value', detail: expect.objectContaining({ valueId: 'v1', vintage: '2019' }) }));

    ops.proposeKey.mockResolvedValue({ ok: true, key: { _id: 'k1', name: 'Closure', type: 'enum' } });
    await tool('propose_registry_key').handler({ name: 'Closure', type: 'enum', enum_options: ['cork', 'screwcap'], rationale: 'Durable objective property' }, USER_CTX);
    expect(McpActionLog.create).toHaveBeenCalledWith(expect.objectContaining({ tool: 'propose_registry_key', action: 'propose_key' }));

    McpActionLog.findOneAndUpdate.mockResolvedValueOnce({ lastErrorObject: { updatedExisting: true }, value: { tool: 'suggest_wine_public_value', pending: false, result: { ok: true, summary: 'Suggested', data: { value_id: 'v1' } } } });
    ops.suggestValue.mockClear();
    const body = parse(await tool('suggest_wine_public_value').handler({ wine_id: WINE, key_id: KEY, value: 13.5, idempotency_key: 'k-2' }, USER_CTX));
    expect(body.data.value_id).toBe('v1');
    expect(ops.suggestValue).not.toHaveBeenCalled();
    for (const n of ['suggest_wine_public_value', 'propose_registry_key']) expect(tool(n).inputSchema.idempotency_key).toBeDefined();
  });
});
