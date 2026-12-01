/**
 * Cellar lights: a rack as the light set-up sees it — its rows of places in
 * Cellarion's numbering, and the shape a light map was made for.
 *
 * A light map stores its places (models/RackLightMap), so these functions only
 * FILL a map when it is saved; they never move the lights of a saved one. The
 * shape is stored with the map and compared with the rack every time the map
 * is read: a rack that was resized, changed type or renumbered no longer
 * matches, and its map is not used until it is saved again.
 *
 * Racks that take lights so far:
 *   grid  — the base rows × cols, row-major, place 1 top left. The top layer
 *           of a double-height row (positions after rows × cols) is left out:
 *           it lies in the valleys of the row below, which a later run that
 *           shares its LEDs can cover.
 *   shelf — one cell for each bottle (bottlesPerCell 1): row r's front cells
 *           numbered left to right after the rows above. A back row (backCols)
 *           is left out, like a top layer.
 * Every other type, a shelf with several bottles to a cell, a modular rack and
 * a wall are not yet supported. Mirrored in the frontend by
 * components/racks/rackLights.js rackTakesLights.
 */
const { getMaxPosition, validDoubleHeightRows } = require('./rackGeometry');

const isDim = (v) => Number.isInteger(v) && v >= 1;
const span = (from, count) => Array.from({ length: count }, (_, i) => from + i);

function bottlesPerCell(rack) {
  return rack.typeConfig?.bottlesPerCell || 1;
}

/**
 * The rows of places a light map can hold for this rack:
 * { rows: [{ row, places: [position, …] }], left: [position, …] }, rows top
 * first and places left to right; `left` are the rack's places no row holds
 * (top layers, back rows). null when the rack is not one lights support yet.
 */
function lightRows(rack) {
  if (!rack || rack.isModular) return null;
  const { rows, cols } = rack;
  if (!isDim(rows) || !isDim(cols)) return null;
  const type = rack.type || 'grid';

  let width;
  if (type === 'grid') width = cols;
  else if (type === 'shelf' && bottlesPerCell(rack) === 1) width = cols + Math.max(0, rack.typeConfig?.backCols || 0);
  else return null;

  const out = span(1, rows).map((row) => ({ row, places: span((row - 1) * width + 1, cols) }));
  const held = new Set(out.flatMap((r) => r.places));
  const left = span(1, getMaxPosition(rack)).filter((p) => !held.has(p));
  return { rows: out, left };
}

// The typeConfig parts that decide how this rack type numbers its places, as
// one string with its keys in a fixed order. Only the supported types are
// spelled out: a map is never saved for another type, and a change of type
// makes a saved map stale on its own.
function numberingConfig(rack) {
  const tc = rack.typeConfig || {};
  switch (rack.type || 'grid') {
    case 'grid':
      return JSON.stringify({ doubleHeightRows: validDoubleHeightRows(rack.rows, rack.cols, tc.doubleHeightRows) });
    case 'shelf':
      return JSON.stringify({ backCols: Math.max(0, tc.backCols || 0), bottlesPerCell: bottlesPerCell(rack) });
    default:
      return '';
  }
}

/**
 * The rack as a light map remembers it: { type, rows, cols, isModular,
 * renumberedAt, config }. Stored with the map when it is saved.
 */
function rackShape(rack) {
  return {
    type: rack.type || 'grid',
    rows: rack.rows,
    cols: rack.cols,
    isModular: !!rack.isModular,
    renumberedAt: rack.renumberedAt || null,
    config: numberingConfig(rack),
  };
}

const timeOf = (d) => (d ? new Date(d).getTime() : null);

/** True when the rack is still the one a map with this stored shape was made for. */
function sameShape(shape, rack) {
  if (!shape || !rack) return false;
  const now = rackShape(rack);
  return shape.type === now.type
    && shape.rows === now.rows
    && shape.cols === now.cols
    && !!shape.isModular === now.isModular
    && timeOf(shape.renumberedAt) === timeOf(now.renumberedAt)
    && shape.config === now.config;
}

module.exports = { lightRows, rackShape, sameShape };
