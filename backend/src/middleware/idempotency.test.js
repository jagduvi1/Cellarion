/**
 * Idempotent writes — a write resent with the same Idempotency-Key is applied
 * once; the repeat gets the first answer back. The offline queue depends on
 * this: in a dead zone the request often arrives while the reply doesn't, and
 * the queue sends it again.
 */
const express = require('express');
const http = require('http');
const rateLimit = require('express-rate-limit');

// In-memory stand-in for the model, enforcing the unique (user, key) index.
const mockRows = new Map();
const mockKeyOf = (q) => `${q.user}|${q.key}`;
jest.mock('../models/IdempotencyRecord', () => ({
  create: jest.fn(async (doc) => {
    const k = mockKeyOf(doc);
    if (mockRows.has(k)) { const e = new Error('dup'); e.code = 11000; throw e; }
    const row = { _id: k, status: null, body: null, createdAt: new Date(), ...doc };
    mockRows.set(k, row);
    return row;
  }),
  findOne: jest.fn((q) => ({ lean: async () => (mockRows.has(mockKeyOf(q)) ? { ...mockRows.get(mockKeyOf(q)) } : null) })),
  updateOne: jest.fn(async ({ _id }, { $set }) => { if (mockRows.has(_id)) Object.assign(mockRows.get(_id), $set); }),
  deleteOne: jest.fn(async ({ _id, status }) => {
    const r = mockRows.get(_id);
    if (r && (status === undefined || r.status === status)) mockRows.delete(_id);
  }),
}));

jest.mock('../services/audit', () => ({ logger: { warn: jest.fn() } }));

const IdempotencyRecord = require('../models/IdempotencyRecord');
const { logger } = require('../services/audit');
const { idempotency, keepStatusOnly, releaseKey, STALE_MS } = require('./idempotency');

let applied;
let server;
let base;
let failNext;
let limitNext;
let slow;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  // Like the real app (app.js mounts API rate limiters ahead of every router);
  // generous enough never to trip in these tests.
  app.use(rateLimit({ windowMs: 60 * 1000, max: 10000, standardHeaders: false, legacyHeaders: false }));
  // X-Test-Token plays a member's own script, X-Test-AddOn an add-on by its client id.
  app.use((req, _res, next) => {
    req.user = { id: req.get('X-Test-User') || 'u1' };
    const [token, clientId] = [req.get('X-Test-Token'), req.get('X-Test-AddOn')];
    if (token || clientId) req.apiToken = { id: token || 't-addon', scopes: [], ...(clientId ? { addOn: { clientId, name: 'Planner' } } : {}) };
    next();
  });
  app.use(idempotency);
  app.post('/api/bottles/:id/consume', async (req, res) => {
    if (slow) await slow;
    if (failNext) { failNext = false; return res.status(500).json({ error: 'boom' }); }
    if (limitNext) { limitNext = false; return res.status(429).json({ error: 'Not now', code: 'new_wine_limit' }); }
    applied++;
    res.json({ bottle: { _id: req.params.id, status: 'drank', n: applied } });
  });
  app.put('/api/racks/:id/slots/:pos', (req, res) => { applied++; res.status(409).json({ error: 'Slot taken' }); });
  // An add that answers "did you mean?" until the caller names the wine.
  app.post('/api/bottles', async (req, res) => {
    if (!req.body.wineDefinition) {
      await releaseKey(req);
      return res.json({ candidates: [{ wine: { _id: 'w1' }, score: 0.9 }] });
    }
    applied++;
    res.status(201).json({ bottle: { _id: `b${applied}` } });
  });
  // An answer that draws current data: sent whole, kept as its status alone.
  app.post('/api/racks/:id/slots/:pos/move', (req, res) => {
    applied++;
    keepStatusOnly(req);
    res.json({ rack: { _id: req.params.id, slots: DRAWN_SLOTS } });
  });
  app.get('/api/bottles/:id', (req, res) => res.json({ ok: true }));
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => { mockRows.clear(); applied = 0; failNext = false; limitNext = false; slow = null; });

const KEY = 'a1b2c3d4e5f6a7b8c9d0e1f2';
const DRAWN_SLOTS = Array.from({ length: 40 }, (_, i) => ({ position: i + 1, bottle: { _id: `b${i}`, wineDefinition: { name: `Wine ${i}` } } }));
const send = (path, { key = KEY, method = 'POST', user, token, addOn, body = {} } = {}) => fetch(`${base}${path}`, {
  method,
  headers: {
    'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}), ...(user ? { 'X-Test-User': user } : {}),
    ...(token ? { 'X-Test-Token': token } : {}), ...(addOn ? { 'X-Test-AddOn': addOn } : {}),
  },
  body: method === 'GET' ? undefined : JSON.stringify(body),
});
const flush = () => new Promise((r) => setTimeout(r, 20));

test('a repeat gets the first answer back and the write runs once', async () => {
  const a = await send('/api/bottles/b1/consume');
  await flush();
  const b = await send('/api/bottles/b1/consume');
  expect(a.status).toBe(200);
  expect(b.status).toBe(200);
  expect(await b.json()).toEqual({ bottle: { _id: 'b1', status: 'drank', n: 1 } });
  expect(b.headers.get('idempotent-replayed')).toBe('true');
  expect(applied).toBe(1);
});

test('a rejected write replays its rejection (4xx is an outcome)', async () => {
  await send('/api/racks/r1/slots/3', { method: 'PUT' });
  await flush();
  const again = await send('/api/racks/r1/slots/3', { method: 'PUT' });
  expect(again.status).toBe(409);
  expect(await again.json()).toEqual({ error: 'Slot taken' });
  expect(applied).toBe(1);
});

test('a 5xx is not stored: the retry runs for real', async () => {
  failNext = true;
  expect((await send('/api/bottles/b1/consume')).status).toBe(500);
  await flush();
  const retry = await send('/api/bottles/b1/consume');
  expect(retry.status).toBe(200);
  expect(retry.headers.get('idempotent-replayed')).toBeNull();
  expect(applied).toBe(1);
});

test('a 429 is not stored: the same request later runs for real', async () => {
  limitNext = true;
  expect((await send('/api/bottles/b1/consume')).status).toBe(429);
  await flush();
  const later = await send('/api/bottles/b1/consume');
  expect(later.status).toBe(200);
  expect(later.headers.get('idempotent-replayed')).toBeNull();
  expect(applied).toBe(1);
});

test('a repeat while the first is still running is told to retry', async () => {
  let release;
  slow = new Promise((r) => { release = r; });
  const first = send('/api/bottles/b1/consume');
  await flush();
  const second = await send('/api/bottles/b1/consume');
  expect(second.status).toBe(409);
  expect(second.headers.get('retry-after')).toBe('2');
  release();
  expect((await first).status).toBe(200);
  expect(applied).toBe(1);
});

test('an abandoned in-progress record is freed after STALE_MS', async () => {
  mockRows.set(`u1|${KEY}`, { _id: `u1|${KEY}`, user: 'u1', key: KEY, method: 'POST', path: '/api/bottles/b1/consume', status: null, createdAt: new Date(Date.now() - STALE_MS - 1000) });
  const res = await send('/api/bottles/b1/consume');
  expect(res.status).toBe(200);
  expect(applied).toBe(1);
});

test('the same key for a different request is refused', async () => {
  await send('/api/bottles/b1/consume');
  await flush();
  const other = await send('/api/bottles/b2/consume');
  expect(other.status).toBe(422);
  expect(applied).toBe(1);
});

test('the same key with another body is refused, never answered with the first request', async () => {
  await send('/api/bottles/b1/consume', { body: { reason: 'drank' } });
  await flush();
  // The same JSON again (another spacing of it parses the same) is a repeat.
  const again = await fetch(`${base}/api/bottles/b1/consume`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': KEY }, body: '{ "reason" : "drank" }',
  });
  expect(again.headers.get('idempotent-replayed')).toBe('true');
  const other = await send('/api/bottles/b1/consume', { body: { reason: 'gifted' } });
  expect(other.status).toBe(422);
  expect(applied).toBe(1);
});

test('a record kept before fingerprints is matched on method and path alone', async () => {
  mockRows.set(`u1|${KEY}`, { _id: `u1|${KEY}`, user: 'u1', key: KEY, method: 'POST', path: '/api/bottles/b1/consume', status: 200, body: { kept: true }, createdAt: new Date() });
  const res = await send('/api/bottles/b1/consume', { body: { reason: 'gifted' } });
  expect(await res.json()).toEqual({ kept: true });
  expect(applied).toBe(0);
});

test('a released answer is not kept: the completed request runs under the same key', async () => {
  const asked = await send('/api/bottles', { body: { cellar: 'c1', newWine: { name: 'A' } } });
  expect((await asked.json()).candidates).toHaveLength(1);
  // Freed before the answer left: no wait needed.
  expect(mockRows.size).toBe(0);
  const chosen = await send('/api/bottles', { body: { cellar: 'c1', wineDefinition: 'w1' } });
  expect(chosen.status).toBe(201);
  expect(chosen.headers.get('idempotent-replayed')).toBeNull();
  await flush();
  // …and that one is kept as usual.
  const repeat = await send('/api/bottles', { body: { cellar: 'c1', wineDefinition: 'w1' } });
  expect(repeat.headers.get('idempotent-replayed')).toBe('true');
  expect(applied).toBe(1);
});

test('keys are per user: another account never sees the stored answer', async () => {
  await send('/api/bottles/b1/consume');
  await flush();
  const theirs = await send('/api/bottles/b1/consume', { user: 'u2' });
  expect(theirs.headers.get('idempotent-replayed')).toBeNull();
  expect(applied).toBe(2);
});

test('an add-on has keys of its own: it is not answered with what the member\'s app, script or other add-on did', async () => {
  const senders = [{}, { addOn: 'addon_1' }, { addOn: 'addon_2' }];
  for (const [i, from] of senders.entries()) {
    const res = await send('/api/bottles/b1/consume', from);
    expect([from, res.headers.get('idempotent-replayed'), (await res.json()).bottle.n]).toEqual([from, null, i + 1]);
  }
  await flush();
  // Another request under the same key is no fault of the one that never used it.
  expect((await send('/api/bottles/b2/consume', { addOn: 'addon_3' })).status).toBe(200);
  expect(applied).toBe(4);
  // Each still gets its own answer back; the second token of an add-on too.
  for (const [i, from] of senders.entries()) {
    const again = await send('/api/bottles/b1/consume', { ...from, ...(from.addOn ? { token: 't-other-phone' } : {}) });
    expect([from, again.headers.get('idempotent-replayed'), (await again.json()).bottle.n]).toEqual([from, 'true', i + 1]);
  }
  expect(applied).toBe(4);
});

test('the app and the member\'s own scripts go on sharing one ledger', async () => {
  await send('/api/bottles/b1/consume');
  await flush();
  expect((await send('/api/bottles/b1/consume', { token: 't-script' })).headers.get('idempotent-replayed')).toBe('true');
  expect([...mockRows.keys()]).toEqual([`u1|${KEY}`]);
});

test('without the header, and for GET, nothing changes', async () => {
  await send('/api/bottles/b1/consume', { key: null });
  await send('/api/bottles/b1/consume', { key: null });
  expect(applied).toBe(2);
  expect((await send('/api/bottles/b1', { method: 'GET' })).status).toBe(200);
  expect(mockRows.size).toBe(0);
});

test('a malformed key is refused', async () => {
  expect((await send('/api/bottles/b1/consume', { key: 'short' })).status).toBe(400);
  expect((await send('/api/bottles/b1/consume', { key: 'x'.repeat(20) + '/..' })).status).toBe(400);
  expect(applied).toBe(0);
});

test('an answer marked status-only is sent whole, kept as its status, and a repeat is told it was applied', async () => {
  const first = await send('/api/racks/r1/slots/3/move');
  expect(first.status).toBe(200);
  expect((await first.json()).rack.slots).toHaveLength(40);
  await flush();
  expect(mockRows.get(`u1|${KEY}`)).toMatchObject({ status: 200, body: { replayed: true } });

  const again = await send('/api/racks/r1/slots/3/move');
  expect(again.status).toBe(200);
  expect(again.headers.get('idempotent-replayed')).toBe('true');
  expect(await again.json()).toEqual({ replayed: true });
  expect(applied).toBe(1);
});

test('an answer that is not marked is kept whole, whatever a neighbouring request marked', async () => {
  await send('/api/racks/r1/slots/3/move');
  await send('/api/bottles/b1/consume', { key: 'f'.repeat(24) });
  await flush();
  expect(mockRows.get(`u1|${'f'.repeat(24)}`).body).toEqual({ bottle: { _id: 'b1', status: 'drank', n: 2 } });
});

test('a ledger write that fails is logged and the request still answers', async () => {
  IdempotencyRecord.updateOne.mockRejectedValueOnce(new Error('mongo is away'));
  const res = await send('/api/bottles/b1/consume');
  expect(res.status).toBe(200);
  await flush();
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ err: expect.any(Error), recordId: `u1|${KEY}` }),
    expect.stringContaining('storing the outcome'),
  );
});
