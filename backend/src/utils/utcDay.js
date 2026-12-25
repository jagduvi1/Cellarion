/** The UTC day: what the daily counters are kept by, and when one ends. */

/** The UTC day a moment falls in, as YYYY-MM-DD. */
const utcDayKey = (now = new Date()) => now.toISOString().slice(0, 10);

/** Whole seconds until the next UTC day begins, at least 1: the Retry-After of a daily limit. */
function secondsToNextUtcDay(now = new Date()) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

module.exports = { utcDayKey, secondsToNextUtcDay };
