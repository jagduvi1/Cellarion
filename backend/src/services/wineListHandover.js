/**
 * What the writer of a wine list may still do with it once its cellar belongs
 * to somebody else.
 *
 * A wine list stays with the member who wrote it when its cellar is handed
 * over (services/cellarTransfer), and a published one keeps showing the
 * cellar's present stock to everyone with its link, and for a wine without a
 * price of its own what the cellar paid for it. So the writer may take it
 * offline, delete it, or do what shows no more of the cellar (take a wine off
 * by undoing its add, replace the logo), but not add wines or change its prices
 * or layout.
 */
const Cellar = require('../models/Cellar');

/** For the MCP tools and their undo; the REST routes answer as they do for any cellar that is not the caller's. */
const MSG_SHOWS_ANOTHERS_CELLAR = 'That wine list is published and its cellar is not yours any more, so its wines and prices cannot be changed.';

/**
 * Is this list published on a cellar its writer does not own? Asked before a
 * change that could make a list show more of the cellar: PUT
 * /api/wine-lists/:id and its add-bottles, the MCP tools add_to_list and
 * update_list_pricing, and the undo of a price change (mcp/revert).
 *
 * A cellar in the bin still has its owner: a list on the writer's own is theirs
 * to change, and one on somebody else's is online again when they restore it.
 *
 * @param {{ isPublished?: boolean, cellar: any, user: any }} wineList
 * @returns {Promise<boolean>}
 */
async function showsAnothersCellar(wineList) {
  if (!wineList.isPublished) return false;
  return !(await Cellar.exists({ _id: wineList.cellar, user: wineList.user }));
}

module.exports = { showsAnothersCellar, MSG_SHOWS_ANOTHERS_CELLAR };
