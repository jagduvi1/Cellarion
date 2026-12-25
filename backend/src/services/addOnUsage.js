/**
 * The daily brakes on an add-on (ADDON_LIMITS in config/addOnRights), counted
 * for one member and one add-on in models/AddOnUsageDay.
 *
 * REST callers: POST /api/wines/check (routes/wines), and with an add-on's key
 * POST /api/bottles (services/apiBottleAdd), POST /api/wishlist
 * (services/apiWishlistAdd) and POST /api/wines/tell (services/apiWineTell).
 * There is no MCP twin: an add-on's key never reaches the MCP endpoint, which has
 * budgets of its own.
 *
 * Counted first and compared after, so requests that arrive together cannot
 * all pass on the same last place. Every call counts, also a repeat of the one
 * before it: a new vintage or a new spelling is a new question. A count that
 * cannot be written throws and the request answers 500, because what stands
 * behind a check is private; letting it pass would lift the limit whenever the
 * counter fails.
 *
 * Every function takes the request, and is only for one whose key is an
 * add-on's (`req.apiToken.addOn`).
 */
const AddOnUsageDay = require('../models/AddOnUsageDay');
const { ADDON_LIMITS } = require('../config/addOnRights');
const { errorBody } = require('../config/errorCodes');
const { utcDayKey, secondsToNextUtcDay } = require('../utils/utcDay');
const { newWineAllowance } = require('./apiNewWines');

const DAILY_LIMITS = Object.freeze({ checks: ADDON_LIMITS.checksPerDay, adds: ADDON_LIMITS.addsPerDay });
const RETENTION_MS = AddOnUsageDay.RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** Raise one of today's counters by one. Returns the whole row as it is after that. */
async function countOne(req, counter, now = new Date()) {
  const today = { user: req.user.id, clientId: req.apiToken.addOn.clientId, day: utcDayKey(now) };
  const raise = () => AddOnUsageDay.findOneAndUpdate(
    today,
    { $inc: { [counter]: 1 }, $setOnInsert: { expiresAt: new Date(now.getTime() + RETENTION_MS) } },
    { upsert: true, new: true },
  ).lean();
  try {
    return await raise();
  } catch (err) {
    // Two first calls of a day both try to make the row, and the unique index
    // lets one of them. The row is there now.
    if (err?.code !== 11000) throw err;
    return raise();
  }
}

/**
 * Take one of today's wine checks (`checks`) or adds (`adds`), before the work
 * it is for.
 * @returns {Promise<{ refusal: object|null, newWines: number }>} `refusal`: the
 *   429 to send (utils/apiAnswer), null within the limit. `newWines`: how many
 *   wines the add-on has created today.
 */
async function takeOne(req, counter) {
  const now = new Date();
  const row = await countOne(req, counter, now);
  const limit = DAILY_LIMITS[counter];
  const refusal = row[counter] > limit
    ? { status: 429, body: errorBody('addon_daily_limit', { limit }), retryAfterS: secondsToNextUtcDay(now) }
    : null;
  return { refusal, newWines: row.newWines };
}

/** A registry wine was created by an add of this add-on (services/apiWineResolve). */
const countNewWine = (req) => countOne(req, 'newWines');

/**
 * Today's allowance of new registry wines for an add: the member's own
 * (services/apiNewWines newWineAllowance), or what is left of the add-on's when
 * that is less. `newWines` is what takeOne answered. Adds in flight together
 * read the same number, so a burst can pass this limit, up to the day's limit
 * on adds, which holds for them all the same.
 */
async function addOnNewWineAllowance(req, newWines) {
  const own = await newWineAllowance(req.user.id);
  const limit = ADDON_LIMITS.newWinesPerDay;
  const left = Math.max(0, limit - newWines);
  return left < own.left ? { ...own, limit, left } : own;
}

module.exports = { takeOne, countNewWine, addOnNewWineAllowance };
