// Adding or taking out whole rows of a rack that is in use. For the racks whose
// places run row after row from the top left (a grid, an open shelf, a
// honeycomb, a stack), a row that comes or goes above others gives them new
// numbers; this works out which. Walls and cabinets have rules of their own
// (utils/wallGeometry, utils/rackGeometry planCabinetEdit). The frontend's
// utils/rackRows.js offers only the edits that this accepts.
const { validDoubleHeightRows } = require('./rackGeometry');

/**
 * How many places each row of the rack has, top row first, or null for a rack
 * whose rows are not numbered one after the other: a modular rack, a type
 * without plain rows, and a grid with a top layer (numbered after all the rows).
 */
function rowWidths({ type = 'grid', rows, cols, typeConfig, isModular }) {
  if (isModular || !Number.isInteger(rows) || !Number.isInteger(cols)) return null;
  const all = (width) => Array.from({ length: rows }, () => width);
  switch (type) {
    case 'grid':
      return validDoubleHeightRows(rows, cols, typeConfig?.doubleHeightRows).length ? null : all(cols);
    case 'shelf':
      return all((cols + Math.max(0, typeConfig?.backCols || 0)) * (typeConfig?.bottlesPerCell || 1));
    case 'stack':
      return all(1);
    case 'hex':
      if (typeConfig?.hexEqualRows) return all(cols);
      return Array.from({ length: rows }, (_, r) => ((typeConfig?.hexFlip ? rows - 1 - r : r) % 2 ? Math.max(1, cols - 1) : cols));
    default:
      return null;
  }
}

/** The rows as { start, width }: `start` is the position just before the first place. */
function rowsOf(widths) {
  let start = 0;
  return widths.map((width) => {
    const row = { start, width };
    start += width;
    return row;
  });
}

/**
 * Plan the rack with `rowsAfter` rows, where row n of the new shape is row
 * `origins[n]` of the old one (0-based, top first; null = a new row).
 * `bottles` are the positions that hold a bottle, `marked` the other numbered
 * ones (switched-off slots, zone members, the slot an opened bottle left).
 *
 * Called by services/rackShapeEdit planRowsRenumber. Returns { widths: true }
 * when a kept row would get another width, { lost } with the number of bottles
 * that would have no place, or { move: Map<old, new>, renumbers }: `renumbers`
 * says that some place has another number afterwards, or none.
 */
function planRowsEdit(rack, rowsAfter, { bottles = [], marked = [], origins }) {
  const from = rowsOf(rowWidths(rack));
  const to = rowsOf(rowWidths({ ...rack, rows: rowsAfter }));
  const rowAfter = new Map(origins.map((old, n) => [old, to[n]]).filter(([old]) => old !== null));
  if (from.some((row, i) => rowAfter.has(i) && rowAfter.get(i).width !== row.width)) return { widths: true };

  const place = (position) => {
    const i = from.findIndex((row) => position > row.start && position <= row.start + row.width);
    return rowAfter.has(i) ? rowAfter.get(i).start + position - from[i].start : null;
  };
  const move = new Map();
  let lost = 0;
  for (const position of bottles) {
    const now = place(position);
    if (now === null) lost += 1; else move.set(position, now);
  }
  if (lost > 0) return { lost };
  for (const position of marked) {
    const now = place(position);
    if (now !== null) move.set(position, now);
  }
  return { move, renumbers: from.some((row, i) => rowAfter.get(i)?.start !== row.start) };
}

module.exports = { rowWidths, planRowsEdit };
