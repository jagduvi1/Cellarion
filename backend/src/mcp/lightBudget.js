// The budget of the MCP lights tools (mcp/tools/lights.js): for each person,
// SCENES_PER_PERSON calls in one window, the same room the REST scene route
// gives (config/lightLimits).
//
// The lights tools do not ride the write budget (mcp/mutationBudget): a light
// is not a cellar change, and an assistant that lights the moves of an
// arrange one at a time would use that budget up and block the member's real
// changes for the rest of the window.
//
// In memory, for this process, like the write budget.
const { SCENE_WINDOW_MS, SCENES_PER_PERSON } = require('../config/lightLimits');

const windows = new Map(); // userId -> { start, count }
const WINDOWS_MAX = 5000;

/**
 * Take one lights call for a user in the current window. Returns false, and
 * takes nothing, when the window is used up.
 */
function takeLightSlot(userId, now = Date.now()) {
  const key = String(userId);
  let w = windows.get(key);
  if (!w || now - w.start >= SCENE_WINDOW_MS) {
    // Oldest half out (insertion order) rather than everyone: clearing the
    // map would reset every person's window at once.
    if (!w && windows.size >= WINDOWS_MAX) {
      let drop = Math.ceil(WINDOWS_MAX / 2);
      for (const k of windows.keys()) { if (drop-- <= 0) break; windows.delete(k); }
    }
    w = { start: now, count: 0 };
    windows.set(key, w);
  }
  if (w.count >= SCENES_PER_PERSON) return false;
  w.count += 1;
  return true;
}

module.exports = { takeLightSlot };
