/**
 * The light controller's own routes: GET /api/lights/stream, GET
 * /api/lights/frame, POST /api/lights/status (routes/lightsDevice.js).
 *
 * WHY THIS TEST EXISTS:
 * These routes take a credential that lives on a small board in someone's
 * home. They must take ONLY a light controller's own token and find the
 * controller from it: a signed-in session, a token of another scope, a token
 * whose controller was removed are all refused. The stream must speak exactly
 * what the firmware expects (retry, hello, the current frame, every new frame)
 * and hold one connection for each controller. A status report is checked
 * against the model's limits and keeps only what the protocol names.
 *
 * The real auth chain (middleware/auth.js and the token allowlist), the real
 * in-memory store (services/lightBus) and its event bus; the models are mocked.
 */

process.env.JWT_SECRET = 'lights-device-test-secret-0123456789abcdef';

jest.mock('../services/audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('../services/apiDeprecationNotices', () => ({ markTokenDeprecatedUse: jest.fn(() => Promise.resolve()) }));
jest.mock('../services/lastActive', () => ({ touchLastActive: jest.fn(() => Promise.resolve()) }));
jest.mock('../models/ApiToken', () => {
  const crypto = require('crypto');
  return {
    findOne: jest.fn(),
    updateOne: jest.fn(() => Promise.resolve({})),
    hashToken: (raw) => crypto.createHash('sha256').update(raw).digest('hex'),
    TOKEN_PREFIX: 'cel_',
  };
});
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/LightController', () => ({
  findOne: jest.fn(),
  updateOne: jest.fn(),
  MAX_OUTPUTS: 8,
  MAX_LEDS: 2048,
  OUTPUT_KINDS: ['rgb', 'rgbw'],
  FIRMWARE_MAX: 100,
  MAX_BUDGET_MA: 100000,
}));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const ApiToken = require('../models/ApiToken');
const User = require('../models/User');
const LightController = require('../models/LightController');
const { logger } = require('../services/audit');
const eventBus = require('../services/eventBus');
const lightBus = require('../services/lightBus');
const lightsDeviceRouter = require('./lightsDevice');

const CONTROLLER = 'c'.repeat(24);
const ORPHAN = 'cel_orphan';
const RAW = {
  lights: 'cel_lights',
  limited: 'cel_limited',
  read: 'cel_read',
  climate: 'cel_climate',
  removed: 'cel_removed',
  orphan: ORPHAN,
};
// The tokens the database holds, by raw value. A removed controller's token
// was revoked with it, so the lookup for live tokens does not find it.
const TOKENS = {
  [RAW.lights]: { _id: 'tokLights', scopes: ['lights'] },
  [RAW.limited]: { _id: 'tokLimited', scopes: ['lights'] },
  [RAW.read]: { _id: 'tokRead', scopes: ['read'] },
  [RAW.climate]: { _id: 'tokClimate', scopes: ['climate'] },
  [RAW.orphan]: { _id: 'tokOrphan', scopes: ['lights'] },
};
const CONTROLLERS = {
  tokLights: { _id: CONTROLLER, name: 'Cellar rack', lastSeenAt: null },
  tokLimited: { _id: 'd'.repeat(24), name: 'Hall shelf', lastSeenAt: null },
};
const SESSION = jwt.sign({ id: 'u1', roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' });

let server;
let baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/lights', lightsDeviceRouter);
  // The app's last handler answers what a route let through (app.js).
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => res.status(500).json({ error: 'Internal server error' }));
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => {
  lightBus.closeAll();
  server.closeAllConnections();
  server.close(done);
});

const userDoc = { _id: 'u1', roles: ['user'], deletionScheduledFor: null };
beforeEach(() => {
  jest.clearAllMocks();
  ApiToken.findOne.mockImplementation(async ({ tokenHash }) => {
    const raw = Object.keys(TOKENS).find((r) => ApiToken.hashToken(r) === tokenHash);
    // Used within the hour today: no lastUsedAt write, no daily audit row.
    return raw ? { ...TOKENS[raw], user: 'u1', expiresAt: null, origin: 'personal', lastUsedAt: new Date() } : null;
  });
  User.findById.mockImplementation(() => ({ select: async () => userDoc }));
  LightController.findOne.mockImplementation(async ({ token }) => (CONTROLLERS[token] ? { ...CONTROLLERS[token] } : null));
  LightController.updateOne.mockResolvedValue({ matchedCount: 1 });
});
afterEach(() => lightBus.closeAll());

const auth = (raw) => ({ Authorization: `Bearer ${raw}` });

const call = async (method, path, { headers = {}, body } = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
};

/** Open the stream and collect what arrives on it. */
async function openStream(headers) {
  const ctrl = new AbortController();
  const res = await fetch(`${baseUrl}/api/lights/stream`, { headers, signal: ctrl.signal });
  const blocks = [];
  let ended = false;
  if ((res.headers.get('content-type') || '').startsWith('text/event-stream')) {
    (async () => {
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for await (const chunk of res.body) {
          buffer += decoder.decode(chunk, { stream: true });
          let end;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            blocks.push(buffer.slice(0, end));
            buffer = buffer.slice(end + 2);
          }
        }
      } catch { /* aborted */ }
      ended = true;
    })();
  }
  const events = () => blocks.filter((b) => b.startsWith('event: ')).map((b) => {
    const [eventLine, dataLine] = b.split('\n');
    return { event: eventLine.slice('event: '.length), data: JSON.parse(dataLine.slice('data: '.length)) };
  });
  const until = async (check, what) => {
    for (let i = 0; i < 300; i++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  return { res, blocks, events, until, close: () => ctrl.abort(), isEnded: () => ended };
}

const GREEN = { color: '00FF40', effect: 'pulse', level: 100, leds: [[0, 0, 3]] };

describe('only a light controller\'s own token', () => {
  const routes = [
    ['GET', '/api/lights/frame', undefined],
    ['POST', '/api/lights/status', { firmware: 'x' }],
  ];

  test.each(routes)('%s %s: no credential → 401', async (method, path, body) => {
    expect((await call(method, path, { body })).status).toBe(401);
  });

  test.each(routes)('%s %s: a signed-in session → 403 with its code, no lookup', async (method, path, body) => {
    const res = await call(method, path, { headers: auth(SESSION), body });
    expect([res.status, res.body.code]).toEqual([403, 'lights_device_token_required']);
    expect(LightController.findOne).not.toHaveBeenCalled();
  });

  test.each(routes)('%s %s: a read or climate token is refused by the allowlist → 403', async (method, path, body) => {
    for (const raw of [RAW.read, RAW.climate]) {
      const res = await call(method, path, { headers: auth(raw), body });
      expect([raw, res.status, res.body.error]).toEqual([raw, 403, 'API token scope insufficient for this request']);
    }
    expect(LightController.findOne).not.toHaveBeenCalled();
  });

  test.each(routes)('%s %s: the token of a removed controller (revoked with it) → 401', async (method, path, body) => {
    expect((await call(method, path, { headers: auth(RAW.removed), body })).status).toBe(401);
  });

  test.each(routes)('%s %s: a lights token with no controller → 404 with its code', async (method, path, body) => {
    const res = await call(method, path, { headers: auth(RAW.orphan), body });
    expect([res.status, res.body.code]).toEqual([404, 'lights_controller_not_found']);
    expect(LightController.findOne).toHaveBeenCalledWith({ token: 'tokOrphan' });
  });

  test('the stream refuses the same way, before it opens', async () => {
    expect((await call('GET', '/api/lights/stream')).status).toBe(401);
    const session = await call('GET', '/api/lights/stream', { headers: auth(SESSION) });
    expect([session.status, session.body.code]).toEqual([403, 'lights_device_token_required']);
    expect((await call('GET', '/api/lights/stream', { headers: auth(RAW.read) })).status).toBe(403);
    expect((await call('GET', '/api/lights/stream', { headers: auth(RAW.climate) })).status).toBe(403);
    expect((await call('GET', '/api/lights/stream', { headers: auth(RAW.removed) })).status).toBe(401);
    const orphan = await call('GET', '/api/lights/stream', { headers: auth(RAW.orphan) });
    expect([orphan.status, orphan.body.code]).toEqual([404, 'lights_controller_not_found']);
    expect(lightBus.counts().streams).toBe(0);
  });
});

describe('GET /api/lights/stream', () => {
  test('says hello, sends the current frame, then every new frame, as the firmware reads them', async () => {
    const stream = await openStream(auth(RAW.lights));
    expect(stream.res.status).toBe(200);
    expect(stream.res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    expect(stream.res.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(stream.res.headers.get('x-accel-buffering')).toBe('no');

    await stream.until(() => stream.events().length >= 2, 'hello and the first frame');
    expect(stream.blocks[0]).toBe('retry: 5000');
    expect(stream.events()).toEqual([
      { event: 'hello', data: { protocol: 1, controller: { id: CONTROLLER, name: 'Cellar rack' }, heartbeatS: 25 } },
      { event: 'frame', data: { rev: 0, ttl: 0, layers: [] } },
    ]);
    expect(lightBus.isConnected(CONTROLLER)).toBe(true);
    // Connecting is being seen.
    expect(LightController.updateOne).toHaveBeenCalledWith({ _id: CONTROLLER }, { $set: { lastSeenAt: expect.any(Date) } });

    lightBus.setFrame(CONTROLLER, { layers: [GREEN], ttlS: 30 });
    await stream.until(() => stream.events().length >= 3, 'the new frame');
    expect(stream.events()[2]).toEqual({ event: 'frame', data: { rev: 1, ttl: 30, layers: [GREEN] } });

    stream.close();
    await stream.until(() => !lightBus.isConnected(CONTROLLER), 'the stream to be let go');
  });

  test('a controller that connects while lit gets its frame with the time left', async () => {
    lightBus.setFrame(CONTROLLER, { layers: [GREEN], ttlS: 120 });
    const stream = await openStream(auth(RAW.lights));
    await stream.until(() => stream.events().length >= 2, 'the first frame');
    expect(stream.events()[1].data).toMatchObject({ layers: [GREEN] });
    expect(stream.events()[1].data.ttl).toBeGreaterThan(115);
    stream.close();
    lightBus.dropController(CONTROLLER);
  });

  test('a second connection with the same token ends the first', async () => {
    const first = await openStream(auth(RAW.lights));
    await first.until(() => first.events().length >= 2, 'the first hello');
    const second = await openStream(auth(RAW.lights));
    await second.until(() => second.events().length >= 2, 'the second hello');
    await first.until(() => first.isEnded(), 'the first stream to end');

    lightBus.setFrame(CONTROLLER, { layers: [GREEN], ttlS: 30 });
    await second.until(() => second.events().length >= 3, 'the frame on the second stream');
    expect(lightBus.counts().streams).toBe(1);
    second.close();
    lightBus.dropController(CONTROLLER);
  });

  test('a replaced stream whose device never reads is closed on the server at once, not kept for the device to read', async () => {
    const net = require('net');
    const serverSockets = new Map(); // the client's port → the server's end of it
    const remember = (socket) => serverSockets.set(socket.remotePort, socket);
    server.on('connection', remember);
    const until = async (check, what) => {
      for (let i = 0; i < 200; i++) {
        if (check()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`timed out waiting for ${what}`);
    };
    // A board that sends its request and then reads nothing more.
    const stalledDevice = () => new Promise((resolve) => {
      const socket = net.connect(server.address().port, '127.0.0.1', () => {
        socket.write(`GET /api/lights/stream HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer ${RAW.lights}\r\n\r\n`);
        socket.pause();
        resolve(socket);
      });
    });
    try {
      const first = await stalledDevice();
      await until(() => lightBus.isConnected(CONTROLLER), 'the first stream');
      const firstOnServer = serverSockets.get(first.localPort);
      const second = await stalledDevice();
      // Ended, the first socket would stay open until the device reads (and
      // then for the keep-alive time): destroyed, it closes now.
      await until(() => firstOnServer.destroyed, 'the first stream\'s socket to close on the server');
      expect(serverSockets.get(second.localPort).destroyed).toBe(false);
      expect(lightBus.counts().streams).toBe(1);
      first.destroy();
      second.destroy();
      await until(() => !lightBus.isConnected(CONTROLLER), 'the second stream to be let go');
    } finally {
      server.off('connection', remember);
      lightBus.dropController(CONTROLLER);
    }
  });

  test('revoking the token closes the stream at once', async () => {
    const stream = await openStream(auth(RAW.lights));
    await stream.until(() => stream.events().length >= 2, 'hello');
    eventBus.dropToken('tokLights');
    await stream.until(() => stream.isEnded(), 'the stream to end');
    expect(lightBus.isConnected(CONTROLLER)).toBe(false);
  });

  test('a full server → 429 with Retry-After 60 and its code; nothing is held open', async () => {
    let full = true;
    eventBus.addStreamCounter(() => (full ? eventBus.MAX_STREAMS_GLOBAL : 0));
    const res = await call('GET', '/api/lights/stream', { headers: auth(RAW.lights) });
    full = false;
    expect([res.status, res.headers.get('retry-after'), res.body.code]).toEqual([429, '60', 'lights_streams_full']);
    expect(lightBus.isConnected(CONTROLLER)).toBe(false);
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('GET /api/lights/frame', () => {
  afterEach(() => lightBus.dropController(CONTROLLER));

  test('a dark controller gets the dark frame, never cached', async () => {
    const res = await call('GET', '/api/lights/frame', { headers: auth(RAW.lights) });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ rev: 0, ttl: 0, layers: [] });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  test('ttl counts down: it is the seconds left, rounded up, and dark once it is over', async () => {
    const start = Date.now();
    const now = jest.spyOn(Date, 'now').mockReturnValue(start);
    lightBus.setFrame(CONTROLLER, { layers: [GREEN], ttlS: 30 });
    expect((await call('GET', '/api/lights/frame', { headers: auth(RAW.lights) })).body).toEqual({ rev: 1, ttl: 30, layers: [GREEN] });

    now.mockReturnValue(start + 10_500);
    expect((await call('GET', '/api/lights/frame', { headers: auth(RAW.lights) })).body.ttl).toBe(20);

    now.mockReturnValue(start + 30_000);
    expect((await call('GET', '/api/lights/frame', { headers: auth(RAW.lights) })).body).toMatchObject({ ttl: 0, layers: [] });
    now.mockRestore();
  });

  test('reading the frame counts as being seen, at most every five minutes', async () => {
    CONTROLLERS.tokLights.lastSeenAt = new Date(Date.now() - 60_000);
    await call('GET', '/api/lights/frame', { headers: auth(RAW.lights) });
    expect(LightController.updateOne).not.toHaveBeenCalled();

    CONTROLLERS.tokLights.lastSeenAt = new Date(Date.now() - 6 * 60_000);
    await call('GET', '/api/lights/frame', { headers: auth(RAW.lights) });
    expect(LightController.updateOne).toHaveBeenCalledWith({ _id: CONTROLLER }, { $set: { lastSeenAt: expect.any(Date) } });
    CONTROLLERS.tokLights.lastSeenAt = null;
  });
});

describe('POST /api/lights/status', () => {
  const report = (body, raw = RAW.lights) => call('POST', '/api/lights/status', { headers: auth(raw), body });
  const stored = () => LightController.updateOne.mock.calls[0];

  test('keeps firmware, strips, budget and signal, and when it was seen; ignores what the protocol does not name', async () => {
    const res = await report({
      protocol: 1, firmware: '  1.0.0 ', outputs: [{ leds: 145, kind: 'rgb' }, { leds: 60 }], budgetMa: 500, rssi: -61.4, uptimeS: 5400,
      // Extras a test firmware sends.
      heap: 215000, ip: '192.0.2.10', order: 'GRB',
    });
    expect([res.status, res.body]).toEqual([200, { ok: true }]);
    const [filter, update, options] = stored();
    expect(filter).toEqual({ _id: CONTROLLER });
    expect(update).toEqual({ $set: {
      firmware: '1.0.0', outputs: [{ leds: 145, kind: 'rgb' }, { leds: 60, kind: 'rgb' }], budgetMa: 500, lastRssi: -61, lastSeenAt: expect.any(Date),
    } });
    // The model's own checks run on the update too.
    expect(options).toEqual({ runValidators: true });
  });

  test('a field left out keeps its stored value', async () => {
    await report({ rssi: -70 });
    expect(stored()[1]).toEqual({ $set: { lastRssi: -70, lastSeenAt: expect.any(Date) } });
  });

  test.each([
    ['too many LEDs on all strips together', { outputs: [{ leds: 2000 }, { leds: 49 }] }, 'at most 2048 LEDs'],
    ['nine strips', { outputs: Array.from({ length: 9 }, () => ({ leds: 10 })) }, 'outputs must be'],
    ['a strip of no LEDs', { outputs: [{ leds: 0 }] }, 'outputs must be'],
    ['a strip longer than a controller may drive', { outputs: [{ leds: 2049 }] }, 'outputs must be'],
    ['half an LED', { outputs: [{ leds: 1.5 }] }, 'outputs must be'],
    ['a kind of strip that is not one', { outputs: [{ leds: 10, kind: 'rgbx' }] }, 'outputs must be'],
    ['strips that are not a list', { outputs: { leds: 10 } }, 'outputs must be'],
    ['a negative budget', { budgetMa: -1 }, 'budgetMa'],
    ['a budget in words', { budgetMa: 'lots' }, 'budgetMa'],
    ['a firmware name too long', { firmware: 'v'.repeat(101) }, 'firmware'],
    ['a firmware name that is not text', { firmware: 42 }, 'firmware'],
    ['a signal that is not a number', { rssi: 'weak' }, 'rssi'],
    ['a body that is a list', [{ firmware: 'x' }], 'JSON object'],
  ])('%s → 400 with its code and the problem; nothing stored', async (_, body, text) => {
    const res = await report(body);
    expect([res.status, res.body.code]).toEqual([400, 'lights_status_invalid']);
    expect(res.body.problems.some((p) => p.includes(text))).toBe(true);
    expect(LightController.updateOne).not.toHaveBeenCalled();
  });

  test('what the model refuses is a 400 with the model\'s words, never a 500', async () => {
    const err = new Error('Validation failed');
    err.name = 'ValidationError';
    err.errors = { outputs: { message: 'A controller has at most 2048 LEDs on all outputs together' } };
    LightController.updateOne.mockRejectedValueOnce(err);
    const res = await report({ outputs: [{ leds: 10 }] });
    expect([res.status, res.body.code, res.body.problems]).toEqual([400, 'lights_status_invalid', ['A controller has at most 2048 LEDs on all outputs together']]);
  });

  test('a controller removed while its report was on the way → 404', async () => {
    LightController.updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    const res = await report({ rssi: -70 });
    expect([res.status, res.body.code]).toEqual([404, 'lights_controller_not_found']);
  });

  test('a database failure is a 500, not an answer that reads as kept', async () => {
    LightController.updateOne.mockRejectedValueOnce(new Error('database away'));
    const res = await report({ rssi: -70 });
    expect(res.status).toBe(500);
  });

  test('each controller has its own limit: the 31st report in 15 minutes → 429, the others are not slowed', async () => {
    for (let i = 0; i < 30; i++) expect((await report({ rssi: -70 }, RAW.limited)).status).toBe(200);
    expect((await report({ rssi: -70 }, RAW.limited)).status).toBe(429);
    expect((await report({ rssi: -70 })).status).toBe(200);
  });
});

test('parseStatus keeps a null budget and signal as "not known"', () => {
  const { parseStatus } = lightsDeviceRouter;
  expect(parseStatus({ budgetMa: null, rssi: null, firmware: null })).toEqual({ set: { budgetMa: null, lastRssi: null, firmware: '' }, problems: [] });
});
