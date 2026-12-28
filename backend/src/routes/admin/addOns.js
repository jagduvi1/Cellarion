const express = require('express');
const { requireAuth, requireRole } = require('../../middleware/auth');
const asyncHandler = require('../../utils/asyncHandler');
const { listForAdmin, stopAddOn, startAddOn, removeForGood } = require('../../services/addOnAdmin');
const { approve, refuse, takeMarkBack } = require('../../services/addOnCheck');

// Admin → Add-ons: every add-on with its builder and how much it is used, the switch
// that stops one (services/addOnAdmin), and the check (services/addOnCheck). Open whatever the state of the add-ons
// feature: an add-on must be stoppable before the feature is opened, and after it is
// closed.
const router = express.Router();
router.use(requireAuth, requireRole('admin'));

const DAYS = Object.freeze({ usual: 30, max: 90 });

const send = (res, result) => {
  if (!result.error) return res.json(result);
  const { status, message, ...rest } = result.error;
  return res.status(status).json({ error: message, ...rest });
};

// GET /api/admin/add-ons?days= → { days, addOns }
router.get('/', asyncHandler(async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || DAYS.usual, 1), DAYS.max);
  send(res, await listForAdmin({ days }));
}));

// POST /api/admin/add-ons/:clientId/stop { reason } → { stopped: { at, reason } }
router.post('/:clientId/stop', asyncHandler(async (req, res) => {
  send(res, await stopAddOn({ req }, req.params.clientId, req.body || {}));
}));

// POST /api/admin/add-ons/:clientId/start → { stopped: null }
router.post('/:clientId/start', asyncHandler(async (req, res) => {
  send(res, await startAddOn({ req }, req.params.clientId));
}));

// POST /api/admin/add-ons/:clientId/check { version } → { check, slug }: the mark, and its page for everybody
router.post('/:clientId/check', asyncHandler(async (req, res) => {
  send(res, await approve({ req }, req.params.clientId, req.body || {}));
}));

// POST /api/admin/add-ons/:clientId/refuse { reason } → { check }
router.post('/:clientId/refuse', asyncHandler(async (req, res) => {
  send(res, await refuse({ req }, req.params.clientId, req.body || {}));
}));

// DELETE /api/admin/add-ons/:clientId/check { reason } → { check }: the mark is taken back
router.delete('/:clientId/check', asyncHandler(async (req, res) => {
  send(res, await takeMarkBack({ req }, req.params.clientId, req.body || {}));
}));

// DELETE /api/admin/add-ons/:clientId → { message }
router.delete('/:clientId', asyncHandler(async (req, res) => {
  send(res, await removeForGood({ req }, req.params.clientId));
}));

module.exports = router;
