const crypto = require('crypto');
const mongoose = require('mongoose');
const { generateWineSlug, generateWineKey, pendingWineKey, uncheckedWineKey, PENDING_KEY_PREFIX, UNCHECKED_KEY_PREFIX, isIdentitySentinel, isImplausibleIdentity, normalizeClassification, isProductionMethodOnly, sweetnessKeySegment, stripSweetnessKeySegment, normalizeSweetnessTerm } = require('../utils/normalize');
require('./Classification'); // registers the model the classifications ref and the save hook use
require('./SweetnessTerm'); // the same for labelSweetness (the key/slug hook reads the term's word)
const { computeCanonicalKey } = require('../utils/wineIdentity');
const { isStyleType, inferColourFromName } = require('../utils/wineColour');

const { SWEETNESS_STYLE_SOURCES, STYLE_URL_MAX, isStoredStyleUrl, styleShape } = require('../utils/sweetnessStyle');
const { dropStaleLocalized } = require('../utils/profileLanguage');

// A tasting-profile level is a whole number; min and max on the field bound it.
const wholeLevel = { validator: (v) => v == null || Number.isInteger(v), message: '{PATH} must be a whole number' };

// The sweetness style: the term a wine is KNOWN by when its label prints none
// ("feinherb" for a wine whose label says nothing), named by the producer or
// the trade, with the http(s) page that names it. DESCRIPTIVE, never identity:
// not in normalizedKey, canonicalKey, the slug or the display name, and not
// read by the style guard (utils/styleTerms) or the resolver — two records
// never split or link over it. The label's own term (labelSweetness) always
// wins. Written only through services/sweetnessWrite assignSweetnessStyle,
// which holds the rules (a regulated term only from the producer; producer
// beats trade); the source and the link are checked here exactly as there
// (utils/sweetnessStyle), so the rule never accepts what a save refuses.
//
// Deny by default: the path is `select: false`, so a read that does not ask
// for it ('+sweetnessStyle', or the field in an inclusive select) never sees
// it, and no read can send the stored shape { term, source, url } by
// accident. A read that asks for it populates the term and sends the outgoing
// shape (utils/sweetnessStyle styleShape): the toJSON transform on the wine
// below for a document sent as it is, utils/sweetnessStyle
// shapeSweetnessStyle for a plain copy.
const sweetnessStyleSchema = new mongoose.Schema({
  term: { type: mongoose.Schema.Types.ObjectId, ref: 'SweetnessTerm', required: true },
  source: { type: String, enum: SWEETNESS_STYLE_SOURCES, required: true },
  url: {
    type: String,
    required: true,
    maxlength: STYLE_URL_MAX,
    validate: {
      validator: isStoredStyleUrl,
      message: 'sweetnessStyle.url must be a normalised http:// or https:// link with a host and no credentials',
    },
  },
}, { _id: false });

const wineDefinitionSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Wine name is required'],
    trim: true,
    index: true
  },
  // The other names of the producer (models/ProducerNames), so that a search, a label and a
  // page know them without another read. The hook below fills it with every new producer, and
  // services/producerNamesOps when the names themselves change. `kind`: 'former', 'also' or
  // 'current' (services/producerNames otherNamesFor).
  otherProducers: {
    type: [{ _id: false, name: String, kind: { type: String, enum: ['former', 'also', 'current'] }, lastVintage: { type: Number, default: null } }],
    default: undefined,
  },
  producer: {
    type: String,
    // Conditionally required: a pendingIdentity row is EXACTLY the row whose
    // producer could not be established, and it stores '' (see the field note
    // on pendingIdentity below). Every other row keeps the hard requirement,
    // so no ordinary write path can drop a producer by accident.
    required: [function () { return this.pendingIdentity !== true; }, 'Producer is required'],
    trim: true,
    index: true
  },
  productNumber: {
    type: String,
    trim: true,
    sparse: true,
    index: true
  },
  productNumberShort: {
    type: String,
    trim: true,
    sparse: true,
    index: true
  },
  country: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Country',
    required: [true, 'Country is required'],
    index: true
  },
  region: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Region',
    default: null,
    index: true
  },
  appellation: {
    type: String,
    trim: true
  },
  classification: {
    type: String,
    trim: true,
    default: null
  },
  // The classification as curated taxonomy rows (models/Classification):
  // a wine carries several ("Spätlese" and "VDP
  // Grosse Lage" are two rows). The string above is derived from them on
  // save and kept for every reader that shows or documents it.
  classifications: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Classification'
  }],
  // The sweetness the LABEL states — trocken, Brut Nature, amabile — as a
  // curated term row (models/SweetnessTerm). An identity fact: a Spätlese
  // trocken and a Spätlese are two wines, so the term rides on normalizedKey /
  // canonicalKey / the slug when set (utils/normalize SWEETNESS_KEY_MARK). Not
  // the tasting profile's sweetness (aiProfile.sweetness, a taste estimate),
  // which stays as it is. Null when the label states none; never derived from
  // the ripeness tier.
  labelSweetness: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SweetnessTerm',
    default: null
  },
  // A curator's mark: the sweetness word in this NAME is part of the name
  // ("Brut Premier", a "Sig'Nature") and stays there — the strip rule leaves
  // it, the display name does not double it, and the style guard reads the
  // field rather than the word. Also how a word wrongly stripped from a name
  // is put back.
  sweetnessInName: {
    type: Boolean,
    default: false
  },
  // A row a curator should look at: the sweetness the record states and the
  // name disagree, a scan/import/Bridge peer sent a word the term table lacks,
  // a sparkling term on a still wine … `reason` is a code (unknown_term,
  // term_contradiction, type_mismatch, name_ambiguous, in_classification,
  // style_contradiction),
  // `detail` a short human line. Null when nothing is pending. Cleared by the
  // pre-validate hook whenever name, labelSweetness, sweetnessInName or type
  // changes — any of them may settle the question — and, for the style's own
  // reason (style_contradiction), when sweetnessStyle changes. Never holds a
  // person.
  sweetnessReview: {
    type: {
      reason: { type: String, trim: true, maxlength: 40 },
      detail: { type: String, trim: true, maxlength: 300 },
      since: { type: Date },
    },
    default: null
  },
  // The sweetness term this wine is KNOWN by when its label prints none,
  // named by the producer (its own wording) or the trade (a merchant, a
  // critic, a wine database), with the page that names it. See
  // sweetnessStyleSchema above.
  // No default: a new wine without a style has no key, and a read that asks
  // for the field answers null for one (see the init hook below).
  sweetnessStyle: {
    type: sweetnessStyleSchema,
    select: false
  },
  lwin: {
    lwin7: {
      type: String,
      trim: true,
      sparse: true,
      index: true
    }
  },
  grapes: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Grape'
  }],
  type: {
    // NO default: defaulting to 'red' stamps every thin-data mint as a red
    // wine, whites included, and the wrong type drives filtering, serving
    // guidance and drink-window shape. Unknown colour is stored as ABSENT; a null prompts
    // a curator to look, a wrong value closes the question.
    type: String,
    enum: ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'],
  },
  // The COLOUR of a sparkling, dessert or fortified wine — the three types
  // that are a style, not a colour (utils/wineColour.js). A Trento DOC rosé is
  // type 'sparkling', colour 'rosé'. Always null for red/white/rosé, where the
  // type already is the colour; the pre-validate hook below enforces that and
  // fills it from a rosé name when a wine is created or retyped.
  colour: {
    type: String,
    enum: ['red', 'white', 'rosé'],
    default: null
  },
  image: {
    type: String,
    default: null
  },
  imageCredit: {
    type: String,
    default: null,
    trim: true
  },
  // The retail barcodes (GTINs) of this wine. A barcode names one product in
  // one bottle size, and producers usually keep it from one vintage to the
  // next, so the vintage-free wine is where it belongs. Learned from members'
  // bottles or loaded from a catalogue (services/barcodeRegistry.js); only how
  // many members' bottles agree is kept, never whose. Curation data: not
  // loaded unless asked for (select: false), and on the member-hidden list
  // (config/constants MEMBER_WINE_HIDDEN_FIELDS) for the reads that join wines.
  barcodes: {
    type: [new mongoose.Schema({
      code: { type: String, required: true, match: /^\d{8,14}$/ },
      bottleSize: { type: String, default: null, maxlength: 20 },
      // 'members', or the name of the catalogue it came from.
      source: { type: String, required: true, maxlength: 60 },
      // Distinct members whose bottles of this wine carry the code.
      owners: { type: Number, default: 0, min: 0 },
      addedAt: { type: Date, default: Date.now },
    }, { _id: false })],
    default: undefined,
    select: false,
  },
  communityRating: {
    averageNormalized: {
      type: Number,
      default: null
    },
    reviewCount: {
      type: Number,
      default: 0
    }
  },
  // AI-generated tasting/style profile. Vintage-neutral (describes the wine's
  // general character). Produced by the enrichment job (services/enrichmentJob.js)
  // via Claude. Used two ways: (1) the structured descriptors are folded into the
  // embedding text (services/embedding.js) so similarity search understands taste,
  // not just identity; (2) `description` is shown on the bottle page. Clearly
  // labelled AI-generated in the UI and gated on confidence.
  aiProfile: {
    body:         { type: String, default: null, trim: true },  // light | medium | full
    tannin:       { type: String, default: null, trim: true },  // low | medium | high (reds)
    acidity:      { type: String, default: null, trim: true },  // low | medium | high
    sweetness:    { type: String, default: null, trim: true },  // dry | off-dry | sweet
    // The same four on five steps, 1 to 5, once a wine is assessed that
    // closely (config/profileLevels): the word above is the level read
    // coarsely, and the curator write (services/wineProfileOps) never stores
    // a level beside a word it does not fit.
    // Null = not assessed; the word alone stands.
    bodyLevel:      { type: Number, default: null, min: 1, max: 5, validate: wholeLevel },
    tanninLevel:    { type: Number, default: null, min: 1, max: 5, validate: wholeLevel },
    acidityLevel:   { type: Number, default: null, min: 1, max: 5, validate: wholeLevel },
    sweetnessLevel: { type: Number, default: null, min: 1, max: 5, validate: wholeLevel },
    flavors:      { type: [String], default: [] },              // e.g. ['dark cherry', 'tar']
    foodPairings: { type: [String], default: [] },              // e.g. ['braised beef']
    description:  { type: String, default: null, trim: true },  // short PLAIN-TEXT prose; markdown stripped at write (enrichmentJob)
    // Serving trait, curator-set, composed into advice at read time
    // (utils/servingUtils): the temperature range in °C, and whether the
    // wine needs air when young ('long' | 'short' | 'none'). Never a
    // sentence — "decant an hour" is wrong once the vintage is old; the
    // page derives it from the trait and the vintage's phase today. Null =
    // the style's default applies.
    servingTempMin: { type: Number, default: null },
    servingTempMax: { type: Number, default: null },
    needsAir:       { type: String, default: null, trim: true },
    confidence:   { type: Number, default: null },             // 0..1 — how sure the AI is
    // The model's doubt about the producer FIELD itself — set true when it
    // recognises the "producer" as a range/brand of another house, a place,
    // a retailer or a label term ("Arcane" = Xavier Vignon's range — a case no
    // string gate catches). producerNote carries the suggested real producer
    // when the model is sure of it. Feeds the admin low-confidence review
    // queue; never shown to end users.
    producerSuspect: { type: Boolean, default: false },
    // The model recognises the producer as a REAL winery name but cannot
    // place it — so the profile is an appellation-level estimate rather than
    // knowledge of that house.
    //
    // Kept apart from producerSuspect because "this field is wrong"
    // (Fabelhaft — a Niepoort label sold as a producer) is not "I don't know
    // this house" (Château Hautes Graves — a real Saint-Émilion property).
    // Only the first justifies withholding the profile: holding on both would
    // strip most of the world's small estates of their tasting note — the note
    // the sommelier's maturity queue judges a drink window against.
    //
    // A description calling the producer undocumented must agree with a
    // flag — and that flag is this one, not producerSuspect.
    producerUnknown: { type: Boolean, default: false },
    producerNote:    { type: String,  default: null, trim: true },
    // The verdict on producerSuspect, and ONLY that verdict. It is never
    // inferred from profileReviewedAt, which is the wrong signal for two
    // reasons:
    //   - applyProfilePatch stamps profileReviewedAt on ANY curator profile
    //     write, so fixing a wine's grapes would silently drop it out of the
    //     suspect queue without anyone judging the producer.
    //   - upheld-count is the number the scaling review reads as "wines the
    //     registry genuinely cannot identify". Sharing a field with routine
    //     curation would deflate exactly the rows a curator looked hardest at.
    // Values: 'upheld' (flag is right, keep it and stop asking) | 'confirmed'
    // (flag was wrong, cleared). null = still awaiting judgement, whatever
    // else has been written to the row.
    suspectDecision:   { type: String, default: null, trim: true },
    suspectDecidedAt:  { type: Date,   default: null },
    // Which deterministic rule cleared producerSuspect, when one did — see
    // utils/producerSuspectCheck DOWNGRADE_RULES. A rule that moves rows out
    // of the queue must leave them
    // queryable as a set, so a rule that turns out to be wrong can be found
    // and reversed without re-deriving which rows it touched. Distinct from
    // suspectDecision, which records a HUMAN verdict.
    suspectDowngradedBy: { type: String, default: null, trim: true },
    model:        { type: String, default: null, trim: true }, // model that produced it
    generatedAt:  { type: Date,   default: null },             // when it was generated
    // The identity fields this profile was generated FROM, as
    // enrichmentJob.profileInputsSnapshot() renders them. Compare against the
    // record's current values to know — exactly, not heuristically — whether
    // the stored profile still describes this wine.
    //
    // WHY: reenrichAfterRecordEdit fires on the three deliberate curation
    // surfaces, but a BULK SCRIPT writing straight to the collection bypasses
    // all of them, and can leave a row carrying a suspect flag and a note
    // about the wine the row used to be. The note is not wrong; the row
    // stopped being the wine it describes.
    //
    // Storing the inputs makes staleness a property of the DATA rather than
    // of whether a code path remembered to call a hook, so the next bulk edit
    // is caught whoever writes it.
    inputsSnapshot: { type: String, default: null },
    // Generation ran but PUBLICATION was withheld: the model flagged the
    // producer as suspect (a brand/range sold as a producer, a place, a
    // label term), so describing "this producer's style" would be confident
    // fiction about a company that may not exist (a range name such as
    // "Fabelhaft" gets a négociant biography). A held profile stores only the
    // doubt (confidence/producerSuspect/producerNote); description and the
    // structured descriptors stay null, which is what keeps every read
    // surface (bottle page, MCP, embeddings) naturally silent. Cleared by:
    // a curator profile write, an admin identity edit (re-enrich under the
    // corrected identity), or profile-reviewed (human overrides the doubt →
    // forced publish). Guards in enrichmentJob treat heldAt as "already
    // decided" so neither the per-add hook nor incremental batches loop on it.
    heldAt:       { type: Date,   default: null },
    // WHY the hold fired — 'producer_suspect' | 'low_confidence' |
    // 'unknown_low_confidence' | 'producer_claim' (enrichmentJob.
    // shouldHoldProfile) | 'taxonomy_conflict' (grapeStyleTypicals cross-
    // check) | 'grape_colour_conflict' (utils/grapeColourCheck: the record's
    // own type disagrees with every grape's curated colour). Plain String on
    // purpose: a held row without a reason reads null ('legacy' in
    // list_held_profiles), and a future gate reason must not need a schema change.
    heldReason:   { type: String, default: null, trim: true },
    // This generation used the web-search rescue. The rescue's three numbers
    // all derive from this flag: rescue rate (searchUsed ∧ published vs held),
    // searched-profile quality (curator overwrites on searchUsed rows), and
    // spend (searchUsed per day).
    searchUsed:   { type: Boolean, default: false },
    // Provenance. 'ai' = written by enrichmentJob; 'curator' = a sommelier or
    // admin corrected it by hand (routes/somm/wineProfile.js or the MCP
    // set_wine_profile tool). The distinction is load-bearing, not cosmetic:
    // enrichmentJob's FULL mode re-generates every wine and would otherwise
    // overwrite the correction, so it filters curator rows out (incremental
    // mode, which picks up only rows with a null description, filters them too).
    // Why: the generator emits confident fiction on wines it only half-knows,
    // and a curator researching a drink window is the person best placed to
    // fix it, so curation is the upgrade path.
    source:       { type: String, default: 'ai', enum: ['ai', 'curator'] },
    verifiedBy:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    verifiedAt:   { type: Date, default: null },
    // Self-hosted installs (services/registryBridge): a profile curated HERE
    // on a wine the bridge then linked to a registry wine. The refresh never
    // replaces it with the registry's; set only by the bridge when it keeps one.
    heldLocally:  { type: Boolean, default: undefined },
    // description, flavors and foodPairings translated into the language set
    // in SuperAdmin → AI (utils/profileLanguage), from the same model answer
    // as the English (enrichmentJob). Beside the English, never in its place:
    // the embedding text, search, matching, curation, MCP, the token API and
    // the Bridge read only the fields above. Shown on the member screens only
    // while `lang` is the language set and `generatedAt` equals the profile's
    // own. No default: a wine without a translation stores no key.
    localized: {
      type: new mongoose.Schema({
        lang:         { type: String, trim: true },
        description:  { type: String, trim: true },
        flavors:      { type: [String] },
        foodPairings: { type: [String] },
        generatedAt:  { type: Date },
      }, { _id: false }),
      default: undefined,
    },
  },
  // When an admin last reviewed this wine in the low-confidence queue and
  // judged its data correct. The clearance is SELF-INVALIDATING by comparison,
  // not by hook: the queue shows rows where profileReviewedAt is null OR older
  // than aiProfile.generatedAt — so a re-enriched wine (new profile, new
  // doubt) re-surfaces automatically, and nothing needs to watch field edits
  // (editing the wine re-enriches → new generatedAt → re-surfaces if still
  // low-confidence). Deliberately NOT part of verifiedChecks: that record is
  // scoped to name+producer string rules its pre-validate hook can fully
  // invalidate; this one's verdict lives in aiProfile, which the hook must
  // not watch (see the verifiedChecks scope rule below).
  profileReviewedAt: {
    type: Date,
    default: null
  },
  // Normalized key for deduplication
  normalizedKey: {
    type: String,
    required: true,
    unique: true,
    index: true
  },
  // Canonical identity for duplicate PREVENTION (utils/wineIdentity.js):
  // collapses producer variants, producer-in-name embeds and appellation
  // tiers. Deliberately NON-unique — distinct wineries can share a key
  // (Domaine vs Bodegas Chandon); collisions feed the admin review queue.
  // Maintained by the pre-validate hook; null only on a row no save or
  // backfill (scripts/backfill-canonical-key.js) has reached.
  canonicalKey: {
    type: String,
    index: true,
    default: null
  },
  // Vintage-neutral, human-readable slug used in public URLs (/wines/:slug).
  // Sparse so a doc without a slug (a pending row has none) doesn't violate
  // the unique index.
  //
  // REGENERATED on a rename (shouldRegenerateSlug) — and the old slug is kept in
  // previousSlugs below, which every :idOrSlug lookup also resolves. A slug is
  // never frozen: a wine whose misread name was corrected must not stay at a
  // URL that states the old name. Such a URL is not stability, it is a second
  // wrong record — one search engines index and users copy. Stability is what
  // previousSlugs provides: no existing URL ever breaks.
  slug: {
    type: String,
    trim: true,
    lowercase: true,
    unique: true,
    sparse: true,
    index: true
  },
  // Every slug this wine has ever had, oldest first. A :idOrSlug lookup
  // resolves these too, so an old link, bookmark or backlink keeps working
  // after a rename — and findFreeSlug refuses a candidate that appears here on
  // ANY wine, so one old URL can never come to mean two different wines.
  //
  // Multikey index: the lookup queries { $or: [{slug}, {previousSlugs: s}] }.
  // Bounded (PREVIOUS_SLUG_LIMIT) — a row renamed dozens of times is churn —
  // but the ORIGINAL slug is never the one dropped, because a slug that falls
  // out of this array becomes claimable by another wine (see
  // boundPreviousSlugs for the full argument and the residual). undefined on
  // rows that have never been renamed, so nothing needs backfilling.
  previousSlugs: {
    type: [String],
    default: undefined,
    index: true
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  // Provenance: which surface minted this registry entry ('mcp' = through the
  // MCP write tools, usually a connected AI; 'api' = a program, through a
  // personal API token on POST /api/bottles). Lets admins review the wines
  // one surface created as a class. Set by the server, never by the caller.
  // null when the minting surface recorded none; actor detail stays in
  // AuditLog (wine.create).
  createdVia: {
    type: String,
    enum: ['ui', 'import', 'mcp', 'ai', 'bridge', 'api', null],
    default: null
  },
  // WHOSE DATA THIS IS, when the row was minted from someone else's
  // contribution rather than typed by the account that wrote it.
  //
  // `createdBy` answers "who performed the write", and for a wine minted by
  // approving a wine request that is the ADMIN who clicked approve — which is
  // the wrong answer to "a rights holder says this record is theirs, who gave
  // it to us?". This says who asked for it, through which surface, and from
  // which install.
  //
  // Sparse by design: absent means the wine was not minted from a contribution
  // (someone typed it themselves), or that nothing was recorded. Never read
  // absence as "ours".
  contribution: {
    // The account whose contribution produced this wine. Reassigned to the
    // shared [deleted] user on erasure, like createdBy.
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    via: { type: String, enum: ['ui', 'import', 'mcp', 'bridge', null], default: null },
    // The request that carried it, while that request still exists.
    request: { type: mongoose.Schema.Types.ObjectId, ref: 'WineRequest', default: null },
    bridgeKey: { type: mongoose.Schema.Types.ObjectId, ref: 'BridgeKey', default: null },
    instanceHost: { type: String, default: null, maxlength: 120 },
    at: { type: Date, default: null },
  },
  // WHICH SOURCE SUPPLIED EACH IDENTITY FIELD. createdVia says which surface
  // minted the row; this says, field by field, whether a human stated the
  // value or a model supplied it.
  //
  // Why it exists: an import file that carries appellation but no grapes
  // gets its grapes inferred BY THE MODEL FROM THE APPELLATION — every
  // Montlouis gets Chenin Blanc, even a pétillant naturel that is mostly
  // Menu Pineau. Such values are wrong, self-consistent and
  // indistinguishable from researched ones, and a curator must not build on
  // them: a profile written onto a misidentified record marks it verified
  // forever. This map is what says "this grape is a guess".
  //
  // Sparse by design — a field absent from the map means "not recorded".
  // Never treat absence as 'file': it is the honest unknown.
  identityProvenance: {
    type: Map,
    of: {
      type: String,
      enum: ['file', 'model', 'curator', 'scan', 'user'],
    },
    default: undefined,
  },
  // Non-wine quarantine (policy: KEEP, HIDE). Spirits/cider/sake rows imported by users stay in the
  // registry — their owners' bottles keep working, direct wine pages render —
  // but flagged rows are excluded from the Meilisearch index (registry
  // search + type facets), public taxonomy/OG/sitemap listings, and the
  // admin duplicate-scan pools. Exact-key resolution still matches them, so
  // re-adding the same bottle attaches instead of minting a twin. Toggled via
  // POST /api/admin/wines/:id/non-wine (admin only, audited).
  nonWine: {
    type: Boolean,
    default: false
  },
  // Canary (registry lockdown): a plausible wine that does not exist, seeded
  // by scripts/seed-canary-wines.js. The rule is "on every path a thief walks,
  // off every path a customer walks": present in the sitemap (page served with
  // noindex), in deep taxonomy pages and on direct fetches by id/slug; excluded
  // from registry search (Meilisearch membership and the Mongo fallback),
  // similar-wines, the first taxonomy pages, embedding and enrichment. A copy
  // that surfaces elsewhere carrying one of these can only have come from
  // here. Never exposed in a public payload.
  canary: {
    type: Boolean,
    default: false
  },
  // Registry Bridge (self-hosted installs, services/registryBridge.js): the
  // id of the shared-registry wine this row was copied from. Set once at
  // adoption; the weekly refresh keeps the copy current until the registry
  // reports the wine removed (merged away or quarantined), after which the
  // copy is left alone. Absent on every row that was not adopted.
  registryId: {
    type: String,
    index: true,
    sparse: true
  },
  // The registry's slug for that wine, as the registry last sent it (at
  // adoption and at every refresh). It is the address of the wine's page on
  // the registry, which the copy's public page here names as canonical
  // (services/registryCopy). null when the registry sent none; the page is
  // then addressed by registryId, which the registry redirects to its slug.
  // Absent on every row that was not adopted.
  registrySlug: {
    type: String
  },
  registrySyncedAt: {
    type: Date,
    default: null
  },
  registryRemovedAt: {
    type: Date,
    default: null
  },
  // Registry Bridge (self-hosted installs, services/registryContributionOps):
  // a wine created HERE that was offered to the shared registry. queued →
  // sending → sent (the registry's request id) → linked on approval, which
  // sets registryId and removes this field. declined: the registry's reason
  // in notes. duplicate: approved as a registry wine (approvedRegistryId)
  // that this install already holds as a copy; merging the two is a person's
  // decision. The copy is found by that registry id when the state is read,
  // never stored as a reference, so a merge or cleanup of wines here has
  // nothing to follow. failed: the registry refused the contribution as sent,
  // or it could not be sent or finished (the reason in notes). withdrawn: an
  // admin took the offer back, so "offer every wine" leaves it out; it can
  // still be offered again by hand. Absent on every wine never offered.
  registryContribution: {
    type: new mongoose.Schema({
      status: { type: String, enum: ['queued', 'sending', 'sent', 'declined', 'duplicate', 'failed', 'withdrawn'], required: true },
      requestId: { type: String, maxlength: 24, default: null },
      queuedAt: { type: Date, default: null },
      sentAt: { type: Date, default: null },
      checkedAt: { type: Date, default: null },
      decidedAt: { type: Date, default: null },
      notes: { type: String, trim: true, maxlength: 2000, default: null },
      approvedRegistryId: { type: String, maxlength: 24, default: null },
      // Sends that ended without an answer (unreachable, a 5xx): after a few
      // the wine is failed instead of holding the front of the queue.
      attempts: { type: Number, default: 0 },
      // Hourly checks of a sent offer that got no usable answer (the registry
      // does not know the request, or its wine is not visible): after
      // MISS_LIMIT the offer is failed instead of waiting for ever.
      misses: { type: Number, default: 0 },
    }, { _id: false }),
    default: undefined
  },
  // Pending identity: this row was minted at bottle-commit from an INCOMPLETE
  // identity — no producer, a sentinel producer ("Unknown", "N/A"), or a
  // geography typed into the producer box. The bottle saves instantly (that is
  // the whole point — an add must never be harder), and the shared registry is
  // protected by hiding the row from everyone except its creator and curation
  // until a sommelier completes it. Every exclusion nonWine has, this has too:
  // Meilisearch, public /api/wines reads, MCP registry tools, embeddings, the
  // maturity queue, sitemap/OG, taxonomy listings and the admin scan pools.
  //
  // MISSING-PRODUCER REPRESENTATION (deliberate, do not "fix"): the stored
  // producer is the EMPTY STRING, never a sentinel and never absent, and the
  // normalizedKey's producer segment is `pending~<createdBy>` (see
  // services/findOrCreateWine.pendingProducerKey). Three properties follow:
  //   1. normalizeString() output is [a-z0-9 ] only — it strips '~' — so no
  //      real producer can ever produce a segment containing '~'. The pending
  //      namespace is provably disjoint from every non-pending key, and the
  //      unique index on normalizedKey therefore cannot collide across them.
  //   2. Two pending rows by different creators with the SAME name get
  //      different keys (different creator ids) — no cross-creator E11000, so
  //      one user's bottle can never be silently attached to another's
  //      pending row.
  //   3. The SAME creator re-submitting the same identity keys identically and
  //      resolves to their own existing row — retry storms mint once, not N
  //      times.
  // On promotion the key is regenerated from the real producer by the normal
  // generateWineKey path, so a promoted row lands in the ordinary namespace and
  // the unique index re-checks it there.
  pendingIdentity: {
    type: Boolean,
    default: false,
    index: true
  },
  // "This label genuinely prints NO producer." Retailer own-label bottles,
  // négociant clean-skins and bin-end relabels exist. A curator must be able
  // to stop them from occupying a queue that is a list of WORK — but the one
  // thing they must not do is promote them:
  // producer is 45% of the composite duplicate score, so a producerless row in
  // the shared registry would attract every other producerless wine to itself.
  //
  // So this is a QUEUE disposition, NOT a promotion. pendingIdentity stays
  // TRUE and every exclusion it carries stays in force — Meilisearch, public
  // reads, MCP registry tools, embeddings, enrichment, the maturity queue,
  // sitemap/OG, the admin scan pools. The row's owner still sees their bottle
  // exactly as before. All that changes is that the curation queue stops
  // listing it by default (services/pendingWineOps: a filter shows them again).
  //
  // REVERSIBLE by construction — it is one boolean, cleared by the same PATCH
  // that set it, and cleared automatically if the row ever does promote (the
  // pre-validate hook below), because a wine WITH a producer cannot be a wine
  // whose producer is unavailable.
  //
  // LAST RESORT, and the surfaces say so: ask_bottle_owner works on pending
  // wines, and the owner is holding the bottle. This is for when they have
  // answered "there is no producer on it", or cannot be reached.
  identityUnavailable: {
    type: Boolean,
    default: false,
    index: true
  },
  // PRIVATE DRAFT. A wine its creator is still
  // finishing before it enters the shared registry: visible to the creator
  // (and to members of a shared cellar holding a bottle of it), hidden from
  // everyone else INCLUDING curators, freely editable by the creator without
  // the correction queue, and published as an explicit step — at which point
  // the duplicate check runs again and review / profiles / other users'
  // attachments begin.
  //
  // INVARIANT: draft ⇒ pendingIdentity (enforced first thing in the
  // pre-validate hook below). A draft therefore inherits every exclusion a
  // pending row already has — Meilisearch, public reads, MCP registry tools,
  // embeddings, enrichment, the maturity queue, sitemap/OG, the admin scan
  // pools, wine lists, discussions — with no gate re-typed. What a draft adds
  // is only what makes it DIFFERENT from a pending row: curators must not see
  // it (services/wineVisibility, the curation queue in pendingWineOps, the
  // curator scan/photo reads), it must not auto-promote while draft (the hook
  // below), and its normalizedKey lives in the per-creator 'draft~' namespace
  // (utils/normalize.js draftWineKey) so two users' drafts of one wine collide
  // only at publish.
  //
  // Lifecycle (services/wineDraftExpiryJob): draftExpiresAt is the 7-day
  // untouched clock, reset by every edit and bottle add; an EMPTY draft is
  // deleted when it lapses (the creator is notified 24 h before —
  // draftExpiryWarnedAt records that, cleared by a touch); a draft holding
  // bottles is never deleted, it auto-publishes as it stands.
  draft: {
    type: Boolean,
    default: false
  },
  draftExpiresAt: {
    type: Date,
    default: null
  },
  draftExpiryWarnedAt: {
    type: Date,
    default: null
  },
  // UNCHECKED IDENTITY. A wine taken from a member's own data (a cellar file,
  // a program on the REST API, an AI on MCP) exactly as that data states it: the bottle saves at once, with its name,
  // producer and country, and the row waits for a curator to check it before
  // it enters the shared registry. Raw file text is not registry content: it
  // would reach the public wine pages and search, and split one wine across
  // every spelling a file uses.
  //
  // INVARIANT: uncheckedIdentity ⇒ pendingIdentity (the pre-validate hook
  // below), so the row inherits every exclusion a pending row has, as a draft
  // does. What sets it apart:
  //   - from a DRAFT: curators see it, in the pending queue
  //     (services/pendingWineOps), and it never expires;
  //   - from a row pending for a missing producer: it does NOT leave the
  //     queue when its producer and name are complete. Only a curator's
  //     explicit check clears the flag (pendingWineOps.applyPendingFix,
  //     `identityChecked`), and that save promotes through the same hook.
  // Its normalizedKey lives in the per-creator 'unchecked~' namespace
  // (utils/normalize.js uncheckedWineKey), so two members' rows of one wine
  // meet only when a curator checks one. A row with no producer keeps the
  // pending-namespace key and the empty producer, like any producerless row.
  //
  // Erasure (services/userData/sharedRegistry.js): the creator's unchecked
  // rows are their own data until checked. One no bottle points at any more is
  // deleted; one another member's bottle holds stays for the curators.
  uncheckedIdentity: {
    type: Boolean,
    default: false
  },
  // A curator looked at this waiting wine and could not settle it this time:
  // no source confirms it, or the file names one of several wines its producer
  // makes. Written by services/pendingWineOps.deferPendingCheck and read by the
  // needs_check queue, which lists the wines nobody has deferred first and the
  // deferred ones after them, least recently deferred first. Without it a
  // curator who works the queue from the top meets the same unsettled wines on
  // every pass and never reaches the ones behind them.
  // Meaningful only while uncheckedIdentity is set: the pre-validate hook
  // removes it when the wine is published. A curation note about the wine,
  // never about its owner.
  checkDeferral: {
    at: { type: Date },
    count: { type: Number },
    reason: { type: String, maxlength: 300 }
  },
  // The original label photo this wine was minted from, kept so a curator can
  // READ the label instead of guessing (the whole point of the pending queue).
  // Curation-visible only — never public, never in a bottle gallery; the
  // BottleImage carries kind:'label-scan' + visibility:'private'.
  //
  // GDPR: this introduces NO new consent category. Bottle photos are already a
  // category the user consents to on upload, stored in the same collection with
  // the same EXIF-stripping pipeline; this is one more image of the same kind,
  // exported with the others in GET /api/users/me/export, deleted with the
  // account (the pointer is nulled, never left dangling), and expired after
  // 30 days when it was scanned but never committed to a wine.
  scanImage: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'BottleImage',
    default: null
  },
  // The BACK label of the same bottle, when the front scan came back incomplete
  // and the user took the optional rescue photo. Everything true of `scanImage`
  // above is true of this field — same collection, same kind:'label-scan' +
  // visibility:'private' row, same EXIF-stripping pipeline, same export, same
  // account-deletion pointer-nulling, same two retention sweeps (7-day promoted
  // expiry / 30-day unattached). NO new GDPR consent category: it is one more
  // photo of the same bottle, taken for the same purpose.
  //
  // A SECOND POINTER rather than an array because the two frames are not
  // interchangeable: the curator surfaces label them ("front says X, back says
  // Y") and the merge that produced the wine's fields is asymmetric — the front
  // label wins every contested scalar.
  scanImageBack: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'BottleImage',
    default: null
  },
  // What the two labels DISAGREED about, recorded at the moment the back scan
  // was merged into the front extraction. Curation evidence, not wine data: the
  // merge always kept the front value, so a curator seeing "producer: front
  // 'Ch. Musar', back 'Musar SAL'" can tell at a glance whether the stored
  // value is the label name or the corporate entity — the single most common
  // reason a scanned identity reads wrong.
  //
  // Written under EXACTLY the conditions the scan images are (pending mint, or
  // the creator's own pending row): on a fully-identified wine there is no
  // identity to correct and therefore no purpose to justify storing it. Cleared
  // together with the scan pointers when the retention sweep expires the photos
  // — evidence that outlives the images it refers to is unverifiable.
  scanFieldConflicts: {
    type: [{
      _id: false,
      field: { type: String },
      front: { type: String },
      back: { type: String },
    }],
    default: []
  },
  // Human data-quality review: the registry's
  // false-positive whitelist AND its skip-on-rescan record. Each entry is a
  // RULE ID from utils/nameChecks.js that an admin has read this wine and
  // confirmed it passes — deliberately NOT a bare `verified` boolean: a rule
  // id nobody has cleared appears in no wine's array, so a NEW rule (or a
  // REFINED one, whose id is bumped in the same commit) surfaces every
  // matching row by construction, where a bare flag would have silently suppressed
  // every rule added after it was set.
  //
  // Cleared automatically when `name` or `producer` changes (pre-validate hook
  // below). SCOPE RULE: only a rule whose verdict reads NOTHING but
  // name + producer may consult this field — a rule reading country/region/
  // grapes must check the taxonomy collections instead (renaming a Country
  // writes nothing here, so no hook could ever invalidate it).
  //
  // Absent until a rule is cleared (no default, and .lean() applies none), so
  // reads treat undefined as "nothing cleared" — hence no backfill is needed.
  // Never bulk-set from a script — a machine asserting human review is what
  // would make the record worthless.
  verifiedChecks: {
    type: [String],
    default: undefined
  },
  // When the most recent clearance above was recorded. DISPLAY AND FORENSICS
  // ONLY — never filter a scan on this: suppression is always per rule id, so
  // a rule added tomorrow can't be pre-cleared by a timestamp set against
  // yesterday's rule set. null on rows never reviewed.
  verifiedAt: {
    type: Date,
    default: null
  },
  // Cross-field clearances: rule ids from utils/crossFieldChecks.js an admin has read this wine against
  // and confirmed the flagged value really belongs in its field. Deliberately
  // a SIBLING of verifiedChecks, not more entries in it: verifiedChecks'
  // scope rule (name+producer-only verdicts) is what makes its two-field
  // invalidation complete, and cross-field rules break it by design — they
  // read the wine's placement fields against the taxonomy collections. Same
  // per-rule-id design (a new or id-bumped rule has no clearances anywhere,
  // so it surfaces every row by construction), same undefined-is-nothing-cleared
  // semantics under .lean(), same never-bulk-set-from-a-script rule; the
  // clearing admin is recorded in AuditLog, not here (mirrors verifiedChecks).
  //
  // INVARIANT for this field: only a rule whose verdict reads nothing but
  // this wine's name / producer / appellation / region / country / grapes /
  // type plus the Appellation/Region/Country/Grape reference collections may
  // consult it. The pre-validate hook below invalidates it when ANY of those
  // seven fields changes — broader than verifiedChecks because the rules read
  // all seven. (`type` is there for colour-contradiction.v2; the DB-backed
  // cuvee-near-miss.v2 reads `name` + `producer`, both already watched, plus
  // OTHER wines — a sibling renamed elsewhere writes nothing here, the same
  // taxonomy-rename residual as (a) below.) Residuals, stated honestly: (a)
  // renaming a TAXONOMY doc writes nothing here, so a clearance can outlive
  // the taxonomy state it was judged against until the wine itself is edited
  // (the scan's audit view exists to re-examine); (b) the taxonomy-merge
  // service re-points region/country/grapes ids via updateMany, bypassing the
  // hook — acceptable because a merge preserves the semantic value the admin
  // cleared against.
  crossChecksCleared: {
    type: [String],
    default: undefined
  },
  // When the most recent cross-field clearance was recorded. Same contract as
  // verifiedAt: display and forensics only, never a scan filter.
  crossChecksClearedAt: {
    type: Date,
    default: null
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

// Text index for search
wineDefinitionSchema.index({ name: 'text', producer: 'text' });

// One wine per barcode, across the registry (services/barcodeRegistry.js).
// $exists, not $type: MongoDB uses a partial index only for a query that
// implies its filter, and a plain equality on the code implies $exists.
wineDefinitionSchema.index(
  { 'barcodes.code': 1 },
  { unique: true, partialFilterExpression: { 'barcodes.code': { $exists: true } } }
);
// Compound indexes for common filter combinations
wineDefinitionSchema.index({ country: 1, type: 1 });
wineDefinitionSchema.index({ country: 1, region: 1 });
wineDefinitionSchema.index({ type: 1, createdAt: -1 });

// Public taxonomy discovery pages filter by one taxon and sort by name —
// without these, mongod blocking-sorts every matching wine per page view.
// The grapes index is multikey; its prefix also serves the taxonomy
// count queries ({ grapes: id }).
wineDefinitionSchema.index({ country: 1, name: 1 });
wineDefinitionSchema.index({ region: 1, name: 1 });
wineDefinitionSchema.index({ grapes: 1, name: 1 });
wineDefinitionSchema.index({ classifications: 1 });
// Label sweetness: "every wine with this term" (the taxonomy counts, a filter).
wineDefinitionSchema.index({ labelSweetness: 1 });
// "Every wine that names this term as its style": the admin term guards and
// the usage counts. Partial, so wines without a style cost nothing.
wineDefinitionSchema.index({ 'sweetnessStyle.term': 1 }, { partialFilterExpression: { 'sweetnessStyle.term': { $exists: true } } });
// The curator's sweetness review queue — partial, so the ordinary registry
// pays nothing for a marker almost no row carries.
wineDefinitionSchema.index({ 'sweetnessReview.reason': 1 }, { partialFilterExpression: { 'sweetnessReview.reason': { $exists: true } } });

// The classification string follows the taxonomy rows: whenever the array
// changes, the string is rewritten from the rows' names in kind order
// (services/classificationOps), so no reader has to know the taxonomy yet.
// A write that sets only the string (a path that knows only the string, or a
// new wine created with it alone) leaves the array alone and keeps its string.
wineDefinitionSchema.pre('save', async function() {
  if (!this.isModified('classifications')) return;
  const ids = (this.classifications || []).map((c) => (c && c._id) || c).filter(Boolean);
  if (!ids.length) return; // clearing the rows never clears a string a caller set
  const rows = ids.length
    ? await mongoose.model('Classification').find({ _id: { $in: ids } }).select('name kind').lean()
    : [];
  const { classificationString } = require('../services/classificationOps');
  this.classification = classificationString(rows);
});
wineDefinitionSchema.index({ type: 1, name: 1 });
// "More from this producer" on the public wine page (services/winePageContext).
wineDefinitionSchema.index({ producer: 1, name: 1 });

// Registry Bridge change checks ask "which of THESE ids changed since T"
// (routes/bridgeV1.js): an $in over held ids plus an updatedAt comparison.
wineDefinitionSchema.index({ updatedAt: 1 });
// Provenance lookups: every wine one contributor, key or install produced —
// the query a takedown demand starts from.
wineDefinitionSchema.index({ 'contribution.user': 1 }, { sparse: true });
wineDefinitionSchema.index({ 'contribution.bridgeKey': 1 }, { sparse: true });
wineDefinitionSchema.index({ 'contribution.instanceHost': 1 }, { sparse: true });
// Drafts: the expiry sweep ("which drafts lapse before T") and "my drafts".
// Partial on draft:true so the ordinary registry pays nothing for them.
wineDefinitionSchema.index({ draft: 1, draftExpiresAt: 1 }, { partialFilterExpression: { draft: true } });
wineDefinitionSchema.index({ createdBy: 1, draft: 1 }, { partialFilterExpression: { draft: true } });
// One member's own wines that wait for a check, the newest first: the label of
// a wine they have just added is looked for among them (services/labelWineMatch).
wineDefinitionSchema.index({ createdBy: 1, _id: -1 }, { partialFilterExpression: { pendingIdentity: true } });
// Wines a program created through an API token: one member's count for today
// (services/apiNewWines, the daily allowance) and the list an admin starts
// from to clean up after a script that went wrong. Partial, so the rest of
// the registry pays nothing for it.
wineDefinitionSchema.index({ createdBy: 1, createdAt: -1 }, { partialFilterExpression: { createdVia: 'api' } });
// Quarantined non-wines: a member's own search looks for theirs among these
// (services/ownHiddenWines). Partial, so it holds only the flagged rows.
wineDefinitionSchema.index({ nonWine: 1 }, { partialFilterExpression: { nonWine: true } });
// The contribution send and sync (services/registryContributionOps): the few
// wines offered to the shared registry, by state, oldest first.
wineDefinitionSchema.index(
  { 'registryContribution.status': 1, 'registryContribution.queuedAt': 1 },
  { partialFilterExpression: { 'registryContribution.status': { $exists: true } } }
);

// Update timestamp on save
wineDefinitionSchema.pre('save', function(next) {
  this.updatedAt = Date.now();
  next();
});

// The label sweetness term's WORD, for the identity keys and the slug below:
// both are built from the printed word (utils/normalize sweetnessKeySegment,
// appendSweetnessTerm), never from the id, so a key comes out the same on every
// server. Resolved here, in its own async hook that runs before the sync one,
// because that one must not do I/O. One read, only on a wine that has a term —
// the common wine without one costs nothing. Kept in $locals (per-save
// bookkeeping, never stored): the word for the keys, and every spelling of the
// term for the slug (the display name it is built from does not repeat a term
// the name already carries in another spelling). A populated ref that carries
// its synonyms needs no read; one populated without them (the API shape) is
// read once, so the slug never depends on how the wine was loaded.
wineDefinitionSchema.pre('validate', async function() {
  let t = this.labelSweetness;
  // A PARTIAL load (a script's select list without the field) reads the ref
  // as undefined, and the keys below would lose their suffix on save. Read
  // it: one small query, only for a saved row loaded without the field — and
  // not when the caller SET the field on that doc: isSelected stays false
  // after an in-memory set, and the value just set is the one to key on.
  if (!this.isNew && !this.isSelected('labelSweetness') && !this.isModified('labelSweetness')) {
    const row = await this.constructor.findById(this._id).select('labelSweetness').lean();
    t = row ? row.labelSweetness : null;
  }
  if (!t) { this.$locals.sweetnessName = null; this.$locals.sweetnessSpellings = null; return; }
  const Term = mongoose.model('SweetnessTerm');
  let row = null;
  if (typeof t === 'object' && typeof t.name === 'string') {
    if (Array.isArray(t.synonyms)) row = t;
    else if (t._id) row = await Term.findById(t._id).select('name synonyms').lean();
    else row = await Term.findOne({ normalizedName: normalizeSweetnessTerm(t.name), ...(t.scale ? { scale: t.scale } : {}) }).select('name synonyms').lean();
    if (!row) row = { name: t.name, synonyms: [] };
  } else {
    row = await Term.findById(t).select('name synonyms').lean();
  }
  this.$locals.sweetnessName = row ? row.name : null;
  this.$locals.sweetnessSpellings = row ? [row.name, ...(Array.isArray(row.synonyms) ? row.synonyms : [])] : null;
});

// Champagne's Premier Cru and Grand Cru rate the village, not the appellation
// (docs/wine-fields.md): a cru form set as the appellation ("Champagne Grand
// Cru") is stored as "Champagne" on every save-based write, and the cru joins
// the wine's tiers through the classification write rule. The key builders
// read a cru form as Champagne too, so a lookup lands on the row this stores.
// A save that re-keys a row stored with a cru form moves it as well: an edit
// form re-sends the unchanged appellation beside a new name, and the key it
// writes already reads Champagne. An async hook of its own, like the one
// above: the write rule reads the classification taxonomy. Atomic writes skip
// it: scripts/align-cru-appellations.js is the backfill.
const { champagneCruOf } = require('../utils/champagneCru');
wineDefinitionSchema.pre('validate', async function() {
  if (!(this.isModified('appellation') || this.isModified('normalizedKey')) || !champagneCruOf(this.appellation)) return;
  await require('../services/classificationOps').moveChampagneCru(this);
});

// The other names of the producer follow the producer. An own async hook, as the sync one
// below must not do I/O. A lookup that fails leaves the wine without them, never unsaved.
wineDefinitionSchema.pre('validate', async function() {
  if (!(this.isModified('producer') || this.isModified('country'))) return;
  const others = await require('../services/producerNames').otherNamesFor(this.producer, this.country?._id || this.country).catch(() => null);
  if (others && (others.length || this.otherProducers?.length)) this.otherProducers = others.length ? others : undefined;
});

// Keep canonicalKey in sync with the identity fields, and drop the human-review
// record when the reviewed strings change. pre-validate (not pre-save) so plain
// doc.validate() computes it too. Covers every save-based write path (create,
// admin PUT rename, strip-producer); scripted updateOne callers must set
// canonicalKey themselves (backfill-canonical-key.js does).
//
// verifiedChecks/verifiedAt watch ONLY name + producer. Atomic writes skip this
// hook, so a caller that changes either string on an existing row with one owns
// the resets itself. fix-classification-polluted-names.js does: with the new name
// and appellation it sets canonicalKey and clears verifiedChecks and
// crossChecksCleared with their timestamps. Two scripts change one of the two
// strings and leave both clearance records as they are: strip-name-vintages.js
// (drops a trailing year from name; sets canonicalKey) and
// unify-producer-spellings.js (rewrites producer to a spelling variant with the
// same canonicalKey). Admin LWIN import wraps both in $ifNull, so it can only
// fill them on upsert-insert.
wineDefinitionSchema.pre('validate', function(next) {
  // AUTO-PROMOTE. A pending row exists only because its identity was
  // incomplete; the moment producer AND name are both real (present, not a
  // sentinel like "Unknown"/"N/A", and PLAUSIBLY SHAPED) the reason to hide it
  // is gone, so it leaves the queue by itself.
  //
  // "Not a sentinel" alone is not enough: a row whose producer AND name are the
  // label's one readable word echoed into both boxes satisfies it, and would
  // leave the queue and reach the maturity queue as public registry data, its
  // label photo no longer reachable. isImplausibleIdentity adds the shape
  // test; it is deliberately synchronous and DB-free because a pre-validate
  // hook must not do I/O, so the taxonomy-dependent half of the same question
  // (producer-is-a-place / a grape) is enforced where a DB read is allowed —
  // the mint gate in services/findOrCreateWine and
  // services/pendingWineOps.applyPendingFix.
  //
  // Deliberately a hook, not a line in the somm route:
  // every write path that completes the identity — the REST fix, the MCP fix, a
  // future admin PUT, a backfill script using .save() — promotes identically
  // and none of them can forget. Runs BEFORE the `required` validator on
  // producer, whose condition reads this same flag.
  //
  // Index membership does NOT ride along here: mirroring nonWine, the caller
  // that completes the identity calls searchService.indexWine(), which owns
  // add-vs-remove. A promoting caller must also re-embed (the row was skipped
  // by the embedding pipeline while pending) and re-seed its maturity rows.
  //
  // A DRAFT is hidden by being pending (the invariant on the `draft` field):
  // set that first so no write path can produce a visible draft, and keep a
  // draft OUT of the auto-promote below — its identity may be complete from
  // the first save, but leaving the private state is the creator's explicit
  // publish step (services/wineDraftOps.publishDraft clears `draft` and saves,
  // and THAT save promotes here).
  //
  // An UNCHECKED row is hidden the same way and kept out of the auto-promote
  // for the same reason: its identity is usually complete from the first save,
  // and leaving the queue is the curator's explicit check
  // (services/pendingWineOps.applyPendingFix clears the flag, and that save
  // promotes here).
  if (this.draft === true || this.uncheckedIdentity === true) this.pendingIdentity = true;
  if (this.pendingIdentity === true && this.draft !== true && this.uncheckedIdentity !== true &&
      !isIdentitySentinel(this.producer) && !isIdentitySentinel(this.name) &&
      !isImplausibleIdentity(this.producer, this.name)) {
    this.pendingIdentity = false;
    // A wine WITH a producer cannot be one whose producer is unavailable. The
    // disposition is a statement about a row in the queue; the row has left.
    this.identityUnavailable = false;
    // The same for a deferred check: it described a wine still waiting.
    if (this.checkDeferral && this.checkDeferral.at) this.checkDeferral = undefined;
    // Remember the TRANSITION for the post('save') hook below. $locals (not a
    // schema path) because this is per-save bookkeeping, never stored — and
    // isModified() is not readable in post('save'), where the stamp must run.
    this.$locals.promotedFromPending = true;
  }
  // A production METHOD is not an appellation: a value that is nothing but
  // one ("Méthode Traditionnelle", "Metodo Classico", "Méthode Cap Classique")
  // is dropped on every save-based write, before the keys below are derived.
  // The key builders read it as no appellation too, so a lookup lands on the
  // row this stores. Atomic writes skip this hook:
  // scripts/clear-method-appellations.js is the backfill.
  if (this.isModified('appellation') && isProductionMethodOnly(this.appellation)) this.appellation = null;
  // An UNCHECKED row keeps its key in a per-creator namespace whoever writes
  // it. Several writers rebuild the ordinary producer:name:appellation key on
  // an edit (the admin wine form, a proposal approval, a report fix) without
  // knowing the row is hidden; with that key a hidden row would hold the
  // public identity, and every other member's add of the same wine would
  // collide with a row they cannot see. And the reverse: a row that has left
  // the state must not keep the namespace.
  if (typeof this.normalizedKey === 'string' && this.normalizedKey) {
    const inOwnNamespace = this.normalizedKey.startsWith(UNCHECKED_KEY_PREFIX) || this.normalizedKey.startsWith(PENDING_KEY_PREFIX);
    if (this.uncheckedIdentity === true && this.draft !== true && !inOwnNamespace) {
      this.normalizedKey = isIdentitySentinel(this.producer)
        ? pendingWineKey(this.name, this.createdBy, this.appellation)
        : uncheckedWineKey(this.name, this.producer, this.createdBy, this.appellation);
    } else if (this.pendingIdentity !== true && this.normalizedKey.startsWith(UNCHECKED_KEY_PREFIX)) {
      this.normalizedKey = generateWineKey(this.name, this.producer, this.appellation);
    }
  }
  if (!this.canonicalKey || this.isModified('name') || this.isModified('producer') || this.isModified('appellation') || this.isModified('labelSweetness')) {
    this.canonicalKey = computeCanonicalKey(this.name, this.producer, this.appellation, { sweetness: this.$locals.sweetnessName || null });
  }
  // normalizedKey carries the same term suffix, and THIS hook owns it. Many
  // writers build the bare producer:name:appellation key (every admin edit,
  // proposal approval, import, draft publish …) and none of them knows the
  // term; re-deriving the suffix here on every save-based write is what keeps
  // the key from being recomputed bare over a termed wine — an E11000 against
  // its twin, or a key that disagrees with canonicalKey. Stripped when the term
  // is gone, appended when one is set; a wine without a term keeps its key
  // byte-identical. Atomic writes skip this hook, as they skip canonicalKey; a
  // script that rewrites keys sets both itself.
  if (typeof this.normalizedKey === 'string' && this.normalizedKey) {
    const owned = `${stripSweetnessKeySegment(this.normalizedKey)}${sweetnessKeySegment(this.$locals.sweetnessName)}`;
    if (owned !== this.normalizedKey) this.normalizedKey = owned;
  }
  // A sweetness question is settled by a write to any of the fields it is
  // about; a stale marker would send a curator to a row somebody already fixed.
  // A style write settles only a question about the style.
  if (!this.isNew && this.sweetnessReview && !this.isModified('sweetnessReview') && (
    this.isModified('name') || this.isModified('labelSweetness') ||
    this.isModified('sweetnessInName') || this.isModified('type') ||
    (this.isModified('sweetnessStyle') && this.sweetnessReview.reason === 'style_contradiction')
  )) {
    this.sweetnessReview = null;
  }
  // !isNew: on a create both fields count as "modified" and the defaults are
  // already empty — being explicit keeps a future born-verified admin-create
  // flow from being silently undone here.
  if (!this.isNew && (this.isModified('name') || this.isModified('producer'))) {
    this.verifiedChecks = undefined;
    this.verifiedAt = null;
  }
  // crossChecksCleared watches all SEVEN fields its rules read — they judge the
  // wine's placement fields against the taxonomy collections (see the field
  // comment), so any of them changing may change a verdict. Save-based writes
  // only, same as above; the taxonomy-merge updateMany residual is documented
  // on the field. `type` is in the set for colour-contradiction.v2 (a name
  // whose colour word contradicts the stored type) — the one rule in the
  // family whose verdict is about the wine's own colour rather than a
  // reference list, and a clearance of it must not survive a type change.
  if (!this.isNew && (
    this.isModified('name') || this.isModified('producer') ||
    this.isModified('appellation') || this.isModified('region') ||
    this.isModified('country') || this.isModified('grapes') ||
    this.isModified('type')
  )) {
    this.crossChecksCleared = undefined;
    this.crossChecksClearedAt = null;
    // For the post('save') hook below, where isModified() cannot be read.
    this.$locals.recordEdited = true;
  }
  // CLASSIFICATION is a quality tier on top of the appellation (Riserva, Grand
  // Cru Classé, a Prädikat). The appellation's regulatory mark (DOCG, DOC, AOC,
  // IGT, AVA, spelled out or not) is not one — it follows from the appellation
  // — and is dropped here on EVERY save-based write, so no prompt, form or
  // tool can store "DOCG" as the tier. Atomic writes skip this hook:
  // scripts/normalize-classification-tiers.js is the backfill and applies the
  // same helper.
  if (this.isModified('classification')) {
    const tier = normalizeClassification(this.classification);
    if (tier !== this.classification) this.classification = tier;
  }
  // COLOUR belongs to the style types only. Anything else holds none — a
  // colour left behind by a retype to red/white/rosé (or to no type) would
  // contradict the type that now says it. For a style type with no colour, a
  // rosé NAME supplies one, but only when the wine is created, its type
  // changes, or a private draft is published (a draft without a colour gets
  // one as it enters the registry): afterwards the stored value is a
  // curator's, and a later save must not re-infer over a colour someone
  // deliberately cleared. Nor in THIS save, when the caller stated the colour
  // — "none" included (utils/wineColour.stateColour).
  if (!isStyleType(this.type)) {
    if (this.colour != null) this.colour = null;
  } else if (this.colour == null && !this.$locals.colourStated &&
             (this.isNew || this.isModified('type') || this.isModified('draft'))) {
    const inferred = inferColourFromName(this.name, this.producer);
    if (inferred) this.colour = inferred;
  }
  next();
});

/**
 * Does this document get a slug on THIS save?
 *
 * A static (not an inline condition) so the rule can be tested without a live
 * connection: a rule nobody can see fire is a rule nobody can test.
 *
 * - Never overwrite an existing slug HERE. A rename is a different question,
 *   answered by shouldRegenerateSlug below (which preserves the old URL).
 * - A pendingIdentity row gets NO slug — SLUG SQUATTING. The slug is derived
 *   from name+producer, and a pending row's producer is '' — so a row minted
 *   from a half-read "Cloudy Bay Sauvignon Blanc" label would take
 *   /wines/cloudy-bay-sauvignon-blanc and serve a 404 there to everyone
 *   (pending rows are excluded from every public read), pushing the REAL wine
 *   onto `-2`.
 * - Create, or the save that PROMOTES a pending row — which is exactly when the
 *   wine first deserves a public URL. pre-validate has already flipped the flag
 *   by the time the save hook runs, so isModified is how promotion is spotted.
 * - A slugless row that is neither new nor promoting is left alone: backfilling
 *   belongs to scripts/archive/migrate-wine-slugs.js, not to whatever write
 *   happens to touch it next.
 */
wineDefinitionSchema.statics.shouldAssignSlug = function (doc) {
  if (doc.slug) return false;
  if (doc.pendingIdentity === true) return false;
  return Boolean(doc.isNew || doc.isModified('pendingIdentity'));
};

/** How many superseded slugs one wine keeps alive. */
const PREVIOUS_SLUG_LIMIT = 10;

/**
 * Bound previousSlugs — keeping the ORIGINAL slug whatever else is dropped.
 *
 * The hole a plain `.slice(-LIMIT)` leaves: a dropped slug becomes
 * invisible to findFreeSlug, so the 11th rename FREES the wine's first URL for
 * another wine to mint — and that URL is the one with the most external life
 * (search index, bookmarks, backlinks, the /wines/<slug> a user copied a year
 * ago). Losing the newest superseded slug costs an internal redirect; losing
 * the oldest hands someone else's wine an address the internet still points at
 * this one.
 *
 * So index 0 is pinned and the bound is spent on the most recent LIMIT-1.
 *
 * RESIDUAL, stated rather than hidden: a wine renamed more than 10 times still
 * drops slugs from the MIDDLE of its history, and those are reclaimable as
 * described above. Closing that needs storage this schema does not have (a
 * global retired-slug collection); 10+ renames of one registry row is a
 * curation problem before it is a routing one.
 */
const boundPreviousSlugs = (list) => {
  if (list.length <= PREVIOUS_SLUG_LIMIT) return list;
  return [list[0], ...list.slice(-(PREVIOUS_SLUG_LIMIT - 1))];
};

/**
 * The filter for "the wine at this URL segment" — the CURRENT slug or any
 * superseded one. Every :idOrSlug lookup uses it (routes/wines.js public
 * detail / community-prices / discussions, routes/og/wine.js) so a rename cannot
 * 404 a link from one surface while another still resolves it.
 *
 * Returns a bare `$or`, which callers spread alongside their own scalar
 * conditions (`{ ...WineDefinition.slugFilter(s), nonWine: { $ne: true } }`) —
 * implicit AND. A caller that already has its own `$or` must merge with `$and`;
 * none currently does.
 */
wineDefinitionSchema.statics.slugFilter = function (slug) {
  const s = String(slug).toLowerCase();
  return { $or: [{ slug: s }, { previousSlugs: s }] };
};

/**
 * First free slug for `base`, disambiguating with -2, -3, … as the
 * findOrCreateWine flow and the backfill migration do.
 *
 * "Free" includes SUPERSEDED slugs (previousSlugs) on purpose: handing a new
 * wine a URL that an older wine still answers to would make one link resolve to
 * two different wines, which is worse than the collision the -2 suffix exists
 * to avoid.
 *
 * Every numbered candidate is checked, the last one included: assigning an
 * unchecked one could put a known-colliding slug against a unique index — a
 * write failure at the very end of a bottle add. When all 98 suffixes are
 * taken, a random 8-hex suffix ends it in one step; that one is not checked,
 * as a collision there is vanishingly unlikely.
 */
wineDefinitionSchema.statics.findFreeSlug = async function (base) {
  const taken = async (slug) =>
    Boolean(await this.findOne(this.slugFilter(slug)).select('_id').lean());
  let candidate = base;
  for (let i = 2; i < 100; i++) {
    if (!await taken(candidate)) return candidate;
    candidate = `${base}-${i}`;
  }
  if (!await taken(candidate)) return candidate;
  return `${base}-${crypto.randomBytes(4).toString('hex')}`;
};

/**
 * Does a RENAME make this document's slug wrong?
 *
 * A slug that states a name the wine does not have (a misread name, corrected
 * later) is a second wrong record.
 *
 * Narrow on purpose — this must fire on a real identity change and nothing else:
 *   - only when a slug already exists (assignment is shouldAssignSlug's job)
 *     and the doc is not new;
 *   - only when `name`, `producer` or `labelSweetness` was modified. Producer
 *     matters just as much as name: the slug is derived from BOTH, and a
 *     re-attribution must not leave the wrong winery in the URL itself. A
 *     producer RESPELLING that folds to the same slug is caught by the base
 *     comparison below and never churns;
 *   - only when the slug would actually CHANGE. The current slug may be a
 *     disambiguated form of the same base ("cloudy-bay-2"), which is still the
 *     right slug for this name and must not be regenerated into "-3" on every
 *     unrelated save;
 *   - never for a pending row: it has no public URL to keep correct.
 */
wineDefinitionSchema.statics.shouldRegenerateSlug = function (doc) {
  if (!doc.slug || doc.isNew) return false;
  if (doc.pendingIdentity === true) return false;
  if (!doc.isModified('name') && !doc.isModified('producer') && !doc.isModified('labelSweetness')) return false;
  // The slug is built from the DISPLAY name — name plus the label sweetness
  // term (resolved into $locals by the pre-validate hook) — so a word moving
  // from the name into the field leaves the URL exactly where it was.
  const base = generateWineSlug(doc.name, doc.producer, doc.$locals.sweetnessSpellings || doc.$locals.sweetnessName || null);
  if (!base || doc.slug === base) return false;
  if (doc.slug.startsWith(`${base}-`)) {
    // …but only a DISAMBIGUATOR counts as "the same base" — "-2" or the random
    // hex tail. "coeur-de-roi-premier-cru" is a different slug, not a suffix.
    const tail = doc.slug.slice(base.length + 1);
    if (/^(\d{1,3}|[0-9a-f]{8})$/.test(tail)) return false;
  }
  return true;
};

// Assign the slug when the rules above say this save earns one, or REGENERATE
// it on a rename — keeping the outgoing slug alive in previousSlugs, which
// every :idOrSlug lookup resolves. Regeneration is checked first: a doc that
// has a slug can only ever be in that branch.
wineDefinitionSchema.pre('save', async function(next) {
  if (this.constructor.shouldRegenerateSlug(this)) {
    const outgoing = this.slug;
    const base = generateWineSlug(this.name, this.producer, this.$locals.sweetnessSpellings || this.$locals.sweetnessName || null);
    this.slug = await this.constructor.findFreeSlug(base);
    const kept = (this.previousSlugs || []).filter((s) => s !== outgoing && s !== this.slug);
    // Oldest first, newest-kept last, bounded — and the ORIGINAL slug survives
    // the bound whatever else is dropped (see boundPreviousSlugs).
    this.previousSlugs = boundPreviousSlugs([...kept, outgoing]);
    return next();
  }
  if (!this.constructor.shouldAssignSlug(this)) return next();
  const base = generateWineSlug(this.name, this.producer, this.$locals.sweetnessSpellings || this.$locals.sweetnessName || null);
  if (!base) return next();
  this.slug = await this.constructor.findFreeSlug(base);
  next();
});

/**
 * Did the pre-validate hook PROMOTE this document on this pass?
 *
 * A static rather than an inline condition, for the reason shouldAssignSlug is
 * one: a rule nobody can see fire is a rule nobody can test. This one is only
 * readable between validate() and the end of save(), which is exactly the
 * window the post-save hook runs in.
 */
wineDefinitionSchema.statics.promotedOnThisSave = function (doc) {
  return Boolean(doc && doc.$locals && doc.$locals.promotedFromPending === true);
};

/**
 * The one thing a pending→promoted transition must do on EVERY write path:
 * start the label scan's retention clock.
 *
 * A hook, not a line in each route, because any save() that completes the
 * identity promotes (the pre-validate hook above clears pendingIdentity),
 * whether or not its caller remembers the follow-through. Without the stamp
 * the scan would become
 * UNREADABLE (curation access is gated on pending-or-within-grace) and
 * UNSWEEPABLE (the expiry job excludes retainUntil: null) — the file kept
 * forever with no purpose and no way to read it, the exact state the 7-day
 * window exists to end.
 *
 * Only the STAMP (and the background barcode learning below) lives here. The
 * rest of the follow-through (search index, embeddings, enrichment, maturity
 * seeding, IndexNow) stays in services/pendingWineOps.runPromotionFollowThrough:
 * those are curation-queue side effects with their own budget and failure
 * semantics, and a model hook is the wrong place to fan them out. Every route
 * that can promote calls it after its save: the curator's fix, draft publish,
 * the admin PUT (routes/admin/wines.js) and POST /:id/strip-producer
 * (routes/admin/wineQualityQueues.js).
 *
 * Non-fatal by construction: stampPromotedScanRetention swallows its own
 * errors, and the flag is cleared first so a re-save cannot re-run it.
 */
wineDefinitionSchema.post('save', async function (doc) {
  if (!doc.constructor.promotedOnThisSave(doc)) return;
  doc.$locals.promotedFromPending = false;
  const { stampPromotedScanRetention } = require('../services/labelScanAccess');
  await stampPromotedScanRetention(doc);
  // Registry content now: the barcodes on its bottles can teach it.
  require('../services/barcodeRegistry').learnWineBarcodesSoon(doc._id, { via: 'promoted' });
});

// A curator who deferred this wine's row in the maturity queue wrote why the
// record AS IT STOOD could not be settled. An edit of what the wine is makes
// the row worth another look. A hook, so no write path can forget it.
wineDefinitionSchema.post('save', async function (doc) {
  if (!doc.$locals?.recordEdited) return;
  doc.$locals.recordEdited = false;
  await require('../services/maturityOps').releaseDeferred([doc._id]);
});

// A wine loaded by a read that ASKED for its sweetness style ('+sweetnessStyle',
// or the field in an inclusive or a populate select) answers null for a row
// with no style stored; a read that did not ask, and a new wine, carry no
// key. Set on the raw row before init, so the document is not modified by it
// and a save writes nothing for it.
wineDefinitionSchema.pre('init', function (raw) {
  if (raw && typeof raw === 'object' && raw.sweetnessStyle === undefined && this.isSelected('sweetnessStyle')) raw.sweetnessStyle = null;
});

// A style whose term row is gone populates as null. Put the stored id back
// before validating, so a save of that wine does not fail on the style it
// never touched; reads already leave such a style out.
wineDefinitionSchema.pre('validate', function () {
  if (this.sweetnessStyle && this.sweetnessStyle.term == null && this.populated('sweetnessStyle.term')) {
    this.depopulate('sweetnessStyle.term');
  }
});

// A wine document sent as it is (res.json) carries its sweetness style in the
// outgoing shape, or no key when this read cannot vouch for it (its term not
// populated, or gone): utils/sweetnessStyle styleShape, pure, so the answer
// never depends on a cache. On the wine, not on the style's sub-schema: a
// sub-schema transform that drops the value makes Mongoose throw. toObject()
// keeps the stored shape for code inside the server.
// The same send carries a translated profile copy only while it is fresh
// (utils/profileLanguage): a bottle answer must not show a copy in a
// language no longer set.
wineDefinitionSchema.set('toJSON', {
  transform(doc, ret) {
    if (ret && Object.prototype.hasOwnProperty.call(ret, 'sweetnessStyle')) {
      const out = styleShape(ret.sweetnessStyle);
      if (out.state === 'unresolved') delete ret.sweetnessStyle;
      else ret.sweetnessStyle = out.state === 'shaped' ? out.value : null;
    }
    if (ret) dropStaleLocalized(ret.aiProfile);
    return ret;
  },
});

const WineDefinition = mongoose.model('WineDefinition', wineDefinitionSchema);
WineDefinition.SWEETNESS_STYLE_SOURCES = SWEETNESS_STYLE_SOURCES;

module.exports = WineDefinition;
