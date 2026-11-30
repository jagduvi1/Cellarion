const express = require('express');
const { requireAuth, requireNonDemo } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
const { passwordConfirmLimiter } = require('../middleware/passwordConfirmLimiter');
const { listControllers, createController, updateController, removeController, testController } = require('../services/lightControllerOps');

// Cellar lights: the light controllers of the signed-in user. Each route is a
// thin wrapper over services/lightControllerOps. Open to every member: the
// early-access flag (cellarLights) only decides who sees the screens.
//
// Signed-in sessions only. No route here is in the API-token allowlist
// (middleware/apiTokenAuth.js), so no token, a controller's own included, can
// list, add, remove or test controllers. A controller's own routes (its
// stream, frame and status) are routes/lightsDevice.js, mounted first.

const router = express.Router();
router.use(requireAuth);

const send = (res, result, okStatus = 200) => {
  if (!result.error) return res.status(okStatus).json(result);
  const { status, message, ...rest } = result.error;
  return res.status(status).json({ error: message, ...rest });
};

// GET /api/lights/controllers → { controllers, maxControllers }
router.get('/controllers', asyncHandler(async (req, res) => {
  send(res, await listControllers(req.user.id));
}));

// POST /api/lights/controllers { name, cellarId?, password } → 201 { controller, token }
// The token is in this answer only. Adding a controller confirms the account
// password, so it shares the one limiter of every password-confirming route.
// Not for the public demo: its accounts are thrown away, and a token outlives
// the session that made it.
router.post('/controllers', requireNonDemo, passwordConfirmLimiter, asyncHandler(async (req, res) => {
  send(res, await createController({ req }, req.user.id, req.body || {}), 201);
}));

// PUT /api/lights/controllers/:id { name?, cellarId? } (cellarId null takes it out of its cellar)
router.put('/controllers/:id', asyncHandler(async (req, res) => {
  send(res, await updateController({ req }, req.user.id, req.params.id, req.body || {}));
}));

// DELETE /api/lights/controllers/:id — also ends the controller's token
router.delete('/controllers/:id', asyncHandler(async (req, res) => {
  send(res, await removeController({ req }, req.user.id, req.params.id));
}));

// POST /api/lights/controllers/:id/test → { frame } — the test pattern for 30
// seconds; 409 when the controller is not connected.
router.post('/controllers/:id/test', asyncHandler(async (req, res) => {
  send(res, await testController({ req }, req.user.id, req.params.id));
}));

module.exports = router;
