/**
 * services/lightBus — the frames and streams of light controllers.
 *
 * WHY THIS TEST EXISTS:
 * The store holds live sockets and timers in module state. A controller must
 * never hold two streams (the second is the device reconnecting, the first a
 * half-dead connection), a frame must end by itself even when nobody asks, a
 * stream must close the moment its controller, token or owner's sessions end,
 * and the light streams must not let the process pass its stream budget.
 * A stream is closed by destroying it, never by ending it: an end waits for a
 * device that may never read again, and a stream that stops reading is
 * closed before it holds more than MAX_UNREAD_BYTES.
 */

jest.mock('./audit', () => ({ logger: { warn: jest.fn() } }));

const mockRes = () => ({
  written: [],
  destroyed: false,
  writableEnded: false,
  writableLength: 0,
  write(text) { this.written.push(text); },
  end() { this.writableEnded = true; },
  destroy() { this.destroyed = true; },
});
// A device that stopped reading: everything written stays in the buffer.
const stalledRes = () => {
  const res = mockRes();
  res.write = function write(text) { this.written.push(text); this.writableLength += Buffer.byteLength(text); };
  return res;
};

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

describe('sources: a rack view, a found bottle and a set-up step make one frame', () => {
  const VIEW = { color: 'FF8000', effect: 'steady', level: 35, leds: [[0, 0, 1], [0, 3, 1]] };
  const FOUND = { color: 'FFFFFF', effect: 'pulse', level: 100, leds: [[0, 3, 1]] };
  const PROBE = { color: '00FF40', effect: 'steady', level: 60, leds: [[0, 9, 1]] };

  test('painted base, then highlight, then set-up, whatever order they came in; ttl is the time to the first end', () => {
    lightBus.setFrame('c1', { layers: [PROBE], ttlS: 60 });
    lightBus.setSource('c1', 'highlight', { layers: [FOUND], ttlS: 180 });
    const { frame } = lightBus.setSource('c1', 'base', { layers: [VIEW], ttlS: 300 });
    expect(frame).toEqual({ rev: 3, ttl: 60, layers: [VIEW, FOUND, PROBE] });
  });

  test('a set-up step during a rack view lights over it for its minute, then the rack view is back', () => {
    const res = mockRes();
    attach('c1', res);
    lightBus.setSource('c1', 'base', { layers: [VIEW], ttlS: 300 });
    lightBus.setFrame('c1', { layers: [PROBE], ttlS: 60 });
    expect(framesOf(res).at(-1)).toEqual({ rev: 2, ttl: 60, layers: [VIEW, PROBE] });

    jest.advanceTimersByTime(60_000);
    expect(framesOf(res).at(-1)).toEqual({ rev: 3, ttl: 240, layers: [VIEW] });
    jest.advanceTimersByTime(240_000);
    expect(framesOf(res).at(-1)).toEqual({ rev: 4, ttl: 0, layers: [] });
    expect(framesOf(res)).toHaveLength(4);
  });

  test('finding a bottle does not end the rack view, and ending the find leaves the rack view', () => {
    lightBus.setSource('c1', 'base', { layers: [VIEW], ttlS: 300 });
    lightBus.setSource('c1', 'highlight', { layers: [FOUND], ttlS: 180 });
    expect(lightBus.getFrame('c1').layers).toEqual([VIEW, FOUND]);
    const { frame } = lightBus.clearSource('c1', 'highlight');
    expect(frame).toEqual({ rev: 3, ttl: 300, layers: [VIEW] });
  });

  test('a new rack view replaces the old one only; an empty one ends it', () => {
    lightBus.setSource('c1', 'base', { layers: [VIEW], ttlS: 300 });
    lightBus.setSource('c1', 'highlight', { layers: [FOUND], ttlS: 180 });
    const other = { ...VIEW, color: '0040FF' };
    expect(lightBus.setSource('c1', 'base', { layers: [other], ttlS: 300 }).frame.layers).toEqual([other, FOUND]);
    expect(lightBus.setSource('c1', 'base', { layers: [] }).frame).toEqual({ rev: 4, ttl: 180, layers: [FOUND] });
  });

  test('ending a source that is not lit sends nothing and counts nothing', () => {
    const res = mockRes();
    attach('c1', res);
    lightBus.setSource('c1', 'base', { layers: [VIEW], ttlS: 300 });
    expect(lightBus.clearSource('c1', 'highlight').frame.rev).toBe(1);
    expect(lightBus.clearSource('c9', 'base').frame).toEqual({ rev: 0, ttl: 0, layers: [] });
    expect(framesOf(res)).toHaveLength(1);
    expect(lightBus.counts()).toEqual({ streams: 1, lit: 1 });
  });

  test('clearFrame ends every source at once', () => {
    lightBus.setSource('c1', 'base', { layers: [VIEW], ttlS: 300 });
    lightBus.setSource('c1', 'highlight', { layers: [FOUND], ttlS: 180 });
    lightBus.setFrame('c1', { layers: [PROBE], ttlS: 60 });
    expect(lightBus.clearFrame('c1').frame).toEqual({ rev: 4, ttl: 0, layers: [] });
    jest.advanceTimersByTime(400_000);
    expect(lightBus.counts()).toEqual({ streams: 0, lit: 0 });
  });

  test('a source that breaks the protocol on its own is refused, and the others stay', () => {
    lightBus.setSource('c1', 'base', { layers: [VIEW], ttlS: 300 });
    const { problems } = lightBus.setSource('c1', 'highlight', { layers: [{ ...FOUND, color: 'white' }], ttlS: 180 });
    expect(problems.some((p) => p.includes('six hex digits'))).toBe(true);
    expect(lightBus.getFrame('c1')).toEqual({ rev: 1, ttl: 300, layers: [VIEW] });
  });

  test('an unknown source is a bug, thrown', () => {
    expect(() => lightBus.setSource('c1', 'everything', { layers: [VIEW], ttlS: 30 })).toThrow(/Unknown light source/);
    expect(() => lightBus.clearSource('c1', 'everything')).toThrow(/Unknown light source/);
  });

  test('sources that pass the limits of a frame together leave the lowest out, and say so in the log', () => {
    // 700 ranges each: either fits a frame, both do not (1,024 at most).
    const ranges = (from) => Array.from({ length: 700 }, (_, i) => [0, from + i * 2, 1]);
    const base = { color: 'FF8000', leds: ranges(0) };
    const found = { color: 'FFFFFF', leds: ranges(1) };
    lightBus.setSource('c1', 'base', { layers: [base], ttlS: 300 });
    lightBus.setSource('c1', 'highlight', { layers: [found], ttlS: 180 });
    const frame = lightBus.getFrame('c1');
    expect(frame.layers).toHaveLength(1);
    expect(frame.layers[0].color).toBe('FFFFFF');
    expect(frame.ttl).toBe(180);
    expect(logger.warn).toHaveBeenCalledWith({ left: 1 }, expect.stringContaining('lowest sources'));
    // When the found bottle ends, the rack view fits again.
    jest.advanceTimersByTime(180_000);
    expect(lightBus.getFrame('c1').layers[0].color).toBe('FF8000');
  });

  test('a removed controller forgets every source', () => {
    lightBus.setSource('c1', 'base', { layers: [VIEW], ttlS: 300 });
    lightBus.setSource('c1', 'highlight', { layers: [FOUND], ttlS: 180 });
    lightBus.dropController('c1');
    expect(lightBus.getFrame('c1')).toEqual({ rev: 0, ttl: 0, layers: [] });
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('streams', () => {
  test('one stream for each controller: a new one destroys the old one, so its socket closes even if its device never reads', () => {
    const first = mockRes();
    const second = mockRes();
    expect(attach('c1', first)).toEqual({ ok: true });
    expect(attach('c1', second)).toEqual({ ok: true });
    expect(first.destroyed).toBe(true);
    expect(first.writableEnded).toBe(false); // destroyed, not ended
    expect(second.destroyed).toBe(false);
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
    expect(res.destroyed).toBe(true);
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
    expect(mine.destroyed).toBe(true);
    expect(other.destroyed).toBe(false);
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
    expect([a.destroyed, b.destroyed, theirs.destroyed]).toEqual([true, true, false]);
    expect(lightBus.counts()).toEqual({ streams: 1, lit: 1 });
    expect(lightBus.getFrame('c1').layers).toEqual([GREEN]);
  });

  // 300 LEDs lit one by one, apart: a large frame, about 3 kB.
  const big = { color: 'FF8000', leds: Array.from({ length: 300 }, (_, i) => [0, i * 2, 1]) };
  // The next turn of the event loop, when a stream's unread bytes are measured.
  const nextTurn = () => jest.advanceTimersByTime(1);

  test('a stream whose device stopped reading is destroyed once more than MAX_UNREAD_BYTES wait in it, and gets nothing more', () => {
    const stalled = stalledRes();
    const reading = mockRes();
    attach('c1', stalled);
    attach('c2', reading);
    let sent = 0;
    while (!stalled.destroyed && sent < 1000) {
      lightBus.setFrame('c1', { layers: [big], ttlS: 60 });
      lightBus.setFrame('c2', { layers: [big], ttlS: 60 });
      sent += 1;
      nextTurn();
    }
    expect(stalled.destroyed).toBe(true);
    const held = stalled.writableLength;
    expect(held).toBeGreaterThan(lightBus.MAX_UNREAD_BYTES);
    // At most one frame past the limit: it was closed at the turn after the write that passed it.
    expect(held - Buffer.byteLength(stalled.written.at(-1))).toBeLessThanOrEqual(lightBus.MAX_UNREAD_BYTES);
    const count = stalled.written.length;
    lightBus.setFrame('c1', { layers: [big], ttlS: 60 });
    expect(stalled.written).toHaveLength(count);
    // A device that reads is never closed, however many frames it gets.
    for (let i = 0; i < 100; i++) lightBus.setFrame('c2', { layers: [big], ttlS: 60 });
    nextTurn();
    expect(reading.destroyed).toBe(false);
    expect(framesOf(reading).length).toBe(sent + 100);
  });

  test('frames written in one turn to a device that reads are not counted against it: the bytes are measured after the socket had its turn', () => {
    // A response holds what one turn writes until the turn ends, then the
    // socket sends it: right after write() all of it looks unread.
    const corked = stalledRes();
    attach('c1', corked);
    for (let i = 0; i < 100; i++) lightBus.setFrame('c1', { layers: [big], ttlS: 60 });
    expect(corked.writableLength).toBeGreaterThan(lightBus.MAX_UNREAD_BYTES);
    expect(corked.destroyed).toBe(false);
    corked.writableLength = 0; // the turn ended and the device read it all
    nextTurn();
    expect(corked.destroyed).toBe(false);
    expect(framesOf(corked).length).toBe(100);
  });

  test('writeStream and closeStream, for the route: a heartbeat to a stalled stream closes it; closing twice is harmless', () => {
    const stalled = stalledRes();
    stalled.writableLength = lightBus.MAX_UNREAD_BYTES;
    lightBus.writeStream(stalled, ': hb\n\n');
    nextTurn();
    expect(stalled.destroyed).toBe(true);
    lightBus.writeStream(stalled, ': hb\n\n');
    expect(stalled.written).toEqual([': hb\n\n']);
    const res = mockRes();
    res.destroy = jest.fn(() => { res.destroyed = true; });
    lightBus.closeStream(res);
    lightBus.closeStream(res);
    expect(res.destroy).toHaveBeenCalledTimes(1);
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
