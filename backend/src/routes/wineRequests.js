const express = require('express');
const { requireAuth, requireNonDemo } = require('../middleware/auth');
const { logAudit } = require('../services/audit');
const WineRequest = require('../models/WineRequest');
const registryBridge = require('../services/registryBridge');
const { findVisibleWine } = require('../services/wineVisibility');
const { createWineRequest } = require('../services/accountOps');
const { originFrom } = require('../utils/contributionOrigin');
const { WINE_LIST_SELECT } = require('../config/constants');
const { coerceStringQuery } = require('../utils/validation');
const asyncHandler = require('../utils/asyncHandler');

const router = express.Router();

// All routes require authentication
router.use(requireAuth);

// POST /api/wine-requests - Submit wine request (new_wine or grape_suggestion)
// requireNonDemo: wine requests land in the admin review queue and persist after
// the demo is reaped — queue-spam vector.
router.post('/', requireNonDemo, async (req, res) => {
  try {
    const { requestType = 'new_wine', wineName, sourceUrl, sourceUrls, image, backImage, linkedWineDefinition, suggestedGrapes } = req.body;

    if (requestType === 'grape_suggestion') {
      // ── Grape suggestion for an existing wine ──
      if (!linkedWineDefinition) {
        return res.status(400).json({ error: 'linkedWineDefinition is required for grape suggestions' });
      }
      if (!Array.isArray(suggestedGrapes) || suggestedGrapes.length === 0) {
        return res.status(400).json({ error: 'At least one grape variety is required' });
      }
      // Ensure linkedWineDefinition is a valid literal id, not a query object
      if (typeof linkedWineDefinition !== 'string' || !/^[0-9a-fA-F]{24}$/.test(linkedWineDefinition)) {
        return res.status(400).json({ error: 'Invalid linkedWineDefinition id' });
      }
      // Visible-to-this-user, not merely existing (services/wineVisibility) —
      // otherwise a grape suggestion is a probe that confirms a stranger's
      // pending row exists, and copies its name into the admin queue.
      const wine = await findVisibleWine(linkedWineDefinition, {
        // noDrafts: a request names a registry wine for admins; a draft is nobody's yet.
        userId: req.user.id, roles: req.user.roles, noDrafts: true,
      });
      if (!wine) return res.status(404).json({ error: 'Wine not found' });

      const wineRequest = new WineRequest({
        requestType: 'grape_suggestion',
        wineName: wine.name,
        linkedWineDefinition: wine._id,
        suggestedGrapes: suggestedGrapes.map(g => String(g).trim()).filter(Boolean).slice(0, 20),
        user: req.user.id,
        status: 'pending',
        ...originFrom(req, 'web'),
      });
      await wineRequest.save();
      logAudit(req, 'wineRequest.create', { type: 'wineRequest', id: wineRequest._id });
      return res.status(201).json({ wineRequest });
    }

    // ── New wine request ── (validation + creation shared with the MCP
    // request_wine_addition tool via services/accountOps)
    const { wineRequest, error } = await createWineRequest(req.user.id, { wineName, sourceUrl, sourceUrls, image, backImage }, { via: 'web', req });
    if (error) return res.status(error.status).json({ error: error.message });
    logAudit(req, 'wineRequest.create', { type: 'wineRequest', id: wineRequest._id });
    // Registry Bridge (self-hosted installs): a wine nobody here has is worth
    // asking the shared registry for too — label photo included — and the id
    // it gets there is kept, so the answer comes back (hourly request sync).
    // Fire-and-forget: the request here never waits on the registry.
    registryBridge.forwardAndTrackRequest(wineRequest).catch(() => {});
    res.status(201).json({ wineRequest });
  } catch (error) {
    console.error('Create wine request error:', error);
    res.status(500).json({ error: 'Failed to create wine request' });
  }
});

// GET /api/wine-requests - List current user's wine requests
router.get('/', asyncHandler(async (req, res) => {
  const filter = { user: req.user.id };

  // Must match the WineRequest schema enum — resolve sets 'resolved', not 'approved'.
  // 'withdrawn' (request left the queue with its deleted cellar) stays
  // visible in the user's OWN list — it is their history — and filterable.
  // The query parser turns ?status[$ne]=x into an object: only a plain
  // string from this list reaches the filter, anything else is a 400.
  const validStatuses = ['pending', 'resolved', 'rejected', 'withdrawn'];
  const rawStatus = req.query.status;
  if (rawStatus !== undefined && rawStatus !== '') {
    const status = coerceStringQuery(rawStatus);
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: `Invalid status filter. Must be one of: ${validStatuses.join(', ')}` });
    }
    filter.status = status;
  }

  // The linked wine as a bottle list carries it: no member-hidden field
  // (who contributed it, the curation internals) and no aiProfile.
  // Not the photos: up to two inline images per request that this list
  // never shows, and a member who contributed many wines from a
  // self-hosted install would download every one on each visit.
  const requests = await WineRequest.find(filter)
    .select('-image -backImage')
    .populate('linkedWineDefinition', WINE_LIST_SELECT)
    .populate('resolvedBy', 'username')
    .sort({ createdAt: -1 });

  res.json({
    count: requests.length,
    requests
  });
}));

module.exports = router;
