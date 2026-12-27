// Editing the shape of a rack that is already in use. A wall's positions run
// box after box (utils/wallGeometry.js) and a cabinet's shelf after shelf, row
// after row (utils/rackGeometry.js), so changing one box or shelf renumbers
// everything after it, and so does a row added or taken out above others in a
// grid, an open shelf, a honeycomb or a stack (utils/rackRows.js); this carries everything numbered by a position along:
// the placed bottles, the switched-off slots, the zones, and the slot an
// opened bottle left (Bottle.openedFromSlot). Called by PUT /api/racks/:id
// only; there is no MCP tool that reshapes a rack.
const Bottle = require('../models/Bottle');
const { planWallEdit } = require('../utils/wallGeometry');
const { planCabinetEdit } = require('../utils/rackGeometry');
const { planRowsEdit } = require('../utils/rackRows');
const { logger } = require('./audit');

// Everything on and around the rack that a position numbers: its shape as
// stored, the positions holding a bottle, the other numbered positions, and
// the opened bottles that remember a slot of it.
async function numberedBy(rack) {
  // Within the rack's cellar (an indexed field): a bottle can only be put back
  // into a rack of the cellar it is in (bottleOps.putBackInSlot).
  const opened = await Bottle.find({ cellar: rack.cellar, 'openedFromSlot.rack': rack._id }).select('openedFromSlot').lean();
  return {
    before: { rows: rack.rows, cols: rack.cols, typeConfig: rack.typeConfig },
    opened,
    bottles: (rack.slots || []).map((s) => s.position),
    marked: [
      ...(rack.disabledPositions || []),
      ...(rack.zones || []).flatMap((z) => z.positions || []),
      ...opened.map((b) => b.openedFromSlot.position),
    ],
  };
}

/**
 * Plan the renumbering of a loaded wall for the shape `after`
 * ({ rows, cols, typeConfig }), before anything on the rack is changed.
 * Returns { error } when a bottle would lose its place (the route answers
 * 400), else the plan for renumberRack and renumberOpenedFromSlots.
 */
async function planWallRenumber(rack, after) {
  const { before, opened, bottles, marked } = await numberedBy(rack);
  const plan = planWallEdit(before, after, { bottles, marked });
  return plan.error ? plan : { ...plan, opened };
}

/**
 * The same for a cabinet whose shelves change: every bottle keeps its shelf,
 * its row and its place in the row (utils/rackGeometry.planCabinetEdit).
 * `origins` names, for each shelf of `after`, the shelf it was (0-based, null
 * = new); without it shelf i stays shelf i. Returns { lost } when a bottle
 * would lose its place (the route answers 400), else the plan for
 * renumberRack and renumberOpenedFromSlots, with `renumbers`.
 */
async function planCabinetRenumber(rack, after, origins) {
  const { before, opened, bottles, marked } = await numberedBy(rack);
  const plan = planCabinetEdit(before, after, { bottles, marked, origins });
  return plan.lost ? plan : { ...plan, opened };
}

/**
 * The same for a rack that gets or loses whole rows: row n of the new shape is
 * row `origins[n]` of the old one (0-based, null = new), and every bottle keeps
 * its row and its place in it. Returns { lost } or { widths } when that cannot
 * be (utils/rackRows.planRowsEdit; the route answers 400), else the plan.
 */
async function planRowsRenumber(rack, rowsAfter, origins) {
  const { before, opened, bottles, marked } = await numberedBy(rack);
  const plan = planRowsEdit({ ...before, type: rack.type }, rowsAfter, { bottles, marked, origins });
  return plan.move ? { ...plan, opened } : plan;
}

const moved = (plan, positions) => positions
  .filter((p) => plan.move.has(p))
  .map((p) => plan.move.get(p))
  .sort((a, b) => a - b);

/**
 * Apply a plan to the rack document (not saved here): every bottle, every
 * switched-off slot and every zone member gets its new position, and what the
 * edit removed is dropped. Zones the request itself sent are already in the
 * new numbering and are left alone.
 */
function renumberRack(rack, plan, { zonesSent = false } = {}) {
  for (const slot of rack.slots || []) slot.position = plan.move.get(slot.position);
  rack.disabledPositions = moved(plan, rack.disabledPositions || []);
  if (!zonesSent) {
    for (const zone of rack.zones || []) zone.positions = moved(plan, zone.positions || []);
  }
}

/**
 * After the rack is saved: point each opened bottle at the new number of the
 * slot it left, or forget the slot when the edit removed it. A failure here
 * leaves the rack correct, so it is logged, never thrown; but the old number
 * now names another slot, so those bottles are then made to forget theirs
 * (no way back is better than a wrong one).
 */
async function renumberOpenedFromSlots(rack, plan) {
  const ops = (plan.opened || [])
    .map((b) => ({ id: b._id, from: b.openedFromSlot.position, to: plan.move.get(b.openedFromSlot.position) }))
    .filter((o) => o.to !== o.from)
    .map((o) => ({
      updateOne: {
        filter: { _id: o.id, 'openedFromSlot.rack': rack._id, 'openedFromSlot.position': o.from },
        update: o.to ? { $set: { 'openedFromSlot.position': o.to } } : { $set: { openedFromSlot: null } },
      },
    }));
  if (ops.length === 0) return;
  try {
    await Bottle.bulkWrite(ops, { ordered: false });
  } catch (err) {
    logger.warn({ err: err.message, rack: String(rack._id), bottles: ops.length }, 'rack shape edit: could not renumber the slots opened bottles left');
    try {
      await Bottle.updateMany(
        { _id: { $in: ops.map((o) => o.updateOne.filter._id) }, 'openedFromSlot.rack': rack._id },
        { $set: { openedFromSlot: null } },
      );
    } catch (err2) {
      logger.warn({ err: err2.message, rack: String(rack._id), bottles: ops.length }, 'rack shape edit: could not clear the slots opened bottles left either');
    }
  }
}

module.exports = { planWallRenumber, planCabinetRenumber, planRowsRenumber, renumberRack, renumberOpenedFromSlots };
