const express = require('express');
const { requireAuth, requireNonDemo } = require('../middleware/auth');
const { requireFeatureOpen } = require('../middleware/featureOpen');
const { passwordConfirmLimiter } = require('../middleware/passwordConfirmLimiter');
const asyncHandler = require('../utils/asyncHandler');
const { listAddOns, registerAddOn, updateAddOn, replaceSecret, removeAddOn } = require('../services/addOnOps');

// The add-ons a member builds: registering one and looking after it. Each
// route is a thin wrapper over services/addOnOps, which holds every rule.
//
// Signed-in sessions only. No route here is in the API-token allowlist
// (middleware/apiTokenAuth.js), so no token, an add-on's own key included, can
// register, read or change an add-on. Not for the public demo: its accounts
// are thrown away, and an add-on outlives the session that made it.
//
// Never behind middleware/idempotency: it stores the answers it repeats, and
// two of these hold a secret.

const router = express.Router();
router.use(requireFeatureOpen('addOns'), requireAuth, requireNonDemo);

const send = (res, result, okStatus = 200) => {
  if (!result.error) return res.status(okStatus).json(result);
  const { status, message, ...rest } = result.error;
  return res.status(status).json({ error: message, ...rest });
};

// The two answers that can hold a secret stay out of every cache.
const noStore = (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); };

// GET /api/add-ons → { addOns, max, rules: { version } }
router.get('/', asyncHandler(async (req, res) => {
  send(res, await listAddOns(req.user.id));
}));

// POST /api/add-ons { password, acceptRules, runsOn, …fields } → 201 { addOn, clientSecret? }
router.post('/', passwordConfirmLimiter, noStore, asyncHandler(async (req, res) => {
  send(res, await registerAddOn({ req }, req.user.id, req.body || {}), 201);
}));

// PATCH /api/add-ons/:id { password, …any of the fields } → { addOn }
router.patch('/:id', passwordConfirmLimiter, asyncHandler(async (req, res) => {
  send(res, await updateAddOn({ req }, req.user.id, req.params.id, req.body || {}));
}));

// POST /api/add-ons/:id/secret { password } → { addOn, clientSecret }
router.post('/:id/secret', passwordConfirmLimiter, noStore, asyncHandler(async (req, res) => {
  send(res, await replaceSecret({ req }, req.user.id, req.params.id, req.body || {}));
}));

// DELETE /api/add-ons/:id { password } → { message }
router.delete('/:id', passwordConfirmLimiter, asyncHandler(async (req, res) => {
  send(res, await removeAddOn({ req }, req.user.id, req.params.id, req.body || {}));
}));

module.exports = router;
