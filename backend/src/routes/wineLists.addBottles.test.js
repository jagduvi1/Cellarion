/**
 * POST /api/wine-lists/:id/add-bottles — the wines of many bottles onto a
 * list in one step (the cellar view's select mode).
 *
 * Pinned: entries collapse on wine + vintage + size (a case of twelve is one
 * line; a second identical bottle is skipped as already_on_list), a wine
 * already on the ACTIVE container is skipped, a wine the caller may not list
 * (services/wineListData.listableWineFilter) reads as no_wine, a bottle in a
 * cellar the caller cannot edit reads as not_found, and a custom-structured
 * list needs a section unless it has exactly one. Who may do it at all is
 * wineLists.access.mongo.test.js.
 */
const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

jest.mock('../models/WineList', () => ({}));
jest.mock('../models/Cellar', () => ({ find: jest.fn() }));
jest.mock('../services/wineListAccess', () => ({ wineListAccess: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ find: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/wineListPdf', () => ({ generateWineListPdf: jest.fn() }));
jest.mock('../services/imageSanitizer', () => ({ stripImageMetadata: jest.fn() }));
// entryKey / allEntries are the real, pure helpers — the route now builds its
// duplicate set from them; only the DB-backed loaders are stubbed.
jest.mock('../services/wineListData', () => {
  const actual = jest.requireActual('../services/wineListData');
  return {
    loadWineMap: jest.fn(), loadCellarWines: jest.fn(), entryKey: actual.entryKey, allEntries: actual.allEntries,
    listableWineFilter: jest.fn(async (people, wineIds) => ({ people, wineIds })),
  };
});
jest.mock('../services/wineListLogos', () => ({
  LOGO_DIR: '/tmp/logos', ensureLogoDir: jest.fn(), deleteLogoFile: jest.fn(), copyLogoFile: jest.fn(),
}));

const { wineListAccess } = require('../services/wineListAccess');
const Cellar = require('../models/Cellar');
const WineDefinition = require('../models/WineDefinition');
const Bottle = require('../models/Bottle');
const { logAudit } = require('../services/audit');
const router = require('./wineLists');

jest.setTimeout(20000);

const USER = '64b000000000000000000001';
const LIST = '64b0000000000000000000a1';
const EDITABLE = '64b0000000000000000000c1';
const FOREIGN = '64b0000000000000000000c2';
const W1 = '64b0000000000000000000e1';
const W2 = '64b0000000000000000000e2';
const W3 = '64b0000000000000000000e3';
const B = (n) => `64b0000000000000000000b${n}`;

const selectLean = (rows) => ({ select: () => ({ lean: async () => rows }) });

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/wine-lists', router);
  return a;
}

function postJson(a, path, body) {
  const token = jwt.sign({ id: USER, roles: ['user'] }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const server = http.createServer(a);
    server.listen(0, () => {
      const req = http.request({
        port: server.address().port, path, method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      req.end(payload);
    });
  });
}

const makeList = (over = {}) => ({
  _id: LIST, name: 'Menu', user: USER, cellar: EDITABLE, structureMode: 'auto',
  autoGroupEntries: [{ wine: W3, vintage: '2018', bottleSize: '750ml', sortOrder: 0 }],
  sections: [],
  save: jest.fn().mockResolvedValue(undefined),
  ...over,
});

const given = (list) => wineListAccess.mockResolvedValue(list && { wineList: list, cellar: { _id: EDITABLE, user: USER }, role: 'owner', allowed: true });

beforeEach(() => {
  jest.clearAllMocks();
  // USER can edit EDITABLE and nothing else.
  Cellar.find.mockReturnValue({ distinct: async () => [EDITABLE] });
  WineDefinition.find.mockReturnValue(selectLean([
    { _id: W1, pendingIdentity: false },
    { _id: W2, pendingIdentity: true },
    { _id: W3, pendingIdentity: false },
  ]));
});

describe('POST /api/wine-lists/:id/add-bottles', () => {
  test('auto list: adds one line per wine+vintage+size, and reports every skip with its reason', async () => {
    const list = makeList();
    given(list);
    Bottle.find.mockReturnValue(selectLean([
      { _id: B(1), cellar: EDITABLE, wineDefinition: W1, vintage: '2019', bottleSize: '750ml' },
      { _id: B(2), cellar: EDITABLE, wineDefinition: W1, vintage: '2019', bottleSize: '750ml' }, // same line as B1
      { _id: B(3), cellar: EDITABLE, wineDefinition: W2, vintage: '2020', bottleSize: '750ml' }, // pending identity — a wine the caller may list like any other
      { _id: B(4), cellar: EDITABLE, wineDefinition: null, vintage: 'NV', bottleSize: '750ml' },  // no registry wine
      { _id: B(5), cellar: FOREIGN, wineDefinition: W1, vintage: '2019', bottleSize: '750ml' }, // not a cellar of mine to edit
      { _id: B(6), cellar: EDITABLE, wineDefinition: W3, vintage: '2018', bottleSize: '750ml' }, // already on the list
      { _id: B(7), cellar: EDITABLE, wineDefinition: W1, vintage: '2019', bottleSize: '1500ml' }, // magnum = its own line
    ]));

    const { status, body } = await postJson(app(), `/api/wine-lists/${LIST}/add-bottles`, {
      bottleIds: [B(1), B(2), B(3), B(4), B(5), B(6), B(7), B(8)],
    });

    expect(status).toBe(200);
    expect(body.added).toBe(3);
    expect(body.skipped).toEqual([
      { id: B(2), reason: 'already_on_list' },
      { id: B(4), reason: 'no_wine' },
      { id: B(5), reason: 'not_found' },
      { id: B(6), reason: 'already_on_list' },
      { id: B(8), reason: 'not_found' },
    ]);
    expect(body.list).toEqual({ _id: LIST, name: 'Menu' });
    expect(Cellar.find.mock.calls[0][0]._id).toEqual({ $in: [EDITABLE, FOREIGN] });
    expect(WineDefinition.find).toHaveBeenCalledWith({ people: [USER], wineIds: [W1, W2, W3] });
    expect(list.autoGroupEntries).toHaveLength(4);
    expect(list.autoGroupEntries[1]).toMatchObject({ wine: W1, vintage: '2019', bottleSize: '750ml', sortOrder: 1 });
    expect(list.autoGroupEntries[2]).toMatchObject({ wine: W2, vintage: '2020', bottleSize: '750ml', sortOrder: 2 });
    expect(list.autoGroupEntries[3]).toMatchObject({ wine: W1, vintage: '2019', bottleSize: '1500ml', sortOrder: 3 });
    expect(list.save).toHaveBeenCalledTimes(1);
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'winelist.entry.add', expect.objectContaining({ type: 'winelist', id: LIST }), { added: 3, requested: 8, via: 'bulk' });
  });

  test('custom list: needs a section when it has several; a wine in ANY section is a duplicate; titles match case-insensitively; a new section is created', async () => {
    const twoSections = makeList({
      structureMode: 'custom', autoGroupEntries: [],
      sections: [
        { title: 'Reds', sortOrder: 0, entries: [] },
        { title: 'Whites', sortOrder: 1, entries: [{ wine: W1, vintage: '2019', bottleSize: '750ml', sortOrder: 0 }] },
      ],
    });
    given(twoSections);
    Bottle.find.mockReturnValue(selectLean([
      { _id: B(1), cellar: EDITABLE, wineDefinition: W1, vintage: '2019', bottleSize: '750ml' }, // already under Whites
      { _id: B(2), cellar: EDITABLE, wineDefinition: W3, vintage: '2018', bottleSize: '750ml' },
      { _id: B(3), cellar: EDITABLE, wineDefinition: W1, vintage: '2020', bottleSize: '750ml' },
    ]));

    let res = await postJson(app(), `/api/wine-lists/${LIST}/add-bottles`, { bottleIds: [B(1), B(2)] });
    expect(res.status).toBe(400);
    expect(twoSections.save).not.toHaveBeenCalled();

    // Target 'reds' (case-insensitive): W1 2019 sits in Whites, so it is a
    // duplicate for the whole list, not just the target section.
    res = await postJson(app(), `/api/wine-lists/${LIST}/add-bottles`, { bottleIds: [B(1), B(2)], section: 'reds' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ added: 1, skipped: [{ id: B(1), reason: 'already_on_list' }] });
    expect(twoSections.sections[0].entries).toHaveLength(1);
    expect(twoSections.sections[0].entries[0]).toMatchObject({ wine: W3, vintage: '2018' });

    res = await postJson(app(), `/api/wine-lists/${LIST}/add-bottles`, { bottleIds: [B(3)], section: 'Dessert' });
    expect(res.status).toBe(200);
    expect(twoSections.sections).toHaveLength(3);
    expect(twoSections.sections[2]).toMatchObject({ title: 'Dessert' });
    expect(twoSections.sections[2].entries).toHaveLength(1);
  });

  test('an unknown list is 404; nothing is saved when every bottle is skipped', async () => {
    given(null);
    let res = await postJson(app(), `/api/wine-lists/${LIST}/add-bottles`, { bottleIds: [B(1)] });
    expect(res.status).toBe(404);

    const list = makeList();
    given(list);
    Bottle.find.mockReturnValue(selectLean([]));
    res = await postJson(app(), `/api/wine-lists/${LIST}/add-bottles`, { bottleIds: [B(1)] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ added: 0, skipped: [{ id: B(1), reason: 'not_found' }] });
    expect(list.save).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });
});
