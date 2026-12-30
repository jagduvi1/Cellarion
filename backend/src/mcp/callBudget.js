// Cross-request MCP tool-call budget.
//
// The per-request cap (MAX_CALLS_PER_REQUEST) and the per-IP HTTP limiters
// count REQUESTS, not tool calls — one request fans out to up to 20 calls
// (10 anonymous), and authenticated read tools otherwise have no cumulative
// budget at all, so a caller can drive thousands of full-portfolio / vector
// reads per window (read amplification onto the one API process shared with
// cellar chat). This is a rolling-window counter keyed by CALLER identity —
// the user id for authenticated connections, the client IP for the anonymous
// public surface — charged for every tool/resource/prompt call. Reads and
// writes both count (writes also ride the separate mutationBudget).
//
// In-memory like the mutation budget; a generous ceiling that only bites
// abuse, not legitimate agent turns.
const WINDOW_MS = 15 * 60 * 1000;

// Authenticated: ~2.2 calls/sec sustained for 15 min — far above any real
// agent session, far below the default request limit × per-request cap (6,000).
const USER_CALL_MAX = 2000;
// Anonymous per-IP: the public request limiter is 60/15min × up to 10 calls =
// 600 possible; this tightens the actual work to 200 tool calls/15min/IP.
const PUBLIC_CALL_MAX = 200;

const windows = new Map(); // key -> { start, count }
const MAX_KEYS = 10000;

/**
 * Charge one call against the caller's rolling window, or `by` of them for a call
 * that does the work of several. Returns true if the call is within budget, false
 * when the caller has exhausted it. Never throws.
 */
function takeCallSlot(key, max, by = 1) {
  if (!max || max <= 0) return true; // 0/undefined = unlimited
  const now = Date.now();
  let w = windows.get(key);
  if (!w || now - w.start >= WINDOW_MS) {
    if (windows.size >= MAX_KEYS) {
      // Evict the oldest half (insertion order) rather than clear everyone.
      let drop = Math.ceil(MAX_KEYS / 2);
      for (const k of windows.keys()) { if (drop-- <= 0) break; windows.delete(k); }
    }
    w = { start: now, count: 0 };
    windows.set(key, w);
  }
  w.count += by;
  return w.count <= max;
}

/**
 * The budget key + cap for a request context (anon → IP, else → user id).
 *
 * The anonymous key uses rateLimitKey, NOT getClientIp: a client is routinely
 * assigned a whole IPv6 /64, so keying on the full /128 would let one rotate
 * the low 64 bits for a fresh budget per request. It must also agree with the
 * HTTP limiter in front (publicMcpLimiter), which IS /64-masked: if the two
 * disagreed on what "one client" means, the effective anonymous ceiling would
 * be a multiple of the intended one. (middleware/superAdmin.js keeps
 * getClientIp on purpose — an IP allowlist needs the exact address.)
 */
function budgetFor(ctx) {
  if (ctx.anonymous || !ctx.user) {
    let ip = 'anon';
    try { ip = require('../utils/clientIp').rateLimitKey(ctx.req) || 'anon'; } catch { /* no req in unit tests */ }
    return { key: `ip:${ip}`, max: PUBLIC_CALL_MAX };
  }
  return { key: `u:${ctx.user.id}`, max: USER_CALL_MAX };
}

/**
 * True when the caller is still within their call budget. Charges one slot: mcp/server
 * does for every call. A tool that does the work of several calls in one charges the
 * rest with `by` (mcp/tools/wineFit menu_fit).
 */
function withinCallBudget(ctx, by = 1) {
  const { key, max } = budgetFor(ctx);
  return takeCallSlot(key, max, by);
}

module.exports = { takeCallSlot, withinCallBudget, budgetFor, WINDOW_MS, USER_CALL_MAX, PUBLIC_CALL_MAX };
