/**
 * utils/lightFrames — the frame a light controller shows.
 *
 * WHY THIS TEST EXISTS:
 * The limits and the shape are a contract with firmware that already exists:
 * a board sizes its buffers by them, so a frame that breaks one can crash it
 * or be shown wrong. The server must never send such a frame, and must not
 * refuse one that keeps to the protocol.
 */
const { PROTOCOL_VERSION, LIMITS, EFFECTS, mergeRanges, validateFrame } = require('./lightFrames');

const has = (frame, text) => {
  const problems = validateFrame(frame);
  expect(problems.some((p) => p.includes(text))).toBe(true);
};

describe('the protocol', () => {
  test('is version 1, with the limits and effects devices are built against', () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(LIMITS).toEqual({ outputs: 8, leds: 2048, layers: 32, ranges: 1024, bytes: 16384, ttl: 3600 });
    expect(EFFECTS).toEqual(['steady', 'pulse', 'blink']);
    expect(Object.isFrozen(LIMITS)).toBe(true);
    expect(Object.isFrozen(EFFECTS)).toBe(true);
  });
});

describe('mergeRanges', () => {
  test('joins ranges that touch or overlap, per output, in order', () => {
    expect(mergeRanges([[0, 10, 3], [0, 2, 3], [0, 5, 2], [1, 5, 2], [0, 12, 4]]))
      .toEqual([[0, 2, 5], [0, 10, 6], [1, 5, 2]]);
  });

  test('keeps a gap of one LED as two ranges, and never changes what it was given', () => {
    const given = [[0, 6, 2], [0, 0, 5]];
    expect(mergeRanges(given)).toEqual([[0, 0, 5], [0, 6, 2]]);
    expect(given).toEqual([[0, 6, 2], [0, 0, 5]]);
  });

  test('a range inside another adds nothing', () => {
    expect(mergeRanges([[2, 0, 10], [2, 3, 2]])).toEqual([[2, 0, 10]]);
  });
});

describe('validateFrame', () => {
  test('accepts the example of the protocol, a dark frame, and a layer without effect or level', () => {
    expect(validateFrame({
      rev: 42,
      ttl: 180,
      layers: [
        { color: 'FF8000', effect: 'steady', level: 25, leds: [[0, 57, 3], [0, 63, 3]] },
        { color: '00ff40', effect: 'pulse', level: 100, leds: [[0, 12, 3]] },
      ],
    })).toEqual([]);
    expect(validateFrame({ rev: 0, ttl: 0, layers: [] })).toEqual([]);
    expect(validateFrame({ layers: [{ color: 'FFFFFF', leds: [[7, 2040, 8]] }] })).toEqual([]);
  });

  test('names what is wrong', () => {
    has(null, 'layers');
    has({}, 'layers');
    has({ layers: 'all' }, 'layers');
    has({ layers: [null] }, 'must be an object');
    has({ layers: [{ color: 'red', leds: [] }] }, 'six hex digits');
    has({ layers: [{ color: 'FF000', leds: [] }] }, 'six hex digits');
    has({ layers: [{ color: 'FF0000', effect: 'strobe', leds: [] }] }, 'effect');
    has({ layers: [{ color: 'FF0000', level: 0, leds: [] }] }, 'level');
    has({ layers: [{ color: 'FF0000', level: 101, leds: [] }] }, 'level');
    has({ layers: [{ color: 'FF0000', level: 2.5, leds: [] }] }, 'level');
    has({ layers: [{ color: 'FF0000' }] }, 'leds must be a list');
    has({ layers: [], ttl: LIMITS.ttl + 1 }, 'ttl');
    has({ layers: [], ttl: -1 }, 'ttl');
    has({ layers: [], ttl: 1.5 }, 'ttl');
  });

  test.each([
    ['too short', [0, 5]],
    ['a ninth output', [8, 0, 1]],
    ['past the last LED', [0, 2047, 2]],
    ['no LEDs', [0, 3, 0]],
    ['a negative start', [0, -1, 2]],
    ['not whole numbers', [0, 1.5, 2]],
  ])('a range that is %s is refused', (_, range) => {
    has({ layers: [{ color: 'FF0000', leds: [[0, 0, 1], range] }] }, 'a range must be');
  });

  test('at most 32 layers and 1,024 ranges', () => {
    const layer = (leds) => ({ color: 'FF0000', leds });
    expect(validateFrame({ layers: Array.from({ length: 32 }, () => layer([])) })).toEqual([]);
    has({ layers: Array.from({ length: 33 }, () => layer([])) }, 'At most 32 layers');
    const ranges = (n) => Array.from({ length: n }, (_, i) => [0, i * 2, 1]);
    expect(validateFrame({ layers: [layer(ranges(512)), layer(ranges(512))] })).toEqual([]);
    has({ layers: [layer(ranges(512)), layer(ranges(513))] }, 'At most 1024 ranges');
  });

  test('at most 16 kB as JSON, also when a field the protocol adds later makes it longer', () => {
    const leds = Array.from({ length: 1024 }, () => [7, 1000, 1000]);
    const frame = { rev: 1, ttl: 60, layers: [{ color: 'FF0000', effect: 'steady', level: 100, leds }] };
    expect(validateFrame(frame)).toEqual([]);
    frame.layers[0].label = 'x'.repeat(2500);
    expect(Buffer.byteLength(JSON.stringify(frame))).toBeGreaterThan(LIMITS.bytes);
    expect(validateFrame(frame)).toEqual([`A frame is at most ${LIMITS.bytes} bytes`]);
  });
});
