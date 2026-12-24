/**
 * Wine-list MCP tools (plan §3.13) — list/get/add/update + undo.
 *
 * Pins: the read/write scope split; that every tool asks for the user's access
 * to the list (the rule itself: routes/wineLists.access.mongo.test.js); the
 * custom-vs-auto container rules (section required when ambiguous, created
 * when new); duplicate-entry conflict; the suggested-glass-price rule;
 * idempotent replay; prev snapshots; and both revert branches (entry pulled
 * on winelist_add undo, prices restored on winelist_price undo).
 */

jest.mock('../models/WineList', () => ({ find: jest.fn(), countDocuments: jest.fn(), exists: jest.fn() }));
jest.mock('../models/Cellar', () => ({ find: jest.fn() }));
jest.mock('../services/wineListAccess', () => ({ wineListAccess: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/McpActionLog', () => ({ create: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
// get_wine_list reads live stock + wine names through the renderer's wine
// map; the key shape is pinned here on purpose.
jest.mock('../services/wineListData', () => ({
  entryKey: (e) => `${e.wine}|${e.vintage || 'NV'}|${e.bottleSize || '750ml'}`,
  allEntries: jest.fn(() => []),
  loadWineMap: jest.fn(async () => new Map()),
  // add_to_list looks the wine up through the rule of what a person may list;
  // the filter itself is pinned in services/wineListData.pendingIdentity.test.js.
  addableWineFilter: jest.fn(async (userId, ids) => ({ _id: { $in: ids }, userId })),
}));
// revert.js and tools/write.js top-require bottleOps (which pulls the search/
// meili chain) — mock the full surface they read at load, same as
// sommTools.test.js.
jest.mock('../services/bottleOps', () => ({
  consumeBottle: jest.fn(), restoreBottle: jest.fn(), removeFromRacks: jest.fn(),
  RESTORE_WINDOW_MS: 2 * 24 * 60 * 60 * 1000,
  addBottle: jest.fn(), updateBottleFields: jest.fn(), removeBottleCascade: jest.fn(),
  UPDATABLE_FIELDS: ['price', 'currency', 'notes', 'occasion', 'rating', 'ratingScale', 'drinkFrom', 'drinkTo'],
}));

const WineList = require('../models/WineList');
const Cellar = require('../models/Cellar');
const { wineListAccess } = require('../services/wineListAccess');
const WineDefinition = require('../models/WineDefinition');
const McpActionLog = require('../models/McpActionLog');
const { logAudit } = require('../services/audit');
const { allTools } = require('./registry');
const { revertLedgerRow, WRITE_REVERSIBLE } = require('./revert');
require('./tools');

const oid = (c) => c.repeat(24);
const ME = oid('a');
const LIST = oid('1');
const WINE = oid('e');
const CTX = { user: { id: ME, roles: ['user'] }, scopes: ['read', 'write'], req: { user: { id: ME }, headers: {}, apiToken: { id: 't1' } } };

const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);

const chain = (result) => {
  const c = {};
  for (const m of ['populate', 'sort', 'skip', 'limit', 'select']) c[m] = jest.fn(() => c);
  c.lean = jest.fn(() => Promise.resolve(result));
  c.then = (res, rej) => Promise.resolve(result).then(res, rej);
  return c;
};

const makeList = (over = {}) => ({
  _id: LIST,
  user: ME,
  cellar: oid('c'),
  name: 'Chez Marie',
  structureMode: 'auto',
  sections: [],
  autoGroupEntries: [],
  layout: { glassesPerBottle: 5, glassMarkup: 20, glassRounding: '1', currency: 'EUR' },
  save: jest.fn().mockResolvedValue(undefined),
  ...over,
});

const HOME = { _id: oid('c'), name: 'Home', user: ME, members: [] };
/** What the user's access to a list is, as every tool asks for it; null = no such list for them. */
const given = (list, role = 'owner', cellar = HOME) => wineListAccess.mockResolvedValue(list && {
  wineList: Object.assign(list, { toObject: () => list }), cellar, role, allowed: role !== 'viewer',
});

// A wine lookup: it asks for the sweetness style, then populates.
const wineQuery = (doc) => { const q = { select: jest.fn(() => q), populate: jest.fn(() => Promise.resolve(doc)) }; return q; };

beforeEach(() => {
  jest.clearAllMocks();
  McpActionLog.create.mockResolvedValue({});
  McpActionLog.findOne.mockReturnValue({ lean: () => Promise.resolve(null) });
  WineDefinition.findOne.mockReturnValue(wineQuery({ _id: WINE, name: 'Barolo Riserva', producer: 'Rinaldi' }));
});

describe('registration + scopes', () => {
  test('reads are read-scoped, writes are write-scoped, undo covers both actions', () => {
    expect(tool('list_wine_lists').scope).toBe('read');
    expect(tool('get_wine_list').scope).toBe('read');
    expect(tool('add_to_list').scope).toBe('write');
    expect(tool('update_list_pricing').scope).toBe('write');
    expect(tool('add_to_list').annotations.readOnlyHint).toBe(false);
    expect(WRITE_REVERSIBLE).toEqual(expect.arrayContaining(['winelist_add', 'winelist_price']));
  });
});

describe('list_wine_lists / get_wine_list', () => {
  test('lists the lists of every cellar the user can open, with per-mode entry counts and whether they can edit', async () => {
    const shown = { _id: oid('d'), name: 'Shown to me', user: oid('b'), members: [{ user: ME, role: 'viewer' }] };
    Cellar.find.mockReturnValue(chain([HOME, shown]));
    WineList.countDocuments.mockResolvedValue(2);
    WineList.find.mockReturnValue(chain([
      { _id: LIST, cellar: HOME._id, name: 'Custom', structureMode: 'custom', sections: [{ entries: [{}, {}] }, { entries: [{}] }], autoGroupEntries: [{}], isPublished: true, layout: { currency: 'EUR' }, updatedAt: new Date() },
      { _id: oid('2'), cellar: shown._id, name: 'Auto', structureMode: 'auto', sections: [], autoGroupEntries: [{}, {}], isPublished: false, layout: {}, updatedAt: new Date() },
    ]));
    const { data, written_by_others: others } = parse(await tool('list_wine_lists').handler({}, CTX));
    expect(WineList.find).toHaveBeenCalledWith({ cellar: { $in: [HOME._id, shown._id] } });
    expect(data.map((l) => [l.cellar_name, l.can_edit])).toEqual([['Home', true], ['Shown to me', false]]);
    expect(others).toEqual(['name', 'cellar_name']);
    expect(data[0].entry_count).toBe(3);  // custom mode counts sections only
    expect(data[1].entry_count).toBe(2);  // auto mode counts the flat list
    expect(data[0].is_published).toBe(true);
  });

  test('get_wine_list asks for the user\'s access, and a list they have none to does not exist', async () => {
    given(null);
    const res = await tool('get_wine_list').handler({ list_id: LIST }, CTX);
    expect(wineListAccess).toHaveBeenCalledWith(ME, LIST);
    expect(parse(res).error.code).toBe('not_found');
  });

  test('get_wine_list tells two fields of one name apart by their members\' names', async () => {
    const [mine, theirs, bin] = ['1', '2', '3'].map((c) => ({ _id: oid(c), name: 'Section', nameKey: 'section', type: 'text', user: oid(c) }));
    Object.assign(bin, { name: 'Bin', nameKey: 'bin' });
    const User = require('../models/User');
    const users = jest.spyOn(User, 'find').mockReturnValue(chain([{ _id: mine.user, username: 'olivia' }, { _id: theirs.user, username: 'edwin', displayName: 'Edwin' }]));
    const PersonalDataKey = require('../models/PersonalDataKey');
    const keys = jest.spyOn(PersonalDataKey, 'find').mockReturnValue(chain([bin, mine, theirs]));
    given(makeList({ autoGrouping: { levels: [mine, theirs, bin].map((k) => `personal.${k._id}`) } }));
    const { data } = parse(await tool('get_wine_list').handler({ list_id: LIST }, CTX));
    expect(Object.values(data.grouping.own_fields)).toEqual(['Section (olivia)', 'Section (Edwin)', 'Bin']);
    users.mockRestore();
    keys.mockRestore();
  });

  test('get_wine_list groups custom-mode entries by section, with the wine and live stock from the cellar', async () => {
    const { loadWineMap } = require('../services/wineListData');
    loadWineMap.mockResolvedValueOnce(new Map([
      [`${WINE}|2019|750ml`, { wine: { _id: WINE, name: 'Barolo', producer: 'Rinaldi', type: 'red' }, stock: 1, avgPrice: null }],
    ]));
    given(makeList({
      structureMode: 'custom',
      sections: [{ title: 'Reds', entries: [{ wine: WINE, vintage: '2019', listPrice: 95, byGlass: false }] }],
    }));
    const { data } = parse(await tool('get_wine_list').handler({ list_id: LIST }, CTX));
    expect(data.sections).toEqual([expect.objectContaining({ section: 'Reds' })]);
    expect(data.sections[0].entries[0]).toMatchObject({
      wine: { wine_id: WINE, name: 'Barolo', producer: 'Rinaldi', type: 'red' },
      vintage: '2019', list_price: 95, by_glass: false, stock: 1, last_bottle: true,
    });
    expect(data.grouping).toBeNull();
    expect(data.glass_pricing_rule).toEqual({ glasses_per_bottle: 5, markup_percent: 20, rounding: '1' });
  });

  test('get_wine_list renders an auto-mode list with the SAME nested headings as the menu, path-labelled; unresolved entries trail', async () => {
    const { loadWineMap } = require('../services/wineListData');
    const W2 = oid('f');
    const GONE = oid('9');
    loadWineMap.mockResolvedValueOnce(new Map([
      [`${WINE}|2019|750ml`, { wine: { _id: WINE, name: 'Barolo', producer: 'Rinaldi', type: 'red', country: { name: 'Italy' }, region: { name: 'Piedmont' }, grapes: [] }, stock: 3, avgPrice: null }],
      [`${W2}|NV|750ml`, { wine: { _id: W2, name: 'Rioja', producer: 'Muga', type: 'red', country: { name: 'Spain' }, region: { name: 'Rioja' }, grapes: [] }, stock: 0, avgPrice: null }],
    ]));
    given(makeList({
      autoGrouping: { levels: ['type', 'country', 'region'], collapseSingle: true, withinGroup: 'producer' },
      layout: { hideOutOfStock: true, hidePrices: true, markLastBottle: true, showStock: true },
      autoGroupEntries: [
        { wine: WINE, vintage: '2019', bottleSize: '750ml', listPrice: 95 },
        { wine: W2, vintage: 'NV', bottleSize: '750ml', listPrice: 30 },
        { wine: GONE, vintage: 'NV', bottleSize: '750ml' },
      ],
    }));
    const { data } = parse(await tool('get_wine_list').handler({ list_id: LIST }, CTX));
    // hideOutOfStock is a menu rule, not a curator one: the zero-stock Rioja is listed, with stock 0
    expect(data.sections.map((g) => g.section)).toEqual(['Red Wines › Italy', 'Red Wines › Spain', null]);
    expect(data.sections[1].entries[0]).toMatchObject({ wine: { name: 'Rioja' }, stock: 0, last_bottle: false });
    expect(data.sections[2].entries[0].wine).toEqual({ wine_id: GONE });
    expect(data.grouping).toEqual({ levels: ['type', 'country', 'region'], collapse_single_group: true, within_group: 'producer' });
    expect(data.hide_prices).toBe(true);
    expect(data.mark_last_bottle).toBe(true);
    expect(data.show_stock).toBe(true);
    expect(data.show_notes).toBe(false);
  });

  test('get_wine_list gives the note under a wine only when the menu prints it', async () => {
    const { loadWineMap } = require('../services/wineListData');
    const W2 = oid('f');
    const entries = [{ wine: WINE, vintage: '2019' }, { wine: W2, vintage: '2020' }];
    const read = async (layout) => {
      loadWineMap.mockResolvedValueOnce(new Map([
        [`${WINE}|2019|750ml`, { wine: { _id: WINE, name: 'Alder', type: 'red' }, stock: 2, avgPrice: null, note: 'Lovely with lamb' }],
        [`${W2}|2020|750ml`, { wine: { _id: W2, name: 'Birch', type: 'red' }, stock: 2, avgPrice: null }],
      ]));
      given(makeList({ structureMode: 'custom', sections: [{ title: 'Reds', entries }], layout }));
      return parse(await tool('get_wine_list').handler({ list_id: LIST }, CTX)).data;
    };
    const shown = await read({ showNotes: true });
    expect(shown.show_notes).toBe(true);
    expect(shown.sections[0].entries[0].note).toBe('Lovely with lamb');
    expect(shown.sections[0].entries[1]).not.toHaveProperty('note');
    for (const layout of [{}, { showNotes: false }]) {
      const hidden = await read(layout);
      expect(hidden.show_notes).toBe(false);
      expect(JSON.stringify(hidden)).not.toContain('lamb');
    }
  });
});

describe('a user who may only look at the list', () => {
  test('can neither add to it nor change its prices', async () => {
    const list = makeList({ autoGroupEntries: [{ wine: WINE, vintage: '2019', bottleSize: '750ml' }] });
    given(list, 'viewer');
    for (const name of ['add_to_list', 'update_list_pricing']) {
      const { error } = parse(await tool(name).handler({ list_id: LIST, wine_id: WINE, list_price: 9 }, CTX));
      expect(error).toMatchObject({ code: 'not_found', message: expect.stringContaining('can_edit') });
      expect(wineListAccess).toHaveBeenLastCalledWith(ME, LIST, 'editor');
    }
    expect(list.save).not.toHaveBeenCalled();
  });
});

describe('add_to_list', () => {
  test('unknown wine → not_found', async () => {
    given(makeList());
    WineDefinition.findOne.mockReturnValue(wineQuery(null));
    const res = await tool('add_to_list').handler({ list_id: LIST, wine_id: WINE }, CTX);
    expect(parse(res).error.code).toBe('not_found');
  });

  test('duplicate wine+vintage+size → conflict pointing at update_list_pricing', async () => {
    given(makeList({
      autoGroupEntries: [{ wine: WINE, vintage: '2019', bottleSize: '750ml' }],
    }));
    const res = await tool('add_to_list').handler({ list_id: LIST, wine_id: WINE, vintage: '2019' }, CTX);
    const { error } = parse(res);
    expect(error.code).toBe('conflict');
    expect(error.message).toContain('update_list_pricing');
  });

  test('auto mode appends with the SUGGESTED glass price and records the ledger row', async () => {
    const list = makeList();
    given(list);
    const res = await tool('add_to_list').handler(
      { list_id: LIST, wine_id: WINE, vintage: '2019', list_price: 100, by_glass: true, idempotency_key: 'k1' }, CTX
    );
    const { data } = parse(res);
    // 100 / 5 glasses × 1.20 markup = 24
    expect(data.glass_price).toBe(24);
    expect(data.glass_price_suggested).toBe(true);
    expect(list.autoGroupEntries).toHaveLength(1);
    expect(list.autoGroupEntries[0]).toMatchObject({ wine: WINE, vintage: '2019', listPrice: 100, byGlass: true, glassPrice: 24, glassPriceManual: false });
    expect(list.save).toHaveBeenCalled();
    // Keyed ledger writes complete the pending claim (claim-first, M2).
    const [lQuery, lUpdate] = McpActionLog.findOneAndUpdate.mock.calls.at(-1);
    expect(lQuery).toEqual({ user: ME, tool: 'add_to_list', idempotencyKey: 'k1', pending: true });
    expect(lUpdate.$set).toMatchObject({
      tokenId: 't1', tool: 'add_to_list', action: 'winelist_add', idempotencyKey: 'k1', pending: false,
      detail: expect.objectContaining({ listId: LIST, wineId: WINE, vintage: '2019' }),
    });
    expect(logAudit).toHaveBeenCalledWith(CTX.req, 'winelist.entry.add', expect.any(Object), expect.objectContaining({ via: 'mcp' }));
  });

  test('custom mode with several sections demands a section name, creates new ones', async () => {
    const list = makeList({ structureMode: 'custom', sections: [
      { title: 'Reds', sortOrder: 0, entries: [] }, { title: 'Whites', sortOrder: 1, entries: [] },
    ] });
    given(list);

    const noSection = await tool('add_to_list').handler({ list_id: LIST, wine_id: WINE }, CTX);
    expect(parse(noSection).error.code).toBe('invalid_input');
    expect(parse(noSection).error.message).toContain('"Reds"');

    const created = await tool('add_to_list').handler({ list_id: LIST, wine_id: WINE, section: 'Piedmont' }, CTX);
    expect(parse(created).data.section).toBe('Piedmont');
    expect(list.sections).toHaveLength(3);
    expect(list.sections[2].entries).toHaveLength(1);
  });

  test('idempotent replay returns the stored envelope without touching the list', async () => {
    // Claim-first replay (prior-audit M2).
    McpActionLog.findOneAndUpdate.mockResolvedValueOnce({
      lastErrorObject: { updatedExisting: true },
      value: { pending: false, result: { summary: 'done before', data: {} } },
    });
    const res = await tool('add_to_list').handler({ list_id: LIST, wine_id: WINE, idempotency_key: 'k1' }, CTX);
    expect(parse(res).summary).toBe('done before');
    expect(wineListAccess).not.toHaveBeenCalled();
  });
});

describe('update_list_pricing', () => {
  test('no fields → invalid_input; ambiguous match names the variants', async () => {
    const empty = await tool('update_list_pricing').handler({ list_id: LIST, wine_id: WINE }, CTX);
    expect(parse(empty).error.code).toBe('invalid_input');

    given(makeList({
      autoGroupEntries: [
        { wine: WINE, vintage: '2019', bottleSize: '750ml' },
        { wine: WINE, vintage: '2020', bottleSize: '750ml' },
      ],
    }));
    const ambiguous = await tool('update_list_pricing').handler({ list_id: LIST, wine_id: WINE, list_price: 90 }, CTX);
    const { error } = parse(ambiguous);
    expect(error.code).toBe('invalid_input');
    expect(error.message).toContain('2019');
    expect(error.message).toContain('2020');
  });

  test('applies changes, derives glass price when turned on, snapshots prev for undo', async () => {
    const entry = { wine: WINE, vintage: '2019', bottleSize: '750ml', listPrice: 80, byGlass: false };
    const list = makeList({ autoGroupEntries: [entry] });
    given(list);

    const res = await tool('update_list_pricing').handler({ list_id: LIST, wine_id: WINE, list_price: 100, by_glass: true }, CTX);
    const { data } = parse(res);
    expect(data.list_price).toBe(100);
    expect(data.glass_price).toBe(24); // 100 / 5 × 1.20
    expect(entry.glassPriceManual).toBe(false);
    expect(McpActionLog.create).toHaveBeenCalledWith(expect.objectContaining({
      action: 'winelist_price',
      prev: { listPrice: 80, byGlass: false, glassPrice: null, glassPriceManual: false },
    }));
  });
});

describe('audit rows', () => {
  test('add_to_list and update_list_pricing audit the list and its cellar, as the REST routes do, in a row the model can store', async () => {
    given(makeList());
    await tool('add_to_list').handler({ list_id: LIST, wine_id: WINE, vintage: '2019', list_price: 100 }, CTX);
    given(makeList({
      autoGroupEntries: [{ wine: WINE, vintage: '2019', bottleSize: '750ml', listPrice: 80, byGlass: false }],
    }));
    await tool('update_list_pricing').handler({ list_id: LIST, wine_id: WINE, list_price: 90 }, CTX);

    const rows = logAudit.mock.calls.filter(([, action]) => action.startsWith('winelist.entry.'));
    expect(rows.map(([, action]) => action)).toEqual(['winelist.entry.add', 'winelist.entry.update']);
    const AuditLog = require('../models/AuditLog');
    for (const [, action, resource, detail] of rows) {
      expect(resource).toEqual({ type: 'winelist', id: LIST, cellarId: oid('c') });
      // The model's resource is a strict typed sub-document: a key it does
      // not know is dropped without an error, so compare what it keeps.
      const row = new AuditLog({ action, resource, detail });
      expect(row.validateSync()).toBeUndefined();
      expect(JSON.parse(JSON.stringify(row.toObject().resource))).toEqual({ type: 'winelist', id: LIST, cellarId: oid('c') });
    }
  });
});

describe('undo (revertLedgerRow branches)', () => {
  const helpers = { ok: (summary, data) => ({ ok: true, summary, data }), fail: (code, message) => ({ ok: false, code, message }) };
  const row = (action, extra = {}) => ({
    _id: oid('f'), action, cellar: oid('c'),
    detail: { listId: LIST, listName: 'Chez Marie', wineId: WINE, vintage: '2019', bottleSize: '750ml' },
    ...extra,
  });
  /** The prices an action left on the entry, as its stored answer has them. */
  const leaving = (listPrice, glassPrice) => ({
    result: { data: { list_price: listPrice, by_glass: glassPrice !== undefined, glass_price: glassPrice } },
  });

  test('winelist_add undo pulls the entry back out of its section', async () => {
    const list = makeList({ structureMode: 'custom', sections: [
      { title: 'Reds', entries: [{ wine: WINE, vintage: '2019', bottleSize: '750ml', listPrice: 95 }] },
    ] });
    given(list);
    McpActionLog.findOneAndUpdate.mockResolvedValue({ _id: oid('f') });

    const res = await revertLedgerRow(row('winelist_add', leaving(95)), CTX, helpers);
    expect(res.ok).toBe(true);
    expect(res.data.entry_removed).toBe(true);
    expect(list.sections[0].entries).toHaveLength(0);
    expect(list.save).toHaveBeenCalled();
    expect(McpActionLog.findOneAndUpdate).toHaveBeenCalledWith({ _id: oid('f'), reversed: false }, expect.any(Object));
  });

  test('neither undo touches a list the user can no longer edit, and it can be tried again', async () => {
    WineList.exists.mockResolvedValue({ _id: LIST });
    for (const access of [() => given(null), () => given(makeList(), 'viewer')]) {
      access();
      for (const action of ['winelist_add', 'winelist_price']) {
        expect(await revertLedgerRow(row(action, { prev: {} }), CTX, helpers)).toMatchObject({ ok: false, code: 'conflict' });
      }
    }
    expect(McpActionLog.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('winelist_add undo of a list that was deleted resolves (already gone)', async () => {
    given(null);
    WineList.exists.mockResolvedValue(null);
    McpActionLog.findOneAndUpdate.mockResolvedValue({ _id: oid('f') });
    expect((await revertLedgerRow(row('winelist_add'), CTX, helpers)).data).toMatchObject({ entry_removed: false });
  });

  test('winelist_add undo with the entry already gone still resolves (already gone)', async () => {
    given(makeList());
    McpActionLog.findOneAndUpdate.mockResolvedValue({ _id: oid('f') });
    const res = await revertLedgerRow(row('winelist_add'), CTX, helpers);
    expect(res.ok).toBe(true);
    expect(res.data.entry_removed).toBe(false);
  });

  test('winelist_price undo restores the prev snapshot, conflicts when the entry is gone', async () => {
    const entry = { wine: WINE, vintage: '2019', bottleSize: '750ml', listPrice: 100, byGlass: true, glassPrice: 24 };
    const list = makeList({ autoGroupEntries: [entry] });
    given(list);
    McpActionLog.findOneAndUpdate.mockResolvedValue({ _id: oid('f') });

    const res = await revertLedgerRow(
      row('winelist_price', { ...leaving(100, 24), prev: { listPrice: 80, byGlass: false, glassPrice: null, glassPriceManual: false } }),
      CTX, helpers
    );
    expect(res.ok).toBe(true);
    expect(entry.listPrice).toBe(80);
    expect(entry.byGlass).toBe(false);
    expect(entry.glassPrice).toBeUndefined();

    given(makeList()); // entry gone now
    const gone = await revertLedgerRow(row('winelist_price', { prev: {} }), CTX, helpers);
    expect(gone.ok).toBe(false);
    expect(gone.code).toBe('conflict');
  });

  test.each(['winelist_add', 'winelist_price'])('%s undo leaves an entry alone whose prices were changed since', async (action) => {
    for (const since of [{ listPrice: 120 }, { listPrice: undefined }, { glassPrice: 30 }, { byGlass: false }]) {
      const entry = { wine: WINE, vintage: '2019', bottleSize: '750ml', listPrice: 100, byGlass: true, glassPrice: 24, ...since };
      const list = makeList({ autoGroupEntries: [{ ...entry }] });
      given(list);
      expect(await revertLedgerRow(row(action, { ...leaving(100, 24), prev: { listPrice: 80 } }), CTX, helpers))
        .toMatchObject({ ok: false, code: 'conflict', message: expect.stringContaining('changed on the list since') });
      expect(list.autoGroupEntries).toEqual([entry]);
      expect(list.save).not.toHaveBeenCalled();
    }
    expect(McpActionLog.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
