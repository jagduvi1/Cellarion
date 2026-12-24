/**
 * A published wine list on a cellar that was handed to another member: who can
 * find it, take it offline, put it online and change it. On a REAL MongoDB,
 * with the real routes and a real handover.
 *
 * WHY THIS TEST EXISTS:
 * A wine list stays with the member who wrote it when its cellar is handed
 * over (services/cellarTransfer), and it is read without a sign-in. So the
 * answers here decide whether a stranger with the link sees somebody's stock
 * and what they paid for it. Each rule is a filter in a query over rows of
 * several members, which only real queries prove.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_winelisthandover`, dropped before and after. Skipped
 * without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wine-list-handover-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'wine-list-handover-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';

// The Meilisearch client is ESM-only (Jest cannot load it); the cellar routes
// and the MCP tool modules load it, and nothing here searches through it.
jest.mock('meilisearch', () => ({ Meilisearch: class { index() { return {}; } } }));
jest.mock('../services/wineListLogos', () => ({ LOGO_DIR: '/tmp', ensureLogoDir: jest.fn(), deleteLogoFile: jest.fn(), deleteLogoFilesFor: jest.fn(), copyLogoFile: jest.fn() }));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_winelisthandover'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/wineLists.formerOwner.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

jest.setTimeout(60000);

const oid = () => new mongoose.Types.ObjectId();
const [WRITER, BUYER, EDITOR, VIEWER, STRANGER] = [oid(), oid(), oid(), oid(), oid()];
const [CELLAR, WRITERS_OTHER_CELLAR] = [oid(), oid()];
const [ALDER, BIRCH, CEDAR] = [oid(), oid(), oid()];
// What the cellar paid for its bottles of Alder; no list gives it a price.
const PAID = 37;

describeWithMongo('a wine list on a cellar that was handed over (real MongoDB)', () => {
  let Models; let transferCellarOwnership; let tool; let revertLedgerRow; let McpActionLog;
  let server; let baseUrl;
  let live; let draft; // the writer's two lists

  /** [status, body] of a request; `as` is the member asking, nobody when left out. */
  const call = async (method, path, { as, body } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (as) headers.Authorization = `Bearer ${jwt.sign({ id: String(as), roles: ['user'] }, process.env.JWT_SECRET)}`;
    const res = await fetch(`${baseUrl}/api${path}`, { method, headers, body: body && JSON.stringify(body) });
    return [res.status, await res.json()];
  };
  const formerOwnerLists = (as, cellar = CELLAR) => call('GET', `/wine-lists/former-owner?cellar=${cellar}`, { as });
  const publicMenu = (list) => call('GET', `/wine-lists/public/${list.shareToken}`);
  const stored = (list) => Models.WineList.collection.findOne({ _id: list._id });
  const handOver = () => transferCellarOwnership(String(CELLAR), String(BUYER), String(WRITER));
  const handBack = () => transferCellarOwnership(String(CELLAR), String(WRITER), String(BUYER));

  const newList = async (over = {}) => {
    const list = {
      _id: oid(), cellar: CELLAR, user: WRITER, name: 'Spring menu', language: 'en', structureMode: 'auto', isPublished: true,
      shareToken: `token-${oid()}`, autoGrouping: { groupBy: 'type', levels: ['type'], withinGroup: 'name' },
      autoGroupEntries: [
        { wine: ALDER, vintage: '2019', bottleSize: '750ml', listPrice: 95 },
        { wine: BIRCH, vintage: '2020', bottleSize: '750ml', listPrice: 60 },
      ],
      sections: [], layout: { currency: 'EUR' }, branding: {}, createdAt: new Date(), updatedAt: new Date(), __v: 0, ...over,
    };
    await Models.WineList.collection.insertOne(list);
    return list;
  };

  /** The audit rows about a list; the row is written after the answer, so ask until it is there. */
  const auditRows = async (action, list) => {
    for (let i = 0; i < 100; i++) {
      const rows = await Models.AuditLog.find({ action, 'resource.id': list._id }).lean();
      if (rows.length) return rows;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return [];
  };

  beforeAll(async () => {
    await mongoose.connect(URI, { autoIndex: false });
    if (!mongoose.connection.db.databaseName.startsWith('cellarion_contract')) throw new Error('refusing to use a database not named cellarion_contract*');
    await mongoose.connection.db.dropDatabase();

    Models = Object.fromEntries(['WineList', 'Cellar', 'Bottle', 'User', 'WineDefinition', 'Country', 'AuditLog'].map((name) => [name, require(`../models/${name}`)]));
    McpActionLog = require('../models/McpActionLog');
    ({ transferCellarOwnership } = require('../services/cellarTransfer'));
    require('../mcp/tools');
    const { allTools } = require('../mcp/registry');
    tool = (name) => allTools().find((t) => t.name === name);
    ({ revertLedgerRow } = require('../mcp/revert'));
    await Promise.all([Models.WineList.syncIndexes(), Models.Cellar.syncIndexes()]);

    const italy = oid();
    await Models.Country.collection.insertOne({ _id: italy, name: 'Italy', normalizedName: 'italy' });
    await Models.WineDefinition.collection.insertMany([
      { _id: ALDER, name: 'Alder', producer: 'Fern Hill', type: 'red', country: italy, normalizedKey: 'alder' },
      { _id: BIRCH, name: 'Birch', producer: 'Stone Yard', type: 'white', country: italy, normalizedKey: 'birch' },
      { _id: CEDAR, name: 'Cedar', producer: 'Low Tide', type: 'red', country: italy, normalizedKey: 'cedar' },
    ]);
    await Models.User.collection.insertMany([WRITER, BUYER, EDITOR, VIEWER, STRANGER].map((_id, i) => ({
      _id, username: `member${i}`, email: `member${i}@example.com`, roles: ['user'],
    })));

    const app = express();
    app.use(express.json());
    app.use('/api/wine-lists/public', require('./wineListPublic'));
    app.use('/api/wine-lists', require('./wineLists'));
    app.use('/api/cellars', require('./cellars'));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  }, 120000);

  afterAll(async () => {
    if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }, 60000);

  beforeEach(async () => {
    await Promise.all([Models.WineList, Models.Cellar, Models.Bottle, Models.AuditLog, McpActionLog].map((m) => m.collection.deleteMany({})));
    await Models.Cellar.collection.insertMany([
      {
        _id: CELLAR, name: 'Cedar room', user: WRITER, deletedAt: null, __v: 0,
        members: [{ user: BUYER, role: 'editor' }, { user: EDITOR, role: 'editor' }, { user: VIEWER, role: 'viewer' }],
      },
      { _id: WRITERS_OTHER_CELLAR, name: 'Attic', user: WRITER, members: [], deletedAt: null, __v: 0 },
    ]);
    const bottle = (wine, vintage, over = {}) => ({ _id: oid(), user: WRITER, cellar: CELLAR, wineDefinition: wine, vintage, bottleSize: '750ml', status: 'active', price: PAID, currency: 'EUR', createdAt: new Date(), ...over });
    await Models.Bottle.collection.insertMany([bottle(ALDER, '2019'), bottle(ALDER, '2019'), bottle(BIRCH, '2020'), bottle(CEDAR, '2015')]);
    live = await newList();
    draft = await newList({ name: 'Not ready', isPublished: false });
  });

  describe('which lists the owner is shown', () => {
    test('nothing before the handover: the lists on the cellar are the owner\'s own', async () => {
      expect(await formerOwnerLists(WRITER)).toEqual([200, []]);
    });

    test('after it, the published ones of the former owner, newest first, and nothing about them but what the page needs', async () => {
      const older = await newList({ name: 'Winter menu', updatedAt: new Date('2020-01-01') });
      await newList({ name: 'The buyer\'s own', user: BUYER });
      await newList({ name: 'Attic menu', cellar: WRITERS_OTHER_CELLAR });
      await handOver();
      expect(await formerOwnerLists(BUYER)).toEqual([200, [
        { _id: String(live._id), name: 'Spring menu', shareToken: live.shareToken, updatedAt: live.updatedAt.toISOString() },
        { _id: String(older._id), name: 'Winter menu', shareToken: older.shareToken, updatedAt: older.updatedAt.toISOString() },
      ]]);
    });

    test('at most a hundred, the newest', async () => {
      const day = (i) => new Date(Date.UTC(2020, 0, 1 + i));
      await Models.WineList.collection.deleteMany({});
      await Models.WineList.collection.insertMany(Array.from({ length: 101 }, (_, i) => (
        { cellar: CELLAR, user: WRITER, name: `Menu ${i}`, isPublished: true, shareToken: `many-${i}`, updatedAt: day(i) })));
      await handOver();
      const [, lists] = await formerOwnerLists(BUYER);
      expect([lists.length, lists[0].name, lists[99].name]).toEqual([100, 'Menu 100', 'Menu 1']);
    });

    test('nobody but the cellar\'s owner may ask', async () => {
      await handOver();
      for (const as of [WRITER, EDITOR, VIEWER, STRANGER]) {
        expect(await formerOwnerLists(as)).toEqual([403, { error: 'Not authorized' }]);
      }
      expect((await formerOwnerLists(null))[0]).toBe(401);
    });

    test('a cellar in the bin is nobody\'s, and a bad id is told apart from a wrong one', async () => {
      await handOver();
      await Models.Cellar.collection.updateOne({ _id: CELLAR }, { $set: { deletedAt: new Date() } });
      expect((await formerOwnerLists(BUYER))[0]).toBe(403);
      expect((await call('GET', '/wine-lists/former-owner', { as: BUYER }))[0]).toBe(400);
      expect((await call('GET', '/wine-lists/former-owner?cellar[$ne]=x', { as: BUYER }))[0]).toBe(400);
    });

    test('the ordinary list of lists still has the caller\'s own and no others', async () => {
      await handOver();
      expect(await call('GET', `/wine-lists?cellar=${CELLAR}`, { as: BUYER })).toEqual([200, []]);
      const { insertedId } = await Models.WineList.collection.insertOne({ cellar: CELLAR, user: BUYER, name: 'Mine', isPublished: false, structureMode: 'auto', updatedAt: new Date() });
      const [, lists] = await call('GET', `/wine-lists?cellar=${CELLAR}`, { as: BUYER });
      expect(lists.map((l) => l._id)).toEqual([String(insertedId)]);
    });
  });

  describe('taking a list offline', () => {
    test('the new owner can: the public page is gone, the link is kept, and the activity log says who did it', async () => {
      await handOver();
      expect((await publicMenu(live))[0]).toBe(200);
      expect(await call('POST', `/wine-lists/${live._id}/unpublish`, { as: BUYER })).toEqual([200, { isPublished: false }]);

      expect((await publicMenu(live))[0]).toBe(404);
      expect((await call('GET', `/wine-lists/public/${live.shareToken}/pdf`))[0]).toBe(404);
      expect(await stored(live)).toMatchObject({ isPublished: false, shareToken: live.shareToken, user: WRITER });
      expect(await formerOwnerLists(BUYER)).toEqual([200, []]);

      const [row] = await auditRows('winelist.unpublish', live);
      expect(row).toMatchObject({ actor: { userId: BUYER }, resource: { type: 'winelist', cellarId: CELLAR }, detail: { by: 'cellar_owner' } });
      const [, { logs }] = await call('GET', `/cellars/${CELLAR}/audit`, { as: BUYER });
      expect(logs.find((l) => l.action === 'winelist.unpublish')).toMatchObject({ detail: { by: 'cellar_owner' }, actor: { userId: { username: 'member1' } } });
    });

    test('the writer can, before and after the handover, and the row says nothing about an owner', async () => {
      const second = await newList({ name: 'Second' });
      expect((await call('POST', `/wine-lists/${live._id}/unpublish`, { as: WRITER }))[0]).toBe(200);
      await handOver();
      expect((await call('POST', `/wine-lists/${second._id}/unpublish`, { as: WRITER }))[0]).toBe(200);
      for (const list of [live, second]) {
        expect((await publicMenu(list))[0]).toBe(404);
        const [row] = await auditRows('winelist.unpublish', list);
        expect(row.actor.userId).toEqual(WRITER);
        expect(row.detail?.by).toBeUndefined();
      }
    });

    test('for anybody else the list does not exist, before and after the handover', async () => {
      const missing = await call('POST', `/wine-lists/${oid()}/unpublish`, { as: STRANGER });
      expect(missing).toEqual([404, { error: 'Wine list not found' }]);
      for (const as of [BUYER, EDITOR, VIEWER, STRANGER]) expect(await call('POST', `/wine-lists/${live._id}/unpublish`, { as })).toEqual(missing);
      await handOver();
      for (const as of [EDITOR, VIEWER, STRANGER]) expect(await call('POST', `/wine-lists/${live._id}/unpublish`, { as })).toEqual(missing);
      expect((await call('POST', `/wine-lists/${live._id}/unpublish`))[0]).toBe(401);
      expect((await publicMenu(live))[0]).toBe(200);
      expect(await Models.AuditLog.countDocuments({ action: 'winelist.unpublish' })).toBe(0);
    });

    test('the owner of another cellar, or of one in the bin, cannot', async () => {
      const elsewhere = await newList({ name: 'Attic menu', cellar: WRITERS_OTHER_CELLAR });
      await handOver();
      expect((await call('POST', `/wine-lists/${elsewhere._id}/unpublish`, { as: BUYER }))[0]).toBe(404);
      await Models.Cellar.collection.updateOne({ _id: CELLAR }, { $set: { deletedAt: new Date() } });
      expect((await call('POST', `/wine-lists/${live._id}/unpublish`, { as: BUYER }))[0]).toBe(404);
    });

    test('a list that was never online does not exist for the new owner, and is not touched', async () => {
      const { shareToken: _none, ...neverOnline } = await newList({ name: 'Never shown', isPublished: false });
      await Models.WineList.collection.updateOne({ _id: neverOnline._id }, { $unset: { shareToken: '' } });
      await handOver();
      const before = await stored(neverOnline);
      expect(await call('POST', `/wine-lists/${neverOnline._id}/unpublish`, { as: BUYER })).toEqual([404, { error: 'Wine list not found' }]);
      expect(await stored(neverOnline)).toEqual(before);
      expect((await call('POST', `/wine-lists/${neverOnline._id}/unpublish`, { as: WRITER }))[0]).toBe(200);
    });

    test('one that is offline already answers the same, and nothing is written about it', async () => {
      await handOver();
      const before = await stored(draft);
      for (const as of [BUYER, WRITER]) expect(await call('POST', `/wine-lists/${draft._id}/unpublish`, { as })).toEqual([200, { isPublished: false }]);
      expect(await stored(draft)).toEqual(before);
      // The next row written about a list is there; one about the draft would have been first.
      await call('POST', `/wine-lists/${live._id}/unpublish`, { as: BUYER });
      expect(await auditRows('winelist.unpublish', live)).toHaveLength(1);
      expect(await Models.AuditLog.countDocuments({ action: 'winelist.unpublish' })).toBe(1);
    });

    test.each([
      ['a currency symbol over the limit', () => ({ layout: { currency: 'EUR', currencySymbol: 'too long' } })],
      ['more wines than a list may have', () => ({ autoGroupEntries: Array.from({ length: 501 }, () => ({ wine: ALDER, vintage: '2019', bottleSize: '750ml', listPrice: 95 })) })],
    ])('a list that could not be saved as it stands still comes offline: %s', async (_what, over) => {
      const lists = [await newList(over()), await newList(over())];
      await handOver();
      for (const [i, as] of [BUYER, WRITER].entries()) {
        expect((await publicMenu(lists[i]))[0]).toBe(200);
        expect(await call('POST', `/wine-lists/${lists[i]._id}/unpublish`, { as })).toEqual([200, { isPublished: false }]);
        expect((await publicMenu(lists[i]))[0]).toBe(404);
      }
    });

    test('several at the same time all succeed, and the activity log has it once', async () => {
      await handOver();
      const answers = await Promise.all([BUYER, WRITER, BUYER, WRITER, BUYER, WRITER].map((as) => call('POST', `/wine-lists/${live._id}/unpublish`, { as })));
      expect(answers).toEqual(Array(6).fill([200, { isPublished: false }]));
      expect(await auditRows('winelist.unpublish', live)).toHaveLength(1);
    });

    test('taking it offline is all the new owner may do with it', async () => {
      await handOver();
      const asBuyer = [
        ['GET', `/wine-lists/${live._id}`], ['GET', `/wine-lists/${live._id}/stats`], ['PUT', `/wine-lists/${live._id}`],
        ['POST', `/wine-lists/${live._id}/publish`], ['POST', `/wine-lists/${live._id}/duplicate`], ['DELETE', `/wine-lists/${live._id}`],
      ];
      for (const [method, path] of asBuyer) expect((await call(method, path, { as: BUYER, ...(method === 'PUT' ? { body: { name: 'Taken' } } : {}) }))[0]).toBe(404);
      expect(await stored(live)).toMatchObject({ name: 'Spring menu', isPublished: true });
    });
  });

  describe('putting a list online', () => {
    test('the writer can while the cellar is theirs, with the link the list had', async () => {
      expect(await call('POST', `/wine-lists/${draft._id}/publish`, { as: WRITER })).toEqual([200, { shareToken: draft.shareToken, isPublished: true }]);
      expect((await publicMenu(draft))[0]).toBe(200);
      const [row] = await auditRows('winelist.publish', draft);
      expect(row.resource.cellarId).toEqual(CELLAR);
    });

    test('the former owner cannot, be the list taken offline or never published', async () => {
      await handOver();
      await call('POST', `/wine-lists/${live._id}/unpublish`, { as: BUYER });
      for (const list of [live, draft]) {
        expect(await call('POST', `/wine-lists/${list._id}/publish`, { as: WRITER })).toEqual([403, { error: 'Not authorized' }]);
        expect((await publicMenu(list))[0]).toBe(404);
      }
      // A copy is theirs to make, and it cannot go online either.
      const [status, copy] = await call('POST', `/wine-lists/${live._id}/duplicate`, { as: WRITER });
      expect([status, copy.isPublished, copy.shareToken]).toEqual([201, false, undefined]);
      expect((await call('POST', `/wine-lists/${copy._id}/publish`, { as: WRITER }))[0]).toBe(403);
      // Nor does an ordinary save put it there.
      await call('PUT', `/wine-lists/${live._id}`, { as: WRITER, body: { name: 'Spring menu', isPublished: true } });
      expect(await stored(live)).toMatchObject({ isPublished: false });
    });

    test('when the cellar comes back to them they can', async () => {
      await handOver();
      await call('POST', `/wine-lists/${live._id}/unpublish`, { as: BUYER });
      await handBack();
      expect(await call('POST', `/wine-lists/${live._id}/publish`, { as: WRITER })).toEqual([200, { shareToken: live.shareToken, isPublished: true }]);
      expect((await publicMenu(live))[0]).toBe(200);
    });
  });

  describe('a published list shows no more of the new owner\'s cellar than it did', () => {
    const CTX = { user: { id: String(WRITER), roles: ['user'] }, scopes: ['read', 'write'], req: { user: { id: String(WRITER) }, headers: {} } };
    const envelopes = { ok: (summary, data) => ({ summary, data }), fail: (code, message) => ({ error: { code, message } }) };
    const errorOf = (res) => JSON.parse(res.content[0].text).error?.code;
    const clearPrice = () => tool('update_list_pricing').handler({ list_id: String(live._id), wine_id: String(ALDER), list_price: null }, CTX);
    const alderPrice = async () => (await publicMenu(live))[1].sections.flatMap((s) => s.wines).find((w) => w.name === 'Alder').price;

    test('a wine without a price of its own shows what the cellar paid: the reason a price is not theirs to clear', async () => {
      expect(await alderPrice()).toBe(95);
      expect(errorOf(await clearPrice())).toBeUndefined();
      expect(await alderPrice()).toBe(PAID);
    });

    test('the former owner cannot change it, by the app\'s routes or by an assistant', async () => {
      await handOver();
      // A wine the handed-over cellar holds too, as a bottle in a cellar the writer does own.
      const theirs = { _id: oid(), user: WRITER, cellar: WRITERS_OTHER_CELLAR, wineDefinition: CEDAR, vintage: '2015', bottleSize: '750ml', status: 'active' };
      await Models.Bottle.collection.insertOne(theirs);
      const menu = await publicMenu(live);
      const before = await stored(live);

      expect(await call('PUT', `/wine-lists/${live._id}`, { as: WRITER, body: { layout: { currency: 'EUR', showStock: true } } })).toEqual([403, { error: 'Not authorized' }]);
      expect(await call('POST', `/wine-lists/${live._id}/add-bottles`, { as: WRITER, body: { bottleIds: [String(theirs._id)] } })).toEqual([403, { error: 'Not authorized' }]);
      expect(errorOf(await tool('add_to_list').handler({ list_id: String(live._id), wine_id: String(CEDAR), vintage: '2015' }, CTX))).toBe('conflict');
      expect(errorOf(await clearPrice())).toBe('conflict');

      expect(await publicMenu(live)).toEqual(menu);
      expect(await stored(live)).toEqual(before);
    });

    test('a cellar in the bin is still its owner\'s: the writer may change a list on their own, not one on somebody else\'s', async () => {
      const bin = () => Models.Cellar.collection.updateOne({ _id: CELLAR }, { $set: { deletedAt: new Date() } });
      const change = () => call('PUT', `/wine-lists/${live._id}`, { as: WRITER, body: { name: 'Early summer' } });
      await bin();
      expect((await change())[0]).toBe(200);
      expect(errorOf(await clearPrice())).toBeUndefined();

      await Models.Cellar.collection.updateOne({ _id: CELLAR }, { $set: { deletedAt: null } });
      await handOver();
      await bin();
      expect(await change()).toEqual([403, { error: 'Not authorized' }]);
      expect(errorOf(await clearPrice())).toBe('conflict');
    });

    test('nor bring back a missing price by undoing the change that set one', async () => {
      await clearPrice();
      await tool('update_list_pricing').handler({ list_id: String(live._id), wine_id: String(ALDER), list_price: 95 }, CTX);
      const [row] = await McpActionLog.find({ action: 'winelist_price' }).sort({ createdAt: -1, _id: -1 }).limit(1).lean();
      expect(row.prev.listPrice).toBeNull();
      await handOver();
      expect((await revertLedgerRow(row, CTX, envelopes)).error.code).toBe('conflict');
      expect(await alderPrice()).toBe(95);
      expect(await McpActionLog.findById(row._id).lean()).toMatchObject({ reversed: false });

      await handBack();
      expect((await revertLedgerRow(row, CTX, envelopes)).data).toMatchObject({ undone: 'update_list_pricing' });
      expect(await alderPrice()).toBe(PAID);
    });

    test('a list that is not published is still theirs to change, and so is a published one while the cellar is theirs', async () => {
      expect((await call('PUT', `/wine-lists/${live._id}`, { as: WRITER, body: { name: 'Early summer' } }))[0]).toBe(200);
      await handOver();
      expect((await call('PUT', `/wine-lists/${draft._id}`, { as: WRITER, body: { name: 'Still mine' } }))[0]).toBe(200);
      expect(errorOf(await tool('add_to_list').handler({ list_id: String(draft._id), wine_id: String(CEDAR), vintage: '2015' }, CTX))).toBeUndefined();
    });
  });
});
