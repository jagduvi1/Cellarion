/**
 * A cellar's light scenes in front of the app's limits and body parser.
 *
 * The rack view sends its scene again on every change of its search or its
 * "Color by": tens of requests in one sitting, none of which stores
 * anything. Counted against the app's limits for each address (200 requests,
 * 60 writes in 15 minutes) the lights would stop following the screen. So a
 * scene is counted by neither and has limits of its own
 * (routes/cellarLights.js). A scene naming 500 bottles, the most a search may
 * send, gets past the body parser. Reading what a cellar's lights can do is
 * an ordinary read.
 *
 * No request carries a token: one the limiters let through reaches the auth
 * gate (401), one they stop is answered 429.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'light-scene-'.repeat(5);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'light-scene-meili-key-0123456789';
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

const CELLAR = 'c'.repeat(24);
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
  const res = await fetch(`${base}/api/cellars/${CELLAR}/lights${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await res.text();
  return res.status;
};

test('scenes are counted by neither of the app\'s limits for an address', async () => {
  const statuses = new Set();
  for (let i = 0; i < 40; i++) statuses.add(await send('POST', '/scene', { scene: 'lens', lens: i % 2 ? 'type' : 'age' }));
  expect([...statuses]).toEqual([401]);
});

test('a scene with the 500 bottles a search may send gets past the body parser', async () => {
  const bottles = Array.from({ length: 500 }, (_, i) => i.toString(16).padStart(24, '0'));
  const body = { scene: 'lens', lens: 'type', bottles };
  expect(JSON.stringify(body).length).toBeGreaterThan(10 * 1024);
  expect(await send('POST', '/scene', body)).toBe(401);
});

test('reading a cellar\'s lights is a request like any other', async () => {
  const statuses = [];
  for (let i = 0; i < 31; i++) statuses.push(await send('GET', ''));
  expect(statuses.at(0)).toBe(401);
  expect(statuses.at(-1)).toBe(429);
});
