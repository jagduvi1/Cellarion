const express = require('express');
const { requireAuth, requireRole } = require('../../middleware/auth');
const { getSecuritySummary } = require('../../services/securityAlertJob');
const { listSecurityEvents } = require('../../services/securityWatch');
const { loadTripwires, addTripwire, removeTripwire } = require('../../services/tripwires');
const { logAudit } = require('../../services/audit');
const asyncHandler = require('../../utils/asyncHandler');
const { sendServiceFail } = require('../../utils/serviceResult');
const { isValidId } = require('../../utils/validation');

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

// The audit row of a tripwire change holds how many there are now, never
// which account: the audit log is in the database, and the database must not
// show which account is bait (services/tripwires).
const auditTripwires = (req, result) =>
  logAudit(req, 'admin.settings.tripwires.update', {}, { accounts: result.accounts.length });

// GET /api/admin/security/tripwires — the tripwire accounts, and how many
// marks match no account any more.
router.get('/tripwires', asyncHandler(async (_req, res) => {
  res.json(await loadTripwires());
}));

// POST /api/admin/security/tripwires { username } — make an ordinary member
// account a tripwire.
router.post('/tripwires', asyncHandler(async (req, res) => {
  const result = await addTripwire(req.body?.username, req.user.id);
  if (!result.ok) return sendServiceFail(res, result);
  auditTripwires(req, result);
  res.status(201).json({ accounts: result.accounts, lost: result.lost });
}));

// DELETE /api/admin/security/tripwires/:id — stop watching an account.
router.delete('/tripwires/:id', asyncHandler(async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid account id' });
  const result = await removeTripwire(req.params.id, req.user.id);
  if (!result.ok) return sendServiceFail(res, result);
  auditTripwires(req, result);
  res.json({ accounts: result.accounts, lost: result.lost });
}));

module.exports = router;
