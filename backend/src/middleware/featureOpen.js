const jwt = require('jsonwebtoken');
const { isOpen } = require('../config/featureFlags');
const { isOpenFor } = require('../services/featureAccess');

// How long after it ran out a session still says whose it is, in seconds.
const RENEWABLE_FOR_S = 24 * 60 * 60;

/**
 * Whose session a request carries, or null. It signs nobody in: requireAuth
 * does, after this. So one that has just run out counts: its owner is then told
 * so by requireAuth and the browser renews it, where a 404 would say that the
 * page is gone. An older one is nobody's, or whoever finds it could watch the
 * feature open and close. An API token is no session: none reaches a router
 * that asks here (middleware/apiTokenAuth SCOPE_ALLOWLIST).
 */
function sessionOwner(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  try {
    return jwt.verify(header.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'], clockTolerance: RENEWABLE_FOR_S }).id || null;
  } catch {
    return null;
  }
}

/** For a router that signs nobody in: a feature only the super admin has is closed on it to them too, or whoever names them would be let in. */
const toNobody = () => false;

/**
 * Close a router while its feature flag is off: every route under it answers
 * the app's ordinary 404, as if it were not there.
 *
 * For a feature that must not be reachable before it is switched on at all —
 * not the usual case: a flagged screen normally saves through endpoints that
 * answer for everyone. Once the state is beta or everyone the router answers
 * every caller alike; who SEES the feature stays the frontend's question. While
 * only the super admin has the feature, it stands before requireAuth all the
 * same: a 401 in place of the 404 would tell everybody else that it is there.
 * When the flag is deleted from config/featureFlags, this goes with it.
 *
 * `toSender(req)` says whether a feature that is not open to anybody is open to
 * whoever sends the request: by their session unless told otherwise (toNobody,
 * and middleware/addOnKey for an add-on's key). It is asked in the state off as
 * well, so that the 404 costs the same work there: the time it takes tells
 * nobody which of the two states it is.
 */
const requireFeatureOpen = (key, toSender = (req) => isOpenFor(key, sessionOwner(req))) => async (req, res, next) => {
  if (isOpen(key) || await toSender(req)) return next();
  return res.status(404).json({ error: 'Route not found' });
};

module.exports = { requireFeatureOpen, toNobody };
