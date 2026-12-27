/**
 * The JSON body limit in front of POST /api/chat.
 *
 * A question carries the conversation so far. The route accepts ten turns of
 * 2,000 characters, 6,000 characters about the wines and a question of 1,000,
 * which is past the app's 10 kb default: under that default a long conversation
 * answers 413 instead of the next answer.
 *
 * The request carries no token: a body the parser accepts reaches the auth
 * gate (401); a body it refuses never gets that far (413).
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'body-limit-'.repeat(6);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'body-limit-meili-key-0123456789';
process.env.MEILI_URL = 'http://127.0.0.1:1';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const http = require('http');

let server;
let base;

beforeAll(() => {
  const app = require('./app');
  server = http.createServer(app).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
}, 120000);

afterAll(() => {
  if (server) server.close();
});

const ask = (body) => fetch(`${base}/api/chat`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const turns = (count) => Array.from({ length: count }, (_, i) => ({
  role: i % 2 ? 'assistant' : 'user',
  content: '赤'.repeat(2000),
}));

test('the longest conversation the page sends, in a script of three bytes a letter, reaches the route', async () => {
  const res = await ask({ message: '赤'.repeat(1000), history: turns(20), previousWines: '赤'.repeat(6000), cellarIds: [] });
  expect(res.status).toBe(401);
});

test('a body far past any conversation is refused', async () => {
  const res = await ask({ message: 'x', history: turns(60) });
  expect(res.status).toBe(413);
});
