const express = require('express');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { getSecuritySummary } = require('../../services/securityAlertJob');
const { listSecurityEvents } = require('../../services/securityWatch');
const asyncHandler = require('../../utils/asyncHandler');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

// GET /api/admin/security/summary — 24h counts for the SuperAdmin nav badge.
router.get('/summary', async (_req, res) => {
  try {
    res.json(await getSecuritySummary());
  } catch (err) {
    console.error('[admin/security] summary error:', err);
    res.status(500).json({ error: 'Failed to load security summary' });
  }
});

// GET /api/admin/security/events — what the security watch reported in the
// last 30 days (admin-only actions, events on accounts that hold a role), and
// whether it is being emailed to the contact address.
router.get('/events', asyncHandler(async (_req, res) => {
  res.json(await listSecurityEvents());
}));

module.exports = router;
