const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
const { rateLimitKey } = require('../utils/clientIp');
const { logAudit } = require('../services/audit');
const {
  getLightMap, saveLightMap, removeLightMap, suggestLightRows, probeLights,
} = require('../services/lightMapOps');

// Cellar lights: a rack's light map, mounted at /api/racks/:id/light-map
// (app.js, before the rack routes). Each route is a thin wrapper over
// services/lightMapOps, which says who may do what. Open to every member: the
// early-access flag (cellarLights) only decides who sees the set-up screen.
//
// Signed-in sessions only: no rule in the API-token allowlist
// (middleware/apiTokenAuth.js) reaches these paths.

const router = express.Router({ mergeParams: true });

const send = (res, result, okStatus = 200) => {
  if (!result.error) return res.status(okStatus).json(result);
  const { status, message, ...rest } = result.error;
  return res.status(status).json({ error: message, ...rest });
};

// The probe answers every move of the set-up's slider and every place of its
// walk-through: a few hundred requests in one sitting, none of which stores
// anything. So it is left out of the app's limits for each address
// (app.js) and limited here instead: generously for each address before the
// session is read, and for each person after.
function probeLimiter(name, max, keyGenerator) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max,
    keyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: name, limit: max });
      res.status(429).json({ error: 'Too many requests, please try again later' });
    },
  });
}
const probeAddressLimiter = probeLimiter('lights_probe_address', 3000, (req) => rateLimitKey(req));
const probePersonLimiter = probeLimiter('lights_probe', 1500, (req) => `lightprobe:${req.user.id}`);

// GET /api/racks/:id/light-map → the rack's rows of places, its bottles, the
// map or null, stale, usable. Any member of the rack's cellar.
router.get('/', requireAuth, asyncHandler(async (req, res) => {
  send(res, await getLightMap({ req }, req.user.id, req.params.id));
}));

// PUT /api/racks/:id/light-map { controllerId, output, rows: [{ row, ledFirst,
// ledLast }], ledsPerPlace, nudges } → the same answer as GET.
router.put('/', requireAuth, asyncHandler(async (req, res) => {
  send(res, await saveLightMap({ req }, req.user.id, req.params.id, req.body));
}));

// DELETE /api/racks/:id/light-map → { message }
router.delete('/', requireAuth, asyncHandler(async (req, res) => {
  send(res, await removeLightMap({ req }, req.user.id, req.params.id));
}));

// POST /api/racks/:id/light-map/suggest { controllerId, output?, marked } →
// every row guessed from the marked ones. Changes nothing.
router.post('/suggest', requireAuth, asyncHandler(async (req, res) => {
  send(res, await suggestLightRows({ req }, req.user.id, req.params.id, req.body));
}));

// POST /api/racks/:id/light-map/probe — one LED { controllerId, output?, led,
// count?, color? } or one place of a draft { draft, place }, lit for a
// minute; 409 when the controller is not connected.
router.post('/probe', probeAddressLimiter, requireAuth, probePersonLimiter, asyncHandler(async (req, res) => {
  send(res, await probeLights({ req }, req.user.id, req.params.id, req.body));
}));

module.exports = router;
