/**
 * Cellar lights: the frame, what one light controller must show right now
 * (docs/cellar-lights.md).
 *
 *   { rev, ttl, layers: [{ color, effect, level, leds: [[output, first LED, how many]] }] }
 *
 * Layers are painted in order; a later one wins where two overlap. An empty
 * list is dark. `ttl` counts seconds from when the frame arrives, never a
 * clock time: a small board has no clock until it asks for one.
 *
 * The limits are part of the protocol a device is built against, so a board
 * can size its buffers by them. They may grow, never shrink.
 */

const PROTOCOL_VERSION = 1;

const LIMITS = Object.freeze({
  outputs: 8, // strips on one controller
  leds: 2048, // LEDs on all of them together
  layers: 32,
  ranges: 1024, // [output, first, count] entries in one frame
  bytes: 16 * 1024, // one frame as JSON
  ttl: 3600, // seconds
});

// pulse: a slow breath; blink: on and off. A device shows an effect it does
// not know as steady, so new ones may be added.
const EFFECTS = Object.freeze(['steady', 'pulse', 'blink']);

const COLOR_RE = /^[0-9a-fA-F]{6}$/;

/** Sort ranges and join the ones that touch or overlap on the same output. */
function mergeRanges(ranges) {
  const sorted = ranges.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  for (const [output, first, count] of sorted) {
    const prev = out[out.length - 1];
    if (prev && prev[0] === output && first <= prev[1] + prev[2]) {
      prev[2] = Math.max(prev[2], first + count - prev[1]);
    } else {
      out.push([output, first, count]);
    }
  }
  return out;
}

const isRange = (range) => Array.isArray(range) && range.length === 3 && range.every(Number.isInteger)
  && range[0] >= 0 && range[0] < LIMITS.outputs && range[1] >= 0 && range[2] >= 1 && range[1] + range[2] <= LIMITS.leds;

/**
 * What is wrong with a frame, in English for logs and developers; empty when
 * it keeps to the protocol. `effect` and `level` may be left out of a layer
 * (a device reads them as steady and 100).
 */
function validateFrame(frame) {
  if (!frame || !Array.isArray(frame.layers)) return ['layers must be a list'];
  const problems = [];
  if (frame.layers.length > LIMITS.layers) problems.push(`At most ${LIMITS.layers} layers`);
  let ranges = 0;
  frame.layers.forEach((layer, i) => {
    const label = `Layer ${i + 1}`;
    if (!layer || typeof layer !== 'object') { problems.push(`${label} must be an object`); return; }
    if (typeof layer.color !== 'string' || !COLOR_RE.test(layer.color)) problems.push(`${label}: color must be six hex digits`);
    if (layer.effect !== undefined && !EFFECTS.includes(layer.effect)) problems.push(`${label}: effect must be one of ${EFFECTS.join(', ')}`);
    if (layer.level !== undefined && !(Number.isInteger(layer.level) && layer.level >= 1 && layer.level <= 100)) problems.push(`${label}: level must be 1 to 100`);
    if (!Array.isArray(layer.leds)) { problems.push(`${label}: leds must be a list`); return; }
    ranges += layer.leds.length;
    if (!layer.leds.every(isRange)) problems.push(`${label}: a range must be [output, first LED, how many] within ${LIMITS.outputs} outputs and ${LIMITS.leds} LEDs`);
  });
  if (ranges > LIMITS.ranges) problems.push(`At most ${LIMITS.ranges} ranges`);
  if (frame.ttl !== undefined && !(Number.isInteger(frame.ttl) && frame.ttl >= 0 && frame.ttl <= LIMITS.ttl)) problems.push(`ttl must be 0 to ${LIMITS.ttl} seconds`);
  if (!problems.length && Buffer.byteLength(JSON.stringify(frame)) > LIMITS.bytes) problems.push(`A frame is at most ${LIMITS.bytes} bytes`);
  return problems;
}

module.exports = { PROTOCOL_VERSION, LIMITS, EFFECTS, mergeRanges, validateFrame };
