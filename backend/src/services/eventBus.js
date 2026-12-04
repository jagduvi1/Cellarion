/**
 * In-memory SSE event bus (docs/ha-push-events.md §1).
 *
 * Holds the open /api/events/stream responses per user and fans out
 * "something changed" nudges. Events carry NO cellar data — clients react to
 * any event by refreshing via the normal REST API — so the bus can stay dumb:
 * per-user debounce, one of each event name per window.
 *
 * Single-process by design (the backend runs as one Node process). If the
 * deployment ever goes multi-instance this becomes a thin facade over Redis
 * pub/sub; the route and emitters stay the same.
 *
 * Hardening beyond the spec sketch:
 * - writes are guarded (a half-dead socket must never throw into an emitter),
 *   and a stream whose client stopped reading is closed (MAX_UNREAD_BYTES)
 * - debounce timers are cleaned up when they fire or when the user drops
 * - a GLOBAL stream cap protects the whole process, not just one user
 * - dropToken() closes only the streams a revoked API token authenticated
 */

const MAX_STREAMS_PER_USER = 5;
// Sized for growth: a large share of active users run the Home Assistant
// integration, and every install holds one stream. A stream costs a response
// object, one socket and three timers (heartbeat, max age, the hourly
// revalidation read — routes/events.js); nginx allows 8,192 connections per
// worker and a proxied stream uses two of them; the hosted Node process runs
// with a 524,288 open-file limit. SSE_MAX_STREAMS overrides for a differently
// sized deployment.
const MAX_STREAMS_GLOBAL = Math.max(1, parseInt(process.env.SSE_MAX_STREAMS, 10) || 2000);
const DEBOUNCE_MS = 2000;

// userId -> Set<{ res, tokenId }>
const streams = new Map();
// userId -> pending debounce timer
const timers = new Map();
// userId -> Map<event name, data>: what the pending timer will deliver
const pending = new Map();
let totalStreams = 0;

/** Drop a user's pending nudge without delivering it. */
function cancelPending(key) {
  clearTimeout(timers.get(key));
  timers.delete(key);
  pending.delete(key);
}

/**
 * The user's last stream closed: the pending nudge has nobody to go to,
 * unless an in-process listener (an MCP session) still waits for it.
 */
function cancelUnlessListening(key) {
  if (!listeners.get(key)?.size) cancelPending(key);
}

// userId -> Set<fn(event, data)> — in-process listeners (MCP session
// subscriptions). They ride the same per-user debounce as the SSE
// streams; a listener that throws is dropped from that delivery only.
const listeners = new Map();
// Hooks invoked by dropUser/dropToken so OTHER session stores (MCP stateful
// sessions) are torn down wherever SSE streams are — password change, token
// revoke, account deletion — without those routes needing to know about them.
const dropUserHooks = [];
const dropTokenHooks = [];

// What a stream may hold that its client has not read. A nudge is a few
// dozen bytes and a client refreshes everything when it reconnects, so a
// stream this far behind is closed: kept, it would hold every nudge in memory
// for as long as the client stays silent.
const MAX_UNREAD_BYTES = 64 * 1024;

function safeWrite(res, frame) {
  if (res.destroyed || res.writableEnded) return;
  try { res.write(frame); } catch { /* socket died mid-write — close handler cleans up */ }
  // Destroyed, not ended: an end waits for a client that does not read, and
  // only a closed socket fires the 'close' that unregisters it
  // (routes/events.js).
  if (res.writableLength > MAX_UNREAD_BYTES) {
    try { res.destroy(); } catch { /* already gone */ }
  }
}

function safeEnd(res) {
  if (res.destroyed || res.writableEnded) return;
  try { res.end(); } catch { /* already gone */ }
}

/**
 * Queue an event for all of a user's open streams, debounced per user so a
 * 50-bottle import produces one nudge, not 50. Within the window each event
 * NAME is delivered once, with its latest data, in the order the names first
 * came. A stream client refreshes on any event, but an in-process listener
 * acts on the name (mcp/server.js EVENT_RESOURCE_MAP), so one kind of event
 * must never swallow another.
 */
function emit(userId, event, data = {}) {
  const key = String(userId);
  const set = streams.get(key);
  const fns = listeners.get(key);
  if ((!set || set.size === 0) && (!fns || fns.size === 0)) return;

  let events = pending.get(key);
  if (!events) { events = new Map(); pending.set(key, events); }
  events.set(event, data);

  clearTimeout(timers.get(key));
  const timer = setTimeout(() => {
    timers.delete(key);
    pending.delete(key);
    const current = streams.get(key);
    const currentFns = listeners.get(key);
    for (const [name, payload] of events) {
      if (current) {
        const frame = `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`;
        for (const entry of current) safeWrite(entry.res, frame);
      }
      if (currentFns) {
        for (const fn of currentFns) {
          try { fn(name, payload); } catch { /* one bad listener must not break the fan-out */ }
        }
      }
    }
  }, DEBOUNCE_MS);
  // Never hold the process open just for a pending nudge (also keeps Jest quiet)
  timer.unref?.();
  timers.set(key, timer);
}

/**
 * Register an in-process listener for one user's events (same debounce as the
 * SSE streams; within a window one of each event name). Returns an unsubscribe
 * function. Listener counts are NOT capped here — callers (MCP sessions) have
 * their own session caps.
 */
function addListener(userId, fn) {
  const key = String(userId);
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(fn);
  return () => {
    const cur = listeners.get(key);
    if (!cur) return;
    cur.delete(fn);
    if (cur.size === 0) listeners.delete(key);
  };
}

/** Register a hook invoked with (userId) whenever dropUser tears a user down. */
function onDropUser(hook) { dropUserHooks.push(hook); }
/** Register a hook invoked with (tokenId) whenever dropToken fires. */
function onDropToken(hook) { dropTokenHooks.push(hook); }

// Other long-lived streams of this process (the light controllers' streams,
// services/lightBus) share MAX_STREAMS_GLOBAL with the event streams: each
// store registers a function that says how many it holds open.
const streamCounters = [];
/** Count another store's open streams toward the global cap. */
function addStreamCounter(count) { streamCounters.push(count); }
/** Every open stream of the process: event streams and the other stores'. */
function streamsInUse() {
  return streamCounters.reduce((total, count) => total + count(), totalStreams);
}

/**
 * Register an open SSE response. tokenId is set when the stream was
 * authenticated by a personal API token, so dropToken() can find it.
 * Returns { ok: true } or { ok: false, reason: 'user_cap' | 'global_cap' }.
 */
let lastGlobalCapWarn = 0;

function register(userId, res, tokenId = null) {
  if (streamsInUse() >= MAX_STREAMS_GLOBAL) {
    // The cap silently degrades every OTHER user to polling — make sure the
    // operator can see it happening (throttled so reconnect storms don't spam).
    if (Date.now() - lastGlobalCapWarn > 60_000) {
      lastGlobalCapWarn = Date.now();
      console.warn(`[eventBus] global stream cap (${MAX_STREAMS_GLOBAL}) reached — new SSE connections are being rejected`);
    }
    return { ok: false, reason: 'global_cap' };
  }
  const key = String(userId);
  let set = streams.get(key);
  if (!set) {
    set = new Set();
    streams.set(key, set);
  }
  if (set.size >= MAX_STREAMS_PER_USER) return { ok: false, reason: 'user_cap' };
  set.add({ res, tokenId: tokenId ? String(tokenId) : null });
  totalStreams++;
  return { ok: true };
}

/** Remove a response (client disconnected or stream aged out). */
function unregister(userId, res) {
  const key = String(userId);
  const set = streams.get(key);
  if (!set) return;
  for (const entry of set) {
    if (entry.res === res) {
      set.delete(entry);
      totalStreams--;
      break;
    }
  }
  if (set.size === 0) {
    streams.delete(key);
    cancelUnlessListening(key);
  }
}

/**
 * Force-close ALL of a user's streams. Call wherever refresh sessions are
 * invalidated: password change, password reset, logout, account deletion.
 * (ended sockets fire 'close', whose handler unregisters them — but do the
 * bookkeeping here too so caps free up immediately, not a tick later.)
 */
function dropUser(userId) {
  const key = String(userId);
  for (const hook of dropUserHooks) {
    try { hook(key); } catch { /* a failing hook must not block session teardown */ }
  }
  const set = streams.get(key);
  if (set) {
    for (const entry of set) {
      safeEnd(entry.res);
      totalStreams--;
    }
    streams.delete(key);
  }
  // Also for a user with in-process listeners only: the hooks above have
  // torn those down, so nothing may be delivered to them later.
  cancelPending(key);
}

/** Force-close the streams a specific (revoked) API token authenticated. */
function dropToken(tokenId) {
  const id = String(tokenId);
  for (const hook of dropTokenHooks) {
    try { hook(id); } catch { /* a failing hook must not block stream teardown */ }
  }
  for (const [key, set] of streams) {
    for (const entry of set) {
      if (entry.tokenId === id) {
        safeEnd(entry.res);
        set.delete(entry);
        totalStreams--;
      }
    }
    if (set.size === 0) {
      streams.delete(key);
      cancelUnlessListening(key);
    }
  }
}

/** Counts for logging/tests. */
function streamCounts() {
  return { total: totalStreams, users: streams.size };
}

/**
 * End every open stream (graceful shutdown, services/shutdown). The retry
 * frame asks EventSource clients to wait out the restart before reconnecting
 * instead of the 5 s set at connect; pending nudges are dropped — a client
 * refreshes everything when it reconnects anyway.
 */
function closeAll({ retryMs = 10000 } = {}) {
  for (const [key, set] of streams) {
    for (const entry of set) {
      safeWrite(entry.res, `retry: ${retryMs}\n\n`);
      safeEnd(entry.res);
    }
    clearTimeout(timers.get(key));
  }
  streams.clear();
  timers.clear();
  pending.clear();
  totalStreams = 0;
}

module.exports = {
  emit,
  register,
  unregister,
  addListener,
  onDropUser,
  onDropToken,
  addStreamCounter,
  streamsInUse,
  dropUser,
  dropToken,
  closeAll,
  streamCounts,
  MAX_STREAMS_PER_USER,
  MAX_STREAMS_GLOBAL,
  MAX_UNREAD_BYTES,
  DEBOUNCE_MS,
};
