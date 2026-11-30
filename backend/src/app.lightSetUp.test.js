/**
 * The light-map set-up in front of the app's limits and body parser.
 *
 * Setting up a rack's lights sends a probe for every move of the slider and
 * every place of the walk-through: a few hundred requests in one sitting,
 * none of which stores anything. Counted against the app's limits for each
 * address (200 requests, 60 writes in 15 minutes) the set-up would stop
 * halfway. So the probe is counted by neither and has limits of its own
 * (routes/rackLightMap.js); the guess of the rows is a read sent as a POST,
 * counted as a request and not as a write; saving the map is a write like any
 * other. A draft for the largest rack gets past the body parser.
 *
 * No request carries a token: one the limiters let through reaches the auth
 * gate (401), one they stop is answered 429.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'light-set-up-'.repeat(5);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'light-set-up-meili-key-0123456789';
process.env.MEILI_URL = 'http://127.0.0.1:1';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const http = require('http');
const rateLimitsConfig = require('./config/rateLimits');

const RACK = 'a'.repeat(24);
let server;
let base;

beforeAll(() => {
  // Small budgets, so the test can tell a counted request from one that is not.
  rateLimitsConfig.set({ ...rateLimitsConfig.defaults, api: { max: 30 }, write: { max: 3 } });
  const app = require('./app');
  server = http.createServer(app).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
}, 120000);

afterAll(() => {
  rateLimitsConfig.set(rateLimitsConfig.defaults);
  if (server) server.close();
});

const send = async (method, path, body) => {
  const res = await fetch(`${base}/api/racks/${RACK}/light-map${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await res.text();
  return res.status;
};

test('probes are counted by neither of the app\'s limits for an address', async () => {
  const statuses = new Set();
  for (let i = 0; i < 40; i++) statuses.add(await send('POST', '/probe', { controllerId: 'b'.repeat(24), led: i }));
  expect([...statuses]).toEqual([401]);
});

test('guesses are requests, not writes', async () => {
  const statuses = new Set();
  for (let i = 0; i < 10; i++) statuses.add(await send('POST', '/suggest', { marked: [] }));
  expect([...statuses]).toEqual([401]);
});

test('a draft for the largest rack gets past the body parser; saving is a write like any other', async () => {
  // A 20 × 20 rack with every place nudged, the largest draft the route
  // takes: about the size of the app's 10 kB default, with room to spare.
  const draft = {
    controllerId: 'b'.repeat(24),
    output: 0,
    ledsPerPlace: 1,
    rows: Array.from({ length: 20 }, (_, i) => ({ row: i + 1, ledFirst: 2040 - 100 * i, ledLast: 1950 - 100 * i })),
    nudges: Array.from({ length: 400 }, (_, i) => ({ place: i + 1, by: -20 })),
  };
  expect(JSON.stringify(draft).length).toBeGreaterThan(9900);
  expect(await send('PUT', '', draft)).toBe(401);
  expect(await send('PUT', '', draft)).toBe(401);
  expect(await send('DELETE', '')).toBe(401);
  expect(await send('PUT', '', draft)).toBe(429);
});
