/**
 * The number written beside a shelf of an open shelf or a wine cabinet. The
 * code counts shelves from the top (index 0); the number a member sees follows
 * the rack's own setting, `rack.shelfOneAt` ('top' or 'bottom'). It is a label
 * only: slot positions and the order the shelves are drawn in never follow it.
 * Twin of backend utils/rackGeometry (hasNumberedShelves, shelfOneAtOf,
 * shelfNumber); both sides run backend/src/utils/shelfNumber.cases.json.
 */

/** Whether the shelves of this rack are numbered: an open shelf or a wine cabinet, never a modular rack. */
export function hasNumberedShelves(rack) {
  return !!rack && !rack.isModular && (rack.type === 'shelf' || rack.type === 'cabinet');
}

/** Which shelf of a stored rack is shelf 1. A rack without the setting counts from the bottom. */
export function shelfOneAtOf(rack) {
  return rack?.shelfOneAt === 'top' ? 'top' : 'bottom';
}

/** The number of the shelf at `index` (0 = the top shelf) of a rack with `shelves` shelves. */
export function shelfNumber(index, shelves, shelfOneAt) {
  return shelfOneAt === 'top' ? index + 1 : shelves - index;
}
