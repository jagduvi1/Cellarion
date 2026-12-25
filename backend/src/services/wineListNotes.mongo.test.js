/**
 * The notes on a cellar's bottles on a wine list (layout.showNotes), from the stored
 * bottles to the answers of the real routes — on a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A published list is read without a sign-in: that only the notes on the active
 * bottles in the list's cellar count is in the query, so only a real query over
 * several cellars proves it. The same goes for a list that shows no notes, for a
 * cellar that was handed over, and for what the notes cost.
 *
 * The bottles are written straight into the collection. Some are in the other
 * member's name, which no bottle added through the app is (it is the cellar
 * owner's, services/bottleOps.addBottle): it makes no difference to a list.
 *
 * Which of several notes a line shows, and how much of it, is pinned in detail in
 * utils/wineListNote.test.js.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_winelistnotes`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wine-list-notes-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'wine-list-notes-0123456789abcdef';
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
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_winelistnotes'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/wineListNotes.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

const oid = () => new mongoose.Types.ObjectId();
const [OWNER, MEMBER] = [oid(), oid()];
const [HOME, OTHER_CELLAR, MEMBERS_CELLAR] = [oid(), oid(), oid()];
const [ALDER, BIRCH, CEDAR] = [oid(), oid(), oid()];
const day = (n) => new Date(Date.UTC(2020, 0, n));

const LONG = 'Slow roast shoulder of lamb with white beans and rosemary. '.repeat(12).trim();
const CUT = `${LONG.slice(0, LONG.lastIndexOf(' ', 499))}…`;

describeWithMongo('bottle notes on a wine list (real MongoDB)', () => {
  let WineList; let Bottle; let allTools; let REGISTRY;
  let loadWineMap; let loadCellarWines;
  let server; let baseUrl;

  const bottle = (wine, vintage, notes, over = {}) => ({
    _id: oid(), user: OWNER, cellar: HOME, wineDefinition: wine, vintage, bottleSize: '750ml', status: 'active',
    currency: 'EUR', createdAt: day(1), ...(notes === undefined ? {} : { notes }), ...over,
  });
  const line = (wine, vintage, bottleSize = '750ml') => ({ wine, vintage, bottleSize });
  const lineId = (wine, vintage, bottleSize = '750ml') => `${wine}|${vintage}|${bottleSize}`;
  const LINES = [line(ALDER, '2019'), line(ALDER, '2019', '1.5L'), line(ALDER, '2020'), line(ALDER, '2021'), line(BIRCH, 'NV'), line(CEDAR, '2015'), line(CEDAR, '2016')];

  // What each line of LINES must show. The other lines show nothing.
  const NOTES = {
    [lineId(ALDER, '2019')]: 'Lovely with lamb',
    [lineId(ALDER, '2019', '1.5L')]: 'For the big table',
    [lineId(ALDER, '2020')]: 'The other member says',
    [lineId(BIRCH, 'NV')]: 'Opened last week',
    [lineId(CEDAR, '2016')]: CUT,
  };
  // Never on a list of HOME, whatever it shows.
  const HIDDEN = ['Drunk already', 'Still on its way', 'In the other cellar', 'Only one of them', 'Opened long ago', 'Handed over'];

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
  const home = { _id: HOME, user: OWNER, members: [{ user: MEMBER, role: 'editor' }] };
  const showing = (over = {}) => ({ user: OWNER, cellar: HOME, structureMode: 'auto', autoGroupEntries: LINES, layout: { currency: 'EUR', showNotes: true }, ...over });
  const call = async (method, path, { as, body } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (as) headers.Authorization = `Bearer ${jwt.sign({ id: String(as), roles: ['user'] }, process.env.JWT_SECRET)}`;
    const res = await fetch(`${baseUrl}/api/wine-lists${path}`, { method, headers, body: body && JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, text, body: /json/.test(res.headers.get('content-type')) ? JSON.parse(text) : null };
  };
  /** Runs fn and returns the queries it sent: "collection.method" and the filter or pipeline. */
  const queriesOf = async (fn) => {
    const seen = [];
    mongoose.set('debug', (collection, method, query) => seen.push({ op: `${collection}.${method}`, query }));
    try { await fn(); } finally { mongoose.set('debug', false); }
    return seen;
  };
  /** The strings written into the PDFs of `paths`. */
  const printed = async (...paths) => {
    const PDFDocument = require('pdfkit');
    const { text: write } = PDFDocument.prototype;
    const written = [];
    const spy = jest.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (str, ...rest) { written.push(str); return write.call(this, str, ...rest); });
    try {
      for (const [path, as] of paths) expect((await call('GET', path, { as })).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    return written.join(' ');
  };
  const noNote = (text) => { for (const note of [...HIDDEN, 'Lovely', 'big table', 'The other member', 'Opened', 'Slow roast']) expect(text).not.toContain(note); };

  beforeAll(async () => {
    // The indexes the queries need are built below; the rest would be built in
    // the background, in between the queries this suite counts.
    await mongoose.connect(URI, { autoIndex: false });
    if (!mongoose.connection.db.databaseName.startsWith('cellarion_contract')) throw new Error('refusing to use a database not named cellarion_contract*');
    await mongoose.connection.db.dropDatabase();

    WineList = require('../models/WineList');
    Bottle = require('../models/Bottle');
    const WineDefinition = require('../models/WineDefinition');
    const Cellar = require('../models/Cellar');
    ({ loadWineMap, loadCellarWines } = require('./wineListData'));
    ({ REGISTRY } = require('./userDataRegistry'));
    require('../mcp/tools');
    ({ allTools } = require('../mcp/registry'));
    await Bottle.syncIndexes();

    await Cellar.collection.insertMany([
      { _id: HOME, name: 'Home', user: OWNER, members: [{ user: MEMBER, role: 'editor' }], deletedAt: null },
      { _id: OTHER_CELLAR, name: 'Second', user: OWNER, members: [], deletedAt: null },
      { _id: MEMBERS_CELLAR, name: 'Third', user: MEMBER, members: [{ user: OWNER, role: 'editor' }], deletedAt: null },
    ]);
    await WineDefinition.collection.insertMany([
      { _id: ALDER, name: 'Alder', producer: 'Fern Hill', type: 'red', normalizedKey: 'alder' },
      { _id: BIRCH, name: 'Birch', producer: 'Stone Yard', type: 'white', normalizedKey: 'birch' },
      { _id: CEDAR, name: 'Cedar', producer: 'Low Tide', type: 'red', normalizedKey: 'cedar' },
    ]);
    const { vintage: _none, ...noVintage } = bottle(BIRCH, 'NV', 'Opened last week', { createdAt: day(20) });
    await Bottle.collection.insertMany([
      // Three of five bottles say the same, written differently, one of them the other member's; the rest are newer.
      bottle(ALDER, '2019', 'Lovely with lamb'),
      bottle(ALDER, '2019', ' Lovely  with\r\nlamb '),
      bottle(ALDER, '2019', 'Lovely with lamb', { user: MEMBER }),
      bottle(ALDER, '2019', 'Only one of them', { createdAt: day(28) }),
      bottle(ALDER, '2019'),
      bottle(ALDER, '2019', 'Only one of them, too', { user: MEMBER, createdAt: day(29) }),
      ...['drank', 'gifted', 'sold'].map((status) => bottle(ALDER, '2019', 'Drunk already', { status })),
      bottle(ALDER, '2019', 'Still on its way', { status: 'ordered' }),
      ...[1, 2, 3].map(() => bottle(ALDER, '2019', 'In the other cellar', { cellar: OTHER_CELLAR })),
      bottle(ALDER, '2019', 'For the big table', { bottleSize: '1.5L' }),
      // The only note on this line is on a bottle in the other member's name.
      bottle(ALDER, '2020', undefined),
      bottle(ALDER, '2020', 'The other member says', { user: MEMBER }),
      // Nothing to print is no note.
      bottle(ALDER, '2021', ' \n\u00a0 '),
      bottle(ALDER, '2021', ''),
      bottle(ALDER, '2021', null),
      // As many of each: the bottle added last decides, not its id. One of them has no vintage stored.
      noVintage,
      bottle(BIRCH, 'NV', 'Opened long ago', { createdAt: day(2) }),
      // Sold out: the last bottle was drunk.
      bottle(CEDAR, '2015', 'Drunk already', { status: 'drank' }),
      bottle(CEDAR, '2016', LONG),
      bottle(ALDER, '2019', 'Handed over', { cellar: MEMBERS_CELLAR }),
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

  const notesOf = (wineMap) => Object.fromEntries([...wineMap].filter(([, info]) => 'note' in info).map(([key, info]) => [key, info.note]));

  describe('which note a line has', () => {
    test('the one most of its active bottles in this cellar have, whoever they name; a drunk, an ordered and another cellar\'s bottle never count', async () => {
      const wineMap = await loadWineMap(showing(), home);
      expect(wineMap.size).toBe(LINES.length);
      expect(notesOf(wineMap)).toEqual(NOTES);
    });

    test('of two bottles added at the same moment the higher id decides, every time', async () => {
      const wine = oid();
      const WineDefinition = require('../models/WineDefinition');
      const [low, high] = ['1', 'f'].map((c) => new mongoose.Types.ObjectId(c.repeat(24)));
      await WineDefinition.collection.insertOne({ _id: wine, name: 'Dogwood', type: 'red', normalizedKey: 'dogwood' });
      await Bottle.collection.insertMany([bottle(wine, '2018', 'The higher', { _id: high }), bottle(wine, '2018', 'The lower', { _id: low })]);
      try {
        for (let i = 0; i < 5; i++) {
          expect(notesOf(await loadWineMap(showing({ autoGroupEntries: [line(wine, '2018')] }), home))).toEqual({ [lineId(wine, '2018')]: 'The higher' });
        }
      } finally {
        await Promise.all([Bottle.collection.deleteMany({ wineDefinition: wine }), WineDefinition.collection.deleteOne({ _id: wine })]);
      }
    });

    test('a long note is cut once, here: at most 500 characters, whole words, "…" at the end', () => {
      expect(CUT.length).toBeLessThanOrEqual(500);
      expect(CUT.length).toBeGreaterThan(480);
      expect(LONG.startsWith(`${CUT.slice(0, -1)} `)).toBe(true);
    });
  });

  describe('what it costs', () => {
    const EXTRA = ['bottles.find'];
    const ops = (queries) => queries.map((q) => q.op).sort();

    test('nothing for a list that does not show them; one query for one that does, for 500 lines as for one', async () => {
      const many = Array.from({ length: 500 - LINES.length }, (_, i) => line(oid(), String(1900 + (i % 120))));
      const without = ops(await queriesOf(() => loadWineMap(showing({ layout: { currency: 'EUR' } }), home)));
      expect(ops(await queriesOf(() => loadWineMap(showing(), home, { notes: false })))).toEqual(without);
      for (const lines of [LINES.slice(0, 1), [...LINES, ...many]]) {
        expect(ops(await queriesOf(() => loadWineMap(showing({ autoGroupEntries: lines }), home)))).toEqual([...without, ...EXTRA].sort());
      }
    });

    test('the notes are asked for by cellar and status, on the index of the two', async () => {
      const readsNotes = ({ op, query }) => op === 'bottles.find' && 'notes' in query;
      const queries = [
        ...(await queriesOf(() => loadWineMap(showing(), home))).filter(readsNotes),
        ...(await queriesOf(() => loadCellarWines(HOME, OWNER))).filter(readsNotes),
      ];
      expect(queries).toHaveLength(2);
      for (const { query } of queries) {
        expect(query).toMatchObject({ cellar: HOME, status: 'active' });
        expect(query).not.toHaveProperty('user');
        const { winningPlan } = (await Bottle.collection.find(query).explain()).queryPlanner;
        const plan = JSON.stringify(winningPlan);
        expect(plan).toContain('IXSCAN');
        expect(plan).not.toContain('COLLSCAN');
      }
      // Enough of other cellars to matter: the planner takes the index of cellar and status.
      const others = Array.from({ length: 2000 }, (_, i) => bottle([ALDER, BIRCH, CEDAR][i % 3], '2019', 'Not here', { cellar: oid(), user: oid(), status: i % 2 ? 'active' : 'drank' }));
      await Bottle.collection.insertMany(others);
      const plan = JSON.stringify((await Bottle.collection.find(queries[0].query).explain()).queryPlanner.winningPlan);
      await Bottle.collection.deleteMany({ _id: { $in: others.map((b) => b._id) } });
      expect(plan).toContain('"indexName":"cellar_1_status_1"');
    });
  });

  describe('the public menu', () => {
    test('a list that shows notes sends each as a text under its wine, and nothing else about the bottles', async () => {
      const { shareToken } = await newList({ layout: { currency: 'EUR', showNotes: true } });
      const { status, body, text } = await call('GET', `/public/${shareToken}`);
      expect(status).toBe(200);
      const wines = body.sections.flatMap((s) => s.wines);
      const shown = (name, vintage, size = '750ml') => wines.find((w) => w.name === name && w.vintage === vintage && w.bottleSize === size).fieldsBelow;
      expect(shown('Alder', '2019')).toEqual(['Lovely with lamb']);
      expect(shown('Alder', '2019', '1.5L')).toEqual(['For the big table']);
      expect(shown('Birch', 'NV')).toEqual(['Opened last week']);
      expect(shown('Cedar', '2016')).toEqual([CUT]);
      expect(shown('Alder', '2020')).toEqual(['The other member says']);
      for (const without of [['Alder', '2021'], ['Cedar', '2015']]) expect(shown(...without)).toBeUndefined();

      for (const hidden of HIDDEN) expect(text).not.toContain(hidden);
      expect(text).not.toMatch(/showNotes|"note"|"notes"/);
      const allowed = ['name', 'producer', 'vintage', 'bottleSize', 'country', 'region', 'appellation', 'grapes', 'type', 'byGlass', 'lastBottle', 'price', 'glassPrice', 'fieldsBelow'];
      for (const wine of wines) expect(Object.keys(wine).filter((k) => !allowed.includes(k))).toEqual([]);
    });

    test('a list that does not show them sends none, in the answer and in the PDF', async () => {
      for (const layout of [{ currency: 'EUR' }, { currency: 'EUR', showNotes: false }]) {
        const { shareToken } = await newList({ layout });
        const { text } = await call('GET', `/public/${shareToken}`);
        noNote(text);
        expect(text).not.toContain('fields');
        noNote(await printed([`/public/${shareToken}/pdf`]));
      }
    });

    test('a list shows the notes of its cellar\'s bottles, whoever has the cellar now and whoever the row names', async () => {
      const { id, shareToken } = await newList({ cellar: MEMBERS_CELLAR, user: MEMBER, layout: { currency: 'EUR', showNotes: true } });
      const { status, body } = await call('GET', `/public/${shareToken}`);
      expect(status).toBe(200);
      expect(body.sections.flatMap((s) => s.wines).flatMap((w) => w.fieldsBelow || [])).toEqual(['Handed over']);
      expect(await printed([`/public/${shareToken}/pdf`], [`/${id}/preview-pdf`, OWNER])).toContain('Handed over');
    });

    test('both PDFs, which work on the hydrated list, print the notes the web menu shows', async () => {
      const { id, shareToken } = await newList({ layout: { currency: 'EUR', showNotes: true } });
      for (const path of [[`/public/${shareToken}/pdf`], [`/${id}/preview-pdf`, OWNER]]) {
        const text = await printed(path);
        for (const note of Object.values(NOTES)) expect(text).toContain(note);
        for (const hidden of HIDDEN) expect(text).not.toContain(hidden);
      }
    });
  });

  describe("the editor's endpoints", () => {
    const rowsWithNote = (rows) => Object.fromEntries(rows.filter((r) => 'note' in r).map((r) => [lineId(r.wine._id, r.vintage, r.bottleSize), r.note]));

    test('the picker rows and resolvedWines carry the notes, also of a list that does not show them: the preview may', async () => {
      const { status, body: picker, text } = await call('GET', `/cellar-wines?cellar=${HOME}`, { as: OWNER });
      expect(status).toBe(200);
      expect(rowsWithNote(picker)).toEqual(NOTES);
      expect(Object.keys(picker.find((r) => r.vintage === '2021')).sort()).toEqual(['avgPrice', 'bottleSize', 'stock', 'vintage', 'wine']);
      for (const hidden of HIDDEN) expect(text).not.toContain(hidden);

      for (const layout of [{ currency: 'EUR' }, { currency: 'EUR', showNotes: true }]) {
        const { id } = await newList({ layout });
        const { body } = await call('GET', `/${id}`, { as: OWNER });
        expect(body.resolvedWines).toHaveLength(LINES.length);
        expect(rowsWithNote(body.resolvedWines)).toEqual(NOTES);
      }
    });

    test('the choice is off in a list saved without it, is saved, and is on the public menu from then on', async () => {
      const { id, shareToken } = await newList();
      expect((await call('GET', `/${id}`, { as: OWNER })).body.layout.showNotes).toBe(false);
      const put = await call('PUT', `/${id}`, { as: OWNER, body: { layout: { currency: 'EUR', showNotes: true } } });
      expect([put.status, put.body.layout.showNotes]).toEqual([200, true]);
      expect((await call('GET', `/public/${shareToken}`)).text).toContain('Lovely with lamb');
      await call('PUT', `/${id}`, { as: OWNER, body: { layout: { currency: 'EUR', showNotes: false } } });
      noNote((await call('GET', `/public/${shareToken}`)).text);
    });
  });

  test('get_wine_list: whether the list shows notes, and the note of each entry when it does', async () => {
    const read = async (layout) => {
      const { id } = await newList({ layout });
      const res = await allTools().find((t) => t.name === 'get_wine_list').handler({ list_id: id }, { user: { id: String(OWNER) }, scopes: ['read'] });
      return JSON.parse(res.content[0].text).data;
    };
    const shown = await read({ showNotes: true });
    expect(shown.show_notes).toBe(true);
    const entries = shown.sections.flatMap((s) => s.entries).filter((e) => 'note' in e);
    expect(Object.fromEntries(entries.map((e) => [lineId(e.wine.wine_id, e.vintage, e.bottle_size), e.note]))).toEqual(NOTES);

    const hidden = await read({});
    expect(hidden.show_notes).toBe(false);
    noNote(JSON.stringify(hidden));
  });

  test("the owner's account export says which of their lists show notes", async () => {
    await WineList.deleteMany({});
    await newList({ layout: { currency: 'EUR', showNotes: true } });
    const exported = await REGISTRY.find((e) => e.model === WineList).exportFragment({ userId: OWNER, cellarIds: [HOME], truncated: {} });
    expect(exported.wineLists.map((l) => l.layout.showNotes)).toEqual([true]);
  });
});
