/**
 * Rack-aware import helpers.
 *
 * Translates the (rackName, row, col) / rackPosition shape used in CSV exports
 * from other cellar apps (Oeno/Vintec, CellarTracker, Vivino, …) into the
 * single 1-indexed `position` Cellarion stores on a rack's slots.
 *
 * Also derives a "plan" for auto-creating racks that don't yet exist in the
 * target cellar, inferring dimensions from the rack's own rows when not given
 * explicitly in the CSV.
 */

const {
  totalSlots, cabinetPosition, cabinetRows, cabinetRowWidth, cabinetBays, cabinetBayOpts,
  cabinetShelfCols, cabinetShelfAlternate, cabinetShelfSideways, cabinetShelfTwoDeep,
} = require('./rackGeometry');

const DEFAULT_RACK_TYPE = 'grid';
const VALID_ANCHORS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const DEFAULT_ANCHOR = 'top-left';

/** Whether a file with this anchor numbers its rows and shelves from the bottom. */
const countsFromBottom = (anchor) => anchor === 'bottom-left' || anchor === 'bottom-right';

/**
 * Compute the 1-indexed slot position in Cellarion's internal coordinate
 * system (top-left, row-major), given a source-system position and rack
 * geometry.
 *
 * Two distinct interpretations depending on rack type:
 *
 * 1. Grid racks — the source `position` is a SLOT NUMBER. Anchor transforms
 *    expand the slot into (row, col), flip per anchor, then recompose.
 *
 * 2. Shelf racks — the source `position` is a SHELF NUMBER (row). This
 *    matches how real-world shelf cabinets (Vintec, Transtherm) label
 *    storage: "M3-11" means "Module 3, shelf 11". Output is the FIRST slot
 *    of that shelf; multiple bottles claiming the same shelf naturally fan
 *    out to adjacent cells via placeBottles' forward-scan overflow (front
 *    cells first, then back cells if backCols > 0). For shelf racks only
 *    the row component of the anchor matters; left/right is ignored since
 *    the source position carries no column information.
 *
 * `anchor`:
 *   - 'top-left'     : matches Cellarion's internal layout (identity)
 *   - 'top-right'    : column 1 is on the right (grid only)
 *   - 'bottom-left'  : row 1 is at the bottom (Oeno/Transtherm convention)
 *   - 'bottom-right' : row 1 at bottom AND col 1 on the right (grid only)
 *
 * Returns { position } on success or { error } on bad input.
 */
function computeRackPosition({
  position, row, col,
  rackRows, rackCols,
  rackType, bottlesPerCell, backCols,
  shelfRows, twoDeep, alternate, shelfCols, shelfAlternate, shelfSideways, shelfTwoDeep,
  layer, slotInLayer,
  internalSlot,
  anchor = DEFAULT_ANCHOR
}) {
  if (!VALID_ANCHORS.includes(anchor)) {
    return { error: `Invalid anchor: ${anchor}` };
  }

  // A Cellarion-native export already carries the resolved internal slot index
  // (top-left, row-major) in `position`, for EVERY rack type. Treat it as
  // identity and never re-interpret it as a grid slot or a shelf number — that
  // is what makes shelf / x-rack / hex / … placements round-trip on re-import.
  // (Third-party CSVs never set this flag, so their shelf-number/grid semantics
  // below are untouched.)
  if (internalSlot && position !== undefined && position !== null && position !== '') {
    const p = parseInt(position, 10);
    if (isNaN(p) || p < 1) return { error: 'Invalid position' };
    return { position: p };
  }

  // A wall is numbered box after box (utils/wallGeometry.js). Its rows and
  // cols are cells, not slots: a row and column names no slot of it, and no
  // corner turns its numbers round. Only a slot number places a bottle.
  if (rackType === 'wall') {
    if (position === undefined || position === null || position === '') {
      return { error: 'A wall rack takes a slot number, not a row and column' };
    }
    const p = parseInt(position, 10);
    if (isNaN(p) || p < 1) return { error: 'Invalid position' };
    return { position: p };
  }

  const cols = parseInt(rackCols, 10);
  const rows = parseInt(rackRows, 10);
  const bpc = Math.max(1, parseInt(bottlesPerCell, 10) || 1);
  const back = Math.max(0, parseInt(backCols, 10) || 0);
  const isShelf = rackType === 'shelf';

  // Cabinet (wine fridge): the source position is a SHELF NUMBER; `layer`
  // is the row inside that shelf's bay (1 = resting on the plank) and
  // `slotInLayer` the slot left to right — Oeno's own vocabulary. Without
  // layer/slot the bottle takes the bay's first cell and placeBottles' overflow
  // scan fans the rest out. Geometry contract: rackGeometry.cabinetPosition
  // (two deep and alternate decide a row's width on an alternating shelf).
  if (rackType === 'cabinet' && position !== undefined && position !== null && position !== '') {
    const p = parseInt(position, 10);
    if (isNaN(p) || p < 1) return { error: 'Invalid shelf' };
    if (isNaN(rows) || rows < 1) return { error: 'rackRows is required for cabinet placement' };
    if (isNaN(cols) || cols < 1) return { error: 'rackCols is required for cabinet placement' };
    if (p > rows) return { error: `shelf ${p} exceeds rackRows ${rows}` };
    const shelfIndex = countsFromBottom(anchor) ? rows - p : p - 1;
    const cab = { shelfRows, twoDeep, alternate, shelfCols, shelfAlternate, shelfSideways, shelfTwoDeep };
    const bays = cabinetBays(rows, cols, cab);
    const bay = bays[shelfIndex];
    const cell = { shelfIndex, cols, ...cab, shelfRows: bays.map((b) => b.rows) };
    const layerNum = parseInt(layer, 10);
    const slotNum = parseInt(slotInLayer, 10);
    if (!isNaN(layerNum) && !isNaN(slotNum)) {
      if (layerNum < 1 || layerNum > bay.rows) {
        return { error: `row ${layerNum} exceeds the ${bay.rows} rows of shelf ${p}` };
      }
      const width = cabinetRowWidth(layerNum, bay.cols, cabinetBayOpts(bay));
      if (slotNum < 1 || slotNum > width) return { error: `slot ${slotNum} exceeds shelf width ${width}` };
      return { position: cabinetPosition({ ...cell, row: layerNum, slot: slotNum }) };
    }
    return { position: cabinetPosition({ ...cell, row: 1, slot: 1 }) };
  }

  // Cabinet with (row, col) input (a cabinet's `position` is always a shelf
  // number, handled above): its bottle rows run bay by bay from the top,
  // plank up, and on an alternating cabinet they are not all `cols` wide —
  // so the row-major stride below does not apply. Walk the real rows instead
  // (rackGeometry.cabinetRows). A bottom anchor flips against the BOTTLE
  // rows (Σ shelfRows), not the shelf count; a right anchor mirrors within
  // the row's own width.
  if (rackType === 'cabinet') {
    if (isNaN(rows) || rows < 1) return { error: 'rackRows is required for cabinet placement' };
    if (isNaN(cols) || cols < 1) return { error: 'rackCols is required for cabinet placement' };
    const bottleRows = cabinetRows(rows, cols, { shelfRows, twoDeep, alternate, shelfCols, shelfAlternate, shelfSideways, shelfTwoDeep });
    const srcRow = parseInt(row, 10);
    const srcCol = parseInt(col, 10);
    if (isNaN(srcRow) || srcRow < 1) return { error: 'Invalid row' };
    if (isNaN(srcCol) || srcCol < 1) return { error: 'Invalid col' };
    const extent = bottleRows.length;
    if (srcRow > extent) return { error: `row ${srcRow} exceeds rackRows ${extent}` };
    const effectiveRow = countsFromBottom(anchor) ? extent - srcRow + 1 : srcRow;
    const { start, width } = bottleRows[effectiveRow - 1];
    if (srcCol > width) return { error: `col ${srcCol} exceeds row width ${width}` };
    const effectiveCol = (anchor === 'top-right' || anchor === 'bottom-right') ? width - srcCol + 1 : srcCol;
    return { position: start + effectiveCol };
  }

  // Shelf racks: the source position is a SHELF NUMBER (row), matching how
  // real-world cabinets (Vintec/Transtherm) label storage. Output is the
  // FIRST slot of the shelf when only the shelf number is known; multiple
  // bottles on the same shelf will fan out to adjacent cells via
  // placeBottles' forward-scan overflow (front cells first, then back).
  //
  // Oeno's real two-section export additionally provides `layer` and
  // `slotInLayer`, which let us compute the EXACT Cellarion slot for each
  // bottle. What a layer MEANS follows the rack's shape (the importer picks
  // it from the file, the picker can override):
  //   - a rack with back columns: layer 1 = front row, 2 = back row;
  //   - a rack with NO back columns and bottlesPerCell > 1: every layer is one
  //     stacked row on the shelf (Vintec VWM storage shelves report up to 10),
  //     numbered layer-major so layer 1 keeps the front-row formula.
  if (isShelf && position !== undefined && position !== null && position !== '') {
    const p = parseInt(position, 10);
    if (isNaN(p) || p < 1) return { error: 'Invalid shelf' };

    let effectiveShelf = p;
    if (countsFromBottom(anchor)) {
      if (isNaN(rows) || rows < 1) {
        return { error: 'rackRows is required for bottom-anchored shelf placement' };
      }
      if (p > rows) return { error: `shelf ${p} exceeds rackRows ${rows}` };
      effectiveShelf = rows - p + 1;
    }

    if (isNaN(cols) || cols < 1) {
      return { error: 'rackCols is required for shelf placement' };
    }
    const slotsPerShelf = (cols + back) * bpc;
    const shelfBase = (effectiveShelf - 1) * slotsPerShelf;

    // Layer capacities follow ShelfView's canonical numbering: the front
    // layer spans cols*bpc positions, the back layer starts at cols*bpc.
    // (With the default bpc=1 these reduce to the plain cols/back forms.)
    const layerNum = parseInt(layer, 10);
    const slotNum = parseInt(slotInLayer, 10);
    if (!isNaN(layerNum) && !isNaN(slotNum) && slotNum >= 1) {
      const stacked = back === 0 && bpc > 1;
      if (stacked) {
        if (layerNum < 1 || layerNum > bpc) {
          return { error: `layer ${layerNum} exceeds the ${bpc} stacked rows per shelf` };
        }
        if (slotNum > cols) {
          return { error: `slot ${slotNum} exceeds shelf width ${cols}` };
        }
        return { position: shelfBase + (layerNum - 1) * cols + slotNum };
      }
      if (layerNum === 1) {
        if (slotNum > cols * bpc) {
          return { error: `front slot ${slotNum} exceeds front capacity ${cols * bpc}` };
        }
        return { position: shelfBase + slotNum };
      }
      if (layerNum === 2) {
        if (slotNum > back * bpc) {
          return { error: `back slot ${slotNum} exceeds back capacity ${back * bpc}` };
        }
        return { position: shelfBase + cols * bpc + slotNum };
      }
      return { error: `invalid layer ${layerNum} (expected 1 or 2)` };
    }

    return { position: shelfBase + 1 };
  }

  // Grid rack (or shelf with row+col input): source is a slot or (row, col).
  //
  // Row STRIDE differs for shelf racks with back columns / multi-bottle
  // cells: each shelf row spans (cols + backCols) * bpc positions (ShelfView's
  // canonical numbering), not `cols` — using `cols` put every row ≥ 2 on the
  // wrong shelf. Row/col input addresses the FRONT layer, whose width is
  // cols * bpc. For plain grids both reduce to `cols` (unchanged behavior).
  const rowStride = isShelf ? (cols + back) * bpc : cols;
  const frontWidth = isShelf ? cols * bpc : cols;
  let srcRow, srcCol, colWidth;

  if (position !== undefined && position !== null && position !== '') {
    const p = parseInt(position, 10);
    if (isNaN(p) || p < 1) return { error: 'Invalid position' };

    // Identity case for grid — no anchor flip needed.
    if (anchor === 'top-left') return { position: p };

    if (isNaN(cols) || cols < 1) {
      return { error: 'rackCols is required to transform position with a non-default anchor' };
    }
    // Expand the source position into (row, col) of its CELL grid. For a raw
    // position the col spans the whole stride (front + back), so the mirror
    // width below is the stride, keeping back-layer slots inside their layer.
    srcRow = Math.ceil(p / rowStride);
    srcCol = ((p - 1) % rowStride) + 1;
    colWidth = rowStride;
  } else {
    srcRow = parseInt(row, 10);
    srcCol = parseInt(col, 10);
    if (isNaN(srcRow) || srcRow < 1) return { error: 'Invalid row' };
    if (isNaN(srcCol) || srcCol < 1) return { error: 'Invalid col' };
    if (isNaN(cols) || cols < 1) return { error: 'rackCols is required to compute position from row/col' };
    if (srcCol > frontWidth) return { error: `col ${srcCol} exceeds row width ${frontWidth}` };
    colWidth = frontWidth;
  }

  // Apply anchor transforms in the cell grid (rows × cols). (Cabinets never
  // reach this point — their rows are walked above.)
  const rowExtent = rows;
  let effectiveRow = srcRow;
  let effectiveCol = srcCol;

  if (countsFromBottom(anchor)) {
    if (isNaN(rowExtent) || rowExtent < 1) {
      return { error: 'rackRows is required for bottom-anchored placement' };
    }
    if (srcRow > rowExtent) return { error: `row ${srcRow} exceeds rackRows ${rowExtent}` };
    effectiveRow = rowExtent - srcRow + 1;
  }
  if (anchor === 'top-right' || anchor === 'bottom-right') {
    if (isNaN(cols) || cols < 1) {
      return { error: 'rackCols is required for right-anchored placement' };
    }
    effectiveCol = colWidth - srcCol + 1;
  }

  return { position: (effectiveRow - 1) * rowStride + effectiveCol };
}

/**
 * Suggest reasonable rack dimensions given a max position observed in import
 * data. Bias toward common physical wine-rack widths (6 or 12 columns) so
 * the auto-created rack matches what users typically own.
 */
function suggestRackDimensions(maxPosition) {
  const p = Math.max(1, parseInt(maxPosition, 10) || 1);
  if (p <= 6)  return { rows: 1, cols: p };
  if (p <= 12) return { rows: 2, cols: 6 };
  if (p <= 24) return { rows: 4, cols: 6 };
  if (p <= 72) return { rows: 6, cols: 12 };
  const cols = 12;
  const rows = Math.min(20, Math.ceil(p / cols));
  return { rows, cols };
}

/**
 * Build a plan of racks to auto-create from a batch of import items.
 *
 * For each unique rackName seen in items, infer:
 *   - type        — from item.rackType, else 'grid'
 *   - rows, cols  — from explicit rackRows/rackCols on any item, else inferred
 *                   from the max row/col observed; falls back to capacity that
 *                   covers the highest position seen
 *
 * Returns a Map keyed by rackName so the caller can `findOne` and skip the
 * plan entry if the rack already exists in the cellar.
 */
function planRackCreations(items) {
  const plan = new Map(); // rackName -> { type, rows, cols, maxPosition, totalBottles }

  for (const item of items) {
    if (!item || !item.rackName) continue;
    const name = String(item.rackName).trim();
    if (!name) continue;

    let entry = plan.get(name);
    if (!entry) {
      entry = { type: DEFAULT_RACK_TYPE, rows: 0, cols: 0, maxPosition: 0, totalBottles: 0 };
      plan.set(name, entry);
    }

    // Every item in the (already quantity-expanded) batch counts as one bottle
    // that will claim a slot in this rack — needed so we size the rack big
    // enough to hold them all, not just to cover the highest slot number used.
    entry.totalBottles += 1;

    if (item.rackType) entry.type = String(item.rackType).trim().toLowerCase();

    const declaredRows = parseInt(item.rackRows, 10);
    const declaredCols = parseInt(item.rackCols, 10);
    if (!isNaN(declaredRows) && declaredRows > entry.rows) entry.rows = declaredRows;
    if (!isNaN(declaredCols) && declaredCols > entry.cols) entry.cols = declaredCols;

    const row = parseInt(item.row, 10);
    const col = parseInt(item.col, 10);
    if (!isNaN(row) && row > entry.rows) entry.rows = row;
    if (!isNaN(col) && col > entry.cols) entry.cols = col;

    const pos = parseInt(item.rackPosition, 10);
    if (!isNaN(pos) && pos > entry.maxPosition) entry.maxPosition = pos;
  }

  // Finalise each entry: pick row/col so the rack has capacity for *both* the
  // highest slot number referenced AND the total number of bottles claiming
  // it (the latter matters when multiple bottles want the same slot — e.g.
  // Oeno's "Quantity: 3, Rack_Location: M3-11" expands to 3 bottles all
  // pointing at slot 11; they need to spill into 2 more slots).
  for (const entry of plan.values()) {
    const requiredCapacity = Math.max(entry.maxPosition || 0, entry.totalBottles || 0);

    if (!entry.rows && !entry.cols && requiredCapacity > 0) {
      const suggestion = suggestRackDimensions(requiredCapacity);
      entry.rows = suggestion.rows;
      entry.cols = suggestion.cols;
    }
    if (!entry.rows) entry.rows = 1;
    if (!entry.cols) entry.cols = 1;

    // Grow capacity to fit if needed (grid + shelf). For shelf racks the
    // per-row slot count includes back cells × bottlesPerCell; pass the
    // typeConfig through so totalSlots() computes the right capacity.
    if (entry.type === 'grid' || entry.type === 'shelf') {
      const capacity = totalSlots(entry.type, entry.rows, entry.cols, entry.typeConfig);
      if (requiredCapacity > capacity) {
        const perRow = capacity / entry.rows;
        entry.rows = Math.ceil(requiredCapacity / Math.max(1, perRow));
      }
    }

    // Clamp to the Mongoose schema's max of 20 — anything bigger and the rack
    // will need to be created manually as a modular rack instead.
    if (entry.rows > 20) entry.rows = 20;
    if (entry.cols > 20) entry.cols = 20;

    delete entry.maxPosition;
    delete entry.totalBottles;
  }

  return plan;
}

/**
 * End-to-end placement orchestration for a single rack: translate each item's
 * (source-system) position via the anchor, then run the two-pass algorithm.
 *
 * Pure function — does not touch Mongo. The caller passes in the rack's
 * geometry + existing slots and gets back a list of slot writes + the
 * collection of items that couldn't be placed and why.
 *
 * @param {{type, rows, cols, typeConfig, slots, maxPosition, disabledPositions?}} rack
 * @param {Array<{item: object, bottleId: any, sourceIndex?: number}>} items
 * @param {string} anchor One of VALID_ANCHORS
 * @returns {{
 *   placements: Array<{position: number, bottle: any, overflowed?: boolean}>,
 *   unplaced: Array<{sourceIndex?: number, requestedPosition: number|null, reason: string}>
 * }}
 */
function placeBottlesInRack(rack, items, anchor) {
  const requests = [];
  const unplaced = [];

  for (const it of items) {
    const result = computeRackPosition({
      position: it.item.rackPosition,
      row: it.item.row,
      col: it.item.col,
      layer: it.item.layer,
      slotInLayer: it.item.slotInLayer,
      internalSlot: it.item.internalSlot,
      rackRows: rack.rows,
      rackCols: rack.cols,
      rackType: rack.type,
      bottlesPerCell: rack.typeConfig?.bottlesPerCell,
      backCols: rack.typeConfig?.backCols,
      shelfRows: rack.typeConfig?.shelfRows,
      twoDeep: rack.typeConfig?.twoDeep,
      alternate: rack.typeConfig?.alternate,
      shelfCols: rack.typeConfig?.shelfCols,
      shelfAlternate: rack.typeConfig?.shelfAlternate,
      shelfSideways: rack.typeConfig?.shelfSideways,
      shelfTwoDeep: rack.typeConfig?.shelfTwoDeep,
      anchor
    });
    if (result.error) {
      unplaced.push({ sourceIndex: it.sourceIndex, requestedPosition: null, reason: result.error });
      continue;
    }
    if (result.position > rack.maxPosition) {
      unplaced.push({
        sourceIndex: it.sourceIndex,
        requestedPosition: result.position,
        reason: `Slot ${result.position} exceeds rack capacity (${rack.maxPosition})`
      });
      continue;
    }
    requests.push({ requestedPosition: result.position, bottleId: it.bottleId, sourceIndex: it.sourceIndex });
  }

  const { placements, unplaced: tooFull } = placeBottles(rack.slots || [], requests, rack.maxPosition, rack.disabledPositions);

  for (const t of tooFull) {
    unplaced.push({ sourceIndex: t.sourceIndex, requestedPosition: t.requestedPosition, reason: 'Rack full' });
  }

  return { placements, unplaced };
}

/**
 * Find the closest free position to `requestedPosition` within [1, maxPosition].
 * Scans forward first, then backward. Returns null if the rack is full.
 */
function findNextFreeSlot(occupied, requestedPosition, maxPosition) {
  for (let p = requestedPosition + 1; p <= maxPosition; p++) {
    if (!occupied.has(p)) return p;
  }
  for (let p = requestedPosition - 1; p >= 1; p--) {
    if (!occupied.has(p)) return p;
  }
  return null;
}

/**
 * Two-pass placement: bottles get their exact requested slot when free
 * (pass 1, first-come-first-served), then unplaced bottles overflow into
 * the nearest empty slot (pass 2). Returns the list of placements to add
 * to the rack plus any bottles that couldn't fit.
 *
 * @param {Array<{position: number, bottle: any}>} existingSlots
 *        Slots already on the rack (their positions are off-limits).
 * @param {Array<{requestedPosition: number, bottleId: any, sourceIndex?: number}>} requests
 *        Bottles wanting a slot in this rack, in the order they came from the CSV.
 * @param {number} maxPosition Total addressable slots in this rack.
 * @param {number[]} [disabledPositions]
 *        Positions the user marked as unusable. Seeded into the occupied set so
 *        neither exact placement nor overflow ever lands there — but they are
 *        NOT placements, so they don't count as bottles placed.
 * @returns {{placements: Array, unplaced: Array}}
 */
function placeBottles(existingSlots, requests, maxPosition, disabledPositions) {
  const occupied = new Set((existingSlots || []).map(s => s.position));
  for (const p of disabledPositions || []) occupied.add(p);
  const placements = [];
  const overflow = [];

  // Pass 1: exact placement, first request to a slot wins.
  for (const req of requests) {
    const pos = parseInt(req.requestedPosition, 10);
    if (!isNaN(pos) && pos >= 1 && pos <= maxPosition && !occupied.has(pos)) {
      placements.push({ position: pos, bottle: req.bottleId, request: req });
      occupied.add(pos);
    } else {
      overflow.push(req);
    }
  }

  // Pass 2: overflow into nearest empty slot.
  const unplaced = [];
  for (const req of overflow) {
    const target = findNextFreeSlot(occupied, parseInt(req.requestedPosition, 10) || 1, maxPosition);
    if (target !== null) {
      placements.push({ position: target, bottle: req.bottleId, request: req, overflowed: true });
      occupied.add(target);
    } else {
      unplaced.push(req);
    }
  }

  return { placements, unplaced };
}

/**
 * The per-rack configuration an import request carries, validated: what the
 * user chose in the review for each rack the file names. Anything malformed
 * is dropped rather than refused, so the import falls back to the dimensions
 * it infers from the file.
 *
 * Shape: { [rackName]: { skip?, type?, rows?, cols?, typeConfig?: {...}, disabledPositions?: [Number] } }
 * skip — when true, drop this rack from auto-creation AND placement;
 *   bottles referencing it land in the cellar without rack placement
 * type — kept only when it is one of `rackTypes`; a rack without one
 *   keeps the type planRackCreations settled on
 * rows/cols — clamped to 1..20
 * typeConfig — optional shape config (bottlesPerCell, bottlesPerSection,
 *   moduleRows, moduleCols, backCols), each clamped to model bounds
 * disabledPositions — global 1-indexed positions marked unusable (e.g.
 *   Oeno-export cabinets); deduped here, clamped to the created rack's
 *   capacity by the route when it creates the rack
 *
 * `positionAnchor` is the corner the file numbers its slots from: a cabinet
 * with fewer shelf entries than shelves grows at the top for a
 * bottom-anchored file. `rackTypes` is the list of rack types the model
 * accepts (models/Rack RACK_TYPES), passed in so this module needs no model.
 * Returns { [rackName]: entry }. Caller: POST /api/bottles/import/confirm.
 */
function sanitizeRackConfigs(rawRackConfigs, { positionAnchor, rackTypes: RACK_TYPES }) {
  const rackConfigs = {};
  const clampInt = (v, min, max) => {
    const n = parseInt(v, 10);
    if (isNaN(n)) return undefined;
    return Math.max(min, Math.min(max, n));
  };
  if (rawRackConfigs && typeof rawRackConfigs === 'object') {
    for (const [name, cfg] of Object.entries(rawRackConfigs)) {
      if (!cfg || typeof cfg !== 'object') continue;

      // skip:true short-circuits — no rows/cols required since the rack
      // won't be created and no bottles will be placed.
      if (cfg.skip === true) {
        rackConfigs[String(name)] = { skip: true };
        continue;
      }

      const rows = clampInt(cfg.rows, 1, 20);
      const cols = clampInt(cfg.cols, 1, 20);
      if (!rows || !cols) continue;

      const entry = { rows, cols };
      // Not a wall: this request has no way to state its boxes, and a wall
      // without boxes holds nothing.
      if (cfg.type && cfg.type !== 'wall' && RACK_TYPES.includes(cfg.type)) entry.type = cfg.type;

      if (cfg.typeConfig && typeof cfg.typeConfig === 'object') {
        const tc = {};
        const mr = clampInt(cfg.typeConfig.moduleRows, 1, 10);
        const mc = clampInt(cfg.typeConfig.moduleCols, 1, 10);
        const bpc = clampInt(cfg.typeConfig.bottlesPerCell, 1, 20);
        const bps = clampInt(cfg.typeConfig.bottlesPerSection, 1, 30);
        const bc = clampInt(cfg.typeConfig.backCols, 0, 20);
        if (mr !== undefined) tc.moduleRows = mr;
        if (mc !== undefined) tc.moduleCols = mc;
        if (bpc !== undefined) tc.bottlesPerCell = bpc;
        if (bps !== undefined) tc.bottlesPerSection = bps;
        if (bc !== undefined) tc.backCols = bc;
        // Cabinet racks only: per-shelf row counts fitted to rows (1..12)
        // and the two-deep flag. A list shorter than rows grows with 1-row
        // shelves — at the TOP for bottom-anchored files (Oeno numbers
        // shelves from the bottom, so "the cabinet has more shelves than
        // the file shows" means extra shelves above), at the bottom
        // otherwise.
        if (entry.type === 'cabinet') {
          const raw = Array.isArray(cfg.typeConfig.shelfRows) ? cfg.typeConfig.shelfRows : [];
          const fitted = raw.slice(0, rows).map((v) => clampInt(v, 1, 12) || 1);
          const missing = rows - fitted.length;
          const bottomAnchored = countsFromBottom(positionAnchor);
          tc.shelfRows = missing > 0
            ? (bottomAnchored ? [...Array(missing).fill(1), ...fitted] : [...fitted, ...Array(missing).fill(1)])
            : fitted;
          tc.twoDeep = cfg.typeConfig.twoDeep !== false;
          tc.stagger = cfg.typeConfig.stagger !== false;
          tc.alternate = cfg.typeConfig.alternate === true;
          // Per-shelf width / pattern, when the file has them (a Cellarion
          // export); fitted to the shelf count the same way as shelfRows.
          // A short list grows at the same end as shelfRows above, or a
          // bottom-anchored file's narrow bottom shelf would be read as a
          // full-width top one.
          const grown = (list) => {
            const kept = list.slice(0, rows);
            const gap = rows - kept.length;
            return gap > 0 && bottomAnchored ? [...Array(gap).fill(undefined), ...kept] : kept;
          };
          if (Array.isArray(cfg.typeConfig.shelfCols)) tc.shelfCols = cabinetShelfCols(rows, cols, { shelfCols: grown(cfg.typeConfig.shelfCols) });
          if (Array.isArray(cfg.typeConfig.shelfAlternate)) tc.shelfAlternate = cabinetShelfAlternate(rows, { alternate: tc.alternate, shelfAlternate: grown(cfg.typeConfig.shelfAlternate) });
          if (Array.isArray(cfg.typeConfig.shelfSideways)) tc.shelfSideways = cabinetShelfSideways(rows, { shelfSideways: grown(cfg.typeConfig.shelfSideways) });
          if (Array.isArray(cfg.typeConfig.shelfTwoDeep)) tc.shelfTwoDeep = cabinetShelfTwoDeep(rows, { twoDeep: tc.twoDeep, shelfTwoDeep: grown(cfg.typeConfig.shelfTwoDeep) });
          // Head to tail is how a one-deep shelf lies: kept only where one is.
          tc.headToTail = cfg.typeConfig.headToTail === true && cabinetShelfTwoDeep(rows, tc).some((deep) => !deep);
        }
        if (Object.keys(tc).length > 0) entry.typeConfig = tc;
      }

      if (Array.isArray(cfg.disabledPositions)) {
        const dp = [...new Set(
          cfg.disabledPositions
            .map(p => parseInt(p, 10))
            .filter(p => !isNaN(p) && p >= 1)
        )];
        if (dp.length > 0) entry.disabledPositions = dp;
      }

      rackConfigs[String(name)] = entry;
    }
  }
  return rackConfigs;
}

module.exports = {
  computeRackPosition,
  planRackCreations,
  suggestRackDimensions,
  findNextFreeSlot,
  placeBottles,
  placeBottlesInRack,
  sanitizeRackConfigs,
  countsFromBottom,
  DEFAULT_RACK_TYPE,
  DEFAULT_ANCHOR,
  VALID_ANCHORS,
};
