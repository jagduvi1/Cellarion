/**
 * Shared application-wide constants.
 * Import from here instead of re-declaring in each file.
 */

const { shapeSweetnessStyle } = require('../utils/sweetnessStyle');

// Bottle statuses that indicate the bottle has been removed from the active cellar
const CONSUMED_STATUSES = ['drank', 'gifted', 'sold', 'other'];

// A bottle ON ORDER is bought but not delivered yet (en primeur, a pre-order,
// a delivery on its way). It belongs to a cellar without being IN it: kept
// out of counts, racks, drink suggestions, stats and alerts until it is
// marked as arrived (status → 'active'). The lifecycle reads
// ordered → active → drank/gifted/sold/other.
const ORDERED_STATUS = 'ordered';

// Every status that is NOT in the cellar right now. "In the cellar" queries
// filter { status: { $nin: NOT_IN_CELLAR_STATUSES } }: a $nin rather than
// 'active' so a legacy row without a status still counts.
const NOT_IN_CELLAR_STATUSES = [...CONSUMED_STATUSES, ORDERED_STATUS];

// Milliseconds in a single day — used for drink-window calculations
const MS_PER_DAY = 86400000;

// The registry fields a member (anyone but admin/somm) never receives from a
// wine read: the label-scan evidence, the dedup keys, the verification record,
// the identity provenance, the canary flag, and who contributed the row and
// how (createdBy, contribution, createdVia — the registry never shows who
// contributed). Curators read them through their own surfaces. Every member
// wine read builds on this one list: GET /api/wines and /:id, the wishlist
// list, the barcode lookup, the wine-request list, WINE_LIST_SELECT and the
// bottle answers (WINE_POPULATE).
const MEMBER_WINE_HIDDEN_FIELDS = [
  'scanImage', 'scanImageBack', 'scanFieldConflicts', 'normalizedKey', 'canonicalKey',
  'verifiedChecks', 'identityProvenance', 'productNumber', 'previousSlugs', 'canary',
  'createdBy', 'contribution', 'createdVia',
  // A self-hosted install's offer of the wine to the shared registry: request
  // ids and the registry's notes, read through /api/bridge/contributions.
  'registryContribution',
  // The label-sweetness curation marks: a curator's "the word is the name"
  // flag and the review marker. Curation internals, like verifiedChecks.
  'sweetnessReview', 'sweetnessInName',
  // The wine's retail barcodes (services/barcodeRegistry.js). select:false
  // keeps them out of find(); an aggregate or $lookup ignores that and leans
  // on this list.
  'barcodes',
];
const excludeFields = (fields) => fields.map((f) => `-${f}`).join(' ');
const MEMBER_WINE_EXCLUDE = excludeFields(MEMBER_WINE_HIDDEN_FIELDS);
// For a read that runs the visibility gate (services/wineVisibility) on the
// loaded document: createdBy stays loaded for the gate, and the route deletes
// it from the payload afterwards.
const MEMBER_WINE_EXCLUDE_KEEP_CREATOR = excludeFields(MEMBER_WINE_HIDDEN_FIELDS.filter((f) => f !== 'createdBy'));

// The bottle reads below ask for the wine's sweetness style (the path is
// select: false on the model: a read that does not ask never sees it),
// populate its term with the label term's own fields — and its id, which a
// save of the populated wine still needs — and send it in the outgoing shape:
// a document through its toJSON, a lean read through this transform
// (utils/sweetnessStyle shapeSweetnessStyle leaves a document alone). These
// reads ask for the field, so a row that predates it answers null.
const WITH_SWEETNESS_STYLE = '+sweetnessStyle';
const SWEETNESS_STYLE_POPULATE = { path: 'sweetnessStyle.term', select: 'name band scale regulated' };
const shapeLeanWine = (wine) => shapeSweetnessStyle(wine, { asked: true });

// The wine of ONE bottle, as the bottle page and every bottle write answer
// send it: the whole record with its profile, minus the member-hidden fields
// above. Anyone with access to the cellar reads these answers, a viewer
// included, so they follow the same list as the bottle lists.
const winePopulate = (select) => [
  {
    path: 'wineDefinition', select: `${select} ${WITH_SWEETNESS_STYLE}`,
    populate: ['country', 'region', 'grapes', { path: 'classifications', select: 'name kind' }, { path: 'labelSweetness', select: 'name band scale regulated -_id' }, SWEETNESS_STYLE_POPULATE],
    transform: shapeLeanWine,
  },
  // status and adminNotes: a declined request keeps its bottles, and the page says why.
  { path: 'pendingWineRequest', select: 'wineName producer status adminNotes' }
];
const WINE_POPULATE = winePopulate(MEMBER_WINE_EXCLUDE);
// The same, for the one read that must know whose private draft the wine is
// (GET /api/bottles/:id): createdBy is loaded, and the route removes it from
// the answer once it has said "mine" or not.
const WINE_POPULATE_KEEP_CREATOR = winePopulate(MEMBER_WINE_EXCLUDE_KEEP_CREATOR);

// List/stats variant of WINE_POPULATE: excludes the heavy fields no list view
// or aggregate reads (aiProfile alone is several KB of prose per wine). A page
// of 30 bottles ships the same card data at a fraction of the payload. Detail
// routes (GET /api/bottles/:id etc.) keep the full WINE_POPULATE — the bottle
// page renders aiProfile. Also left out: every member-hidden field above, which
// no card reads and no cellar member — a viewer included — has any business with.
const WINE_LIST_SELECT = `-aiProfile -lwin -productNumberShort ${MEMBER_WINE_EXCLUDE}`;
const WINE_POPULATE_LIST = [
  {
    path: 'wineDefinition',
    select: `${WINE_LIST_SELECT} ${WITH_SWEETNESS_STYLE}`,
    // The label sweetness term as the API shape ({ name, band, scale,
    // regulated }) — a card shows it beside the name once the word has left it.
    populate: ['country', 'region', 'grapes', { path: 'labelSweetness', select: 'name band scale regulated -_id' }, SWEETNESS_STYLE_POPULATE],
    transform: shapeLeanWine,
  },
  { path: 'pendingWineRequest', select: 'wineName producer status' }
];

// The same, with each country, region and grape cut to what a bottle card and
// the cellar page's filters show: the name (the filters use the id); slug and
// code kept for links and flags, colour for grape dots. The full rows carry
// long descriptions, copied onto every bottle — most of a big grouped cellar
// page. The cellar page and the offline copy use it: the offline screens
// render the very same components from it.
const WINE_POPULATE_CARDS = [
  {
    path: 'wineDefinition',
    select: `${WINE_LIST_SELECT} ${WITH_SWEETNESS_STYLE}`,
    populate: [
      { path: 'country', select: 'name slug code' },
      { path: 'region', select: 'name slug country' },
      { path: 'grapes', select: 'name slug color' },
      { path: 'labelSweetness', select: 'name band scale regulated -_id' },
      SWEETNESS_STYLE_POPULATE,
    ],
    transform: shapeLeanWine,
  },
  { path: 'pendingWineRequest', select: 'wineName producer status' },
];

// ─── Import thresholds ───────────────────────────────────────────────────────

// Composite similarity score at or above which a match is considered exact
const IMPORT_EXACT_THRESHOLD = 0.95;

// Minimum composite similarity score for a candidate to be considered a fuzzy match
const IMPORT_FUZZY_THRESHOLD = 0.65;

// Maximum number of items allowed in a single import. Validation is chunked
// client-side (VALIDATE_BATCH_SIZE), so this primarily caps the one-shot
// /confirm request, whose batch-wide rack-placement coordination needs the
// full set in a single call. Sized for large real-world cellars (1000+).
const MAX_IMPORT_SIZE = 2000;

// Maximum concurrent AI identification requests during import. Combined with
// the SDK's retry/backoff (see labelScan getClient), this keeps us under
// Anthropic's rate limits while letting throttled calls wait and continue
// rather than aborting the import.
const AI_CONCURRENCY = 5;

// ─── Prompt length limits ────────────────────────────────────────────────────

// Maximum character length of each AI prompt a super admin can edit
// (SuperAdmin → AI), keyed by its aiConfig key. Each cap sits well above the
// shipped default so the default saves as it is and leaves room to add to it;
// config/constants.promptLimits.test.js keeps every default 500 under its cap.
// GET /api/superadmin/ai sends these to the page for its character counters.
const PROMPT_MAX_LENGTHS = {
  chatSystemPrompt: 4000,
  labelScanPrompt: 8000,
  labelScanBackPrompt: 8000,
  receiptScanPrompt: 8000,
  importLookupPrompt: 8000,
  maturitySuggestPrompt: 8000,
  maturitySuggestPromptNv: 8000,
  priceSuggestPrompt: 8000,
  enrichmentPrompt: 12000,
};

// ─── Community / Reviews ────────────────────────────────────────────────────

// Default number of reviews per page
const REVIEWS_PER_PAGE = 20;

// Maximum reviews a client can request per page
const REVIEWS_MAX_PER_PAGE = 50;

// Maximum character lengths for review tasting note fields
const REVIEW_MAX_LENGTHS = { aroma: 1000, palate: 1000, finish: 1000, overall: 2000 };

// ─── Community / Discussions ────────────────────────────────────────────────

// Default number of discussions per page
const DISCUSSIONS_PER_PAGE = 20;

// Maximum discussions a client can request per page
const DISCUSSIONS_MAX_PER_PAGE = 50;

// Maximum character lengths for discussion fields
const DISCUSSION_MAX_LENGTHS = { title: 200, body: 5000, replyBody: 3000 };

// The token scopes that reach the PERSONAL MCP surface (POST /api/mcp) — the
// single source for the JWT-session grant, the OAuth grantable set, and the
// admin usage-view connection filter, so adding a scope can't silently miss
// one of the three. NOT the same as ApiToken.TOKEN_SCOPES, which also
// includes the device scopes 'climate' and 'lights' (ApiToken.DEVICE_SCOPES:
// a device's own credential, never an MCP connection) and the rights of an
// add-on's key (config/addOnRights). Never add those here: this list is
// advertised to AI clients and granted to them.
const MCP_PERSONAL_SCOPES = ['read', 'consume', 'write'];

// Support-ticket categories — single source for the model enum, the
// accountOps validation, and the MCP tool's input schema.
// 'beta' is feedback on a feature in early access, sent from the feature's
// own "Give feedback" button with the feature's key (config/featureFlags).
const SUPPORT_CATEGORIES = ['bug', 'help', 'feature', 'other', 'beta'];

// The orders a cellar's bottle list can open in: the values of the cellar
// page's sort select (the frontend's utils/cellarSort.js keeps the same list).
// Remembered per account as preferences.cellarSort, validated in accountOps
// and offered by the MCP update_preferences tool. 'quantity' orders the
// grouped list by how many identical bottles a card holds ('-quantity': most
// first) — the cards, not single bottles (services/cellarGroupedPage.js
// sortGroupsByQuantity). 'producer' orders by producer, then wine name, then
// vintage (utils/producerOrder.js).
const CELLAR_SORTS = ['-createdAt', 'createdAt', 'name', '-name', 'producer', '-producer', 'vintage', '-vintage', 'price', '-price', '-quantity', 'quantity', 'maturity'];

// The orders a cellar's history can be shown in: the cellar list's, except
// that newest and oldest go by the day a bottle left the cellar (consumedAt),
// not the day it came in, and that a history can also be ordered by rating.
// '-consumedAt' is the history's default. Read by
// services/cellarHistory.js (both history routes) and the MCP list_history
// tool; the frontend's utils/cellarSort.js keeps the same list.
const HISTORY_SORTS = ['-consumedAt', 'consumedAt', '-rating', 'rating', 'name', '-name', 'producer', '-producer', 'vintage', '-vintage', 'price', '-price', '-quantity', 'quantity', 'maturity'];

// The blocks of the wine and vintage page a member can fold away: its three
// sections and the cards with a title of their own (the frontend's
// utils/collapsedBlocks.js keeps the same list). Remembered per account as
// preferences.collapsedBlocks — so a fold follows the member to any device —
// and validated in accountOps.
const COLLAPSIBLE_BLOCKS = [
  'vintage.wine', 'vintage.vintage', 'vintage.bottles',
  'vintage.tasting', 'vintage.record', 'vintage.personal', 'vintage.history', 'vintage.reviews',
  // Blocks that start folded on the new pages (flag winePages): listed once
  // the member has opened them.
  'vintage.recordOpen', 'vintage.priceOpen',
];

// ─── Label sweetness ─────────────────────────────────────────────────────────

// Whether the label sweetness write rule (services/sweetnessWrite
// assignSweetness) reads the sweetness word off a name being written and moves
// it into the field ("Riesling Kabinett trocken" → "Riesling Kabinett" +
// trocken). OFF: no term is ever read off a name and no name is changed; only
// an explicit term sets one (the display name stays right, because
// appendSweetnessTerm appends a term only where the name does not already
// carry it in a spelling the rule reads). Off while the stored names still
// carry their words: on before those are migrated, new names would lose the
// word and old ones keep it — a half-stripped registry. Read at call time.
const SWEETNESS_EXTRACT_FROM_NAME = false;

module.exports = {
  CELLAR_SORTS,
  HISTORY_SORTS,
  COLLAPSIBLE_BLOCKS,
  CONSUMED_STATUSES,
  ORDERED_STATUS,
  NOT_IN_CELLAR_STATUSES,
  MCP_PERSONAL_SCOPES,
  SUPPORT_CATEGORIES,
  MS_PER_DAY,
  WINE_POPULATE,
  WINE_POPULATE_KEEP_CREATOR,
  WINE_POPULATE_LIST,
  WINE_POPULATE_CARDS,
  WITH_SWEETNESS_STYLE,
  SWEETNESS_STYLE_POPULATE,
  WINE_LIST_SELECT,
  MEMBER_WINE_HIDDEN_FIELDS,
  MEMBER_WINE_EXCLUDE_KEEP_CREATOR,
  IMPORT_EXACT_THRESHOLD,
  IMPORT_FUZZY_THRESHOLD,
  MAX_IMPORT_SIZE,
  AI_CONCURRENCY,
  PROMPT_MAX_LENGTHS,
  REVIEWS_PER_PAGE,
  REVIEWS_MAX_PER_PAGE,
  REVIEW_MAX_LENGTHS,
  DISCUSSIONS_PER_PAGE,
  DISCUSSIONS_MAX_PER_PAGE,
  DISCUSSION_MAX_LENGTHS,
  SWEETNESS_EXTRACT_FROM_NAME,
};
