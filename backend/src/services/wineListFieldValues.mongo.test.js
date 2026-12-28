/**
 * The members' own data fields on a wine list, from the stored entries to
 * the answers of the real routes — on a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A published list is read without a sign-in. The rule that the fields of
 * everyone who has access to its cellar count, of each only what they wrote
 * under their own keys, and of nobody else anything, is in the queries, so only
 * real queries over rows of several people prove it.
 * The same goes for which level wins (bottle, vintage, wine), for what the
 * public answer leaves out, and for the number of queries a list costs.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_winelistfields`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wine-list-fields-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'wine-list-fields-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';

// The Meilisearch client is ESM-only (Jest cannot load it); the MCP tool
// modules load it, and nothing here searches through it.
jest.mock('meilisearch', () => ({ Meilisearch: class { index() { return {}; } } }));
jest.mock('./audit', () => ({ ...jest.requireActual('./audit'), logAudit: jest.fn() }));
jest.mock('./wineListLogos', () => ({ LOGO_DIR: '/tmp', ensureLogoDir: jest.fn(), deleteLogoFile: jest.fn(), deleteLogoFilesFor: jest.fn(), copyLogoFile: jest.fn() }));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_winelistfields'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/wineListFieldValues.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

const oid = () => new mongoose.Types.ObjectId();
const [OWNER, MEMBER, STRANGER] = [oid(), oid(), oid()];
const [HOME, OTHER_CELLAR, MEMBERS_CELLAR, DELETED, STRANGERS_CELLAR] = [oid(), oid(), oid(), oid(), oid()];
const [ALDER, BIRCH, CEDAR, DOGWOOD] = [oid(), oid(), oid(), oid()];
const K = { section: oid(), bin: oid(), abv: oid(), paidTo: oid(), elsewhere: oid(), membersSection: oid(), strangers: oid() };
const ref = (keyId) => `personal.${keyId}`;

describeWithMongo('own data fields on a wine list (real MongoDB)', () => {
  let WineList; let PersonalDataEntry; let Bottle; let Cellar; let personalData; let allTools; let REGISTRY;
  let loadOwnFields; let loadAllFieldValues;
  let server; let baseUrl;

  const bottle = (wine, vintage, over = {}) => ({ _id: oid(), user: OWNER, cellar: HOME, wineDefinition: wine, vintage, bottleSize: '750ml', status: 'active', createdAt: new Date(), ...over });
  const alder19 = [bottle(ALDER, '2019'), bottle(ALDER, '2019'), bottle(ALDER, '2019')];
  const alder20 = bottle(ALDER, '2020');
  const alderMagnum = bottle(ALDER, '2019', { bottleSize: '1.5L' });
  const drunk = bottle(ALDER, '2019', { status: 'drank' });
  const elsewhere = bottle(ALDER, '2019', { cellar: OTHER_CELLAR });
  const { vintage: _none, ...birchNoVintage } = bottle(BIRCH, 'NV');
  // Of Cedar there was one, of 2015. Dogwood is in the owner's other cellar only.
  const lastCedar = bottle(CEDAR, '2015', { status: 'drank' });
  const dogwood = bottle(DOGWOOD, '2018', { cellar: OTHER_CELLAR });
  const alderAtTheMembers = bottle(ALDER, '2020', { cellar: MEMBERS_CELLAR, user: MEMBER });

  const onWine = (key, wine, value, over = {}) => ({ author: OWNER, key, targetType: 'wine', wineDefinition: wine, vintage: null, value, createdAt: new Date(), ...over });
  const onBottle = (key, b, value, over = {}) => ({ author: OWNER, key, targetType: 'bottle', bottle: b._id, value, createdAt: new Date(), ...over });

  const line = (wine, vintage, bottleSize = '750ml') => ({ wine, vintage, bottleSize });
  const lineId = (wine, vintage, bottleSize = '750ml') => `${wine}|${vintage}|${bottleSize}`;
  const LINES = [line(ALDER, '2019'), line(ALDER, '2020'), line(ALDER, '2019', '1.5L'), line(BIRCH, 'NV'), line(CEDAR, '2015'), line(CEDAR, '2016')];

  let made = 0;
  /** A published list of HOME, straight into the collection; returns its id and share token. */
  const newList = async (over = {}) => {
    const shareToken = `token-${++made}`;
    const { insertedId } = await WineList.collection.insertOne({
      cellar: HOME, user: OWNER, name: `Menu ${made}`, language: 'en', structureMode: 'auto', isPublished: true, shareToken,
      autoGrouping: { groupBy: 'type', levels: ['type'], withinGroup: 'name' }, autoGroupEntries: LINES, sections: [],
      layout: { currency: 'EUR' }, branding: {}, __v: 0, ...over,
    });
    return { id: String(insertedId), shareToken };
  };
  const call = async (method, path, { as, body } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (as) headers.Authorization = `Bearer ${jwt.sign({ id: String(as), roles: ['user'] }, process.env.JWT_SECRET)}`;
    const res = await fetch(`${baseUrl}/api/wine-lists${path}`, { method, headers, body: body && JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, type: res.headers.get('content-type'), text, body: /json/.test(res.headers.get('content-type')) ? JSON.parse(text) : null };
  };
  /** Runs fn and returns the filters of the queries it sent, as "collection.method". */
  const queriesOf = async (fn) => {
    const seen = [];
    mongoose.set('debug', (collection, method, filter) => seen.push({ op: `${collection}.${method}`, filter }));
    try { await fn(); } finally { mongoose.set('debug', false); }
    return seen;
  };

  beforeAll(async () => {
    // The indexes the queries need are built below; the rest would be built in
    // the background, in between the queries this suite counts.
    await mongoose.connect(URI, { autoIndex: false });
    if (!mongoose.connection.db.databaseName.startsWith('cellarion_contract')) throw new Error('refusing to use a database not named cellarion_contract*');
    await mongoose.connection.db.dropDatabase();

    WineList = require('../models/WineList');
    PersonalDataEntry = require('../models/PersonalDataEntry');
    Bottle = require('../models/Bottle');
    const PersonalDataKey = require('../models/PersonalDataKey');
    const WineDefinition = require('../models/WineDefinition');
    Cellar = require('../models/Cellar');
    const Country = require('../models/Country');
    personalData = require('./personalData');
    ({ loadOwnFields, loadAllFieldValues } = require('./wineListFieldValues'));
    ({ REGISTRY } = require('./userDataRegistry'));
    require('../mcp/tools');
    ({ allTools } = require('../mcp/registry'));
    await Promise.all([Bottle.syncIndexes(), PersonalDataEntry.syncIndexes(), PersonalDataKey.syncIndexes()]);

    const italy = oid();
    await Country.collection.insertOne({ _id: italy, name: 'Italy', normalizedName: 'italy' });
    await Cellar.collection.insertMany([
      { _id: HOME, name: 'Home', user: OWNER, members: [{ user: MEMBER, role: 'editor' }], deletedAt: null },
      { _id: OTHER_CELLAR, name: 'Second', user: OWNER, members: [], deletedAt: null },
      // The other member's, and the owner of HOME may look at it.
      { _id: MEMBERS_CELLAR, name: 'Third', user: MEMBER, members: [{ user: OWNER, role: 'viewer' }], deletedAt: null },
      { _id: STRANGERS_CELLAR, name: 'Fifth', user: STRANGER, members: [], deletedAt: null },
      { _id: DELETED, name: 'Fourth', user: OWNER, members: [], deletedAt: new Date() },
    ]);
    await WineDefinition.collection.insertMany([
      { _id: ALDER, name: 'Alder', producer: 'Fern Hill', type: 'red', country: italy, normalizedKey: 'alder' },
      { _id: BIRCH, name: 'Birch', producer: 'Stone Yard', type: 'white', country: italy, normalizedKey: 'birch' },
      { _id: CEDAR, name: 'Cedar', producer: 'Low Tide', type: 'red', country: italy, normalizedKey: 'cedar' },
      { _id: DOGWOOD, name: 'Dogwood', producer: 'High Gate', type: 'red', country: italy, normalizedKey: 'dogwood' },
    ]);
    await PersonalDataKey.collection.insertMany([
      { _id: K.section, user: OWNER, name: 'Menu section', nameKey: 'menu section', type: 'text' },
      { _id: K.bin, user: OWNER, name: 'Bin', nameKey: 'bin', type: 'integer' },
      { _id: K.abv, user: OWNER, name: 'ABV', nameKey: 'abv', type: 'decimal', unit: '%' },
      { _id: K.paidTo, user: OWNER, name: 'Paid to', nameKey: 'paid to', type: 'text' },
      { _id: K.elsewhere, user: OWNER, name: 'Hidden from the family', nameKey: 'hidden from the family', type: 'text' },
      { _id: K.membersSection, user: MEMBER, name: 'menu Section', nameKey: 'menu section', type: 'text' },
      { _id: K.strangers, user: STRANGER, name: 'Bin', nameKey: 'bin', type: 'integer' },
    ]);
    await Bottle.collection.insertMany([...alder19, alder20, alderMagnum, drunk, elsewhere, birchNoVintage, lastCedar, dogwood, alderAtTheMembers]);
    await require('../models/User').collection.insertMany([
      { _id: OWNER, username: 'olivia', email: 'olivia@example.com' }, { _id: MEMBER, username: 'edwin', displayName: 'Edwin', email: 'edwin@example.com' },
    ]);
    await PersonalDataEntry.collection.insertMany([
      onWine(K.section, ALDER, 'Every year'),
      onWine(K.section, ALDER, 'The 2019', { vintage: '2019' }),
      onBottle(K.section, alder19[0], 'This bottle'),
      onBottle(K.section, drunk, 'Drunk'),
      onBottle(K.section, elsewhere, 'In the other cellar'),
      onWine(K.section, BIRCH, 'No year', { vintage: 'NV' }),
      onWine(K.section, CEDAR, 'Sold out'),
      onWine(K.section, CEDAR, 'Sold out 2015', { vintage: '2015' }),
      onWine(K.bin, ALDER, 1203),
      onWine(K.abv, ALDER, 13.5),
      onWine(K.paidTo, ALDER, 'A private name'),
      // Two entries of one key on one bottle: the bottle page shows both.
      onBottle(K.bin, alder20, 7),
      onBottle(K.bin, alder20, 8),
      // A field of the owner's with values that no bottle page in HOME shows: on a
      // wine of their other cellar, and on a vintage HOME never had.
      onWine(K.elsewhere, DOGWOOD, 'From the other cellar'),
      onWine(K.elsewhere, DOGWOOD, 'From the other cellar, 2018', { vintage: '2018' }),
      onWine(K.elsewhere, CEDAR, 'Of another year', { vintage: '2016' }),
      // The other member of the cellar: under their own key, under the owner's
      // key (nothing writes such a row, and it must not count if one exists),
      // and the owner's entry under a key that is not theirs. And somebody
      // without access, on the same wine.
      onWine(K.membersSection, ALDER, 'The member says', { author: MEMBER }),
      onWine(K.strangers, ALDER, 4711, { author: STRANGER }),
      onBottle(K.membersSection, alder19[1], 'The member says', { author: MEMBER }),
      onBottle(K.section, alder19[1], 'Written by the member', { author: MEMBER }),
      onWine(K.section, BIRCH, 'Written by the member', { author: MEMBER }),
      onBottle(K.membersSection, alder19[2], 'Under the wrong key'),
    ]);

    const app = express();
    app.use(express.json());
    app.use('/api/wine-lists/public', require('../routes/wineListPublic'));
    app.use('/api/wine-lists', require('../routes/wineLists'));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  }, 120000);

  afterAll(async () => {
    if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }, 60000);

  const home = { _id: HOME, user: OWNER, members: [{ user: MEMBER, role: 'editor' }] };
  const listUsing = (over = {}) => ({
    user: OWNER, cellar: HOME, structureMode: 'auto', autoGroupEntries: LINES,
    autoGrouping: { levels: [ref(K.section)] }, layout: { wineFields: [{ field: ref(K.bin), place: 'before' }] }, ...over,
  });
  const sorted = (held) => [...(held || [])].sort((a, b) => String(a.value).localeCompare(String(b.value)));

  describe('which value a line has', () => {
    test('per bottle: its own entry, else the one for exactly its vintage, else the one for every vintage', async () => {
      const { values } = await loadOwnFields(listUsing(), home);
      expect(sorted(values.get(lineId(ALDER, '2019'))[K.section])).toEqual([{ value: 'The 2019', count: 2 }, { value: 'This bottle', count: 1 }]);
      expect(values.get(lineId(ALDER, '2020'))[K.section]).toEqual([{ value: 'Every year', count: 1 }]);
      // The magnum is a line of its own; the entry on a 75 cl bottle is not its.
      expect(values.get(lineId(ALDER, '2019', '1.5L'))[K.section]).toEqual([{ value: 'The 2019', count: 1 }]);
      // A bottle without a vintage is the NV line.
      expect(values.get(lineId(BIRCH, 'NV'))[K.section]).toEqual([{ value: 'No year', count: 1 }]);
    });

    test('a line that is sold out uses the two wine levels, for no bottles', async () => {
      const { values } = await loadOwnFields(listUsing(), home);
      expect(values.get(lineId(CEDAR, '2015'))[K.section]).toEqual([{ value: 'Sold out 2015', count: 0 }]);
      expect(values.get(lineId(CEDAR, '2016'))[K.section]).toEqual([{ value: 'Sold out', count: 0 }]);
    });

    test('a wine entry counts only where a bottle of the cellar has it on its page: none for a wine or a vintage kept elsewhere', async () => {
      const lines = [line(DOGWOOD, '2018'), line(DOGWOOD, 'NV'), line(CEDAR, '2016')];
      const uses = { autoGroupEntries: lines, autoGrouping: { levels: [ref(K.elsewhere)] }, layout: { wineFields: [{ field: ref(K.elsewhere), place: 'below' }] } };
      expect([...(await loadOwnFields(listUsing(uses), home)).values]).toEqual([]);
      expect([...(await loadAllFieldValues(home, lines)).values()]).toEqual([{ [K.section]: [{ value: 'Sold out', count: 0 }] }]);

      // Whoever asks, and also on the menu for guests.
      const { id, shareToken } = await newList(uses);
      for (const as of [OWNER, MEMBER]) {
        const { text, body } = await call('GET', `/${id}`, { as });
        expect(body.resolvedWines.map((w) => w.wine.name).sort()).toEqual(['Cedar', 'Dogwood', 'Dogwood']);
        expect(text).not.toMatch(/other cellar|another year/);
      }
      expect((await call('GET', `/public/${shareToken}`)).text).not.toMatch(/other cellar|another year/);

      // In the cellar those bottles are in, it does count.
      const there = await loadAllFieldValues({ _id: OTHER_CELLAR, user: OWNER, members: [] }, lines);
      expect(there.get(lineId(DOGWOOD, '2018'))[K.elsewhere]).toEqual([{ value: 'From the other cellar, 2018', count: 1 }]);
      expect(there.get(lineId(DOGWOOD, 'NV'))[K.elsewhere]).toEqual([{ value: 'From the other cellar', count: 0 }]);
    });

    test('several entries of one field on one bottle all count', async () => {
      const { values } = await loadOwnFields(listUsing(), home);
      expect(sorted(values.get(lineId(ALDER, '2020'))[K.bin])).toEqual([{ value: 7, count: 1 }, { value: 8, count: 1 }]);
    });

    test('texts that print the same are one value: white space between words, and an accent typed on its own', async () => {
      const wine = oid();
      const bottles = [bottle(wine, '2018'), bottle(wine, '2018'), bottle(wine, '2018')];
      const { insertedIds } = await PersonalDataEntry.collection.insertMany([
        onBottle(K.section, bottles[0], 'Caf\u00e9 shelf'), onBottle(K.section, bottles[1], 'Cafe\u0301  shelf'), onBottle(K.section, bottles[2], 'Caf\u00e9\r\nshelf'),
        onBottle(K.section, bottles[2], 'Caf\u00e9 shelf'),
      ]);
      await Bottle.collection.insertMany(bottles);
      const { values } = await loadOwnFields(listUsing({ autoGroupEntries: [line(wine, '2018')] }), home);
      const all = await loadAllFieldValues(home, [line(wine, '2018')]);
      await Promise.all([
        Bottle.collection.deleteMany({ wineDefinition: wine }),
        PersonalDataEntry.collection.deleteMany({ _id: { $in: Object.values(insertedIds) } }),
      ]);
      for (const from of [values, all]) expect(from.get(lineId(wine, '2018'))).toEqual({ [K.section]: [{ value: 'Caf\u00e9 shelf', count: 3 }] });
    });

    test("the fields of everyone who has access count alike, of each only what they wrote under their own keys", async () => {
      const refs = [ref(K.section), ref(K.membersSection), ref(K.strangers)];
      const own = await loadOwnFields(listUsing({ autoGrouping: { levels: refs } }), home);
      expect([...own.keys.keys()].sort()).toEqual([ref(K.section), ref(K.membersSection), ref(K.bin)].sort());
      const all = await loadAllFieldValues(home, LINES);
      for (const values of [own.values, all]) {
        expect(values.get(lineId(ALDER, '2019'))[K.membersSection]).toEqual([{ value: 'The member says', count: 3 }]);
        // The values apart from the keys: an id can hold any four digits.
        const slots = [...values.values()];
        const seen = JSON.stringify(slots.flatMap((s) => Object.values(s)));
        for (const text of ['Written by the member', 'wrong key', 'Drunk', 'other cellar', '4711']) expect(seen).not.toContain(text);
        expect(slots.flatMap((s) => Object.keys(s))).not.toContain(String(K.strangers));
      }
      // A viewer has access too; the field of a member who left is a field that is gone.
      const viewed = await loadOwnFields(listUsing({ autoGrouping: { levels: refs } }), { ...home, members: [{ user: MEMBER, role: 'viewer' }] });
      expect(viewed.keys.has(ref(K.membersSection))).toBe(true);
      const left = await loadOwnFields(listUsing({ autoGrouping: { levels: refs } }), { ...home, members: [] });
      expect([...left.keys.keys()].sort()).toEqual([ref(K.section), ref(K.bin)].sort());
      expect(JSON.stringify([...left.values.values()])).not.toContain('member');
    });

    test('the keys are asked for by who has access; the bottles and wines are named once, however many members have fields', async () => {
      const sent = await queriesOf(() => loadOwnFields(listUsing({ autoGrouping: { levels: [ref(K.section), ref(K.membersSection)] } }), home));
      expect(sent.map((q) => q.op).sort()).toEqual(['bottles.find', 'personaldataentries.find', 'personaldataentries.find', 'personaldatakeys.find']);
      for (const { op, filter } of sent) {
        if (op === 'personaldatakeys.find') expect(filter.user.$in.map(String)).toEqual([OWNER, MEMBER].map(String));
        if (op === 'personaldataentries.find') {
          expect(Object.keys(filter).sort()).toEqual([filter.targetType === 'wine' ? 'wineDefinition' : 'bottle', 'key', 'targetType'].sort());
          expect(filter.key.$in.map(String).sort()).toEqual([K.bin, K.section, K.membersSection].map(String).sort());
        }
      }
    });
  });

  describe('what it costs', () => {
    test('nothing for a list that uses no own field, whatever its mode', async () => {
      const without = listUsing({ autoGrouping: { levels: ['type'], withinGroup: 'name', headingOrder: [] }, layout: { wineFields: [] } });
      expect(await queriesOf(() => loadOwnFields(without, home))).toEqual([]);
      // Sections made by hand do not use the grouping, stored or not.
      expect(await queriesOf(() => loadOwnFields(listUsing({ structureMode: 'custom', sections: [{ entries: LINES }], layout: {} }), home))).toEqual([]);
    });

    test('no entry is read for a list whose only field is gone', async () => {
      const gone = listUsing({ autoGrouping: { levels: [ref(oid())] }, layout: {} });
      expect((await queriesOf(() => loadOwnFields(gone, home))).map((q) => q.op)).toEqual(['personaldatakeys.find']);
    });

    test('the same queries for 500 lines as for one, each on an index', async () => {
      const many = Array.from({ length: 494 }, (_, i) => line(oid(), String(1900 + (i % 120))));
      const few = await queriesOf(() => loadOwnFields(listUsing({ autoGroupEntries: LINES.slice(0, 1) }), home));
      const lots = await queriesOf(() => loadOwnFields(listUsing({ autoGroupEntries: [...LINES, ...many] }), home));
      expect(lots).toHaveLength(4);
      expect(lots.map((q) => q.op).sort()).toEqual(few.map((q) => q.op).sort());
      for (const { op, filter } of lots) {
        const plan = JSON.stringify((await mongoose.connection.db.collection(op.split('.')[0]).find(filter).explain()).queryPlanner.winningPlan);
        expect(plan).toContain('IXSCAN');
        expect(plan).not.toContain('COLLSCAN');
      }
    });
  });

  describe('the public menu', () => {
    test('sends the printed texts of the fields the list shows, and nothing else about any field', async () => {
      const { shareToken } = await newList({
        autoGrouping: { groupBy: 'type', levels: [ref(K.section)], withinGroup: ref(K.bin), headingOrder: [{ field: ref(K.section), values: ['Never on this list', 'The 2019'] }] },
        layout: { currency: 'EUR', wineFields: [{ field: ref(K.bin), place: 'before' }, { field: ref(K.abv), place: 'below' }] },
      });
      const { status, body, text } = await call('GET', `/public/${shareToken}`);
      expect(status).toBe(200);
      expect(body.sections.map((s) => s.title)).toEqual(['The 2019', 'Every year', 'No year', 'Sold out', 'Sold out 2015']);
      expect(body.sections[1].wines).toEqual([expect.objectContaining({ name: 'Alder', vintage: '2020', fieldsBefore: ['7, 8'], fieldsBelow: ['ABV: 13.5 %'] })]);
      expect(body.sections[2].wines[0]).not.toHaveProperty('fieldsBefore');
      expect(body.sections[2].wines[0]).not.toHaveProperty('fieldsBelow');

      // No reference, no key id, no raw value, no own order, no field or value
      // that was not chosen, nothing of the other member's.
      for (const id of Object.values(K)) expect(text).not.toContain(String(id));
      for (const hidden of ['personal.', 'Menu section', 'Bin', 'Paid to', 'A private name', 'member', 'Never on this list', 'headingOrder', 'wineFields', 'autoGrouping', 'fieldValues', 'This bottle']) {
        expect(text).not.toContain(hidden);
      }
      const allowed = ['name', 'producer', 'vintage', 'bottleSize', 'country', 'region', 'appellation', 'grapes', 'type', 'byGlass', 'lastBottle', 'price', 'glassPrice', 'fieldsBefore', 'fieldsBelow'];
      for (const wine of body.sections.flatMap((s) => s.wines)) expect(Object.keys(wine).filter((k) => !allowed.includes(k))).toEqual([]);
    });

    test('a list that shows no own field says nothing about them', async () => {
      const { shareToken } = await newList();
      const { text } = await call('GET', `/public/${shareToken}`);
      for (const hidden of ['fields', 'personal.', '1203', '13.5', 'The 2019']) expect(text).not.toContain(hidden);
    });

    test('a list uses the fields of whoever has access to its cellar now, whoever owns the cellar or the row names', async () => {
      const uses = {
        autoGrouping: { levels: [ref(K.section)], withinGroup: ref(K.bin) },
        layout: { wineFields: [{ field: ref(K.bin), place: 'before' }, { field: ref(K.abv), place: 'below' }] },
      };
      const { shareToken } = await newList({ ...uses, cellar: MEMBERS_CELLAR, user: MEMBER });
      const shown = await call('GET', `/public/${shareToken}`);
      expect(shown.body.sections.map((s) => s.title)).toContain('Every year');
      expect(shown.text).toContain('1203');

      await Cellar.collection.updateOne({ _id: MEMBERS_CELLAR }, { $pull: { members: { user: OWNER } } });
      const { status, body, text } = await call('GET', `/public/${shareToken}`);
      await Cellar.collection.updateOne({ _id: MEMBERS_CELLAR }, { $push: { members: { user: OWNER, role: 'viewer' } } });
      expect(status).toBe(200);
      expect(body.sections.map((s) => s.title)).toEqual(['White Wines', 'Red Wines']);
      for (const note of ['1203', '13.5', 'Every year', 'The 2019', 'fields']) expect(text).not.toContain(note);
    });

    test('the PDF, which works on the hydrated list, prints what the web menu shows', async () => {
      const { id, shareToken } = await newList({
        autoGrouping: { levels: [ref(K.section)], withinGroup: ref(K.bin), headingOrder: [{ field: ref(K.section), values: ['Sold out', 'The 2019'] }] },
        layout: { wineFields: [{ field: ref(K.bin), place: 'before' }, { field: ref(K.abv), place: 'below' }] },
      });
      const PDFDocument = require('pdfkit');
      const { text: write } = PDFDocument.prototype;
      const written = [];
      const spy = jest.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (str, ...rest) { written.push(str); return write.call(this, str, ...rest); });
      const pdfs = [await call('GET', `/public/${shareToken}/pdf`), await call('GET', `/${id}/preview-pdf`, { as: OWNER })];
      spy.mockRestore();
      expect(pdfs.map((p) => [p.status, p.type])).toEqual([[200, 'application/pdf'], [200, 'application/pdf']]);

      const { body } = await call('GET', `/public/${shareToken}`);
      const shown = body.sections.flatMap((s) => [s.title.toUpperCase(), ...s.wines.flatMap((w) => [...(w.fieldsBefore || []), `${w.name}, ${w.vintage}${w.bottleSize === '750ml' ? '' : ` (${w.bottleSize})`}`, ...(w.fieldsBelow || [])])]);
      expect(shown.slice(0, 2)).toEqual(['SOLD OUT', 'Cedar, 2016']);
      const once = written.filter((t) => shown.includes(t));
      expect(once).toEqual([...shown, ...shown]);
    });
  });

  describe("the editor's endpoints", () => {
    test('own-fields has every field with a value on a line of the cellar or the list, or that the list refers to, and no other', async () => {
      const gone = ref(oid());
      const read = async (over, as = MEMBER) => (await call('GET', `/${(await newList(over)).id}/own-fields`, { as })).body.keys;
      const keys = await read();
      const field = (_id, name, over) => ({ _id: String(_id), name, type: 'text', unit: null, enumOptions: null, ...over });
      // By name; whose a field is only where two have one name, whatever its case.
      expect(keys).toEqual([
        field(K.abv, 'ABV', { type: 'decimal', unit: '%' }),
        field(K.bin, 'Bin', { type: 'integer' }),
        field(K.section, 'Menu section', { member: 'olivia' }),
        field(K.membersSection, 'menu Section', { member: 'Edwin' }),
        field(K.paidTo, 'Paid to'),
      ]);
      expect(await read({}, OWNER)).toEqual(keys);
      // A wine from elsewhere on the list does not bring the fields its owner has on it there.
      expect(await read({ autoGroupEntries: [...LINES, line(DOGWOOD, '2018')] })).toEqual(keys);

      const referring = await read({ structureMode: 'custom', autoGrouping: { levels: ['type'], withinGroup: ref(K.elsewhere) }, layout: { wineFields: [{ field: gone, place: 'below' }] } });
      expect(referring.map((k) => k.name)).toContain('Hidden from the family');
      expect(referring).toHaveLength(keys.length + 1);
    });

    test('own-fields costs the same few queries whatever the list and the cellar hold, and none but one without own fields', async () => {
      const { id } = await newList();
      const ops = (await queriesOf(() => call('GET', `/${id}/own-fields`, { as: OWNER }))).map((q) => q.op).filter((op) => !/^(winelists|cellars)/.test(op)).sort();
      expect(ops).toEqual(['bottles.aggregate', 'bottles.find', 'personaldataentries.find', 'personaldataentries.find', 'personaldatakeys.find', 'users.find']);
      const { id: other } = await newList({ cellar: STRANGERS_CELLAR, user: STRANGER });
      await require('../models/PersonalDataKey').collection.updateOne({ _id: K.strangers }, { $set: { user: oid() } });
      const none = await call('GET', `/${other}/own-fields`, { as: STRANGER });
      await require('../models/PersonalDataKey').collection.updateOne({ _id: K.strangers }, { $set: { user: STRANGER } });
      expect(none.body).toEqual({ keys: [] });
    });

    test('the picker stays an array; a row carries the values of every member\'s fields, one without values nothing new', async () => {
      const birchEntries = await PersonalDataEntry.collection.find({ wineDefinition: BIRCH, author: OWNER }).toArray();
      await PersonalDataEntry.collection.deleteMany({ wineDefinition: BIRCH, author: OWNER });
      const { body } = await call('GET', `/cellar-wines?cellar=${HOME}`, { as: OWNER });
      await PersonalDataEntry.collection.insertMany(birchEntries);

      expect(Array.isArray(body)).toBe(true);
      const row = (vintage, size = '750ml') => body.find((w) => w.wine.name === 'Alder' && w.vintage === vintage && w.bottleSize === size);
      expect(row('2019')).toMatchObject({ stock: 3, fieldValues: { [K.membersSection]: [{ value: 'The member says', count: 3 }], [K.bin]: [{ value: 1203, count: 3 }], [K.abv]: [{ value: 13.5, count: 3 }], [K.paidTo]: [{ value: 'A private name', count: 3 }] } });
      expect(sorted(row('2019').fieldValues[K.section])).toEqual([{ value: 'The 2019', count: 2 }, { value: 'This bottle', count: 1 }]);
      expect(Object.keys(body.find((w) => w.wine.name === 'Birch')).sort()).toEqual(['avgPrice', 'bottleSize', 'stock', 'vintage', 'wine']);
    });

    test('resolvedWines of the list carries them for its lines, sold out ones included', async () => {
      const { id } = await newList();
      const { body } = await call('GET', `/${id}`, { as: OWNER });
      const row = body.resolvedWines.find((w) => w.key === lineId(CEDAR, '2015'));
      expect(row).toMatchObject({ vintage: '2015', stock: 0, fieldValues: { [K.section]: [{ value: 'Sold out 2015', count: 0 }] } });
    });

    test('the options are saved and read back; an own first level leaves groupBy at type', async () => {
      const { id } = await newList({ autoGroupEntries: [], layout: {} });
      const body = {
        autoGrouping: { groupBy: 'type', levels: [ref(K.section), 'country'], withinGroup: ref(K.bin), headingOrder: [{ field: ref(K.section), values: ['B', 'A'] }] },
        layout: { wineFields: [{ field: ref(K.bin), place: 'before' }, { field: ref(K.abv) }] },
      };
      expect((await call('PUT', `/${id}`, { as: OWNER, body })).status).toBe(200);
      const { body: list } = await call('GET', `/${id}`, { as: OWNER });
      expect(list.autoGrouping).toMatchObject(body.autoGrouping);
      expect(list.layout.wineFields).toEqual([{ field: ref(K.bin), place: 'before' }, { field: ref(K.abv), place: 'below' }]);
    });

    test('a malformed reference is refused with 400 and changes nothing', async () => {
      const { id } = await newList({ autoGroupEntries: [] });
      for (const body of [
        { autoGrouping: { levels: ['personal.nope'] } },
        { autoGrouping: { withinGroup: `personal.${'A'.repeat(24)}` } },
        { autoGrouping: { headingOrder: [{ field: 'type', values: [] }] } },
        { autoGrouping: { headingOrder: 'personal' } },
        { layout: { wineFields: [{ field: String(K.bin), place: 'before' }] } },
        { layout: { wineFields: [{ field: ref(K.bin), place: 'above' }] } },
      ]) {
        const res = await call('PUT', `/${id}`, { as: OWNER, body });
        expect({ body, status: res.status }).toEqual({ body, status: 400 });
      }
      expect((await WineList.findById(id).lean()).autoGrouping).toEqual({ groupBy: 'type', levels: ['type'], withinGroup: 'name' });
    });
  });

  describe('elsewhere', () => {
    test('a field a wine list refers to cannot be deleted, wherever on the list it is; the lists are named', async () => {
      const PersonalDataKey = require('../models/PersonalDataKey');
      const spare = await PersonalDataKey.create({ user: OWNER, name: 'Spare', type: 'text' });
      const field = ref(spare._id);
      for (const over of [
        { autoGrouping: { levels: ['type', field] } },
        { autoGrouping: { levels: ['type'], withinGroup: field } },
        { autoGrouping: { levels: ['type'], headingOrder: [{ field, values: [] }] } },
        { structureMode: 'custom', layout: { wineFields: [{ field, place: 'below' }] } },
      ]) {
        const { id } = await newList({ name: 'Spring menu', ...over });
        expect(await personalData.deleteKey(OWNER, spare._id)).toEqual({
          ok: false, code: 'in_use', message: '"Spare" is used by a wine list (Spring menu) — remove it there first',
        });
        await WineList.deleteOne({ _id: id });
      }
      expect(await personalData.deleteKey(OWNER, spare._id)).toMatchObject({ ok: true });
    });

    test('a list in any cellar its owner can edit keeps a field from being deleted, whoever put it there; in one they may only view they could not take it off', async () => {
      const PersonalDataKey = require('../models/PersonalDataKey');
      const spare = await PersonalDataKey.create({ user: OWNER, name: 'Spare', type: 'text' });
      const { id } = await newList({ name: 'Edwin\'s menu', cellar: MEMBERS_CELLAR, user: MEMBER, layout: { wineFields: [{ field: ref(spare._id), place: 'below' }] } });
      const roleOfOwner = (role) => Cellar.collection.updateOne({ _id: MEMBERS_CELLAR }, { $set: { 'members.0.role': role } });
      await roleOfOwner('editor');
      expect(await personalData.deleteKey(OWNER, spare._id)).toEqual({
        ok: false, code: 'in_use', message: '"Spare" is used by a wine list (Edwin\'s menu) — remove it there first',
      });
      await roleOfOwner('viewer');
      expect(await personalData.deleteKey(OWNER, spare._id)).toMatchObject({ ok: true });
      await WineList.deleteOne({ _id: id });
    });

    test('a use that does nothing, or that is out of reach, does not keep a field from being deleted', async () => {
      const PersonalDataKey = require('../models/PersonalDataKey');
      const using = (field) => ({ autoGrouping: { levels: [field], withinGroup: field, headingOrder: [{ field, values: ['A'] }] } });
      for (const over of [{ structureMode: 'custom' }, { cellar: DELETED }, { cellar: STRANGERS_CELLAR }]) {
        const spare = await PersonalDataKey.create({ user: OWNER, name: 'Spare', type: 'text' });
        const { id } = await newList({ ...using(ref(spare._id)), ...over });
        expect({ over, res: await personalData.deleteKey(OWNER, spare._id) }).toEqual({ over, res: expect.objectContaining({ ok: true }) });
        await WineList.deleteOne({ _id: id });
      }
    });

    test('the order of headings a deleted field gave goes off the lists that no longer keep it, also one its owner cannot open any more', async () => {
      const PersonalDataKey = require('../models/PersonalDataKey');
      const spare = await PersonalDataKey.create({ user: OWNER, name: 'Spare', type: 'text' });
      const others = { field: ref(K.section), values: ['By the door'] };
      const uses = { autoGrouping: { levels: [ref(spare._id), ref(K.section)], headingOrder: [{ field: ref(spare._id), values: ['Words of Olivia'] }, others] } };
      const lists = [await newList({ ...uses, cellar: STRANGERS_CELLAR }), await newList({ ...uses, structureMode: 'custom' }), await newList()];
      expect(await personalData.deleteKey(OWNER, spare._id)).toMatchObject({ ok: true });
      const after = await Promise.all(lists.map(({ id }) => WineList.findById(id).lean()));
      // The version goes up: a list that is open in an editor is not saved back over it.
      expect(after.map((l) => [l.autoGrouping.headingOrder, l.__v])).toEqual([[[others], 1], [[others], 1], [undefined, 0]]);
      await WineList.deleteMany({ _id: { $in: lists.map(({ id }) => id) } });
    });

    test('an order of headings left behind by a client that changes only the levels is not kept', async () => {
      const { id } = await newList({ autoGroupEntries: [], autoGrouping: { levels: [ref(K.section)], headingOrder: [{ field: ref(K.section), values: ['A'] }] } });
      const body = { autoGrouping: { levels: ['country'], headingOrder: [{ field: ref(K.section), values: ['A'] }] } };
      expect((await call('PUT', `/${id}`, { as: OWNER, body })).body.autoGrouping).toMatchObject({ levels: ['country'], headingOrder: [] });
      expect((await WineList.findById(id).lean()).autoGrouping.headingOrder).toEqual([]);

      // Only the order of the field that is no level any more goes.
      const both = [{ field: ref(K.section), values: ['A'] }, { field: ref(K.paidTo), values: [] }];
      const two = await call('PUT', `/${id}`, { as: OWNER, body: { autoGrouping: { levels: ['type', ref(K.section), ref(K.paidTo)], headingOrder: both } } });
      expect(two.body.autoGrouping.headingOrder.map((o) => o.field)).toEqual(both.map((o) => o.field));
      const one = await call('PUT', `/${id}`, { as: OWNER, body: { autoGrouping: { levels: ['type', ref(K.paidTo)], headingOrder: both } } });
      expect(one.body.autoGrouping.headingOrder.map((o) => o.field)).toEqual([ref(K.paidTo)]);
    });

    test('get_wine_list: the levels as stored with the names of the fields, the values per entry, the headings as rendered', async () => {
      const gone = ref(oid());
      const { id } = await newList({
        autoGrouping: { levels: ['type', ref(K.section), gone], withinGroup: ref(K.bin), collapseSingle: false },
        layout: { wineFields: [{ field: ref(K.abv), place: 'below' }] },
      });
      const tool = allTools().find((t) => t.name === 'get_wine_list');
      const res = await tool.handler({ list_id: id }, { user: { id: String(OWNER) }, scopes: ['read'] });
      const { data } = JSON.parse(res.content[0].text);
      expect(data.grouping).toEqual({
        levels: ['type', ref(K.section), gone], collapse_single_group: false, within_group: ref(K.bin),
        own_fields: { [ref(K.section)]: 'Menu section', [gone]: null, [ref(K.bin)]: 'Bin' },
      });
      expect(data.sections.map((s) => s.section)).toEqual([
        'White Wines › No year', 'Red Wines › Every year', 'Red Wines › Sold out', 'Red Wines › Sold out 2015', 'Red Wines › The 2019',
      ]);
      expect(data.sections[1].entries[0]).toMatchObject({ vintage: '2020', own_fields: { 'Menu section': 'Every year', Bin: '7, 8', ABV: '13.5 %' } });
      expect(data.sections[0].entries[0].own_fields).toEqual({ 'Menu section': 'No year' });
      expect(JSON.stringify(data)).not.toContain('Paid to');
    });

    test("the owner's account export has the grouping of their lists, their own heading order in it", async () => {
      await WineList.deleteMany({});
      const headingOrder = [{ field: ref(K.section), values: ['The 2019', 'Every year'] }];
      await newList({ autoGrouping: { levels: [ref(K.section)], headingOrder }, layout: { wineFields: [{ field: ref(K.bin), place: 'before' }] } });
      const exported = await REGISTRY.find((e) => e.model === WineList).exportFragment({ userId: OWNER, cellarIds: [HOME], truncated: {} });
      expect(exported.wineLists).toHaveLength(1);
      expect(exported.wineLists[0].autoGrouping).toEqual({ levels: [ref(K.section)], headingOrder });
      expect(exported.wineLists[0].layout.wineFields).toEqual([{ field: ref(K.bin), place: 'before' }]);
    });
  });
});
