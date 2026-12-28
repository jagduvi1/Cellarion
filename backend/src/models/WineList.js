const mongoose = require('mongoose');
const { isFieldRef } = require('../utils/wineListFields');

// The members' own data fields appear here as `personal.<key id>`
// (utils/wineListFields). Only the form is checked: a reference to a key that
// is gone, or whose owner has no access to the cellar, is left out when the
// list is rendered.
const FIELD_REF_MESSAGE = 'Not a reference to a data field';
const distinctFields = (max) => (v) => !v || (v.length <= max && new Set(v.map((x) => x.field)).size === v.length);
const LEVELS = ['type', 'country', 'region', 'appellation'];
const SORTS = ['country-region-name', 'name', 'producer', 'price-asc', 'price-desc', 'vintage'];

// An entry is a wine on the menu, not a physical bottle: it is keyed by
// wine + vintage + bottle size so duplicates of the same wine in the cellar
// collapse into one line, and the line survives individual bottles being
// consumed as long as stock remains.
const entrySchema = new mongoose.Schema({
  wine: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'WineDefinition',
    required: true
  },
  vintage: {
    type: String,
    default: 'NV',
    trim: true,
    maxlength: [20, 'Vintage too long']
  },
  bottleSize: {
    type: String,
    default: '750ml',
    trim: true,
    maxlength: [20, 'Bottle size too long']
  },
  listPrice: {
    type: Number,
    min: [0, 'Price cannot be negative']
  },
  // Available by the glass — glassPrice is only rendered when this is on
  byGlass: {
    type: Boolean,
    default: false
  },
  glassPrice: {
    type: Number,
    min: [0, 'Glass price cannot be negative']
  },
  // True once the user overrides the suggested glass price; recalculations
  // from the glass pricing rule leave manual prices alone
  glassPriceManual: {
    type: Boolean,
    default: false
  },
  sortOrder: {
    type: Number,
    default: 0
  }
}, { _id: false });

const sectionSchema = new mongoose.Schema({
  title: {
    type: String,
    required: true,
    trim: true,
    maxlength: [200, 'Section title too long']
  },
  sortOrder: {
    type: Number,
    default: 0
  },
  entries: {
    type: [entrySchema],
    default: []
  }
}, { _id: false });

// An order of its own for the headings one own field gives. Values are
// kept as text (a yes/no as "true" and "false"); a value the list does not
// have is skipped, one that is not named here comes after those that are.
const headingOrderSchema = new mongoose.Schema({
  field: { type: String, required: true, validate: { validator: isFieldRef, message: FIELD_REF_MESSAGE } },
  values: {
    type: [{ type: String, maxlength: [500, 'Heading too long'] }],
    default: [],
    validate: { validator: (v) => !v || v.length <= 200, message: 'At most 200 headings in an order' },
  },
}, { _id: false });

// An own field shown on every wine that has a value for it.
const wineFieldSchema = new mongoose.Schema({
  field: { type: String, required: true, validate: { validator: isFieldRef, message: FIELD_REF_MESSAGE } },
  place: { type: String, enum: ['before', 'below'], default: 'below' },
}, { _id: false });

const wineListSchema = new mongoose.Schema({
  cellar: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Cellar',
    required: [true, 'Cellar is required'],
    index: true
  },
  // The cellar's owner, as on a bottle and a rack, whoever made the list; it
  // moves with the cellar (services/cellarTransfer). Who may open or change the
  // list is asked of the cellar (services/wineListAccess), never of this.
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  name: {
    type: String,
    required: [true, 'Wine list name is required'],
    trim: true,
    maxlength: [200, 'Name too long']
  },

  // Public sharing
  shareToken: {
    type: String,
    unique: true,
    sparse: true,
    index: true
  },
  shareTokenCreatedAt: { type: Date },
  isPublished: {
    type: Boolean,
    default: false
  },

  // Language for PDF section headers
  language: {
    type: String,
    enum: ['en', 'sv', 'fr', 'de', 'es', 'it'],
    default: 'en'
  },

  // Structure mode
  structureMode: {
    type: String,
    enum: ['auto', 'custom'],
    default: 'auto'
  },

  // Custom mode: user-defined sections with entries
  sections: {
    type: [sectionSchema],
    default: []
  },

  // Auto mode: grouping config
  autoGrouping: {
    // The first level (the only one when `levels` is empty); the editor keeps
    // it in sync with levels[0] so a reader of groupBy alone still works.
    groupBy: {
      type: String,
      enum: ['type', 'country', 'region'],
      default: 'type'
    },
    // Nested headings, outermost first — the classic menu order is
    // ['type', 'country', 'region']. Empty means "just groupBy". At most
    // three levels (a menu reads naturally at three), each field at most
    // once. A level may also be an own field.
    levels: {
      type: [{
        type: String,
        validate: { validator: (v) => v == null || LEVELS.includes(v) || isFieldRef(v), message: 'Unknown grouping level' },
      }],
      default: [],
      validate: {
        validator: (v) => !v || (v.length <= 3 && new Set(v).size === v.length),
        message: 'At most three distinct grouping levels',
      },
    },
    // Skip a nested heading that would hold a single group (one dessert wine
    // → "Dessert" straight to the wine, not Dessert › France › Sauternes).
    collapseSingle: { type: Boolean, default: true },
    // Bounded like the rest of what the public menu and PDF render: a list
    // is drawn without sign-in, once per request, on the shared process.
    typeOrder: {
      type: [{ type: String, trim: true, maxlength: [30, 'Type name too long'] }],
      default: ['sparkling', 'white', 'rosé', 'red', 'dessert', 'fortified'],
      validate: {
        validator: (v) => !v || v.length <= 20,
        message: 'At most 20 types in the order',
      },
    },
    // How the wines under one heading are sorted; may be an own field too.
    withinGroup: {
      type: String,
      validate: { validator: (v) => v == null || SORTS.includes(v) || isFieldRef(v), message: 'Unknown sort order' },
      default: 'country-region-name'
    },
    headingOrder: {
      type: [headingOrderSchema],
      default: [],
      validate: { validator: distinctFields(3), message: 'At most three heading orders, one per field' },
    },
  },

  // Auto mode: flat list of selected bottles with overrides
  autoGroupEntries: {
    type: [entrySchema],
    default: []
  },

  // Branding
  branding: {
    restaurantName: {
      type: String,
      trim: true,
      maxlength: [200, 'Restaurant name too long']
    },
    tagline: {
      type: String,
      trim: true,
      maxlength: [300, 'Tagline too long']
    },
    logoUrl: {
      type: String,
      trim: true
    },
    footerText: {
      type: String,
      trim: true,
      maxlength: [500, 'Footer text too long']
    }
  },

  // Layout
  layout: {
    colorScheme: {
      type: String,
      enum: ['classic', 'modern', 'elegant', 'minimal'],
      default: 'classic'
    },
    fontFamily: {
      type: String,
      enum: ['serif', 'sans-serif'],
      default: 'serif'
    },
    // Glass pricing rule: suggested glass price =
    // listPrice / glassesPerBottle × (1 + glassMarkup/100), rounded
    glassesPerBottle: {
      type: Number,
      default: 6,
      min: [1, 'Must have at least 1 glass per bottle'],
      max: [20, 'Too many glasses per bottle'],
    },
    glassMarkup: {
      type: Number,
      default: 0,
      min: [-100, 'Markup cannot be less than -100%'],
    },
    // Round suggested glass prices to the nearest 1, 5 or 10
    glassRounding: {
      type: String,
      enum: ['1', '5', '10'],
      default: '1'
    },
    // Lead the menu with a "Wines by the Glass" section collecting all
    // byGlass entries (they also stay in their regular sections)
    glassSectionFirst: { type: Boolean, default: false },
    // Drop entries from the rendered list while their cellar stock is zero
    hideOutOfStock: { type: Boolean, default: false },
    // Render the shared page and the PDF without any price — a menu handed to
    // a guest at home is there to help them choose, not to bill them. The
    // figures stay on the entries.
    hidePrices: { type: Boolean, default: false },
    // Mark an entry whose cellar stock is exactly one bottle ("last bottle").
    // Read live at render time: the web menu follows the cellar, a printed
    // sheet is a snapshot of the moment it was printed.
    markLastBottle: { type: Boolean, default: false },
    // Show how many bottles of each wine the cellar holds, read live like the
    // last-bottle mark. Off by default: the shared menu needs no login, so a
    // count reaches guests only when somebody chooses to show it.
    showStock: { type: Boolean, default: false },
    // Print the notes on the cellar's bottles, one under each wine. Off by
    // default: a published list needs no login, so a text written for the
    // cellar reaches guests only when somebody chooses it.
    showNotes: { type: Boolean, default: false },
    // PDF: every top-level section (a wine type, in auto mode) starts on a
    // fresh page.
    newPageEachSection: { type: Boolean, default: false },
    // Own fields printed on each wine, before its name or on a line under it.
    // What is chosen here is public with the list.
    wineFields: {
      type: [wineFieldSchema],
      default: [],
      validate: { validator: distinctFields(3), message: 'At most three distinct fields on a wine' },
    },
    // The symbol is printed beside every price of the public menu and PDF.
    currency: {
      type: String,
      default: 'USD',
      uppercase: true,
      trim: true,
      maxlength: [10, 'Currency code too long']
    },
    currencySymbol: {
      type: String,
      default: '$',
      trim: true,
      maxlength: [5, 'Currency symbol too long']
    },
    pageSize: {
      type: String,
      enum: ['A4', 'letter'],
      default: 'A4'
    }
  },

  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
}, { optimisticConcurrency: true });

// `__v` is the version of what a save writes: the wines, their prices, headings
// and looks. Every writer of those moves it, so that an editor which states the
// version it read (PUT /api/wine-lists/:id, expectVersion) cannot write over
// somebody else's change. Publishing, the link and the logo have routes of their
// own, are never part of a save, and leave it alone.

// Indexes — user-only queries are served by the compound index prefix
wineListSchema.index({ user: 1, cellar: 1 });

// Total-entry cap. A real restaurant menu is well under this; the cap exists
// because the PUBLIC, unauthenticated PDF endpoint renders every entry in the
// backend process, one document at a time, and buffers the whole document in
// its heap — without a cap one account could publish a multi-thousand-entry
// list and DoS the service via a few anonymous PDF requests. Enforced HERE
// (pre-save) so every write path is covered: REST create/update/duplicate AND
// the MCP add_to_list tool + its undo. Thrown as a ValidationError so the REST
// routes (→400) and the MCP tool (→invalid_input) both surface it cleanly.
const MAX_ENTRIES_PER_LIST = 500;

/** Total entries across BOTH containers (autoGroupEntries + every section). */
function countWineListEntries(doc) {
  return (doc.autoGroupEntries?.length || 0) +
    (doc.sections || []).reduce((n, s) => n + (s.entries?.length || 0), 0);
}

/** ValidationError when over the cap, else null. Exported so it's unit-testable
 *  without a DB and reusable if a write path wants to pre-check. */
function entryCapError(doc) {
  const total = countWineListEntries(doc);
  if (total > MAX_ENTRIES_PER_LIST) {
    const err = new Error(`A wine list can have at most ${MAX_ENTRIES_PER_LIST} entries (this one has ${total}).`);
    err.name = 'ValidationError';
    return err;
  }
  return null;
}

wineListSchema.pre('save', function() {
  this.updatedAt = Date.now();
  // The order of a field's headings goes with its level. A client that only
  // changes the levels leaves it behind, where the editor does not show it and
  // it would keep the field from being deleted (services/personalData).
  const orders = this.autoGrouping?.headingOrder;
  const kept = orders?.filter((o) => this.autoGrouping.levels?.includes(o.field));
  if (orders && kept.length < orders.length) this.autoGrouping.headingOrder = kept;
  // groupBy, the single-level field, always mirrors the first nested level, so
  // a reader of groupBy alone (and a client that only sends groupBy) agrees.
  // It has no word for an own field: 'type' stands in.
  const levels = this.autoGrouping?.levels;
  if (Array.isArray(levels) && levels.length) {
    if (isFieldRef(levels[0])) this.autoGrouping.groupBy = 'type';
    else this.autoGrouping.groupBy = levels[0] === 'appellation' ? 'region' : levels[0];
  }
  const capError = entryCapError(this);
  if (capError) throw capError;
});

module.exports = mongoose.model('WineList', wineListSchema);
module.exports.MAX_ENTRIES_PER_LIST = MAX_ENTRIES_PER_LIST;
module.exports.countWineListEntries = countWineListEntries;
module.exports.entryCapError = entryCapError;
