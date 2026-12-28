const { requireAuth } = require('./auth');
const { isApiTokenCredential } = require('./apiTokenAuth');
const { requireFeatureOpen } = require('./featureOpen');
const { errorBody } = require('../config/errorCodes');
const ApiToken = require('../models/ApiToken');
const { logger } = require('../services/audit');
const { isAddOnOpenFor } = require('../services/featureAccess');

/**
 * Whether add-ons are open to the key a request carries: whose it is, and which
 * add-on's. One that ran out or was ended still says so. requireAuth then tells
 * the app, which renews its key or asks its member to connect again; a 404 would
 * tell it that this server has no add-ons. A key that cannot be looked up is
 * nobody's.
 */
async function isOpenToKey(req) {
  const credential = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
  if (!isApiTokenCredential(credential)) return false;
  try {
    const key = await ApiToken.findOne({ tokenHash: ApiToken.hashToken(credential) }).select('user oauthClientId').lean();
    return !!key && await isAddOnOpenFor(key.oauthClientId, key.user);
  } catch (err) {
    logger.warn({ err }, 'Could not tell whose key it is, so add-ons are closed to it');
    return false;
  }
}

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
 * What stands before a call that only an add-on can make: GET /api/add-ons/me,
 * /cellars, /inventory, /wishlist, /taste and /bottles/:id (routes/addOns), POST /api/wines/check,
 * /check-list and /tell (routes/wines).
 */
const addOnCall = [requireFeatureOpen('addOns', isOpenToKey), requireAuth, requireAddOnKey, noStore];

module.exports = { addOnCall };
