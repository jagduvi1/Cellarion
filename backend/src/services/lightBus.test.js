/**
 * services/lightBus — the frames and streams of light controllers.
 *
 * WHY THIS TEST EXISTS:
 * The store holds live sockets and timers in module state. A controller must
 * never hold two streams (the second is the device reconnecting, the first a
 * half-dead connection), a frame must end by itself even when nobody asks, a
 * stream must close the moment its controller, token or owner's sessions end,
 * and the light streams must not let the process pass its stream budget.
 */

jest.mock('./audit', () => ({ logger: { warn: jest.fn() } }));

const mockRes = () => ({
  written: [],
  destroyed: false,
  writableEnded: false,
  write(text) { this.written.push(text); },
  end() { this.writableEnded = true; },
});

// The frames a stream received, parsed.
const framesOf = (res) => res.written
  .filter((text) => text.startsWith('event: frame\n'))
  .map((text) => JSON.parse(text.slice('event: frame\ndata: '.length)));

const GREEN = { color: '00FF40', effect: 'pulse', level: 100, leds: [[0, 0, 3]] };

let lightBus;
let eventBus;
let logger;
beforeEach(() => {
  jest.resetModules(); // fresh module state: the store is a singleton
  jest.useFakeTimers();
  eventBus = require('./eventBus');
  lightBus = require('./lightBus');
  ({ logger } = require('./audit'));
});
afterEach(() => {
  lightBus.closeAll();
  jest.useRealTimers();
});

const attach = (controllerId, res, { userId = 'u1', tokenId = `tok-${controllerId}` } = {}) =>
  lightBus.attach({ controllerId, userId, tokenId }, res);

describe('frames', () => {
  test('a controller that was never lit is dark', () => {
    expect(lightBus.getFrame('c1')).toEqual({ rev: 0, ttl: 0, layers: [] });
  });

  test('setFrame sends the frame on the stream and answers it; rev counts up', () => {
    const res = mockRes();
    attach('c1', res);
    const { frame } = lightBus.setFrame('c1', { layers: [GREEN], ttlS: 30 });
    expect(frame).toEqual({ rev: 1, ttl: 30, layers: [GREEN] });
    expect(framesOf(res)).toEqual([frame]);
    expect(lightBus.setFrame('c1', { layers: [GREEN], ttlS: 60 }).frame.rev).toBe(2);
  });

  test('a layer without effect or level goes on the wire as steady at 100, and nothing else is passed on', () => {
    const { frame } = lightBus.setFrame('c1', { layers: [{ color: 'FF8000', leds: [[1, 4, 2]], note: 'x' }], ttlS: 5 });
    expect(frame.layers).toEqual([{ color: 'FF8000', effect: 'steady', level: 100, leds: [[1, 4, 2]] }]);
  });

  test('getFrame answers the seconds left, rounded up', () => {
    lightBus.setFrame('c1', { layers: [GREEN], ttlS: 30 });
    jest.advanceTimersByTime(10_500);
    expect(lightBus.getFrame('c1')).toMatchObject({ rev: 1, ttl: 20 });
    jest.advanceTimersByTime(19_400);
    expect(lightBus.getFrame('c1').ttl).toBe(1);
  });

  test('when the time is up the dark frame is sent by itself', () => {
    const res = mockRes();
    attach('c1', res);
    lightBus.setFrame('c1', { layers: [GREEN], ttlS: 30 });
    jest.advanceTimersByTime(29_999);
    expect(framesOf(res)).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(framesOf(res)).toEqual([{ rev: 1, ttl: 30, layers: [GREEN] }, { rev: 2, ttl: 0, layers: [] }]);
    expect(lightBus.getFrame('c1')).toEqual({ rev: 2, ttl: 0, layers: [] });
    expect(lightBus.counts()).toEqual({ streams: 1, lit: 0 });
  });

  test('a new frame replaces the old one and its timer', () => {
    const res = mockRes();
    attach('c1', res);
    lightBus.setFrame('c1', { layers: [GREEN], ttlS: 10 });
    jest.advanceTimersByTime(5_000);
    lightBus.setFrame('c1', { layers: [GREEN], ttlS: 10 });
    jest.advanceTimersByTime(9_000);
    expect(framesOf(res).map((f) => f.layers.length)).toEqual([1, 1]);
    jest.advanceTimersByTime(1_000);
    expect(framesOf(res).map((f) => f.layers.length)).toEqual([1, 1, 0]);
  });

  test('a frame for a controller that is not connected waits for it, with the time left', () => {
    lightBus.setFrame('c1', { layers: [GREEN], ttlS: 30 });
    jest.advanceTimersByTime(12_000);
    expect(lightBus.getFrame('c1')).toEqual({ rev: 1, ttl: 18, layers: [GREEN] });
    // Nobody listens once it is dark: nothing is kept.
    jest.advanceTimersByTime(18_000);
    expect(lightBus.counts()).toEqual({ streams: 0, lit: 0 });
    expect(lightBus.getFrame('c1')).toEqual({ rev: 0, ttl: 0, layers: [] });
  });

  test('clearFrame sends the dark frame at once', () => {
    const res = mockRes();
    attach('c1', res);
    lightBus.setFrame('c1', { layers: [GREEN], ttlS: 30 });
    expect(lightBus.clearFrame('c1').frame).toEqual({ rev: 2, ttl: 0, layers: [] });
    expect(framesOf(res).at(-1)).toEqual({ rev: 2, ttl: 0, layers: [] });
    jest.advanceTimersByTime(60_000);
    expect(framesOf(res)).toHaveLength(2);
  });

  test.each([
    ['layers that are not a list', { layers: 'all', ttlS: 30 }, 'layers must be a list'],
    ['a colour that is not one', { layers: [{ ...GREEN, color: 'green' }], ttlS: 30 }, 'six hex digits'],
    ['no time', { layers: [GREEN] }, 'ttl must be 1 to 3600'],
    ['no time at all', { layers: [GREEN], ttlS: 0 }, 'ttl must be 1 to 3600'],
    ['more than an hour', { layers: [GREEN], ttlS: 3601 }, 'ttl must be 0 to 3600'],
  ])('a frame with %s is refused and nothing is sent', (_, frame, text) => {
    const res = mockRes();
    attach('c1', res);
    const { problems, frame: sent } = lightBus.setFrame('c1', frame);
    expect(sent).toBeUndefined();
    expect(problems.some((p) => p.includes(text))).toBe(true);
    expect(framesOf(res)).toEqual([]);
    expect(lightBus.getFrame('c1')).toEqual({ rev: 0, ttl: 0, layers: [] });
  });
});

describe('streams', () => {
  test('one stream for each controller: a new one ends the old one', () => {
    const first = mockRes();
    const second = mockRes();
    expect(attach('c1', first)).toEqual({ ok: true });
    expect(attach('c1', second)).toEqual({ ok: true });
    expect(first.writableEnded).toBe(true);
    expect(second.writableEnded).toBe(false);
    expect(lightBus.counts().streams).toBe(1);

    // The old stream's close handler runs later and must not detach the new one.
    lightBus.detach('c1', first);
    expect(lightBus.isConnected('c1')).toBe(true);
    lightBus.setFrame('c1', { layers: [GREEN], ttlS: 30 });
    expect(framesOf(first)).toEqual([]);
    expect(framesOf(second)).toHaveLength(1);

    lightBus.detach('c1', second);
    expect(lightBus.isConnected('c1')).toBe(false);
  });

  test('two controllers have a stream each', () => {
    attach('c1', mockRes());
    attach('c2', mockRes());
    expect(lightBus.counts().streams).toBe(2);
    expect([lightBus.isConnected('c1'), lightBus.isConnected('c2'), lightBus.isConnected('c3')]).toEqual([true, true, false]);
  });

  test('a write to a socket that died never throws', () => {
    const res = mockRes();
    res.write = () => { throw new Error('EPIPE'); };
    attach('c1', res);
    expect(() => lightBus.setFrame('c1', { layers: [GREEN], ttlS: 30 })).not.toThrow();
  });

  test('a removed controller: the stream closes and the frame is forgotten', () => {
    const res = mockRes();
    attach('c1', res);
    lightBus.setFrame('c1', { layers: [GREEN], ttlS: 30 });
    lightBus.dropController('c1');
    expect(res.writableEnded).toBe(true);
    expect(lightBus.isConnected('c1')).toBe(false);
    expect(lightBus.getFrame('c1')).toEqual({ rev: 0, ttl: 0, layers: [] });
    expect(lightBus.counts()).toEqual({ streams: 0, lit: 0 });
    jest.advanceTimersByTime(60_000);
    expect(framesOf(res)).toHaveLength(1);
  });

  test('a revoked token closes the stream it holds, through the event bus', () => {
    const mine = mockRes();
    const other = mockRes();
    attach('c1', mine, { tokenId: 'tokA' });
    attach('c2', other, { tokenId: 'tokB' });
    eventBus.dropToken('tokA');
    expect(mine.writableEnded).toBe(true);
    expect(other.writableEnded).toBe(false);
    expect([lightBus.isConnected('c1'), lightBus.isConnected('c2')]).toEqual([false, true]);
  });

  test('a user dropped (password change, account deletion) closes their controllers\' streams; the frame stays for the reconnect', () => {
    const a = mockRes();
    const b = mockRes();
    const theirs = mockRes();
    attach('c1', a, { userId: 'u1' });
    attach('c2', b, { userId: 'u1' });
    attach('c3', theirs, { userId: 'u2' });
    lightBus.setFrame('c1', { layers: [GREEN], ttlS: 30 });
    eventBus.dropUser('u1');
    expect([a.writableEnded, b.writableEnded, theirs.writableEnded]).toEqual([true, true, false]);
    expect(lightBus.counts()).toEqual({ streams: 1, lit: 1 });
    expect(lightBus.getFrame('c1').layers).toEqual([GREEN]);
  });

  test('closeAll ends every stream with a longer retry and forgets every frame', () => {
    const res = mockRes();
    attach('c1', res);
    lightBus.setFrame('c1', { layers: [GREEN], ttlS: 30 });
    lightBus.closeAll();
    expect(res.written.at(-1)).toBe('retry: 10000\n\n');
    expect(res.writableEnded).toBe(true);
    expect(lightBus.counts()).toEqual({ streams: 0, lit: 0 });
    jest.advanceTimersByTime(60_000);
    expect(framesOf(res)).toHaveLength(1);
  });
});

describe('the process\'s stream budget', () => {
  const fill = (n) => {
    for (let i = 0; i < n; i++) attach(`c${i}`, mockRes());
  };

  test('light streams count toward the global cap, and are refused when the server is full', () => {
    fill(eventBus.MAX_STREAMS_GLOBAL);
    expect(eventBus.streamsInUse()).toBe(eventBus.MAX_STREAMS_GLOBAL);
    expect(attach('one-more', mockRes())).toEqual({ ok: false, reason: 'global_cap' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    // An event stream is refused too: the budget is shared.
    expect(eventBus.register('u9', mockRes())).toEqual({ ok: false, reason: 'global_cap' });
    // A controller that is connected can always take its own place again.
    expect(attach('c0', mockRes())).toEqual({ ok: true });
  });

  test('event streams count against light streams', () => {
    eventBus.register('u1', mockRes());
    fill(eventBus.MAX_STREAMS_GLOBAL - 1);
    expect(attach('one-more', mockRes())).toEqual({ ok: false, reason: 'global_cap' });
  });

  test('light streams are not a user\'s event streams', () => {
    for (let i = 0; i < eventBus.MAX_STREAMS_PER_USER + 2; i++) attach(`c${i}`, mockRes(), { userId: 'u1' });
    expect(eventBus.register('u1', mockRes())).toEqual({ ok: true });
  });
});

test('sseEvent writes one Server-Sent Event', () => {
  expect(lightBus.sseEvent('hello', { protocol: 1 })).toBe('event: hello\ndata: {"protocol":1}\n\n');
});
