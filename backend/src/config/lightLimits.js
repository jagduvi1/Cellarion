/**
 * How often a person may ask the cellar lights to show something.
 *
 * Lighting stores nothing and is not a change to a cellar, so on both
 * surfaces it has a count of its own instead of the limit for cellar changes:
 * the REST scene route (routes/cellarLights.js) and the MCP lights tools
 * (mcp/lightBudget.js). One number, so an assistant and the app get the same
 * room.
 */
const SCENE_WINDOW_MS = 15 * 60 * 1000;
const SCENES_PER_PERSON = 300;

module.exports = { SCENE_WINDOW_MS, SCENES_PER_PERSON };
