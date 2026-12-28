/**
 * tastingLimits — what one person may send in a window.
 *
 * A host types in what the tasters on paper wrote, a request for each score:
 * one person's requests, but a whole table's entries. Pins that these come
 * out of a budget of their own, large enough for a club that scores on paper,
 * so the host can still score, reveal and close; that this budget ends too;
 * and that nothing else can be sent out of it.
 */
const express = require('express');
const http = require('http');

jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
const { logAudit } = require('../services/audit');
const { getClientIp } = require('../utils/clientIp');
const { personLimiters } = require('./tastingLimits');
const { RATE } = require('../config/tastings');

let server;
let base;
beforeAll((done) => {
  const app = express();
  const who = (req) => req.headers['x-person'];
  const member = express.Router();
  member.use(personLimiters(who, { paper: true }));
  const guest = express.Router();
  // As routes/tastingGuest.js does for a key that is a guest's.
  guest.use((req, res, next) => { req.guest = { guestKeyHash: who(req) }; next(); });
  guest.use(personLimiters(who));
  for (const router of [member, guest]) router.use((req, res) => res.json({ ok: true }));
  app.use('/member', member);
  app.use('/guest', guest);
  server = http.createServer(app).listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });

const send = async (person, method, path) => {
  const res = await fetch(base + path, { method, headers: { 'x-person': person } });
  await res.arrayBuffer();
  return res.status;
};
/** How many of `n` requests get through, sent a few at a time. */
const through = async (n, ...request) => {
  let ok = 0;
  for (let sent = 0; sent < n; sent += 50) {
    const statuses = await Promise.all(Array.from({ length: Math.min(50, n - sent) }, () => send(...request)));
    ok += statuses.filter((status) => status === 200).length;
  }
  return ok;
};

test('a table of 40 on paper with 12 wines is typed in within one window, and the host can still score, reveal and close', async () => {
  const cells = 40 * 12;
  expect(await through(cells, 'host', 'PUT', '/member/t1/entries/A?for=olga')).toBe(cells);
  expect(await send('host', 'PUT', '/member/t1/entries/A')).toBe(200);
  expect(await send('host', 'POST', '/member/t1/reveal')).toBe(200);
  // Nor does the host's own scoring take from what is left for the sheets.
  expect(await through(RATE.writesPerPerson + 5, 'host', 'PUT', '/member/t1/entries/B')).toBe(RATE.writesPerPerson - 2);
  expect(await send('host', 'PUT', '/member/t1/entries/B?for=olga')).toBe(200);
});

test('the order of a flight typed in for a taster on paper comes out of the sheets\' budget, and the host\'s own out of the host\'s', async () => {
  expect(await through(RATE.writesPerPerson + 5, 'ranker', 'PUT', '/member/t1/ranking?for=olga')).toBe(RATE.writesPerPerson + 5);
  expect(await through(RATE.writesPerPerson + 5, 'ranker', 'PUT', '/member/t1/ranking')).toBe(RATE.writesPerPerson);
  expect(await send('ranker', 'PUT', '/member/t1/ranking?for=olga')).toBe(200);
});

test('what is typed in for others has an end too', async () => {
  expect(await through(RATE.paperWritesPerHost + 5, 'flood', 'PUT', '/member/t1/entries/A?for=olga')).toBe(RATE.paperWritesPerHost);
});

test('a guest who sends too much is written down without the address and the browser they sent it from; a member with both', async () => {
  const rowFor = async (person, path) => {
    logAudit.mockClear();
    await through(RATE.writesPerPerson + 1, person, 'POST', path);
    const [[req, action, , detail]] = logAudit.mock.calls;
    return [action, detail.limiter, Boolean(getClientIp(req)), Boolean(req.headers['user-agent'])];
  };
  expect(await rowFor('a stormy guest', '/guest/t1/entries/A')).toEqual(['system.rate_limit_exceeded', 'tastingWrites', false, false]);
  expect(await rowFor('a stormy member', '/member/t1/reveal')).toEqual(['system.rate_limit_exceeded', 'tastingWrites', true, true]);
});

test('only such an entry comes out of that budget: no other request does, and none of a guest\'s', async () => {
  for (const [person, method, path] of [
    ['sneaky', 'POST', '/member/t1/reveal?for=olga'],
    ['sneakier', 'PUT', '/member/t1/wines?for=olga'],
    ['guest', 'PUT', '/guest/t1/entries/A?for=olga'],
    ['ranking guest', 'PUT', '/guest/t1/ranking?for=olga'],
  ]) {
    expect([path, await through(RATE.writesPerPerson + 5, person, method, path)]).toEqual([path, RATE.writesPerPerson]);
  }
});
