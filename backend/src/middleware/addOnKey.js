const { requireAuth } = require('./auth');
const { requireFeatureOpen } = require('./featureOpen');
const { errorBody } = require('../config/errorCodes');

/**
 * Only for the key of an add-on. After requireAuth, which has checked that the
 * key holds the right this route needs (middleware/apiTokenAuth). A signed-in
 * session passes requireAuth as well, and it has neither rights nor an add-on
 * to answer for.
 */
function requireAddOnKey(req, res, next) {
  if (req.apiToken?.addOn) return next();
  return res.status(403).json(errorBody('addon_key_required'));
}

// What these calls answer is about one member; no cache on the way may keep it.
const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

/**
 * What stands before a call that only an add-on can make: GET /api/add-ons/me
 * and /cellars (routes/addOns), POST /api/wines/check (routes/wines).
 */
const addOnCall = [requireFeatureOpen('addOns'), requireAuth, requireAddOnKey, noStore];

module.exports = { addOnCall, requireAddOnKey };
