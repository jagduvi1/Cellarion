/**
 * The tasting routers in front of the app's limits.
 *
 * A table of tasters shares one address: twelve phones on one Wi-Fi, each
 * asking every four seconds whether anything moved, pass the app's limit for
 * an address (200 requests in 15 minutes) within the first minute, and the
 * write limit soon after. So both tasting routers are mounted ahead of those
 * limits and count each member and each guest instead (middleware/
 * tastingLimits). Mounted below them, the evening stops for the whole room
 * and no tasting suite notices: they mount the routers on an app of their own.
 *
 * No request carries a token or a guest key: one the app's limiters let
 * through reaches the router's own gate (401), one they stop is answered 429.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'tastings-app-'.repeat(5);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'tastings-app-meili-key-0123456789';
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
const featureFlags = require('./config/featureFlags');
const { LIMITS } = require('./config/tastings');

const TASTING = 'c'.repeat(24);
let server;
let base;

beforeAll(() => {
  // Small budgets, so the test can tell a counted request from one that is not.
  rateLimitsConfig.set({ ...rateLimitsConfig.defaults, api: { max: 30 }, write: { max: 3 } });
  featureFlags.set({ tastings: { state: 'beta' } });
  const app = require('./app');
  server = http.createServer(app).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
}, 120000);

afterAll(() => {
  rateLimitsConfig.set(rateLimitsConfig.defaults);
  featureFlags.set({});
  if (server) server.close();
});

const send = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await res.text();
  return res.status;
};

test('a member\'s polls and scores are counted by neither of the app\'s limits for an address', async () => {
  const statuses = new Set();
  for (let i = 0; i < 40; i++) statuses.add(await send('GET', `/api/tastings/${TASTING}?v=${i}`));
  for (let i = 0; i < 6; i++) statuses.add(await send('PUT', `/api/tastings/${TASTING}/entries/A`, { score: 90 }));
  expect([...statuses]).toEqual([401]);
});

test('nor are a guest\'s', async () => {
  const statuses = new Set();
  for (let i = 0; i < 40; i++) statuses.add(await send('GET', `/api/tasting-guest/${TASTING}?v=${i}`));
  for (let i = 0; i < 6; i++) statuses.add(await send('PUT', `/api/tasting-guest/${TASTING}/entries/A`, { score: 90 }));
  expect([...statuses]).toEqual([401]);
});

test('what they read goes out compressed: with every wine revealed a tasting is ten times as long written out as it is sent', async () => {
  for (const path of [`/api/tastings/${TASTING}`, `/api/tasting-guest/${TASTING}`]) {
    const res = await fetch(`${base}${path}`);
    await res.text();
    // Said of every answer that may be compressed, however short this one is.
    expect([path, res.headers.get('vary')]).toEqual([path, expect.stringContaining('Accept-Encoding')]);
  }
});

test('the app\'s limit still holds for the routes beside them', async () => {
  const statuses = [];
  for (let i = 0; i < 31; i++) statuses.push(await send('GET', '/api/cellars'));
  expect(statuses.at(0)).toBe(401);
  expect(statuses.at(-1)).toBe(429);
  // A group's page is read at home, not by a table on one address: it is among them.
  expect(await send('GET', '/api/tasting-groups')).toBe(429);
  // The page of a write-up is not: it has a limit of its own, and a link that opens nothing.
  expect(await send('GET', '/api/tasting-writeups/x')).toBe(404);
});

test('a write-up as long as one may be gets through in any script', async () => {
  // Three bytes for each character: past the size every other body of a tasting may have.
  expect(await send('PUT', `/api/tastings/${TASTING}/writeup`, { text: '酒'.repeat(LIMITS.writeup), published: true })).toBe(401);
});
