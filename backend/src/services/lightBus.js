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
 * - One stream for each controller. A new one ends the old one, so a
 *   half-dead connection can never keep a device from reconnecting.
 * - A frame ends by itself: when its time is up the dark frame is sent.
 * - The streams count toward the process's total (eventBus
 *   MAX_STREAMS_GLOBAL), never toward a person's event streams.
 * - They close when the controller is removed (dropController), its token is
 *   revoked (eventBus.dropToken) or its owner's account has a credential
 *   event (eventBus.dropUser: a password change or reset, a deletion
 *   request, the last signed-in session ending, a role change). A device
 *   whose token still works reconnects and gets its frame again; after a
 *   deletion request its token is refused.
 */
const eventBus = require('./eventBus');
const { logger } = require('./audit');
const { validateFrame, LIMITS } = require('../utils/lightFrames');

// controllerId -> { res, userId, tokenId }
const streams = new Map();
// controllerId -> { rev, layers, until, timer }. A dark entry is kept only
// while its controller is connected, so `rev` keeps counting for its logs.
const frames = new Map();
let lastCapWarn = 0;

const idOf = (controllerId) => String(controllerId);

function safeWrite(res, text) {
  if (res.destroyed || res.writableEnded) return;
  try { res.write(text); } catch { /* the socket died mid-write; its close handler cleans up */ }
}

function safeEnd(res) {
  if (res.destroyed || res.writableEnded) return;
  try { res.end(); } catch { /* already gone */ }
}

/** One Server-Sent Event, as the light streams write it. */
const sseEvent = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

// The frame as a device gets it: ttl is the whole seconds LEFT, rounded up so
// a lit frame never reads 0.
function view(entry, now = Date.now()) {
  if (!entry || !entry.layers.length || entry.until <= now) return { rev: entry ? entry.rev : 0, ttl: 0, layers: [] };
  return { rev: entry.rev, ttl: Math.max(1, Math.ceil((entry.until - now) / 1000)), layers: entry.layers };
}

function send(id, entry) {
  const stream = streams.get(id);
  if (stream) safeWrite(stream.res, sseEvent('frame', view(entry)));
}

function forgetIfIdle(id) {
  const entry = frames.get(id);
  if (entry && !entry.layers.length && !streams.has(id)) frames.delete(id);
}

function goDark(id, entry) {
  clearTimeout(entry.timer);
  entry.timer = null;
  entry.rev += 1;
  entry.layers = [];
  entry.until = 0;
  send(id, entry);
  forgetIfIdle(id);
}

function arm(id, entry) {
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    if (frames.get(id) !== entry || !entry.layers.length) return;
    if (entry.until > Date.now()) arm(id, entry); // woke early
    else goDark(id, entry);
  }, Math.max(0, entry.until - Date.now()));
  // A frame never holds the process open (and keeps Jest quiet).
  entry.timer.unref?.();
}

// A layer as it goes on the wire: the four fields, effect and level filled in.
const wireLayer = (layer) => (layer && typeof layer === 'object'
  ? { color: layer.color, effect: layer.effect ?? 'steady', level: layer.level ?? 100, leds: layer.leds }
  : layer);

/**
 * Light a controller: `layers` for `ttlS` seconds, then dark. Sends the frame
 * on the controller's stream at once; a controller that connects later gets
 * it with the time left. An empty `layers` is dark at once.
 * Callers: lightControllerOps.testController. Returns { frame } or
 * { problems } (English) when the frame would break the protocol.
 */
function setFrame(controllerId, { layers, ttlS } = {}) {
  const id = idOf(controllerId);
  if (!Array.isArray(layers)) return { problems: ['layers must be a list'] };
  const entry = frames.get(id) || { rev: 0, layers: [], until: 0, timer: null };
  const lit = layers.length > 0;
  const frame = { rev: entry.rev + 1, ttl: lit ? ttlS : 0, layers: layers.map(wireLayer) };
  const problems = validateFrame(frame);
  if (lit && !(Number.isInteger(ttlS) && ttlS >= 1)) problems.push(`ttl must be 1 to ${LIMITS.ttl} seconds for a frame that lights something`);
  if (problems.length) return { problems };

  if (!lit) {
    if (!frames.has(id)) frames.set(id, entry);
    goDark(id, entry);
    return { frame: view(entry) };
  }
  entry.rev = frame.rev;
  entry.layers = frame.layers;
  entry.until = Date.now() + ttlS * 1000;
  frames.set(id, entry);
  arm(id, entry);
  send(id, entry);
  return { frame: view(entry) };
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

/** Make a controller dark now. Returns { frame }: the dark frame. */
function clearFrame(controllerId) {
  return setFrame(controllerId, { layers: [] });
}

/** True while the controller holds its stream open. Callers: lightControllerOps. */
function isConnected(controllerId) {
  return streams.has(idOf(controllerId));
}

/**
 * Hold `res` open as the controller's stream, ending the one it had. Refused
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
  if (old) safeEnd(old.res);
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
    safeEnd(stream.res);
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
  if (stream) safeEnd(stream.res);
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
  let lit = 0;
  for (const entry of frames.values()) if (entry.layers.length) lit += 1;
  return { streams: streams.size, lit };
}

/**
 * End every stream and forget every frame (graceful shutdown, server.js).
 * Devices go dark when their ttl runs out and reconnect to the new process.
 */
function closeAll({ retryMs = 10000 } = {}) {
  for (const stream of streams.values()) {
    safeWrite(stream.res, `retry: ${retryMs}\n\n`);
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
};
