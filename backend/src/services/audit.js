const pino = require('pino');
const AuditLog = require('../models/AuditLog');
const { getClientIp } = require('../utils/clientIp');
const eventBus = require('./eventBus');
const { bumpDataVersion } = require('./dataVersion');

// SSE nudges (docs/ha-push-events.md §1): audit is the one funnel every
// significant mutation already flows through on its success path, so it doubles
// as the stats_changed emitter — a new bottle/cellar route gets push support by
// following the existing "audit your mutations" rule, with no second hook to
// forget. Only actions in these categories are user-visible wine-data changes;
// the emit targets the acting user (each account watches its own stream).
const STATS_CHANGED_PREFIXES = ['bottle.', 'cellar.'];
// Rack changes leave the statistics alone but change what a cellar looks like:
// the rack layout in the offline copy (its 304 check in routes/offline reads
// the data version), MCP rack reads, the token bottle list. They move the data
// version and the MCP caches like wine-data changes, without the stats push.
// Climate device and bounds changes ride in the cellar list (cellar.climate),
// which token polls read from memory.
const DATA_CHANGED_PREFIXES = [...STATS_CHANGED_PREFIXES, 'rack.', 'climate.'];

// Rack changes send their own event, racks_changed: where bottles are has
// changed, the statistics have not. A racking session is hundreds of
// placements and a stream client refreshes on every event, so a user hears of
// the first change at once and then at most once per RACK_NUDGE_MS while the
// changes go on (the last one is always announced).
const RACK_PREFIX = 'rack.';
const RACK_NUDGE_MS = 30 * 1000;
const rackNudges = new Map(); // userId -> { again: action | null }
function nudgeRacks(userId, action) {
  const key = String(userId);
  const quiet = rackNudges.get(key);
  if (quiet) { quiet.again = action; return; }
  eventBus.emit(key, 'racks_changed', { reason: action });
  const state = { again: null };
  rackNudges.set(key, state);
  const timer = setTimeout(() => {
    rackNudges.delete(key);
    if (state.again) nudgeRacks(key, state.again);
  }, RACK_NUDGE_MS);
  // Never hold the process open for a pending nudge.
  timer.unref?.();
}

// A cellar's bottles, racks or light maps changed: whoever listens is told
// which cellar, at once (services/lightSceneOps lights a scene again, so a
// bottle taken out of its rack goes dark). Every such change is audited on its
// success path with the cellar's id, which makes this funnel the one place to
// hear of them all; drinking a bottle is a bottle.* action, not a rack.* one.
// Listeners register themselves, so audit requires none of them.
const CELLAR_CHANGE_PREFIXES = ['bottle.', 'rack.', 'cellar.', 'lights.map.'];
const cellarChangeListeners = new Set();
/** Hear of every audited change in a cellar: listener(cellarId, action). Returns a function that stops it. */
function onCellarChange(listener) {
  cellarChangeListeners.add(listener);
  return () => cellarChangeListeners.delete(listener);
}
function tellCellarChanged(cellarId, action) {
  if (!cellarId || !CELLAR_CHANGE_PREFIXES.some((p) => action.startsWith(p))) return;
  for (const listener of cellarChangeListeners) {
    try { listener(String(cellarId), action); } catch (err) { logger.warn({ err, action }, 'A cellar change listener failed'); }
  }
}

// Invalidate a user's MCP read caches on any wine-data mutation. Lazy-required
// so these MCP modules stay off audit's load path (they pull the tool
// registry, whose search dep is ESM-only and unparseable by jest). Never
// throws: a cache miss must not fail a mutation.
//
// Debounced per user: a bulk_add of 24 bottles fires 24 bottle.* audits
// within milliseconds, each doing two full Map scans (up to ~4000 string
// compares) for the SAME user — the first bust already cleared everything, the
// rest are pure waste. Collapse repeats within a short window; the cache already
// tolerates a 60s stale window, so a sub-window skip can never serve stale data
// that a synchronous batch would have re-populated (reads don't run mid-batch).
const lastBustAt = new Map(); // userId -> ms
const BUST_DEBOUNCE_MS = 250;
function bustMcpCaches(userId) {
  if (!userId) return;
  const key = String(userId);
  const now = Date.now();
  const prev = lastBustAt.get(key);
  if (prev && now - prev < BUST_DEBOUNCE_MS) return; // already busted this instant
  // Bounded: drop the oldest half rather than grow unbounded.
  if (lastBustAt.size >= 5000) { let drop = 2500; for (const k of lastBustAt.keys()) { if (drop-- <= 0) break; lastBustAt.delete(k); } }
  lastBustAt.set(key, now);
  try {
    require('../mcp/tools/stats').bustStats(userId);
    require('../mcp/resultCache').bustUser(userId);
  } catch { /* cache is best-effort */ }
}

// Structured logger — outputs newline-delimited JSON to stdout.
// In Docker this is captured by the container runtime.
// Use pino-pretty in development: node server.js | pino-pretty
const logger = pino({
  name: 'audit',
  level: process.env.LOG_LEVEL || 'info'
});

/**
 * Fire-and-forget audit log entry.
 *
 * @param {object|null} req - Express request (for actor + userAgent). Pass
 *                            null for system-initiated events with no request
 *                            (e.g. Stripe webhooks, scheduled jobs) — the actor
 *                            is then recorded as 'system'.
 * @param {string} action - Dot-separated action name, e.g. 'bottle.add'
 * @param {object} resource - { type, id, cellarId } — what was acted on
 * @param {object} detail   - Action-specific payload (wineName, email, etc.)
 *
 * What an add-on did is logged as its member's act, for that is whose key it
 * holds. So `detail.addOn` ({ clientId, name }) is written here and not by the
 * callers: no write of an add-on can then be missing it.
 */
function logAudit(req, action, resource = {}, detail = {}) {
  const addOn = req?.apiToken?.addOn;
  const entry = {
    actor: {
      userId:    req?.user?.id    || null,
      role:      req?.user?.roles?.[0]  || (req ? 'anonymous' : 'system'),
      ipAddress: getClientIp(req),
      // Set by middleware/apiTokenAuth.js, and carried by an MCP session's
      // request snapshot (mcp/requestSnapshot.js). Only a well-formed id: a
      // value the schema cannot cast would fail the whole row.
      ...(typeof req?.apiToken?.id === 'string' && /^[a-f0-9]{24}$/i.test(req.apiToken.id) ? { tokenId: req.apiToken.id } : {})
    },
    action,
    resource,
    detail: addOn ? { ...detail, addOn } : detail,
    userAgent: req?.headers?.['user-agent']
  };

  // Structured stdout log — visible in docker logs. REDACTED: the
  // container/log-aggregation stream is an independent copy of the audit trail
  // with no TTL and no erasure path, so it must never carry identifiers. Only
  // actor userId + role, the action, and the resource type/ids are emitted
  // (pino stamps the timestamp). actor.ipAddress, the userAgent, and every
  // detail field (username/email/sharedWith/invitedEmail, …) stay ONLY in the
  // MongoDB copy below, which is TTL'd and scrubbed on account erasure. The
  // redacted object is built by explicit field pick — not by deleting keys —
  // so no nested detail field can leak through a missed path.
  logger.info({
    actor: { userId: entry.actor.userId, role: entry.actor.role },
    action,
    resource: {
      type: resource.type ?? null,
      id: resource.id ?? null,
      cellarId: resource.cellarId ?? null,
    },
  }, action);

  // Persist to MongoDB asynchronously — never blocks the response. The
  // promise (which never rejects) is returned at the end for the rare caller
  // that must wait for the row, such as a script about to disconnect.
  const persisted = AuditLog.create(entry).catch(err =>
    logger.error({ err }, 'Failed to persist audit log entry')
  );

  tellCellarChanged(resource.cellarId, action);

  // SSE push nudge — debounced in the bus, no-op when the user has no open
  // stream. System-actor events (req = null, e.g. retention jobs) are skipped:
  // there is no acting user to notify.
  if (entry.actor.userId && DATA_CHANGED_PREFIXES.some(p => action.startsWith(p))) {
    // Bust the MCP read caches and move the data version (services/dataVersion
    // — the REST stats and polling caches) for the affected user BEFORE the
    // push, so a client that re-reads on the nudge recomputes instead of being
    // served the old answer. Lazy-require keeps the MCP modules off audit's
    // load path. Same owner-resolution as the push below.
    const statsChanged = STATS_CHANGED_PREFIXES.some(p => action.startsWith(p));
    const racksChanged = action.startsWith(RACK_PREFIX);
    const touch = (userId) => {
      bumpDataVersion(userId);
      bustMcpCaches(userId);
      if (statsChanged) eventBus.emit(userId, 'stats_changed', { reason: action });
      if (racksChanged) nudgeRacks(userId, action);
    };
    touch(entry.actor.userId);

    // Shared cellars: /api/stats aggregates the OWNER's bottles, so when a
    // member (or an admin) mutates a bottle, it is the owner's stats that
    // changed — invalidate and nudge them too. Prefer the cellar
    // requireBottleAccess already loaded onto the request; otherwise resolve
    // the owner from the audited cellarId. Always: the owner's caches must
    // move even when nobody has a push stream open, or the owner's MCP caches
    // stay stale for their 60 s window. The request's cellar speaks only for a
    // row about that cellar: a move writes its move.in row on the destination,
    // whose owner may be someone else.
    const reqCellar = req?.cellar;
    const rowIsAboutReqCellar = !reqCellar?._id || !resource.cellarId
      || String(reqCellar._id) === String(resource.cellarId);
    const ownerFromReq = rowIsAboutReqCellar ? reqCellar?.user : null;
    if (ownerFromReq) {
      if (String(ownerFromReq) !== String(entry.actor.userId)) touch(ownerFromReq);
    } else if (resource.cellarId) {
      // Cast-guard before querying: every caller passes a document ObjectId
      // today, but logAudit is a generic funnel — accept only a plain 24-hex
      // id so no query-operator object can ever reach the lookup.
      const cellarId = String(resource.cellarId);
      if (/^[a-f0-9]{24}$/i.test(cellarId)) {
        const Cellar = require('../models/Cellar');
        Cellar.findById(cellarId).select('user').lean()
          .then(cellar => {
            if (cellar && String(cellar.user) !== String(entry.actor.userId)) touch(cellar.user);
          })
          .catch(() => {});
      }
    }
  }
  return persisted;
}

module.exports = { logAudit, logger, onCellarChange };
