const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { requireFeatureOpen } = require('../middleware/featureOpen');
const asyncHandler = require('../utils/asyncHandler');
const { coerceStringQuery } = require('../utils/validation');
const { getGroupView, viewOfGroup, listGroups } = require('../services/tastingGroupView');
const {
  createGroup, renameGroup, deleteGroup, inviteToGroup, respondToGroupInvitation, removeGroupMember, leaveGroup, handOverGroup,
  removeTastingFromGroup,
} = require('../services/tastingGroupOps');

// Tasting groups: /api/tasting-groups, for the members who meet again and
// again. Thin wrappers over the group services, which the MCP tools share. A
// tasting started from a group, and a seat taken in one, are routes of the
// tasting itself (routes/tastings.js).
//
// Closed while the `tastings` flag is off. No guest reaches these routes, and
// no personal API token (middleware/apiTokenAuth has no entry for them). Unlike
// a tasting, a group's page is read at home and not by a table on one address:
// it is mounted behind the app's ordinary limiters.

const router = express.Router();
router.use(requireFeatureOpen('tastings'));
router.use(requireAuth);

const ctx = (req) => ({ req, via: 'rest' });
const sendError = (res, error) => res.status(error.status).json(error.body);

// A result that carries the stored group is answered with the group as this
// member may see it; whatever else the service said goes along.
const handle = (fn, okStatus = 200) => asyncHandler(async (req, res) => {
  const result = await fn(req);
  if (result.error) return sendError(res, result.error);
  const { group, ...rest } = result;
  return res.status(okStatus).json(group ? { group: await viewOfGroup(group, req.user.id), ...rest } : rest);
});

// GET /api/tasting-groups — the member's groups and group invitations → { groups, truncated }
router.get('/', asyncHandler(async (req, res) => { res.json(await listGroups(req.user.id)); }));

// POST /api/tasting-groups { name?, fromTasting? } → { group, invited, skipped }
router.post('/', handle((req) => createGroup(ctx(req), req.body || {}), 201));

// GET /api/tasting-groups/:id[?page=&limit=] — the group as this member may see it → { group }
router.get('/:id', asyncHandler(async (req, res) => {
  const result = await getGroupView(req.user.id, req.params.id, { page: coerceStringQuery(req.query.page), limit: coerceStringQuery(req.query.limit) });
  if (result.error) return sendError(res, result.error);
  return res.json({ group: result.view });
}));

// PATCH /api/tasting-groups/:id { name }
router.patch('/:id', handle((req) => renameGroup(ctx(req), req.params.id, req.body || {})));

// DELETE /api/tasting-groups/:id → { deleted: true }
router.delete('/:id', handle((req) => deleteGroup(ctx(req), req.params.id)));

// POST /api/tasting-groups/:id/invitations { userIds } → { group, invited, skipped }
router.post('/:id/invitations', handle((req) => inviteToGroup(ctx(req), req.params.id, req.body?.userIds)));

// POST /api/tasting-groups/:id/respond { accept } → { group } | { declined: true }
router.post('/:id/respond', handle((req) => respondToGroupInvitation(ctx(req), req.params.id, req.body?.accept)));

// DELETE /api/tasting-groups/:id/members/:memberId — the organiser takes a member out, or an invitation back.
router.delete('/:id/members/:memberId', handle((req) => removeGroupMember(ctx(req), req.params.id, req.params.memberId)));

// DELETE /api/tasting-groups/:id/me → { left: true }
router.delete('/:id/me', handle((req) => leaveGroup(ctx(req), req.params.id)));

// PUT /api/tasting-groups/:id/owner { memberId } — hand the group on.
router.put('/:id/owner', handle((req) => handOverGroup(ctx(req), req.params.id, req.body?.memberId)));

// DELETE /api/tasting-groups/:id/tastings/:tastingId — take a tasting out of the group.
router.delete('/:id/tastings/:tastingId', handle((req) => removeTastingFromGroup(ctx(req), req.params.id, req.params.tastingId)));

module.exports = router;
