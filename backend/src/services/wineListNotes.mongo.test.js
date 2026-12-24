/**
 * The owner's bottle notes on a wine list (layout.showNotes), from the stored
 * bottles to the answers of the real routes — on a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A published list is read without a sign-in: that only the notes on the list
 * owner's own active bottles in the list's cellar count is in the query, so only
 * a real query over the bottles of several people proves it. The same goes for a
 * list that shows no notes, for a cellar that was handed over, and for what the
 * notes cost.
 *
 * The bottles are written straight into the collection. The one here in the other
 * member's name is not what that member adds through the app: a bottle added to a
 * shared cellar is the cellar owner's (services/bottleOps.addBottle).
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
const [HOME, OTHER_CELLAR, HANDED_OVER] = [oid(), oid(), oid()];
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
    [lineId(BIRCH, 'NV')]: 'Opened last week',
    [lineId(CEDAR, '2016')]: CUT,
  };
  // Never on any list of the owner's, whatever it shows.
  const HIDDEN = ['The other member', 'Drunk already', 'Still on its way', 'In the other cellar', 'Only one of them', 'Opened long ago', 'Handed over'];

  let made = 0;
  /** A published list of the owner's, straight into the collection; returns its id and share token. */
  const newList = async (over = {}) => {
    const shareToken = `token-${++made}`;
    const { insertedId } = await WineList.collection.insertOne({
      cellar: HOME, user: OWNER, name: `Menu ${made}`, language: 'en', structureMode: 'auto', isPublished: true, shareToken,
      autoGrouping: { groupBy: 'type', levels: ['type'], withinGroup: 'name' }, autoGroupEntries: LINES, sections: [],
      layout: { currency: 'EUR' }, branding: {}, __v: 0, ...over,
    });
    return { id: String(insertedId), shareToken };
  };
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
  const noNote = (text) => { for (const note of [...HIDDEN, 'Lovely', 'big table', 'Opened', 'Slow roast']) expect(text).not.toContain(note); };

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
      // Was the owner's; the other member has it now, and the owner stayed on.
      { _id: HANDED_OVER, name: 'Third', user: MEMBER, members: [{ user: OWNER, role: 'editor' }], deletedAt: null },
    ]);
    await WineDefinition.collection.insertMany([
      { _id: ALDER, name: 'Alder', producer: 'Fern Hill', type: 'red', normalizedKey: 'alder' },
      { _id: BIRCH, name: 'Birch', producer: 'Stone Yard', type: 'white', normalizedKey: 'birch' },
      { _id: CEDAR, name: 'Cedar', producer: 'Low Tide', type: 'red', normalizedKey: 'cedar' },
    ]);
    const { vintage: _none, ...noVintage } = bottle(BIRCH, 'NV', 'Opened last week', { createdAt: day(20) });
    await Bottle.collection.insertMany([
      // Two of three bottles say the same, written differently; the third is newer.
      bottle(ALDER, '2019', 'Lovely with lamb'),
      bottle(ALDER, '2019', ' Lovely  with\r\nlamb '),
      bottle(ALDER, '2019', 'Only one of them', { createdAt: day(28) }),
      bottle(ALDER, '2019'),
      bottle(ALDER, '2019', 'The other member says', { user: MEMBER, createdAt: day(29) }),
      bottle(ALDER, '2019', 'The other member says', { user: MEMBER, createdAt: day(29) }),
      bottle(ALDER, '2019', 'The other member says', { user: MEMBER, createdAt: day(29) }),
      ...['drank', 'gifted', 'sold'].map((status) => bottle(ALDER, '2019', 'Drunk already', { status })),
      bottle(ALDER, '2019', 'Still on its way', { status: 'ordered' }),
      ...[1, 2, 3].map(() => bottle(ALDER, '2019', 'In the other cellar', { cellar: OTHER_CELLAR })),
      bottle(ALDER, '2019', 'For the big table', { bottleSize: '1.5L' }),
      // The only note on this line is on a bottle of the other member's.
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
      // The owner is a member of this cellar now, with a bottle of their own in it.
      bottle(ALDER, '2019', 'Handed over', { cellar: HANDED_OVER }),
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
    test('the one most of the owner\'s active bottles of it in this cellar have; a bottle of someone else\'s, a drunk, an ordered and another cellar\'s bottle never count', async () => {
      const wineMap = await loadWineMap(showing());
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
          expect(notesOf(await loadWineMap(showing({ autoGroupEntries: [line(wine, '2018')] })))).toEqual({ [lineId(wine, '2018')]: 'The higher' });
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
    const EXTRA = ['bottles.find', 'cellars.findOne'];
    const ops = (queries) => queries.map((q) => q.op).sort();

    test('nothing for a list that does not show them; two queries for one that does, for 500 lines as for one', async () => {
      const many = Array.from({ length: 500 - LINES.length }, (_, i) => line(oid(), String(1900 + (i % 120))));
      const without = ops(await queriesOf(() => loadWineMap(showing({ layout: { currency: 'EUR' } }))));
      expect(ops(await queriesOf(() => loadWineMap(showing(), { notes: false })))).toEqual(without);
      for (const lines of [LINES.slice(0, 1), [...LINES, ...many]]) {
        expect(ops(await queriesOf(() => loadWineMap(showing({ autoGroupEntries: lines }))))).toEqual([...without, ...EXTRA].sort());
      }
    });

    test('the notes are asked for by whose bottle it is, on the index of owner, cellar and wine', async () => {
      const readsNotes = ({ op, query }) => op === 'bottles.find' && 'notes' in query;
      const queries = [
        ...(await queriesOf(() => loadWineMap(showing()))).filter(readsNotes),
        ...(await queriesOf(() => loadCellarWines(HOME, OWNER))).filter(readsNotes),
      ];
      expect(queries).toHaveLength(2);
      for (const { query } of queries) {
        expect(query).toMatchObject({ user: OWNER, cellar: HOME, status: 'active' });
        const plan = JSON.stringify(await Bottle.collection.find(query).explain());
        expect(plan).toContain('"indexName":"user_1_cellar_1_wineDefinition_1"');
        expect(plan).not.toContain('COLLSCAN');
      }
    });

    test('a cellar that is someone else\'s now is not read at all', async () => {
      const queries = await queriesOf(() => loadWineMap(showing({ cellar: HANDED_OVER })));
      expect(queries.length).toBeGreaterThan(0);
      expect(queries.map((q) => q.op)).not.toContain('bottles.find');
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
      for (const without of [['Alder', '2020'], ['Alder', '2021'], ['Cedar', '2015']]) expect(shown(...without)).toBeUndefined();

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

    test('once the cellar is someone else\'s the list shows no notes, the owner\'s own included', async () => {
      const { id, shareToken } = await newList({ cellar: HANDED_OVER, layout: { currency: 'EUR', showNotes: true } });
      const { status, body, text } = await call('GET', `/public/${shareToken}`);
      expect(status).toBe(200);
      expect(body.sections.flatMap((s) => s.wines)).toHaveLength(LINES.length);
      noNote(text);
      expect(text).not.toContain('fields');
      noNote(await printed([`/public/${shareToken}/pdf`], [`/${id}/preview-pdf`, OWNER]));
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

  describe("the owner's own endpoints", () => {
    const rowsWithNote = (rows) => Object.fromEntries(rows.filter((r) => 'note' in r).map((r) => [lineId(r.wine._id, r.vintage, r.bottleSize), r.note]));

    test('the picker rows and resolvedWines carry the notes, also of a list that does not show them: the preview may', async () => {
      const { status, body: picker, text } = await call('GET', `/cellar-wines?cellar=${HOME}`, { as: OWNER });
      expect(status).toBe(200);
      expect(rowsWithNote(picker)).toEqual(NOTES);
      expect(Object.keys(picker.find((r) => r.vintage === '2020')).sort()).toEqual(['avgPrice', 'bottleSize', 'stock', 'vintage', 'wine']);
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
    const exported = await REGISTRY.find((e) => e.model === WineList).exportFragment({ userId: OWNER, truncated: {} });
    expect(exported.wineLists.map((l) => l.layout.showNotes)).toEqual([true]);
  });
});
