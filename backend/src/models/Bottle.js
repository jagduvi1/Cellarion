const mongoose = require('mongoose');
const { normalizeCurrency } = require('../config/currencies');

// One entry per cellar the bottle has lived in, in chronological order. The
// cellar name is snapshotted so the journey survives a later rename/delete of
// that cellar. _id disabled — these are value records, not addressable docs.
const cellarHistorySchema = new mongoose.Schema({
  cellar:     { type: mongoose.Schema.Types.ObjectId, ref: 'Cellar' },
  cellarName: { type: String, trim: true },
  enteredAt:  { type: Date, default: Date.now }
}, { _id: false });

const bottleSchema = new mongoose.Schema({
  cellar: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Cellar',
    required: [true, 'Cellar is required'],
    index: true
  },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  wineDefinition: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'WineDefinition'
  },
  // User-chosen default image — shown first in the bottle's image carousel
  defaultImage: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'BottleImage',
    default: null
  },
  // Set when the bottle was imported without a matching wine definition.
  // Cleared (and wineDefinition set) once the admin resolves the request. A
  // declined request keeps its bottles: it holds the only name they have.
  pendingWineRequest: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'WineRequest',
    index: true
  },
  // Bottle-specific details
  vintage: {
    type: String,
    default: 'NV',
    trim: true,
    maxlength: [20, 'Vintage too long']
  },
  price: {
    type: Number,
    min: [0, 'Price cannot be negative']
  },
  currency: {
    type: String,
    default: 'USD',
    uppercase: true,
    trim: true,
    // Every write path (form, MCP, import, restore) stores an alias as its
    // code: "EURO" → "EUR" (config/currencies). No enum here — stored rows can
    // hold codes outside the supported list, and a save of such a bottle must
    // keep working; the routes refuse a NEW unsupported code instead.
    // ⚠️ Mongoose runs this setter on QUERY FILTERS too: Bottle.find({
    // currency: 'EURO' }) searches for 'EUR'. To find rows stored under an
    // alias, use Bottle.collection or an aggregation.
    set: normalizeCurrency,
    maxlength: [10, 'Currency code too long']
  },
  // Date ('YYYY-MM-DD') when the price was last entered or confirmed.
  // Used to look up the ExchangeRateSnapshot for time-anchored currency conversion.
  priceSetAt: {
    type: Date
  },
  bottleSize: {
    type: String,
    default: '750ml',
    trim: true,
    maxlength: [20, 'Bottle size too long']
  },
  // Purchase info
  purchaseDate: {
    type: Date
  },
  purchaseLocation: {
    type: String,
    trim: true,
    maxlength: [500, 'Purchase location too long (max 500 characters)']
  },
  purchaseUrl: {
    type: String,
    trim: true,
    maxlength: [2048, 'Purchase URL too long (max 2048 characters)']
  },
  // The retail barcode scanned when this bottle was added, in the canonical
  // form utils/barcode.normalizeBarcode returns. The member's own data
  // (exported and deleted with the bottle). It also teaches the shared
  // registry which wine the code belongs to (services/barcodeRegistry.js puts
  // the code on the wine, counted, never with whose bottle taught it).
  barcode: {
    type: String,
    match: /^\d{8,14}$/,
    default: undefined
  },
  // Cellar management
  location: {
    type: String,
    trim: true,
    maxlength: [500, 'Location too long (max 500 characters)']
  },
  notes: {
    type: String,
    trim: true,
    maxlength: [5000, 'Notes too long (max 5000 characters)']
  },
  // Personal purpose note ("Saving for my 50th birthday", "Gift from Anna") —
  // distinct from tasting `notes`.
  occasion: {
    type: String,
    trim: true,
    maxlength: [500, 'Occasion too long (max 500 characters)']
  },
  rating: {
    type: Number
  },
  // Scale used when rating was recorded: '5' (stars), '20' (Davis), '100' (Parker)
  ratingScale: {
    type: String,
    enum: ['5', '20', '100'],
    default: '5'
  },
  // Personal per-bottle drink window (calendar years) — the USER'S OWN intent,
  // set by hand or imported (e.g. CellarTracker BeginConsume/EndConsume).
  // Deliberately bottle-level: the shared registry's WineVintageProfile stays
  // sommelier-curated and is never written by imports.
  drinkFrom: {
    type: Number,
    min: [1900, 'Drink-from year must be 1900 or later'],
    max: [2200, 'Drink-from year must be 2200 or earlier'],
    validate: {
      validator: v => v == null || Number.isInteger(v),
      message: 'Drink-from must be a whole year'
    }
  },
  drinkTo: {
    type: Number,
    min: [1900, 'Drink-to year must be 1900 or later'],
    max: [2200, 'Drink-to year must be 2200 or earlier'],
    validate: [
      {
        validator: v => v == null || Number.isInteger(v),
        message: 'Drink-to must be a whole year'
      },
      {
        // Cross-field: runs on save (full-document validation), so it also
        // catches a drinkFrom edit that would invert an existing window.
        validator: function(v) {
          return v == null || this.drinkFrom == null || v >= this.drinkFrom;
        },
        message: 'Drink-to year cannot be before drink-from'
      }
    ]
  },
  // Optional PEAK inside the personal window: "drinkable ≠ peak". Without
  // these, the whole drinkFrom..drinkTo span classifies as one long Peak — a
  // wine enjoyable for ten years with a four-year best stretch cannot be
  // expressed except by lying about one of them. With a peak set, the personal
  // window classifies in the same five stages as the sommelier
  // WineVintageProfile: not-ready → early (drinkFrom..peakFrom) → peak → late
  // (peakUntil..drinkTo) → declining. Bottle-level like drinkFrom/drinkTo — the
  // user's own opinion, never the shared registry's.
  peakFrom: {
    type: Number,
    min: [1900, 'Peak-from year must be 1900 or later'],
    max: [2200, 'Peak-from year must be 2200 or earlier'],
    validate: [
      {
        validator: v => v == null || Number.isInteger(v),
        message: 'Peak-from must be a whole year'
      },
      {
        validator: function(v) {
          return v == null || this.drinkFrom == null || v >= this.drinkFrom;
        },
        message: 'Peak-from cannot be before drink-from'
      }
    ]
  },
  peakUntil: {
    type: Number,
    min: [1900, 'Peak-until year must be 1900 or later'],
    max: [2200, 'Peak-until year must be 2200 or earlier'],
    validate: [
      {
        validator: v => v == null || Number.isInteger(v),
        message: 'Peak-until must be a whole year'
      },
      {
        validator: function(v) {
          return v == null || this.peakFrom == null || v >= this.peakFrom;
        },
        message: 'Peak-until cannot be before peak-from'
      },
      {
        validator: function(v) {
          return v == null || this.drinkTo == null || v <= this.drinkTo;
        },
        message: 'Peak-until cannot be after drink-to'
      }
    ]
  },
  // ── Reservation ("spoken for") ───────────────────────────────────────
  // A bottle is reserved iff reservedFor and/or reservedUntil is set — no
  // status change (the active/consumed lifecycle stays untouched). Reserved
  // bottles are excluded from drink-suggestion surfaces and consume flows
  // warn before logging one. reservedUntil is a calendar YEAR, matching the
  // drinkFrom/drinkTo convention ("held for a birthday in 2034").
  reservedFor: {
    type: String,
    trim: true,
    maxlength: [200, 'Reserved-for note too long (max 200 characters)']
  },
  reservedUntil: {
    type: Number,
    min: [1900, 'Reserved-until year must be 1900 or later'],
    max: [2200, 'Reserved-until year must be 2200 or earlier'],
    validate: {
      validator: v => v == null || Number.isInteger(v),
      message: 'Reserved-until must be a whole year'
    }
  },
  // Set by the daily notifier when the reserved-until alert fires, so it fires
  // exactly once per reservation. Reset whenever reservedUntil changes.
  reservationNotifiedAt: { type: Date, default: null },
  // Bottle lifecycle — 'active' until the user consumes/gifts/sells it.
  // 'ordered' comes BEFORE active: bought, not delivered yet (en primeur, a
  // pre-order). See ORDERED_STATUS in config/constants.
  status: {
    type: String,
    enum: ['ordered', 'active', 'drank', 'gifted', 'sold', 'other'],
    default: 'active',
    index: true
  },
  // ── On order ─────────────────────────────────────────────────────────
  // When an ordered bottle is expected, to the MONTH: always stored as the
  // 1st of that month at noon UTC (utils/onOrder.parseExpectedArrival), so
  // it reads as the same month in every zone. Optional — an en primeur
  // purchase often has no date yet.
  expectedArrival: { type: Date, default: undefined },
  // When the bottle was marked as arrived (status ordered → active). The
  // order date stays purchaseDate/createdAt; addedToCellarAt moves to this.
  arrivedAt: { type: Date, default: undefined },
  // Set by the daily notifier when the "should have arrived by now" reminder
  // fires, so it fires once per expected month. Reset when expectedArrival
  // changes. (A query on `arrivalNotifiedAt: null` also matches "absent".)
  arrivalNotifiedAt: { type: Date, default: undefined },
  consumedAt: { type: Date },
  // When the consume was LOGGED (always now), as distinct from consumedAt,
  // which the user may backdate (bulk "mark as drunk" with one date). The
  // 2-day restore window counts from this, so a backdated log stays undoable.
  consumedLoggedAt: { type: Date },
  consumedReason: {
    type: String,
    enum: ['drank', 'gifted', 'sold', 'other']
  },
  consumedNote: {
    type: String,
    trim: true,
    maxlength: [1000, 'Consumed note too long']
  },
  // Rating given at consumption time (separate from the pre-drink rating)
  consumedRating: {
    type: Number
  },
  consumedRatingScale: {
    type: String,
    enum: ['5', '20', '100'],
    default: '5'
  },
  // ── Open-bottle (Coravin / preservation) tracking ────────────────────
  // openedAt null/absent = unopened. An open bottle stays ACTIVE and keeps
  // its rack slot (a Coravin'd bottle literally stays in the rack). Pours
  // record what has been drawn so remaining volume derives from bottleSize.
  // The whole trio is cleared by the undo-open endpoint; on consume it is
  // kept as drinking history.
  openedAt: { type: Date, default: null },
  preservationMethod: {
    type: String,
    enum: ['coravin', 'inert-gas', 'vacuum', 'sparkling-stopper', 'recorked']
  },
  pours: {
    type: [new mongoose.Schema({
      at: { type: Date, default: Date.now },
      ml: { type: Number, required: true, min: 1, max: 6000 }
    }, { _id: false })],
    default: []
  },
  // Set by the daily notifier when the open-bottle expiry alert fires, so it
  // fires exactly once per opening. Reset on open / undo-open.
  openBottleNotifiedAt: { type: Date, default: null },
  // The rack slot the bottle left when it was opened with "Take it out of the
  // rack" (a recorked bottle on the counter, not a Coravin back in its slot).
  // Undoing the open puts it back there while that slot is still free and the
  // bottle has not been placed anew. Null when it stayed in its slot. Cleared
  // on undo-open and on consume.
  openedFromSlot: {
    type: new mongoose.Schema({
      rack: { type: mongoose.Schema.Types.ObjectId, ref: 'Rack', required: true },
      position: { type: Number, required: true },
    }, { _id: false }),
    default: null,
  },
  // Drink-window notification tracking — set by the daily notifier job
  drinkWindowNotifiedStatus: { type: String, default: null },
  drinkWindowNotifiedAt:     { type: Date,   default: null },
  // When the bottle entered its CURRENT cellar (updated when it's moved between
  // cellars). createdAt stays the original acquisition/added date.
  addedToCellarAt: { type: Date, default: Date.now },
  // Append-only journey across cellars (see cellarHistorySchema). Powers the
  // per-bottle history timeline; each move pushes a new entry.
  cellarHistory: { type: [cellarHistorySchema], default: [] },
  // The add-on that added it (its OAuth client id), absent on every other row.
  // Kept here because the audit log forgets after its TTL: without it nobody
  // could find what one add-on wrote. Not loaded unless asked for ('+addOn'):
  // it is for the owner of the cellar, whose bottle it is, also when the add-on
  // belongs to somebody who edits the cellar. The owner sees it in their data
  // export and, with the add-on's name, in the cellar's log; their AI assistant is
  // told that an add-on wrote there (mcp/tools/bottles). Other people who
  // share the cellar, a token and another add-on are not told. The snapshot of a
  // deleted bottle (services/bottleOps) asks for it too.
  addOn: { type: String, select: false },
  // The add-on that marked it as drunk, so the drinking note is its words. As `addOn`:
  // for the owner of the cellar, and not loaded unless asked for. Gone when the bottle
  // is brought back.
  consumedAddOn: { type: String, select: false },
  // The add-on that last wrote a text on it (services/addOnChange). As `addOn`.
  editedAddOn: { type: String, select: false },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
}, { optimisticConcurrency: true });

// Compound indexes for efficient queries
bottleSchema.index({ user: 1, cellar: 1, wineDefinition: 1 });
bottleSchema.index({ wineDefinition: 1 }); // For reverse lookup
// Barcode → wine recognition (services/barcodeLookup, services/barcodeRegistry).
// Partial: only the few bottles added by scanning carry one, so the index stays
// small. A query uses it only when it states the filter: { $type: 'string' }
// next to the code, as both services do.
bottleSchema.index({ barcode: 1, wineDefinition: 1 }, { partialFilterExpression: { barcode: { $type: 'string' } } });
bottleSchema.index({ cellar: 1, vintage: 1 }); // For filtering by vintage
bottleSchema.index({ cellar: 1, rating: 1 }); // For filtering by rating
bottleSchema.index({ user: 1, vintage: 1 }); // For user-wide vintage queries
bottleSchema.index({ cellar: 1, status: 1 });       // For active/history filtering
// Serve the default newest-first list sort from the index. The status filter
// is a $nin (range), so an index ending in createdAt after status cannot serve
// the sort — cellar/user equality + createdAt order with status as a residual
// filter avoids a blocking in-memory SORT over every bottle per page view.
bottleSchema.index({ cellar: 1, createdAt: -1 });
bottleSchema.index({ user: 1, createdAt: -1 });

// Update timestamp on save
bottleSchema.pre('save', function() {
  this.updatedAt = Date.now();
});

module.exports = mongoose.model('Bottle', bottleSchema);
