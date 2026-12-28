/**
 * The host's note of what an evening cost — the ONE implementation behind REST
 * /api/tastings and the MCP tool update_tasting. What a change is, and who is
 * told what, is services/tastingCost.
 */
const Tasting = require('../models/Tasting');
const { logAudit } = require('./audit');
const { planCost } = require('./tastingCost');
const { REFUSE, loadForHost, sameValue, auditDetail } = require('./tastingShared');

// How often a change is worked out again: each miss is another one to the same
// fields that landed between the read and the write.
const ATTEMPTS = 4;

/**
 * Note what the evening cost, who shares it and who has paid: only what is sent
 * changes (tastingCost.planCost). Host only, and at every stage, a closed
 * tasting's too, since a bill is settled after the evening. The change leaves
 * `updatedAt` alone: settling the bill does not put off the day an unclosed
 * tasting closes by itself, which the guests' 30 days start from, nor move an
 * old evening up the list.
 *
 * `shown` is what the person had before them (tastingCost.planCost): what has
 * become another since is refused as changed. An amount that says no currency
 * is in the one the tasting had when it came.
 * REST PATCH /api/tastings/:id/cost and MCP update_tasting.
 * → { tasting, changed } | { error }: `changed` names what is another than
 *   before, and is empty where it was all so already, which writes nothing
 */
async function setCost({ req, via }, id, input, { shown } = {}) {
  let first = null;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const loaded = await loadForHost(req.user.id, id);
    if (loaded.error) return loaded;
    const { tasting } = loaded;
    first = first || tasting;
    if (input?.total && input.currency === undefined && !sameValue(tasting.currency, first.currency)) return REFUSE.changed();
    const plan = planCost(tasting, input, { shown });
    if (plan.error) return plan;
    if (!plan.changed.length) return { tasting, changed: [] };
    const updated = await Tasting.findOneAndUpdate(
      // Still the host's: one that has been handed on starts without a note, and this would be the former host's.
      { _id: tasting._id, host: req.user.id, $and: plan.asRead },
      { $set: plan.$set, $inc: { version: 1 } },
      { returnDocument: 'after', arrayFilters: plan.arrayFilters, timestamps: false },
    ).lean();
    if (updated) {
      logAudit(req, 'tasting.cost', { type: 'tasting', id: updated._id }, auditDetail(via, plan.detail));
      return { tasting: updated, changed: plan.changed };
    }
  }
  return REFUSE.changed();
}

module.exports = { setCost };
