const { wineListAccess } = require('../services/wineListAccess');
const { errorBody } = require('../config/errorCodes');
const { isValidId } = require('../utils/validation');
const asyncHandler = require('../utils/asyncHandler');

/**
 * Middleware factory that loads the wine list (by req.params.id) and gates it by
 * the caller's role in its cellar, as requireBottleAccess does for a bottle:
 * 404 for a list that is not there and for one the caller has no access to,
 * 403 for a member below `minRole`.
 *
 * Attaches req.wineList, req.cellar and req.cellarRole on success.
 */
function requireWineListAccess(minRole = 'viewer') {
  return asyncHandler(async (req, res, next) => {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    const access = await wineListAccess(req.user.id, req.params.id, minRole);
    if (!access) return res.status(404).json(errorBody('wine_list_not_found'));
    if (!access.allowed) return res.status(403).json(errorBody('wine_list_read_only'));
    req.wineList = access.wineList;
    req.cellar = access.cellar;
    req.cellarRole = access.role;
    next();
  });
}

module.exports = { requireWineListAccess };
