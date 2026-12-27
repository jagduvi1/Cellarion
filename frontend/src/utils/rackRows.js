/**
 * The rows of a rack: the number written beside each, and adding or taking out
 * rows of a rack that is in use (components/racks/RackRowsField).
 *
 * The edit is a list of origins: for each row, top first, the index of the row
 * it was when the dialog opened, or null for a new one. The server moves every
 * bottle with its row and refuses an edit that would leave one without a place
 * (backend utils/rackRows.js); the rules here offer only what it accepts.
 */
import { cabinetBays, cabinetBayCapacity, cabinetBayOpts, validDoubleHeightRows } from './rackLayouts';
import { hasNumberedShelves, shelfNumber } from './shelfNumber';

// The server's bound for a rack's rows (backend models/Rack.js).
export const MAX_ROWS = 20;

/** Places in each row, top first, or null for a rack without plain rows. Twin of backend utils/rackRows.js rowWidths. */
export function rowWidths(rack) {
  const { type = 'grid', rows, cols, typeConfig, isModular } = rack || {};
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

/**
 * Where rows can come and go: 'top' and 'bottom', or only the end a honeycomb
 * is laid out from the other side of (its rows lie half a bottle to the side
 * in turn, and the rows that stay must stay as they are).
 */
export function rowEnds(rack) {
  if (!rowWidths(rack)) return [];
  if (rack.type !== 'hex') return ['top', 'bottom'];
  return [rack.typeConfig?.hexFlip ? 'top' : 'bottom'];
}

export const rowOriginsFromRack = (rack) => Array.from({ length: rack.rows }, (_, i) => i);

export const addRow = (origins, end) => (end === 'top' ? [null, ...origins] : [...origins, null]);
export const removeRow = (origins, end) => (end === 'top' ? origins.slice(1) : origins.slice(0, -1));

/** How many bottles lie in the row at that end: 0 for a row added since the dialog opened. */
export function bottlesInEndRow(rack, origins, end) {
  const row = end === 'top' ? origins[0] : origins[origins.length - 1];
  if (row === null || row === undefined) return 0;
  const widths = rowWidths(rack);
  const start = widths.slice(0, row).reduce((sum, w) => sum + w, 0);
  return (rack.slots || []).filter((s) => s.position > start && s.position <= start + widths[row]).length;
}

/** The part of the rack update that says so, or null when the rows are as they were. */
export function rowsUpdate(rack, origins) {
  if (origins.length === rack.rows && origins.every((o, i) => o === i)) return null;
  return {
    rows: origins.length,
    cols: rack.cols,
    shelfOrigins: origins.map((o) => (o === null ? null : o + 1)),
    expectRenumberedAt: rack.renumberedAt || null,
  };
}

/**
 * The numbers beside the rows of the ordinary rack picture: [{ number, y }],
 * `y` the middle of the row in `layout` (utils/rackLayouts computeLayout).
 * Shelves of an open shelf and a cabinet count from the end the rack says
 * (utils/shelfNumber), other rows from the top. Empty for a rack of one row or
 * one bottle a row, where the numbers would say nothing.
 */
export function rowNumbers(rack, layout) {
  const isCabinet = rack.type === 'cabinet' && !rack.isModular;
  const sizes = isCabinet
    ? cabinetBays(rack.rows, rack.cols, rack.typeConfig).map((bay) => cabinetBayCapacity(bay.rows, bay.cols, cabinetBayOpts(bay)))
    : rowWidths(rack);
  if (!sizes || sizes.length < 2 || rack.type === 'stack') return [];
  const cyOf = new Map(layout.slots.map((s) => [s.position, s.cy]));
  let start = 0;
  return sizes.map((size, i) => {
    let low = Infinity;
    let high = -Infinity;
    for (let p = start + 1; p <= start + size; p += 1) {
      const cy = cyOf.get(p);
      if (cy === undefined) continue;
      low = Math.min(low, cy);
      high = Math.max(high, cy);
    }
    start += size;
    return { number: hasNumberedShelves(rack) ? shelfNumber(i, sizes.length, rack.shelfOneAt) : i + 1, y: (low + high) / 2 };
  }).filter((row) => Number.isFinite(row.y));
}
