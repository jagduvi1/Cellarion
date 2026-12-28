// mark_arrived's bottle_ids: a delivery of a case is one tool call, not a loop
// that the voice pipeline times out on and that leaves a half-applied delivery
// behind when one call fails.
//
// Bottles are independent: each one gets its own result, and one that cannot
// arrive (unknown, not on order, a date before its order) never stops the
// others. The ledger gets ONE row for the bottles that did arrive, so
// undo_last reverses the delivery as a unit (mcp/revert.js, 'arrive_bulk').
//
// Retry-safe: a bottle that already arrived reports `already_arrived` and is
// never arrived twice; with an idempotency_key the whole answer is replayed.
const { markArrived } = require('../services/bottleOps');
const { ORDERED_STATUS } = require('../config/constants');
const { ok, fail, resolveBottleAccess, MSG_BOTTLE_NOT_FOUND } = require('./toolUtil');
const { logAction, releaseClaim } = require('./actionLedger');
const { takeMutationSlot, ipKeyFor } = require('./mutationBudget');

// How many ids a summary names before pointing at data.results.
const SUMMARY_IDS = 5;

const MSG_SAVE_FAILED = 'This bottle could not be saved just now. Send the call again: bottles that already arrived are reported as already_arrived.';

/**
 * The tool error code for a markArrived refusal — one mapping for the single
 * and the batch form. Only "not on order" is a conflict.
 */
const arriveErrorCode = (error) => (error.code === 'not_on_order' ? 'conflict' : 'invalid_input');

/** The ids without repeats (ids are hex, so case is folded), first seen first. */
const uniqueIds = (bottleIds) => [...new Set(bottleIds.map((id) => String(id).toLowerCase()))];

const failed = (id, code, message) => ({ bottle_id: id, outcome: 'failed', error: { code, message } });

// markArrived is what gives a bottle its arrival day, so a bottle that has one
// and is no longer on order has arrived — whether it is still in the cellar or
// was drunk since.
const hasArrived = (bottle) => Boolean(bottle.arrivedAt) && bottle.status !== ORDERED_STATUS;

const alreadyArrivedResult = (id, bottle) => ({ bottle_id: id, outcome: 'already_arrived', status: bottle.status, arrived_at: bottle.arrivedAt });

// markArrived answers a lost save race (another request saved the bottle
// first) with a 409 that has no code; every other refusal has one or is a 400.
const lostRace = (error) => error.status === 409 && !error.code;

// The same delivery sent twice at once races on each bottle: the call that
// saves second gets the lost-race error. Read the bottle again and report what
// the winner did, so a repeat says "already arrived" instead of failing.
async function afterLostRace(id, error, ctx) {
  const access = await resolveBottleAccess(ctx.user.id, id, 'editor');
  if (!access) return failed(id, 'not_found', MSG_BOTTLE_NOT_FOUND);
  if (hasArrived(access.bottle)) return alreadyArrivedResult(id, access.bottle);
  return failed(id, 'conflict', error.message);
}

// What a failure is called in the summary. A conflict is either "not on
// order" (arriveErrorCode) or a bottle another request changed first
// (afterLostRace); anything else says what markArrived said.
function reasonLabel(error) {
  if (error.code === 'not_found') return 'not found';
  if (error.code === 'conflict') return /not on order/i.test(error.message) ? 'not on order' : 'changed by another request';
  return `failed (${error.message})`;
}

const idList = (ids) => (ids.length > SUMMARY_IDS ? `${ids.slice(0, SUMMARY_IDS).join(', ')} and ${ids.length - SUMMARY_IDS} more (see data.results)` : ids.join(', '));

/**
 * The summary line a caller can read the counts from:
 * "Arrived 11 of 12. 1 not on order: <id>."
 */
function summaryOf({ requested, arrived, alreadyArrived, results, repeated }) {
  const parts = [`Arrived ${arrived} of ${requested}.`];
  const already = results.filter((r) => r.outcome === 'already_arrived').map((r) => r.bottle_id);
  if (alreadyArrived) parts.push(`${alreadyArrived} already arrived: ${idList(already)}.`);
  const byReason = new Map();
  for (const r of results) {
    if (r.outcome !== 'failed') continue;
    const label = reasonLabel(r.error);
    byReason.set(label, [...(byReason.get(label) || []), r.bottle_id]);
  }
  for (const [label, ids] of byReason) parts.push(`${ids.length} ${label}: ${idList(ids)}.`);
  if (repeated) parts.push(`${repeated} repeated id(s) ignored.`);
  if (arrived) parts.push('Arrived bottles are unplaced — place them in a rack in the app or with place_bottle.');
  return parts.join(' ');
}

/**
 * Arrive every bottle of `bottleIds` and record one undo unit. Returns the
 * tool result. The counts always add up to what was sent:
 * arrived + already_arrived + failed + duplicates_ignored = requested.
 */
async function arriveMany(bottleIds, { arrivedOn, idempotencyKey }, ctx) {
  const ids = uniqueIds(bottleIds);
  // The call already cost one write slot (server.js); the rest of the delivery
  // is charged here, up front, so a delivery the budget cannot cover touches
  // no bottle at all.
  if (ids.length > 1 && !takeMutationSlot(String(ctx.user.id), ids.length - 1, ipKeyFor(ctx))) {
    await releaseClaim(ctx, idempotencyKey, 'mark_arrived');
    return fail('rate_limited', `Not enough write budget left for ${ids.length} arrivals this window — wait a few minutes, or split the delivery.`);
  }
  const results = [];
  const prevById = {};
  const arrivedBottles = [];
  for (const id of ids) {
    try {
      const access = await resolveBottleAccess(ctx.user.id, id, 'editor');
      if (!access) { results.push(failed(id, 'not_found', MSG_BOTTLE_NOT_FOUND)); continue; }
      const { bottle } = access;
      if (hasArrived(bottle)) { results.push(alreadyArrivedResult(id, bottle)); continue; }
      // What the undo puts back: the "added to cellar" date and whether the
      // "has it arrived?" reminder had already gone out.
      const prev = {
        addedToCellarAt: bottle.addedToCellarAt || null,
        arrivalNotifiedAt: bottle.arrivalNotifiedAt || null,
        cellar: String(bottle.cellar),
      };
      const result = await markArrived(bottle, { arrivedAt: arrivedOn }, ctx.req);
      if (result.error) {
        results.push(lostRace(result.error)
          ? await afterLostRace(id, result.error, ctx)
          : failed(id, arriveErrorCode(result.error), result.error.message));
        continue;
      }
      prevById[id] = prev;
      arrivedBottles.push(result.bottle);
      results.push({ bottle_id: id, outcome: 'arrived', status: result.bottle.status, arrived_at: result.bottle.arrivedAt });
    } catch {
      // A database fault on one bottle must not lose track of the ones that
      // already arrived: they still get their ledger row below.
      results.push(failed(id, 'unavailable', MSG_SAVE_FAILED));
    }
  }

  const arrived = arrivedBottles.length;
  const alreadyArrived = results.filter((r) => r.outcome === 'already_arrived').length;
  const repeated = bottleIds.length - ids.length;
  const envelope = {
    summary: summaryOf({ requested: bottleIds.length, arrived, alreadyArrived, results, repeated }),
    data: {
      requested: bottleIds.length,
      arrived,
      already_arrived: alreadyArrived,
      failed: ids.length - arrived - alreadyArrived,
      results,
      ...(repeated ? { duplicates_ignored: repeated } : {}),
      ...(arrived ? { undo: 'undo_last reverts the whole delivery (while none of its bottles has been placed, opened, drunk or moved since)' } : {}),
    },
  };
  if (!arrived) {
    // Nothing changed, so logAction never runs and the claim the idempotency
    // check took would stay pending: release it, a retry simply re-runs.
    await releaseClaim(ctx, idempotencyKey, 'mark_arrived');
    return ok(envelope.summary, envelope.data);
  }
  await logAction(ctx, {
    tool: 'mark_arrived',
    action: 'arrive_bulk',
    bottle: arrivedBottles[0]._id,
    cellar: arrivedBottles[0].cellar,
    prev: prevById,
    detail: { bottles: Object.keys(prevById), count: arrived },
    idempotencyKey: idempotencyKey || null,
    result: envelope,
  });
  return ok(envelope.summary, envelope.data);
}

module.exports = { arriveMany, arriveErrorCode };
