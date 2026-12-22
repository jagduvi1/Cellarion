/**
 * POST /api/bottles/import/confirm adds one reviewed import once — against a
 * REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A large confirm can outlast the 120 s the app and the proxy wait for its
 * answer. The server goes on adding the bottles, the page says there was no
 * answer, and pressing Import again sent the same review a second time: every
 * bottle was added twice. The claim on the review's import key (and on its
 * saved draft) is an atomic write, so only a real database shows that two
 * sends racing each other add the bottles once (services/importConfirmClaim).
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_import_once`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'import-confirm-once-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'import-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';
delete process.env.ANTHROPIC_API_KEY;

// The Meilisearch client is ESM-only (Jest cannot load it).
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));
// A failure before the first bottle, and one after the bottles, on demand.
let mockFailBeforeRows = false;
let mockFailAfterRows = false;
jest.mock('../services/importRacks', () => {
  const real = jest.requireActual('../services/importRacks');
  return {
    ...real,
    createImportRacks: async (args) => {
      if (mockFailBeforeRows) { mockFailBeforeRows = false; throw new Error('failure before the first bottle'); }
      return real.createImportRacks(args);
    },
  };
});
jest.mock('../services/importPhotos', () => ({
  queueImportPhotos: () => {
    if (mockFailAfterRows) { mockFailAfterRows = false; throw new Error('failure after the bottles'); }
    return { queued: 0, notQueued: 0 };
  },
}));

const mongoose = require('mongoose');
const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');

jest.setTimeout(90000);

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_import_once'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('routes/import.confirmOnce.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('an import confirm adds its bottles once (real MongoDB)', () => {
  let server; let base; let Bottle; let ImportSession; let IdempotencyRecord;
  const oid = () => new mongoose.Types.ObjectId();
  const USER = oid();
  const CELLAR = oid();
  const WINE = oid();
  const token = jwt.sign({ id: String(USER), roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
  let keySeq = 0;
  const newKey = () => `importkey${String(++keySeq).padStart(8, '0')}abcdef`;

  // Three bottles of one registry wine, as the review screen sends them.
  const ITEMS = [2015, 2016, 2017].map((vintage) => ({ wineDefinition: String(WINE), vintage: String(vintage) }));

  const confirm = async (extra) => {
    const res = await fetch(`${base}/api/bottles/import/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ cellarId: String(CELLAR), items: ITEMS, ...extra }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const bottles = () => Bottle.countDocuments({ cellar: CELLAR });
  const draft = () => ImportSession.create({ cellar: CELLAR, user: USER, fileName: 'cellar.csv', results: [{ index: 0 }] });

  beforeAll(async () => {
    expect(new URL(URI).pathname).toBe('/cellarion_contract_import_once');
    await mongoose.connect(URI);
    await mongoose.connection.dropDatabase();
    Bottle = require('../models/Bottle');
    ImportSession = require('../models/ImportSession');
    IdempotencyRecord = require('../models/IdempotencyRecord');
    await IdempotencyRecord.syncIndexes();
    const db = mongoose.connection;
    await db.collection('users').insertOne({ _id: USER, username: 'importer', email: 'importer@example.invalid' });
    await db.collection('cellars').insertOne({ _id: CELLAR, user: USER, name: 'Cellar', members: [], deletedAt: null });
    await db.collection('winedefinitions').insertOne({ _id: WINE, name: 'Barolo Bussia', producer: 'Cantina Esempio', normalizedKey: 'barolo bussia:cantina esempio' });

    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use('/api/bottles/import', require('./import'));
    server = http.createServer(app).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  });

  beforeEach(async () => {
    await Bottle.deleteMany({});
    await ImportSession.deleteMany({});
  });

  afterAll(async () => {
    if (server) { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  test('the same review sent again after it finished is refused, and adds no bottle', async () => {
    const importKey = newKey();
    const first = await confirm({ importKey });
    expect(first.status).toBe(200);
    expect(first.body.created).toBe(3);

    const again = await confirm({ importKey });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('import_already_done');
    expect(await bottles()).toBe(3);
  });

  test('two sends of the same review racing each other add the bottles once', async () => {
    const importKey = newKey();
    const answers = await Promise.all([confirm({ importKey }), confirm({ importKey })]);
    const ok = answers.filter((a) => a.status === 200);
    const refused = answers.filter((a) => a.status === 409);
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(['import_already_started', 'import_already_done']).toContain(refused[0].body.code);
    expect(await bottles()).toBe(3);
  });

  test('a send while the first is still running is told it already started', async () => {
    const importKey = newKey();
    // What the first send leaves while it runs: its claim, with no outcome yet.
    await IdempotencyRecord.create({ user: USER, key: importKey, method: 'POST', path: '/api/bottles/import/confirm' });
    const again = await confirm({ importKey });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('import_already_started');
    expect(await bottles()).toBe(0);
  });

  test('the draft it imported keeps none of the file and cannot be resumed', async () => {
    const session = await draft();
    const first = await confirm({ importKey: newKey(), sessionId: String(session._id) });
    expect(first.status).toBe(200);
    const marker = await ImportSession.findById(session._id).lean();
    expect(Object.keys(marker).sort()).toEqual(['__v', '_id', 'cellar', 'createdAt', 'status', 'updatedAt', 'user']);
    expect(marker.status).toBe('imported');
  });

  test('a second tab on the same draft, sending after the first finished, is told it is done', async () => {
    const session = await draft();
    const first = await confirm({ importKey: newKey(), sessionId: String(session._id) });
    expect(first.status).toBe(200);
    // The other tab made its own key when it loaded the draft.
    const importKey = newKey();
    const other = await confirm({ importKey, sessionId: String(session._id) });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('import_already_done');
    expect(await bottles()).toBe(3);
    expect(await IdempotencyRecord.exists({ user: USER, key: importKey })).toBeNull();
  });

  test('a draft whose import failed part-way keeps none of the file and refuses a later send', async () => {
    const session = await draft();
    mockFailAfterRows = true;
    expect((await confirm({ importKey: newKey(), sessionId: String(session._id) })).status).toBe(500);
    const marker = await ImportSession.findById(session._id).lean();
    expect(marker).toMatchObject({ status: 'importing' });
    expect(marker.results).toBeUndefined();
    const other = await confirm({ importKey: newKey(), sessionId: String(session._id) });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('import_already_started');
    expect(await bottles()).toBe(3);
  });

  test('a draft another send has claimed is refused, whatever key comes with it', async () => {
    const session = await draft();
    await ImportSession.updateOne({ _id: session._id }, { $set: { status: 'importing' } });
    const importKey = newKey();
    const again = await confirm({ importKey, sessionId: String(session._id) });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('import_already_started');
    expect(await bottles()).toBe(0);
    // Refused without running: the key is free again.
    expect(await IdempotencyRecord.exists({ user: USER, key: importKey })).toBeNull();
  });

  test('a draft that is gone is no reason to refuse: the key still guards the send', async () => {
    const first = await confirm({ importKey: newKey(), sessionId: String(oid()) });
    expect(first.status).toBe(200);
    expect(await bottles()).toBe(3);
  });

  test('a failure before the first bottle frees the key and the draft: the same review may be sent again', async () => {
    const session = await draft();
    const importKey = newKey();
    mockFailBeforeRows = true;
    const failed = await confirm({ importKey, sessionId: String(session._id) });
    expect(failed.status).toBe(500);
    expect(await bottles()).toBe(0);
    expect(await ImportSession.findById(session._id).lean()).toMatchObject({ status: 'draft' });

    const retry = await confirm({ importKey, sessionId: String(session._id) });
    expect(retry.status).toBe(200);
    expect(await bottles()).toBe(3);
  });

  test('a failure after the bottles keeps the claim: a resend is refused instead of adding them again', async () => {
    const importKey = newKey();
    mockFailAfterRows = true;
    const failed = await confirm({ importKey });
    expect(failed.status).toBe(500);
    expect(await bottles()).toBe(3);

    const again = await confirm({ importKey });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('import_already_started');
    expect(await bottles()).toBe(3);
  });

  test('a send with neither key nor draft still imports, as older clients do', async () => {
    const res = await confirm({});
    expect(res.status).toBe(200);
    expect(await bottles()).toBe(3);
  });

  test('an import key of the wrong shape is refused before anything is written', async () => {
    const res = await confirm({ importKey: 'short' });
    expect(res.status).toBe(400);
    expect(await bottles()).toBe(0);
  });

  test('a key or a draft sent as an object is refused before any query sees it', async () => {
    for (const body of [{ importKey: { $ne: null } }, { sessionId: { $ne: null } }, { sessionId: ['x'] }]) {
      const res = await confirm(body);
      expect([body, res.status]).toEqual([body, 400]);
    }
    expect(await bottles()).toBe(0);
  });
});
