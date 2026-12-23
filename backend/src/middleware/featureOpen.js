const featureFlags = require('../config/featureFlags');

/**
 * Close a router while its feature flag is off: every route under it answers
 * the app's ordinary 404, as if it were not there.
 *
 * For a feature that must not be reachable before it is switched on at all —
 * not the usual case: a flagged screen normally saves through endpoints that
 * answer for everyone. Once the state is beta or everyone the router answers
 * every caller alike; who SEES the feature stays the frontend's question.
 * When the flag is deleted from config/featureFlags, this goes with it.
 */
const requireFeatureOpen = (key) => (req, res, next) => {
  const feature = featureFlags.get(key);
  if (feature && feature.state !== 'off') return next();
  return res.status(404).json({ error: 'Route not found' });
};

module.exports = { requireFeatureOpen };
