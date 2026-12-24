const jwt = require('jsonwebtoken');
const ApiToken = require('../models/ApiToken');
const { isOpenFor } = require('../services/featureAccess');
const { isApiTokenCredential } = require('./apiTokenAuth');

/**
 * Whose credential a request carries, or null. It signs nobody in: requireAuth
 * does, after this. So a session that ran out, and a key that ran out or was
 * ended, still say whose they are. Their owner is then told so by requireAuth
 * and renews them, where a 404 would tell their app that the feature is gone.
 */
async function senderOf(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const credential = header.slice(7);
  if (isApiTokenCredential(credential)) {
    const key = await ApiToken.findOne({ tokenHash: ApiToken.hashToken(credential) }).select('user').lean();
    return key?.user || null;
  }
  try {
    return jwt.verify(credential, process.env.JWT_SECRET, { algorithms: ['HS256'], ignoreExpiration: true }).id || null;
  } catch {
    return null;
  }
}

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
 */
const requireFeatureOpen = (key) => async (req, res, next) => {
  if (await isOpenFor(key, () => senderOf(req))) return next();
  return res.status(404).json({ error: 'Route not found' });
};

module.exports = { requireFeatureOpen };
