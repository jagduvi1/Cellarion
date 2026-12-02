const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
const { errorBody } = require('../config/errorCodes');
const LightController = require('../models/LightController');
const ApiToken = require('../models/ApiToken');
const User = require('../models/User');
const lightBus = require('../services/lightBus');
const { logAudit, logger } = require('../services/audit');
const { PROTOCOL_VERSION } = require('../utils/lightFrames');

// Cellar lights, the device side (docs/cellar-lights.md): a light controller
// holds its stream open, reads its frame, and reports what it is. The public
// contract is openapi/lights.js, marked experimental until cellar
// lights leaves early access.
//
// Each route takes ONLY the controller's own token (scope `lights`) and finds
// the controller from it, so a request never names a controller and cannot
// reach another. Tokens of other scopes never get here: the allowlist
// (middleware/apiTokenAuth.js) refuses them. The signed-in routes under the
// same prefix are routes/lights.js.

const router = express.Router();

// The stream's lifetime, as routes/events.js: a heartbeat comment every 25 s
// (a device treats 90 s of silence as a lost connection, and the proxies close
// an idle one after 120 s), closed after 24 hours so the device reconnects,
// and an hourly check that the token, the account and the controller are
// still there, for what the drop hooks might have missed.
const HEARTBEAT_MS = 25 * 1000;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const REVALIDATE_MS = 60 * 60 * 1000;
// A device polling its frame moves "last seen" at most this often.
const SEEN_EVERY_MS = 5 * 60 * 1000;

const { MAX_OUTPUTS, MAX_LEDS, OUTPUT_KINDS, FIRMWARE_MAX, MAX_BUDGET_MA } = LightController;

// Each route counts for each token, so one device that misbehaves slows only
// itself. The stream allows a reconnect every half minute: enough for a
// patchy Wi-Fi, and it stops two boards set up with the same token from
// taking the stream from each other every second (each new stream ends the
// other one). A frame read every 15 s, a status report every 30 s.
function tokenLimiter(name, max) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max,
    keyGenerator: (req) => `tok:${req.apiToken.id}`,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: name, limit: max });
      res.status(429).json({ error: 'Too many requests from this light controller, slow down' });
    },
  });
}
const streamLimiter = tokenLimiter('lights_stream', 30);
const frameLimiter = tokenLimiter('lights_frame', 60);
const statusLimiter = tokenLimiter('lights_status', 30);

// A signed-in session reaches these routes (requireAuth accepts it) and is
// refused here: there is no controller to find from it.
function requireLightsToken(req, res, next) {
  if (!req.apiToken || !(req.apiToken.scopes || []).includes('lights')) {
    return res.status(403).json(errorBody('lights_device_token_required'));
  }
  return next();
}

const loadController = asyncHandler(async (req, res, next) => {
  const controller = await LightController.findOne({ token: req.apiToken.id });
  if (!controller) return res.status(404).json(errorBody('lights_controller_not_found'));
  req.lightController = controller;
  return next();
});

const device = (limiter) => [requireAuth, requireLightsToken, limiter, loadController];

function markSeen(controllerId) {
  LightController.updateOne({ _id: controllerId }, { $set: { lastSeenAt: new Date() } })
    .catch((err) => logger.warn({ err, controllerId: String(controllerId) }, 'Could not record when a light controller was last seen'));
}

// Still the same controller, token and account; its last-seen time moves on.
async function streamStillValid(controllerId, userId, tokenId) {
  const [user, token] = await Promise.all([
    User.findById(userId).select('deletionScheduledFor').lean(),
    ApiToken.findOne({ _id: tokenId, revokedAt: null }).select('_id').lean(),
  ]);
  if (!user || user.deletionScheduledFor || !token) return false;
  const seen = await LightController.updateOne({ _id: controllerId, token: tokenId }, { $set: { lastSeenAt: new Date() } });
  return seen.matchedCount > 0;
}

// GET /api/lights/stream — Server-Sent Events: `hello`, then the current
// frame, then every new frame; a `: hb` comment in between.
router.get('/stream', ...device(streamLimiter), (req, res) => {
  const controller = req.lightController;
  const controllerId = String(controller._id);
  const tokenId = req.apiToken.id;
  const attached = lightBus.attach({ controllerId, userId: req.user.id, tokenId }, res);
  if (!attached.ok) {
    res.set('Retry-After', '60');
    return res.status(429).json(errorBody('lights_streams_full'));
  }

  res.set({
    'Content-Type': 'text/event-stream',
    // no-transform keeps compression() away: it would hold the frames back.
    'Cache-Control': 'no-cache, no-transform',
    // nginx: do not buffer this response.
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  const hello = { protocol: PROTOCOL_VERSION, controller: { id: controllerId, name: controller.name }, heartbeatS: HEARTBEAT_MS / 1000 };
  // Every write goes through the store's writer, which closes a stream whose
  // device stopped reading; and the stream is closed by destroying it, never
  // by ending it, so 'close' fires and clears these timers even then.
  lightBus.writeStream(res, `retry: 5000\n\n${lightBus.sseEvent('hello', hello)}${lightBus.sseEvent('frame', lightBus.getFrame(controllerId))}`);
  markSeen(controllerId);

  const heartbeat = setInterval(() => lightBus.writeStream(res, ': hb\n\n'), HEARTBEAT_MS);

  const maxAge = setTimeout(() => lightBus.closeStream(res), MAX_AGE_MS);

  const revalidate = setInterval(() => {
    streamStillValid(controllerId, req.user.id, tokenId)
      .then((valid) => { if (!valid) lightBus.closeStream(res); })
      .catch((err) => logger.warn({ err, controllerId }, 'Could not recheck a light controller stream; it stays open until the next check'));
  }, REVALIDATE_MS);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(heartbeat);
    clearInterval(revalidate);
    clearTimeout(maxAge);
    lightBus.detach(controllerId, res);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  // The socket may have died while the token and the controller were looked
  // up: then 'close' fired before the listeners above and never fires again.
  if (req.destroyed || res.destroyed || res.writableEnded) cleanup();
});

// GET /api/lights/frame — the current frame as one answer, for a client that
// cannot hold a stream.
router.get('/frame', ...device(frameLimiter), (req, res) => {
  const controller = req.lightController;
  if (!controller.lastSeenAt || Date.now() - controller.lastSeenAt.getTime() > SEEN_EVERY_MS) markSeen(controller._id);
  res.set('Cache-Control', 'no-store');
  res.json(lightBus.getFrame(controller._id));
});

/**
 * The fields of a status report Cellarion keeps, checked against the model's
 * limits. Fields it does not keep (protocol, uptimeS) and fields it does not
 * know are ignored; a field left out keeps its stored value.
 * Returns { set, problems }.
 */
function parseStatus(body) {
  const problems = [];
  const set = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { set, problems: ['The body must be a JSON object'] };

  if (body.firmware !== undefined) {
    const firmware = body.firmware === null ? '' : body.firmware;
    if (typeof firmware !== 'string' || firmware.trim().length > FIRMWARE_MAX) problems.push(`firmware must be text of at most ${FIRMWARE_MAX} characters`);
    else set.firmware = firmware.trim();
  }

  if (body.outputs !== undefined) {
    const outputs = Array.isArray(body.outputs) ? body.outputs : null;
    const fits = (o) => o && typeof o === 'object' && Number.isInteger(o.leds) && o.leds >= 1 && o.leds <= MAX_LEDS
      && (o.kind === undefined || OUTPUT_KINDS.includes(o.kind));
    if (!outputs || outputs.length > MAX_OUTPUTS || !outputs.every(fits)) {
      problems.push(`outputs must be a list of at most ${MAX_OUTPUTS} strips, each { leds: 1 to ${MAX_LEDS}, kind: ${OUTPUT_KINDS.join(' or ')} }`);
    } else if (outputs.reduce((sum, o) => sum + o.leds, 0) > MAX_LEDS) {
      problems.push(`A controller has at most ${MAX_LEDS} LEDs on all outputs together`);
    } else {
      set.outputs = outputs.map((o) => ({ leds: o.leds, kind: o.kind || 'rgb' }));
    }
  }

  if (body.budgetMa !== undefined) {
    if (body.budgetMa === null || (Number.isInteger(body.budgetMa) && body.budgetMa >= 0 && body.budgetMa <= MAX_BUDGET_MA)) set.budgetMa = body.budgetMa;
    else problems.push(`budgetMa must be a whole number of mA from 0 to ${MAX_BUDGET_MA}`);
  }

  if (body.rssi !== undefined) {
    if (body.rssi === null || (typeof body.rssi === 'number' && Number.isFinite(body.rssi))) set.lastRssi = body.rssi === null ? null : Math.round(body.rssi);
    else problems.push('rssi must be a number (dBm)');
  }
  return { set, problems };
}

// POST /api/lights/status — what the device is: firmware, strips, power
// budget, Wi-Fi signal. No audit row: it is the device describing itself,
// like a climate reading, and a device may report every few minutes. The
// report stores no address of the device; where its requests come from is in
// the daily token.used audit row (middleware/apiTokenAuth.js), as for any token.
router.post('/status', ...device(statusLimiter), asyncHandler(async (req, res) => {
  const { set, problems } = parseStatus(req.body);
  if (problems.length) return res.status(400).json(errorBody('lights_status_invalid', { problems }));
  let result;
  try {
    // The model's own checks run too: the last word on what may be stored.
    result = await LightController.updateOne(
      { _id: req.lightController._id },
      { $set: { ...set, lastSeenAt: new Date() } },
      { runValidators: true },
    );
  } catch (err) {
    if (err.name !== 'ValidationError') throw err;
    return res.status(400).json(errorBody('lights_status_invalid', { problems: Object.values(err.errors).map((e) => e.message) }));
  }
  // Removed while the report was on its way.
  if (!result.matchedCount) return res.status(404).json(errorBody('lights_controller_not_found'));
  return res.json({ ok: true });
}));

module.exports = router;
module.exports.parseStatus = parseStatus;
