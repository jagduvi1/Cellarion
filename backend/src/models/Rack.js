const mongoose = require('mongoose');

// 'cabinet' = a wine fridge / climate cabinet: shelves top to bottom, each a
// bay holding typeConfig.shelfRows[i] rows of `cols` bottles, optionally two
// deep (neck to neck). Geometry + position contract: utils/rackGeometry.js.
// 'wall' = one rack built from boxes on a grid of rows × cols cells, each
// box with its own content (typeConfig.boxes). Counting, numbering and the
// rules of an edit: utils/wallGeometry.js.
const RACK_TYPES = ['grid', 'x-rack', 'hex', 'triangle', 'stack', 'cube', 'shelf', 'cabinet', 'wall'];
const { BOX_KINDS, WALL_MAX_PER_SECTION, WALL_MAX_BOX_DIM } = require('../utils/wallGeometry');
const { SHELF_ONE_AT } = require('../utils/rackGeometry');

const slotSchema = new mongoose.Schema({
  position: { type: Number, required: true },
  bottle:   { type: mongoose.Schema.Types.ObjectId, ref: 'Bottle', required: true },
  rfidTag:  { type: String }
}, { _id: false });

// Named area of a rack ("Whites", "Bordeaux", …) — a set of global slot
// positions with a display color. A position belongs to at most one zone
// (enforced in the route, not the schema).
const zoneSchema = new mongoose.Schema({
  name:      { type: String, required: true, trim: true, maxlength: 40 },
  color:     { type: String, trim: true, maxlength: 20 },
  positions: { type: [Number], default: [] },
}, { _id: false });

// One box of a wall rack. It keeps its _id for life: an edit of the wall
// follows a box by that id to keep its bottles in it (wallGeometry.planWallEdit).
// x, y, w and h are in wall cells; perSection is what one pile of an x, a
// slash, a backslash or a bin holds; rows and cols are a rack's or the
// shelves' own.
const wallBoxSchema = new mongoose.Schema({
  x:          { type: Number, required: true, min: 0, max: 19 },
  y:          { type: Number, required: true, min: 0, max: 19 },
  w:          { type: Number, required: true, min: 1, max: 20 },
  h:          { type: Number, required: true, min: 1, max: 20 },
  kind:       { type: String, enum: BOX_KINDS, required: true },
  perSection: { type: Number, min: 1, max: WALL_MAX_PER_SECTION },
  rows:       { type: Number, min: 1, max: WALL_MAX_BOX_DIM },
  cols:       { type: Number, min: 1, max: WALL_MAX_BOX_DIM },
});

const rackModuleSchema = new mongoose.Schema({
  type:       { type: String, enum: RACK_TYPES, required: true },
  rows:       { type: Number, required: true, min: 1, max: 20 },
  cols:       { type: Number, required: true, min: 1, max: 20 },
  typeConfig: {
    moduleRows: { type: Number, min: 1, max: 10 },
    moduleCols: { type: Number, min: 1, max: 10 },
    bottlesPerCell: { type: Number, min: 1, max: 20 },
    bottlesPerSection: { type: Number, min: 1, max: 30 },
    backCols: { type: Number, min: 0, max: 20 },
    // Cabinet racks only: rows of bottles per shelf, top shelf first (length
    // === rows, each 1..12). 1 = a sliding shelf with one row; more = a
    // stacking bay. Validated in utils/rackGeometry.validateCabinetConfig;
    // `default: undefined` so non-cabinet racks don't store an empty array.
    shelfRows: { type: [Number], default: undefined },
    // Cabinet racks only: bottles lie neck to neck, two rows deep per level
    // (row 1 = bottom front, row 2 = bottom back, row 3 = next level front…).
    // Drawing-only on a plain cabinet — capacity is cols × Σ shelfRows either
    // way. On alternating rows it decides which rows are the narrow ones
    // (see rackSchema.typeConfig.twoDeep below).
    twoDeep: { type: Boolean },
    // Cabinet racks only: stacked levels nest in the grooves of the level
    // below, offset half a bottle (how bottles actually stack on a wooden
    // shelf). Drawing only — every level still holds `cols` bottles and the
    // position contract is unchanged, so turning it on never moves a bottle.
    stagger: { type: Boolean },
    // Cabinet racks only, single deep (twoDeep off): bottles in a row lie
    // head to tail, every other one neck forward, so a row fits more. Drawing
    // only — capacity and the position contract are unchanged, so it can be
    // switched on and off with bottles in place (validateCabinetConfig).
    headToTail: { type: Boolean },
    // Cabinet racks only: rows alternate in width like a honeycomb — the
    // first level's front row holds `cols`, its back row (in the gaps between
    // those bottles) one fewer, the level above nests in its grooves so its
    // front row holds one fewer and its back row `cols` again, and so on
    // (6 / 5 in front of 5 / 6: a Liebherr GrandCru's wooden shelf).
    // UNLIKE twoDeep and stagger this CHANGES capacity
    // and the position numbering (utils/rackGeometry.cabinetRowWidth).
    // Implies stagger when drawn.
    alternate: { type: Boolean },
    // Cabinet racks only, per shelf (top first, length === rows when set):
    // a shelf narrower than the cabinet (1..cols) and a shelf that alternates
    // or not on its own — so one cabinet holds the Liebherr GrandCru 5001's
    // 4-wide staggered top and bottom shelves between its 6-wide honeycomb
    // ones. A missing entry means the cabinet's
    // own cols / alternate. Shape, like shelfRows.
    shelfCols: { type: [Number], default: undefined },
    shelfAlternate: { type: [Boolean], default: undefined },
    // (No shelfSideways here: a module is never a cabinet, and nothing
    // validates a module's typeConfig — declared, it would store any string;
    // left out, Mongoose drops the key. No shelfTwoDeep either: a module is
    // never a cabinet.)
    // Hex racks only: mirror the row sequence top-to-bottom. Pure reversal —
    // never changes total slot count (see rackSchema.typeConfig.hexFlip below).
    hexFlip: { type: Boolean, default: false },
    // Hex racks only: every row holds the full `cols` count, offset rows
    // still staggered by half a slot (see rackSchema.typeConfig.hexEqualRows
    // below). UNLIKE hexFlip this changes total slot count (rows × cols).
    hexEqualRows: { type: Boolean, default: false }
  },
  x:          { type: Number, default: 0 },
  y:          { type: Number, default: 0 },
});

const rackSchema = new mongoose.Schema({
  cellar:    { type: mongoose.Schema.Types.ObjectId, ref: 'Cellar', required: true, index: true },
  user:      { type: mongoose.Schema.Types.ObjectId, ref: 'User',   required: true, index: true },
  name:      { type: String, required: true, trim: true },
  // Optional user-named group — the level between a cellar and its racks
  // that a room needs ("Basement" holds several racks; the fridge and the
  // cooler are one each). A label, not a collection: the racks page sections
  // by it, the bottle filter scopes to it, the connector and analytics report
  // it. null = ungrouped.
  group:     { type: String, trim: true, maxlength: 40, default: null },
  // Simple rack fields (used when isModular is false)
  type:      { type: String, enum: RACK_TYPES, default: 'grid' },
  rows:      { type: Number, default: 4, min: 1, max: 20 },
  cols:      { type: Number, default: 8, min: 1, max: 20 },
  typeConfig: {
    moduleRows: { type: Number, min: 1, max: 10 },
    moduleCols: { type: Number, min: 1, max: 10 },
    bottlesPerCell: { type: Number, min: 1, max: 20 },
    bottlesPerSection: { type: Number, min: 1, max: 30 },
    backCols: { type: Number, min: 0, max: 20 },
    // Cabinet racks only: rows of bottles per shelf, top shelf first (length
    // === rows, each 1..12). 1 = a sliding shelf with one row; more = a
    // stacking bay. Validated in utils/rackGeometry.validateCabinetConfig;
    // `default: undefined` so non-cabinet racks don't store an empty array.
    shelfRows: { type: [Number], default: undefined },
    // Cabinet racks only: bottles lie neck to neck, two rows deep per level
    // (row 1 = bottom front, row 2 = bottom back, row 3 = next level front…).
    // The cabinet's own setting: a shelf with an entry in shelfTwoDeep below
    // follows that instead.
    // Drawing-only on a plain cabinet — capacity is cols × Σ shelfRows either
    // way. On alternating rows it decides which rows are the narrow ones, so
    // flipping it renumbers: the PUT route plans that like any change of the
    // shelves (utils/rackGeometry.planCabinetEdit).
    twoDeep: { type: Boolean },
    // Cabinet racks only: stacked levels nest in the grooves of the level
    // below, offset half a bottle (how bottles actually stack on a wooden
    // shelf). Drawing only — every level still holds `cols` bottles and the
    // position contract is unchanged, so turning it on never moves a bottle.
    stagger: { type: Boolean },
    // Cabinet racks only, on the shelves that lie one deep: bottles in a row lie
    // head to tail, every other one neck forward, so a row fits more. Drawing
    // only — capacity and the position contract are unchanged, so it can be
    // switched on and off with bottles in place (validateCabinetConfig).
    headToTail: { type: Boolean },
    // Cabinet racks only: rows alternate in width like a honeycomb — the
    // first level's front row holds `cols`, its back row (in the gaps between
    // those bottles) one fewer, the level above nests in its grooves so its
    // front row holds one fewer and its back row `cols` again, and so on
    // (6 / 5 in front of 5 / 6: a Liebherr GrandCru's wooden shelf).
    // UNLIKE twoDeep and stagger this CHANGES capacity
    // and the position numbering (utils/rackGeometry.cabinetRowWidth), so
    // on a cabinet in use the update route plans the change: every bottle
    // keeps its row and its place in it, or the edit is refused
    // (planCabinetEdit). Implies stagger when drawn.
    alternate: { type: Boolean },
    // Cabinet racks only, per shelf (top first, length === rows when set):
    // a shelf narrower than the cabinet (1..cols) and a shelf that alternates
    // or not on its own — so one cabinet holds the Liebherr GrandCru 5001's
    // 4-wide staggered top and bottom shelves between its 6-wide honeycomb
    // ones. A missing entry means the cabinet's
    // own cols / alternate. Shape, like shelfRows: a change on a cabinet in
    // use is planned by the update route (planCabinetEdit).
    shelfCols: { type: [Number], default: undefined },
    shelfAlternate: { type: [Boolean], default: undefined },
    // Cabinet racks only, per shelf (top first, length === rows when set): how
    // the bottles of a shelf lie. '' = front to back (the default), 'front' =
    // the first bottle of the shelf's bottom row lies ACROSS the front, in
    // front of the others (a slim fridge's shelf: 5 front to back + 1 across),
    // 'all' = every bottle of the shelf lies across, piled (a bottom bin).
    // Drawing only, with one exception: on a STACKED one-deep shelf,
    // 'front' leaves one bottle fewer on each level above the
    // first (they rest on the bottles behind the one across: 1 + 4 with 3 on
    // top), which changes capacity and numbering (utils/rackGeometry
    // .cabinetRowWidth). That one change is planned by the update route like
    // a change of the shelves; every other switch moves no number.
    shelfSideways: { type: [{ type: String, enum: ['', 'front', 'all'] }], default: undefined },
    // Cabinet racks only, per shelf (top first, length === rows when set):
    // whether that shelf's bottles lie two deep, neck to neck, where a shelf
    // differs from the cabinet's twoDeep — neck-to-neck shelves over a
    // one-deep bottom shelf are one cabinet. A missing entry means the
    // cabinet's own twoDeep. Like twoDeep it is drawing only on a plain shelf
    // and part of the shape where it sets a row's width: an alternating
    // shelf, or a stacked one with a bottle across the front (utils
    // /rackGeometry.cabinetRowWidth).
    shelfTwoDeep: { type: [Boolean], default: undefined },
    // Grid racks only: 1-indexed row numbers with headroom for a top layer
    // of bottles resting in the gaps (cols across + cols-1 on top).
    // POSITION NUMBERING CONTRACT (double-height rows): the base grid keeps
    // positions 1..rows*cols row-major EXACTLY as a plain grid — existing
    // bottles never move. Top-layer positions are APPENDED after rows*cols:
    // iterate valid double-height rows in ascending row order, each
    // contributing cols-1 positions left-to-right. Example 4x6 grid with
    // doubleHeightRows [2]: base 1..24 unchanged, top layer of row 2 =
    // positions 25..29.
    // Deliberately NOT on rackModuleSchema above — modular-rack modules
    // don't support double-height rows (out of scope; Mongoose strips the
    // key from module typeConfig).
    doubleHeightRows: { type: [Number], default: undefined },
    // Hex racks only: mirror the row sequence top-to-bottom (row 0 becomes
    // the old last row's width, etc). Pure reversal of the same multiset of
    // row widths, so it never changes total slot count — for an odd row
    // count the unflipped sequence is always a palindrome, so this is a
    // no-op there by construction; it only matters for even row counts.
    hexFlip: { type: Boolean, default: false },
    // Hex racks only: every row holds the full `cols` count, and offset rows
    // are still staggered by half a slot — the "equal rows, staggered" shelf
    // found in wine fridges (e.g. the Liebherr GrandCru's 4-4-4-4 top and
    // bottom shelves, effectively cols+0.5 bottles wide). UNLIKE hexFlip this
    // CHANGES total slot count (rows × cols, not the alternating sum), so
    // toggling it on an existing rack renumbers positions after row 1 — the
    // UI offers it at creation only, and the update route's resize guard
    // (getMaxPosition recompute) blocks a shrink past placed bottles.
    // Composes with hexFlip, which still decides WHICH rows are offset.
    hexEqualRows: { type: Boolean, default: false },
    // Wall racks only: the boxes of the wall. Validated in
    // utils/wallGeometry.validateWallConfig; `default: undefined` so other
    // racks don't store an empty array.
    boxes: {
      type: [wallBoxSchema],
      default: undefined,
      // The last line of defence for a path that builds a rack without
      // validateWallConfig: a wall has at most one box per cell.
      validate: { validator: (v) => !v || v.length <= 400, message: 'A wall cannot have more than 400 boxes' },
    }
  },
  // Shelf and cabinet racks only: which shelf the app calls shelf 1. Only the
  // number written beside a shelf follows it (utils/rackGeometry.shelfNumber);
  // slot positions, the drawing and the `shelf` of the public API do not, so
  // changing it is no change of the shape. A field of its own, because
  // typeConfig is replaced whole when the shape changes. Absent means
  // 'bottom', and there is no default: a rack stored without it stays so.
  // New racks are given a value by the code that creates them
  // (services/rackOps.createGridRack, services/importRacks).
  shelfOneAt: { type: String, enum: SHELF_ONE_AT },
  // Modular rack fields (used when isModular is true)
  isModular: { type: Boolean, default: false },
  modules:   { type: [rackModuleSchema], default: [] },
  slots:     [slotSchema],
  // Positions the user marked as unusable (e.g. Vintec/Oeno cabinets where
  // bottle shapes mean some shelf positions can't hold a bottle). Stored as
  // a top-level list of global 1-indexed positions — NOT in slots[] (whose
  // schema requires a bottle ref) and NOT per-module (global positions cover
  // modular racks too). Position numbering stays contiguous; these are holes.
  disabledPositions: { type: [Number], default: [] },
  zones:     { type: [zoneSchema], default: [] },
  rfidTag:   { type: String },
  // When an edit of a wall, or of a cabinet's shelves, last gave slots new
  // numbers (PUT /api/racks/:id).
  // A slot number remembered before this no longer names the same place:
  // utils/wallGeometry.renumberedSince.
  renumberedAt: { type: Date },
  // Soft-delete: set when deleted, null when active
  deletedAt: { type: Date, default: null }
}, { timestamps: true, optimisticConcurrency: true });

rackSchema.index({ cellar: 1, name: 1 }, { unique: true, partialFilterExpression: { deletedAt: null } });
rackSchema.index({ rfidTag: 1 }, { unique: true, sparse: true });
// One slot per bottle, DB-ENFORCED across racks: the invariant spans multiple
// rack documents, so per-document optimistic concurrency can't see two racks
// each admitting the same bottle at the same moment — a unique MULTIKEY index
// can (the loser's save gets E11000, mapped to a 409 in services/rackOps.js).
// Notes: multikey uniqueness applies ACROSS documents (same-doc duplicates
// stay procedural + __v-guarded); the partial filter keeps slot-less racks
// out of the index (an empty array indexes as a null key, and two empty racks
// must not collide); soft-deleted racks are harmless — rack deletion empties
// slots first (routes/racks.js). If this index fails to build on an existing
// deployment, duplicate placements exist — find them with
// scripts/find-duplicate-rack-placements.js.
rackSchema.index(
  { 'slots.bottle': 1 },
  { unique: true, partialFilterExpression: { 'slots.bottle': { $exists: true } } }
);
// NOTE: no TTL index for purging soft-deleted racks — a TTL delete can't run
// the required cascade. The 30-day purge is done by the daily retention job
// (services/cellarRetentionJob.js), which also frees rfidTags still held by
// soft-deleted racks (the unique index above has no deletedAt filter).

module.exports = mongoose.model('Rack', rackSchema);
module.exports.RACK_TYPES = RACK_TYPES;
