/**
 * Returns the requesting user's role in a cellar:
 *   'owner'  — the cellar belongs to this user
 *   'editor' — user is a member with edit access
 *   'viewer' — user is a member with read-only access
 *   null     — user has no access
 */
function getCellarRole(cellar, userId) {
  if (!cellar || !userId) return null;
  // Handle both populated (Document with ._id) and unpopulated (ObjectId) cases
  const ownerId = cellar.user?._id ?? cellar.user;
  if (ownerId.toString() === userId.toString()) return 'owner';
  const member = cellar.members?.find(m => {
    const memberId = m.user?._id ?? m.user;
    return memberId.toString() === userId.toString();
  });
  return member ? member.role : null;
}

/**
 * The cellars that count as a member's own where a program asks about them, as
 * a MongoDB filter: those they own and those they may edit (getCellarRole
 * 'owner' and 'editor'), without the deleted ones. Used for an add-on
 * (services/addOnMember), the wine check (services/wineCheck), the wine fit
 * (services/wineFit) and what is put on a wine list (routes/wineLists,
 * services/wineListData).
 *
 * A cellar shared for editing is in it because a personal token and a connected
 * assistant already reach it, and a couple often keeps one cellar under one
 * account. A cellar the member may only view was shown to them: its bottles are
 * not theirs.
 *
 * Each half finds its cellars by an index of models/Cellar.
 */
function editableCellars(userId) {
  return {
    deletedAt: null,
    $or: [{ user: userId }, { members: { $elemMatch: { user: userId, role: 'editor' } } }],
  };
}

module.exports = { getCellarRole, editableCellars };
