/**
 * At most one of something a day for each key, remembered in memory: for a notice that
 * costs an email and that nobody misses when it is not sent a second time. After a
 * restart the first one passes once more.
 *
 * Caller: POST /api/auth/resend-verification (routes/auth), for the email to an address
 * that is verified already. Returns a function (key, now?) that answers true when this
 * one may go, and remembers it then.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
// A bound on the memory and not a limit: past it the key that passed longest ago is forgotten.
const MOST_KEYS = 10000;

function oncePerDay(most = MOST_KEYS) {
  const passed = new Map(); // key → when it last passed
  return (key, now = Date.now()) => {
    const before = passed.get(key);
    if (before !== undefined && now - before < DAY_MS) return false;
    passed.delete(key);
    passed.set(key, now);
    if (passed.size > most) passed.delete(passed.keys().next().value);
    return true;
  };
}

module.exports = { oncePerDay };
