const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
const { rateLimitKey } = require('../utils/clientIp');
const { logAudit } = require('../services/audit');
const { getCellarLights, setScene } = require('../services/lightSceneOps');
const { SCENE_WINDOW_MS, SCENES_PER_PERSON } = require('../config/lightLimits');

// Cellar lights: what a cellar's lights show, mounted at
// /api/cellars/:id/lights (app.js, before the cellar routes). Each route is a
// thin wrapper over services/lightSceneOps, which says who may. Open to every
// member.
//
// Signed-in sessions only: middleware/apiTokenAuth.js refuses every API token
// here (TOKEN_EXCLUSIONS), also a `read` token the deprecated rule for
// /api/cellars would otherwise let through. A token reaches the same service
// through the MCP tools (mcp/tools/lights.js), by its read and write scopes.

const router = express.Router({ mergeParams: true });

const send = (res, result, okStatus = 200) => {
  if (!result.error) return res.status(okStatus).json(result);
  const { status, message, ...rest } = result.error;
  return res.status(status).json({ error: message, ...rest });
};

// The rack view sends its scene again whenever its search or its "Color by"
// changes (a pause in typing apart), so a sitting is tens of scenes, none of
// which stores anything. They are left out of the app's limits for each
// address (app.js) and limited here instead: for each address before the
// session is read, and for each person after.
function sceneLimiter(name, max, keyGenerator) {
  return rateLimit({
    windowMs: SCENE_WINDOW_MS,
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
const sceneAddressLimiter = sceneLimiter('lights_scene_address', 900, (req) => rateLimitKey(req));
const scenePersonLimiter = sceneLimiter('lights_scene', SCENES_PER_PERSON, (req) => `lightscene:${req.user.id}`);

// GET /api/cellars/:id/lights → { controllers, racks, scene }. Any member.
router.get('/', requireAuth, asyncHandler(async (req, res) => {
  send(res, await getCellarLights({ req }, req.user.id, req.params.id));
}));

// POST /api/cellars/:id/lights/scene { scene: locate | place | lens | zone | off, … } →
// what was lit and what could not be. Any member.
router.post('/scene', sceneAddressLimiter, requireAuth, scenePersonLimiter, asyncHandler(async (req, res) => {
  send(res, await setScene({ req }, req.user.id, req.params.id, req.body));
}));

module.exports = router;
