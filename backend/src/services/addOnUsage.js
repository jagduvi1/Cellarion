/**
 * The daily brakes on an add-on (ADDON_LIMITS in config/addOnRights), counted
 * for one member and one add-on in models/AddOnUsageDay.
 *
 * REST callers: POST /api/wines/check and /check-list (routes/wines), and with an add-on's key
 * POST /api/bottles (services/apiBottleAdd), POST /api/wishlist
 * (services/apiWishlistAdd), POST /api/wines/tell (services/apiWineTell) and POST
 * /api/add-ons/bottles/:id/drink (services/addOnDrink), PATCH /api/add-ons/bottles/:id
 * and PUT /api/add-ons/bottles/:id/place (services/addOnChange).
 * There is no MCP twin: an add-on's key never reaches the MCP endpoint, which has
 * budgets of its own.
 *
 * Counted first and compared after, so requests that arrive together cannot
 * all pass on the same last place. Every call counts, also a repeat of the one
 * before it: a new vintage or a new spelling is a new question. A list that does
 * not fit into the day is not answered at all, and what it took is given back, so
 * that a shorter one can still be asked. A count that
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

const DAILY_LIMITS = Object.freeze({ checks: ADDON_LIMITS.checksPerDay, adds: ADDON_LIMITS.addsPerDay, drinks: ADDON_LIMITS.drinksPerDay, changes: ADDON_LIMITS.changesPerDay });
const RETENTION_MS = AddOnUsageDay.RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** Raise one of today's counters. Returns the whole row as it is after that. */
async function count(req, counter, by = 1, now = new Date()) {
  const today = { user: req.user.id, clientId: req.apiToken.addOn.clientId, day: utcDayKey(now) };
  const raise = () => AddOnUsageDay.findOneAndUpdate(
    today,
    { $inc: { [counter]: by }, $setOnInsert: { expiresAt: new Date(now.getTime() + RETENTION_MS) } },
    { upsert: true, returnDocument: 'after' },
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
 * Take one of today's wine checks (`checks`), adds (`adds`), bottles marked as
 * drunk (`drinks`) or changes (`changes`), before the work it is for.
 * @returns {Promise<{ refusal: object|null, newWines: number }>} `refusal`: the
 *   429 to send (utils/apiAnswer), null within the limit. `newWines`: how many
 *   wines the add-on has created today.
 */
async function takeOne(req, counter) {
  const now = new Date();
  const row = await count(req, counter, 1, now);
  const limit = DAILY_LIMITS[counter];
  return { refusal: row[counter] > limit ? dayIsOver(limit, now) : null, newWines: row.newWines };
}

const dayIsOver = (limit, now) => ({ status: 429, body: errorBody('addon_daily_limit', { limit }), retryAfterS: secondsToNextUtcDay(now) });

/**
 * Take `n` of today's wine checks for one list, or none of them.
 * @returns {Promise<{ refusal: object|null }>} `refusal`: the 429 to send, with
 *   how many are `left` today; null when all of them fit
 */
async function takeChecks(req, n) {
  const now = new Date();
  const limit = DAILY_LIMITS.checks;
  const { checks } = await count(req, 'checks', n, now);
  if (checks <= limit) return { refusal: null };
  await count(req, 'checks', -n, now);
  const refusal = dayIsOver(limit, now);
  return { refusal: { ...refusal, body: { ...refusal.body, left: Math.max(0, limit - (checks - n)) } } };
}

/** A registry wine was created by an add of this add-on (services/apiWineResolve). */
const countNewWine = (req) => count(req, 'newWines');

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

module.exports = { takeOne, takeChecks, countNewWine, addOnNewWineAllowance };
