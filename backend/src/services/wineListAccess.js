/**
 * Who may open and who may change a wine list. A list belongs to its cellar, as
 * a bottle and a rack do: everyone the cellar is shared with can open it, its
 * owner and editors can change it, and WineList.user, which is the cellar's
 * owner, is never asked.
 */
const WineList = require('../models/WineList');
const Cellar = require('../models/Cellar');
const { ROLE_LEVELS } = require('../middleware/bottleAccess');
const { getCellarRole } = require('../utils/cellarAccess');

/**
 * A wine list with its cellar and what `userId` may do with it. Callers: every
 * route under /api/wine-lists/:id (middleware/wineListAccess), the MCP tools
 * (mcp/tools/wineLists) and the undo of their changes (mcp/revert).
 *
 * @param {string} userId
 * @param {string} listId   a valid id, checked by the caller
 * @param {'viewer'|'editor'} [minRole]  the role the caller needs
 * @returns {Promise<{ wineList: Object, cellar: Object, role: string, allowed: boolean }|null>}
 *   documents; `allowed` says whether the role reaches minRole. null when the
 *   list, or the cellar, is not there, the cellar is deleted, or the user has no
 *   access to it: a caller answers all four alike.
 */
async function wineListAccess(userId, listId, minRole = 'viewer') {
  const wineList = await WineList.findById(listId);
  const cellar = wineList && await Cellar.findById(wineList.cellar);
  const role = cellar && !cellar.deletedAt ? getCellarRole(cellar, userId) : null;
  return role ? { wineList, cellar, role, allowed: ROLE_LEVELS[role] >= ROLE_LEVELS[minRole] } : null;
}

module.exports = { wineListAccess };
