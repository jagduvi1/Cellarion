/**
 * Cellar lights in memory: the frame each light controller must show, and
 * the one open stream it gets frames on (GET /api/lights/stream,
 * routes/lightsDevice.js). The protocol is docs/cellar-lights.md.
 *
 * Nothing here is stored. A frame lasts minutes and a connection is a fact of
 * this process: a restart loses both, the device goes dark when its frame's
 * ttl runs out (it counts that itself) and reconnects to a dark frame.
 * Single process by design, like services/eventBus.
 *
 * - A frame is made of SOURCES, each with its own time, painted in the order
 *   of SOURCES: a cellar's rack view (`base`), a bottle someone is looking
 *   for (`highlight`, both services/lightSceneOps) and a set-up step or the
 *   test pattern (`setup`, setFrame). A later source wins where two light the
 *   same LED. So a set-up step lights over a rack view for its minute and the
 *   rack view is there again after it, and finding a bottle does not end the
 *   rack view.
 * - A frame's ttl is the time until its first source ends. Then the frame of
 *   the sources left is sent by itself, and the dark frame after the last.
 * - One stream for each controller. A new one ends the old one, so a
 *   half-dead connection can never keep a device from reconnecting.
 * - The streams count toward the process's total (eventBus
 *   MAX_STREAMS_GLOBAL), never toward a person's event streams.
 * - They close when the controller is removed (dropController), its token is
 *   revoked (eventBus.dropToken) or its owner's account has a credential
 *   event (eventBus.dropUser: a password change or reset, a deletion
 *   request, the last signed-in session ending, a role change). A device
 *   whose token still works reconnects and gets its frame again; after a
 *   deletion request its token is refused.
 * - A stream the device stops reading is closed once MAX_UNREAD_BYTES wait in
 *   it. Every frame is the whole state, so nothing is lost: the device
 *   reconnects and gets the current one.
 * - A stream that is replaced or dropped is destroyed, never only ended: an
 *   end waits for a device that may never read again, and only a closed
 *   socket fires the 'close' that clears the route's timers.
 */
const eventBus = require('./eventBus');
const { logger } = require('./audit');
const { validateFrame, LIMITS } = require('../utils/lightFrames');

// The sources of a frame, in the order they are painted.
const SOURCES = Object.freeze(['base', 'highlight', 'setup']);
// What a stream may hold that its device has not read: four frames of the
// protocol's largest (utils/lightFrames LIMITS.bytes). A device that reads
// never comes near it; past it the stream is closed.
const MAX_UNREAD_BYTES = 64 * 1024;

// controllerId -> { res, userId, tokenId }
const streams = new Map();
// controllerId -> { rev, sources: Map(source -> { layers, until }), timer }.
// An entry with no source is kept only while its controller is connected, so
// `rev` keeps counting for its logs.
const frames = new Map();
let lastCapWarn = 0;
let lastFullWarn = 0;

const idOf = (controllerId) => String(controllerId);
const newEntry = () => ({ rev: 0, sources: new Map(), timer: null });

/**
 * Close a light stream now: the socket goes, and its 'close' runs the
 * route's cleanup. Callers: this store, routes/lightsDevice.js (the stream's
 * age and its hourly check).
 */
function closeStream(res) {
  if (res.destroyed) return;
  try { res.destroy(); } catch { /* already gone */ }
}

// The streams whose unread bytes are measured at the next turn of the loop.
const measuring = new WeakSet();

/**
 * Write to a light stream. Never throws; a stream whose device has fallen
 * MAX_UNREAD_BYTES behind is closed instead. That is measured at the next
 * turn of the event loop, once per stream however many frames this turn
 * wrote: a response holds what it is written until the turn ends, so right
 * after write() the count also has this turn's frames, read or not.
 * Callers: this store, routes/lightsDevice.js (hello and the heartbeat).
 */
function writeStream(res, text) {
  if (res.destroyed || res.writableEnded) return;
  try { res.write(text); } catch { return; /* the socket died mid-write; its close handler cleans up */ }
  if (measuring.has(res)) return;
  measuring.add(res);
  setImmediate(() => {
    measuring.delete(res);
    if (!res.destroyed && res.writableLength > MAX_UNREAD_BYTES) closeStream(res);
  });
}

// Graceful shutdown only: the retry hint written before it must reach the
// device, and the process closes every socket as it exits.
function safeEnd(res) {
  if (res.destroyed || res.writableEnded) return;
  try { res.end(); } catch { /* already gone */ }
}

/** One Server-Sent Event, as the light streams write it. */
const sseEvent = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

// The sources still lit at `now`, in painting order.
const liveSources = (entry, now) => SOURCES.map((name) => entry.sources.get(name)).filter((s) => s && s.until > now);

// The layers of the sources lit at `now`, and when the first of them ends.
// Each source keeps to the protocol on its own; together they could pass a
// frame's limits, and then the lowest sources are left out until they fit.
function compose(entry, now) {
  const live = liveSources(entry, now);
  for (let from = 0; from < live.length; from += 1) {
    const kept = live.slice(from);
    const layers = kept.flatMap((s) => s.layers);
    if (!validateFrame({ layers }).length) {
      if (from > 0 && now - lastFullWarn > 60_000) {
        lastFullWarn = now;
        logger.warn({ left: from }, 'A light frame passed the protocol limits: its lowest sources were left out');
      }
      return { layers, until: Math.min(...kept.map((s) => s.until)) };
    }
  }
  return { layers: [], until: 0 };
}

// The frame as a device gets it: ttl is the whole seconds LEFT until the
// first source ends, rounded up so a lit frame never reads 0.
function view(entry, now = Date.now()) {
  if (!entry) return { rev: 0, ttl: 0, layers: [] };
  const { layers, until } = compose(entry, now);
  if (!layers.length) return { rev: entry.rev, ttl: 0, layers: [] };
  return { rev: entry.rev, ttl: Math.max(1, Math.ceil((until - now) / 1000)), layers };
}

function send(id, entry) {
  const stream = streams.get(id);
  if (stream) writeStream(stream.res, sseEvent('frame', view(entry)));
}

function forgetIfIdle(id) {
  const entry = frames.get(id);
  if (entry && !entry.sources.size && !streams.has(id)) {
    clearTimeout(entry.timer);
    frames.delete(id);
  }
}

const firstEnd = (entry) => Math.min(...[...entry.sources.values()].map((s) => s.until));

// Wake when the first source ends: drop the sources whose time is up and
// send what the others make (dark once none is left).
function arm(id, entry) {
  clearTimeout(entry.timer);
  entry.timer = null;
  if (!entry.sources.size) return;
  entry.timer = setTimeout(() => {
    if (frames.get(id) !== entry) return;
    const now = Date.now();
    if (firstEnd(entry) > now) { arm(id, entry); return; } // woke early
    for (const [name, source] of entry.sources) if (source.until <= now) entry.sources.delete(name);
    entry.rev += 1;
    send(id, entry);
    arm(id, entry);
    forgetIfIdle(id);
  }, Math.max(0, firstEnd(entry) - Date.now()));
  // A frame never holds the process open (and keeps Jest quiet).
  entry.timer.unref?.();
}

// A layer as it goes on the wire: the four fields, effect and level filled in.
const wireLayer = (layer) => (layer && typeof layer === 'object'
  ? { color: layer.color, effect: layer.effect ?? 'steady', level: layer.level ?? 100, leds: layer.leds }
  : layer);

// The frame changed: count it, wake for its first end, send it.
function changed(id, entry) {
  entry.rev += 1;
  arm(id, entry);
  send(id, entry);
  const frame = view(entry);
  forgetIfIdle(id);
  return { frame };
}

/**
 * Light one source of a controller's frame: `layers` for `ttlS` seconds,
 * replacing what that source showed; an empty `layers` ends the source now.
 * The other sources stay. The frame goes on the controller's stream at once;
 * a controller that connects later gets it with the time left.
 * Callers: services/lightSceneOps (base, highlight), setFrame (setup).
 * Returns { frame }: the whole frame now, or { problems } (English) when the
 * source alone would break the protocol, and then nothing changes.
 */
function setSource(controllerId, source, { layers, ttlS } = {}) {
  if (!SOURCES.includes(source)) throw new Error(`Unknown light source "${source}"`);
  if (!Array.isArray(layers)) return { problems: ['layers must be a list'] };
  const lit = layers.length > 0;
  const wire = layers.map(wireLayer);
  const problems = validateFrame({ ttl: lit ? ttlS : 0, layers: wire });
  if (lit && !(Number.isInteger(ttlS) && ttlS >= 1)) problems.push(`ttl must be 1 to ${LIMITS.ttl} seconds for a frame that lights something`);
  if (problems.length) return { problems };

  const id = idOf(controllerId);
  const entry = frames.get(id) || newEntry();
  frames.set(id, entry);
  if (lit) entry.sources.set(source, { layers: wire, until: Date.now() + ttlS * 1000 });
  else entry.sources.delete(source);
  return changed(id, entry);
}

/**
 * End one source of a controller's frame now; the others stay. A source that
 * is not lit changes nothing and sends nothing.
 * Callers: services/lightSceneOps. Returns { frame }: the whole frame now.
 */
function clearSource(controllerId, source) {
  if (!SOURCES.includes(source)) throw new Error(`Unknown light source "${source}"`);
  const id = idOf(controllerId);
  const entry = frames.get(id);
  if (!entry || !entry.sources.has(source)) return { frame: view(entry) };
  entry.sources.delete(source);
  return changed(id, entry);
}

/**
 * Light the top source, `setup`, of a controller: `layers` for `ttlS`
 * seconds, over whatever a scene shows; an empty `layers` ends it now.
 * Callers: lightControllerOps.testController (the test pattern),
 * lightMapOps (a set-up step). Returns what setSource returns.
 */
function setFrame(controllerId, { layers, ttlS } = {}) {
  return setSource(controllerId, 'setup', { layers, ttlS });
}

/**
 * The frame a controller must show now: { rev, ttl, layers }, ttl in seconds
 * left; { ttl: 0, layers: [] } when it is dark.
 * Callers: routes/lightsDevice.js (GET /api/lights/frame, and the first frame
 * on a new stream).
 */
function getFrame(controllerId) {
  return view(frames.get(idOf(controllerId)));
}

/** Make a controller dark now: every source ends. Returns { frame }: the dark frame. */
function clearFrame(controllerId) {
  const id = idOf(controllerId);
  const entry = frames.get(id) || newEntry();
  frames.set(id, entry);
  entry.sources.clear();
  return changed(id, entry);
}

/** True while the controller holds its stream open. Callers: lightControllerOps. */
function isConnected(controllerId) {
  return streams.has(idOf(controllerId));
}

/**
 * Hold `res` open as the controller's stream, closing the one it had. Refused
 * when the process holds as many streams as it may (eventBus
 * MAX_STREAMS_GLOBAL). Caller: routes/lightsDevice.js GET /stream.
 * Returns { ok: true } or { ok: false, reason: 'global_cap' }.
 */
function attach({ controllerId, userId, tokenId }, res) {
  const id = idOf(controllerId);
  const old = streams.get(id);
  // Replacing a stream adds none, so a device can always take its own place.
  if (!old && eventBus.streamsInUse() >= eventBus.MAX_STREAMS_GLOBAL) {
    if (Date.now() - lastCapWarn > 60_000) {
      lastCapWarn = Date.now();
      logger.warn({ limit: eventBus.MAX_STREAMS_GLOBAL }, 'The stream cap is reached: light controllers are being refused');
    }
    return { ok: false, reason: 'global_cap' };
  }
  if (old) closeStream(old.res);
  streams.set(id, { res, userId: String(userId), tokenId: String(tokenId) });
  return { ok: true };
}

/** The stream `res` closed. A stream that was replaced already is left alone. */
function detach(controllerId, res) {
  const id = idOf(controllerId);
  if (streams.get(id)?.res !== res) return;
  streams.delete(id);
  forgetIfIdle(id);
}

function closeWhere(matches) {
  for (const [id, stream] of streams) {
    if (!matches(stream)) continue;
    closeStream(stream.res);
    streams.delete(id);
    forgetIfIdle(id);
  }
}

/**
 * The controller is gone: close its stream and forget its frame.
 * Caller: lightControllerOps.removeController.
 */
function dropController(controllerId) {
  const id = idOf(controllerId);
  const stream = streams.get(id);
  if (stream) closeStream(stream.res);
  streams.delete(id);
  clearTimeout(frames.get(id)?.timer);
  frames.delete(id);
}

/** Close the stream a revoked token holds (eventBus.dropToken hook). */
function dropToken(tokenId) {
  const token = String(tokenId);
  closeWhere((stream) => stream.tokenId === token);
}

/** Close every stream of a user's controllers (eventBus.dropUser hook). */
function dropUser(userId) {
  const user = String(userId);
  closeWhere((stream) => stream.userId === user);
}

/** Open streams and lit frames, for logs and tests. */
function counts() {
  const now = Date.now();
  let lit = 0;
  for (const entry of frames.values()) if (liveSources(entry, now).length) lit += 1;
  return { streams: streams.size, lit };
}

/**
 * End every stream and forget every frame (graceful shutdown, server.js).
 * Devices go dark when their ttl runs out and reconnect to the new process.
 */
function closeAll({ retryMs = 10000 } = {}) {
  for (const stream of streams.values()) {
    writeStream(stream.res, `retry: ${retryMs}\n\n`);
    safeEnd(stream.res);
  }
  streams.clear();
  for (const entry of frames.values()) clearTimeout(entry.timer);
  frames.clear();
}

eventBus.onDropToken(dropToken);
eventBus.onDropUser(dropUser);
eventBus.addStreamCounter(() => streams.size);

module.exports = {
  SOURCES,
  setSource,
  clearSource,
  setFrame,
  getFrame,
  clearFrame,
  isConnected,
  attach,
  detach,
  dropController,
  dropToken,
  dropUser,
  counts,
  closeAll,
  sseEvent,
  writeStream,
  closeStream,
  MAX_UNREAD_BYTES,
};
