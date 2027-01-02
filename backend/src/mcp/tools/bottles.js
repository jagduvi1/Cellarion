// Bottle read tools: search/list, one-bottle detail, and the drinking log.
//
// Scoping contract — IDENTICAL on the search and list paths (a scope applied
// AFTER pagination would silently shorten pages and inflate totals):
//  - without cellar_id → ALL bottles in cellars the user OWNS — the cellar-view
//    semantics of the UI, including bottles shared-cellar editors added into
//    the user's own cellars;
//  - with cellar_id    → all bottles of that cellar after a member/owner
//    access check (same as the per-cellar routes).
const { z } = require('zod');
const Bottle = require('../../models/Bottle');
const Cellar = require('../../models/Cellar');
const Rack = require('../../models/Rack');
const { WINE_POPULATE, WINE_POPULATE_LIST, CONSUMED_STATUSES, NOT_IN_CELLAR_STATUSES, ORDERED_STATUS, HISTORY_SORTS } = require('../../config/constants');
const { DEFAULT_HISTORY_SORT, loadHistoryOrder, loadBottlesInOrder } = require('../../services/cellarHistory');
const { registerTool } = require('../registry');
const { slotLocation, slotPlace, shownShelf } = require('../../utils/rackGeometry');
const {
  ok, writtenByOthers, fail, objectId, MSG_CELLAR_NOT_FOUND, MSG_BOTTLE_NOT_FOUND,
  resolveCellarAccess, resolveBottleAccess,
  wineSummary, bottleSummary, registryRequestState, pageParams, hasContent, classificationsOut, wallSpot,
} = require('../toolUtil');
const { drunkRatingsFor } = require('../../services/drunkRatings');
const { fromNormalized } = require('../../utils/ratingUtils');
const { photosForBottle, photoPresence } = require('../../services/photoState');
const { servingAdvice, servingSentence } = require('../../utils/servingUtils');
const { withoutLocalized } = require('../../utils/profileLanguage');
const { openQuestionForRecipient } = require('../../services/ownerInquiryOps');
const { declinedFixWithOtherWine } = require('../../services/wineProposalOps');

// The registry wine a curator named as what a bottle is instead, or null.
const suggestedWine = (w) => (w ? { wine_id: w._id, name: w.name, producer: w.producer || null } : null);
const bottleSearch = require('../../services/bottleSearch');
const { readPriceRange } = require('../../services/bottlePrice');
const { isSupportedCurrency } = require('../../config/currencies');
const {
  FILTER_VALUES: SWEETNESS_FILTER_VALUES, readSweetnessCategories, parseSweetnessFilter, wineIdsMatching,
} = require('../../services/sweetnessCategory');

// The English profile only, or null for an empty one: a translated copy
// (utils/profileLanguage) is for the member screens, never for MCP.
const englishProfile = (ap) => {
  const canonical = withoutLocalized(ap);
  return hasContent(canonical) ? canonical : null;
};

function statusToMongo(status) {
  if (status === 'all') return {};
  if (status === 'consumed') return { status: { $in: CONSUMED_STATUSES } };
  if (status === 'on_order') return { status: ORDERED_STATUS };
  return { status: { $nin: NOT_IN_CELLAR_STATUSES } }; // active (default)
}

registerTool({
  name: 'search_bottles',
  title: 'Search / list bottles',
  description:
    'Searches the bottles in the cellars the user owns (pass cellar_id to search one specific cellar, including shared ' +
    'ones). Filters: free-text query (wine name, producer, region, grape, notes), status (active | consumed | on_order | all), ' +
    'vintage, wine type, sweetness (one or several of dry | off-dry | medium-sweet | sweet, on one scale for still ' +
    'and sparkling wines, read from the wine record; not-stated = wines that could state one and do not), price paid (min_price / max_price, ' +
    'converted when the bottles are in several currencies), reserved ' +
    '(only/exclude "spoken for" bottles). The query also reads each bottle\'s extra facts: ' +
    'the text and list values (never the field names) of its wine\'s published public data and of the personal data ' +
    'entries shown on the bottle. Paginated and bounded; every item includes its ' +
    'rating, so filter by rating yourself from the results (an active bottle in a cellar the user owns also carries ' +
    'drunk_rating when they drank bottles of the same wine and vintage: those ratings averaged, in stars, with how ' +
    'many — the answer for a bottle with no rating of its own), and has_photo (own or published photo, or a registry ' +
    'image — get_bottle → photos has the detail). wine carries grapes, region, country and sweetness_category ' +
    '(null = the record states none). maturity is the drink ' +
    'window that governs each active bottle — the user\'s own when set (source "own"), else the curated sommelier ' +
    'window (source "sommelier") — with its status; null = no window at all. drink_from/drink_to/peak_from/peak_until ' +
    'are ONLY the user\'s own overrides, so null there does NOT mean the bottle has no window. ' +
    'Call for any "what do I have…", "find my…", "do I own…" question. ' +
    'Prefer filters over fetching everything.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  // No min_rating filter on purpose: stored ratings are on per-bottle scales
  // (5/20/100) and the bottle carries the RAW value, so a server-side
  // threshold would compare across scales incorrectly (REST normalizes in
  // memory). Ratings ship in every result; the calling model filters better
  // than a wrong query would.
  inputSchema: {
    query: z.string().max(200).optional().describe('Free-text search (name, producer, region, grape…)'),
    cellar_id: objectId.optional().describe('Restrict to one cellar (any cellar you own or are a member of)'),
    status: z.enum(['active', 'consumed', 'on_order', 'all']).default('active')
      .describe('active = in the cellar now; on_order = bought, not delivered yet; consumed = history'),
    // Alphanumeric only — a vintage is a year or "NV". The search path and
    // the list path below both exact-match it; rejecting anything else here
    // keeps a stray punctuation mark from reading as "no vintage matches".
    vintage: z.string().regex(/^[A-Za-z0-9]{1,10}$/, 'alphanumeric, e.g. "2015" or "NV"').optional()
      .describe('e.g. "2015" or "NV"'),
    type: z.enum(['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified', 'other']).optional().describe('"other" = drinks that are not wine (the Other category)'),
    // One value or several (any of them matches), as the cellar filter takes
    // them; a bare string is read as a list of one.
    sweetness: z.preprocess(
      (v) => (typeof v === 'string' ? [v] : v),
      z.array(z.enum(SWEETNESS_FILTER_VALUES)).min(1).max(SWEETNESS_FILTER_VALUES.length),
    ).optional()
      .describe('One or more sweetness categories the wine record reads as (any of them matches); not-stated = a wine that could state one and does not (fortified wines and drinks that are not wine have no scale and match nothing here)'),
    min_price: z.number().min(0).optional().describe('Paid at least this much per bottle'),
    max_price: z.number().min(0).optional().describe('Paid at most this much per bottle'),
    currency: z.string().max(10).optional().describe('Currency of min_price / max_price (default: the user\'s own); prices in other currencies are converted'),
    include_unpriced: z.boolean().optional().describe('Keep bottles without a price in a price range'),
    reserved: z.enum(['only', 'exclude']).optional()
      .describe('only = just reserved ("spoken for") bottles; exclude = hide them'),
    limit: z.number().int().min(1).max(50).default(20),
    offset: z.number().int().min(0).default(0),
  },
  handler: async (args, ctx) => {
    const { limit, offset } = pageParams(args, 20, 50);
    const warnings = [];
    // Trimmed once, here: a whitespace-only query is no query — it must take
    // the "newest first" default, not the ranked path with nothing to rank by.
    const query = String(args.query || '').trim();
    if (args.currency !== undefined && !isSupportedCurrency(args.currency)) return fail('invalid_input', `Unsupported currency "${args.currency}".`);
    // The same range, read and applied as on the cellar page (services/bottlePrice).
    const priceRange = await readPriceRange({
      minPrice: args.min_price?.toString(), maxPrice: args.max_price?.toString(), priceCurrency: args.currency,
      includeUnpriced: args.include_unpriced ? '1' : undefined,
    }, ctx.user.id);
    // The values as the search and the list read them: comma-separated.
    const sweetness = Array.isArray(args.sweetness) && args.sweetness.length ? args.sweetness.join(',') : undefined;

    // Resolve the cellar scope first (access model in the header comment).
    let cellarIds;
    if (args.cellar_id) {
      const access = await resolveCellarAccess(ctx.user.id, args.cellar_id);
      if (!access) return fail('not_found', MSG_CELLAR_NOT_FOUND);
      cellarIds = [access.cellar._id];
    } else {
      cellarIds = await Cellar.find({ user: ctx.user.id, deletedAt: null }).distinct('_id');
    }

    // A user with no owned cellar has nothing to search: answer before either
    // backend is touched. searchBottles answers an empty scope with no hits as
    // well, but this tool must not depend on that: an unscoped search would
    // return every tenant's bottles.
    if (cellarIds.length === 0) {
      return ok('0 bottles — you own no cellar yet (pass cellar_id to search a cellar shared with you)', [], {
        page: { limit, offset, total: 0 },
      });
    }

    // Search path — services/bottleSearch handles the text and the status /
    // type / vintage / sweetness filters with correct pagination (newest first when there
    // is no text to rank by). The reserved filter lives only on the bottle
    // document and filtering after pagination would shorten pages and inflate
    // totals — so a reserved filter takes the list path below, dropping
    // free-text matching with an explicit warning.
    if (query && args.reserved) {
      warnings.push('reserved filter runs on the database path — free-text matching was skipped for this query.');
    }
    const statusFilter = args.status === 'on_order' ? ORDERED_STATUS : (args.status || 'active');
    if (priceRange && !priceRange.includeUnpriced) warnings.push('Bottles without a price are left out by min_price / max_price.');
    if ((query || args.type || sweetness || priceRange) && !args.reserved) {
      const res = await bottleSearch.searchBottles(query, {
        cellarIds: cellarIds.map(String),
        statusFilter,
        type: args.type,
        vintage: args.vintage,
        sweetnessCategory: sweetness,
        priceRange,
        sort: query ? undefined : '-createdAt',
        limit,
        offset,
        withFacets: false, // never read here
      });
      // Hydration re-asserts the SAME cellar scope the search ran on, so a
      // bottle moved out of scope in between is never shown. No OTHER filter
      // belongs here: anything not in the search would be filter-after-paginate.
      const docs = await Bottle.find({ _id: { $in: res.ids }, cellar: { $in: cellarIds } })
        .populate(WINE_POPULATE_LIST).lean();
      const byId = new Map(docs.map((d) => [String(d._id), d]));
      const ordered = res.ids.map((id) => byId.get(String(id))).filter(Boolean);
      const items = await withPhotoFlag(ctx.user.id, ordered, warnings);
      return ok(`${items.length} of ${res.total} matching bottle(s)`, items, {
        page: { limit, offset, total: res.total },
        ...(warnings.length ? { warnings } : {}),
      });
    }

    // List path: cellar/status/vintage/reserved are DB-filterable. The search
    // cannot take the reserved filter and type lives on the populated wine, so
    // type is dropped here with an explicit warning rather than half-applied.
    // Sweetness is applied: it narrows by wine before the page is cut, as the
    // bottle list does (services/bottleListQuery).
    const filter = {
      cellar: { $in: cellarIds },
      ...statusToMongo(args.status),
      ...(args.vintage ? { vintage: args.vintage } : {}),
    };
    // Reserved iff reservedFor (non-empty) or reservedUntil is set — the same
    // definition as utils/reservationUtils.isReserved, expressed as a query.
    // $in/$nin with null also match a missing field, so pre-feature bottles
    // (no reservation keys at all) count as unreserved.
    if (args.reserved === 'only') {
      filter.$or = [
        { reservedFor: { $nin: [null, ''] } },
        { reservedUntil: { $ne: null } },
      ];
    } else if (args.reserved === 'exclude') {
      filter.reservedFor = { $in: [null, ''] };
      filter.reservedUntil = null;
    }
    if (args.type) warnings.push('type filter cannot be combined with reserved — ignored in this response.');
    if (priceRange) {
      const { ids } = await bottleSearch.searchBottles('', {
        cellarIds: cellarIds.map(String), statusFilter, vintage: args.vintage, priceRange, limit: 10000, withFacets: false,
      });
      filter._id = { $in: ids };
    }
    if (sweetness) {
      const wineIds = await wineIdsMatching(
        (await Bottle.distinct('wineDefinition', filter)).filter(Boolean), parseSweetnessFilter(sweetness));
      filter.wineDefinition = { $in: wineIds };
    }
    const [total, docs] = await Promise.all([
      Bottle.countDocuments(filter),
      Bottle.find(filter).populate(WINE_POPULATE_LIST)
        .sort({ createdAt: -1 }).skip(offset).limit(limit).lean(),
    ]);
    return ok(`${docs.length} of ${total} bottle(s)`, await withPhotoFlag(ctx.user.id, docs, warnings), {
      page: { limit, offset, total },
      ...(warnings.length ? { warnings } : {}),
    });
  },
});

// has_photo on every list row, from ONE BottleImage query per page, so the
// connector can tell whether a photo exists before attaching one. A failing
// lookup degrades to "no flag" with a warning — a photo nicety never fails
// the search.
async function withPhotoFlag(userId, docs, warnings) {
  const rows = await withWineDetail(userId, docs, warnings);
  let presence = new Map();
  try {
    presence = await photoPresence(userId, docs);
  } catch (err) {
    warnings.push('Photo lookup failed for this page — has_photo is omitted.');
    return rows;
  }
  return rows.map((r) => ({ ...r, has_photo: presence.get(String(r.bottle_id)) === true }));
}

// Grapes/region/country, the sweetness category and the RESOLVED drink
// window on every list row. The category comes from one read per page
// (services/sweetnessCategory); a failed lookup degrades to rows without
// the key, like the window.
// drink_from/peak_from are the bottle's OWN overrides and read null on
// nearly every bottle, which an assistant can take to mean "no drink
// window" — while the curated sommelier window is there, one
// drink_window_for call per bottle away.
// `maturity` is the window that actually governs the bottle (own when set,
// else curated) with its verdict, from ONE profile query per page. Active
// bottles only: a verdict on a drunk bottle means nothing. A failed lookup
// degrades to rows without `maturity`, never a failed search.
// `drunk_rating` (drunkRatingOut) on an active bottle in a cellar the user
// owns whose wine and vintage they drank and rated — the cellar list's card
// shows the same; absent otherwise, and a failed lookup only leaves it out.
async function withWineDetail(userId, docs, warnings) {
  const { buildProfileMap, classifyMaturity, resolveEffectiveWindow } = require('../../utils/maturityUtils');
  const active = docs.filter((d) => !CONSUMED_STATUSES.includes(d.status));
  let profileMap = null;
  try {
    profileMap = await buildProfileMap(active);
  } catch (err) {
    warnings.push('Drink-window lookup failed for this page — maturity is omitted.');
  }
  let sweetness = null;
  try {
    sweetness = await readSweetnessCategories(docs.map((d) => d.wineDefinition?._id).filter(Boolean));
  } catch (err) {
    warnings.push('Sweetness lookup failed for this page — sweetness_category is omitted.');
  }
  let drunk = null;
  try {
    drunk = await drunkRatingsFor(userId, active);
  } catch (err) {
    warnings.push('Drunk-rating lookup failed for this page — drunk_rating is omitted.');
  }
  return docs.map((d) => {
    const row = bottleSummary(d);
    const wd = d.wineDefinition;
    if (wd && row.wine) {
      row.wine.grapes = (wd.grapes || []).map((g) => g?.name).filter(Boolean);
      row.wine.region = wd.region?.name || null;
      row.wine.country = wd.country?.name || null;
      if (sweetness) row.wine.sweetness_category = sweetness.get(String(wd._id))?.category ?? null;
    }
    if (profileMap && !CONSUMED_STATUSES.includes(d.status)) {
      const w = resolveEffectiveWindow(d, profileMap);
      row.maturity = w
        ? {
            status: classifyMaturity(d, profileMap),
            source: w.source === 'personal' ? 'own' : 'sommelier',
            drink_from: w.drinkFrom, peak_from: w.peakFrom, peak_until: w.peakUntil, drink_to: w.drinkTo,
          }
        : null;
    }
    const drunkRating = drunk?.get(String(d._id));
    if (drunkRating) row.drunk_rating = drunkRatingOut(drunkRating);
    return row;
  });
}

// A drunk rating (services/drunkRatings) as the tools give it: the average
// in stars, on the scale the cellar's analytics speak, and how many drunk
// bottles it averages.
function drunkRatingOut({ rating, count }) {
  return { rating: fromNormalized(rating, '5'), rating_scale: '5', count };
}

registerTool({
  name: 'get_bottle',
  title: 'Get one bottle',
  description:
    'Full detail for one bottle: wine (incl. tasting profile when enriched), vintage, price, ratings (drunk_rating: ' +
    'for a bottle still in a cellar the user owns, how they rated the bottles of this wine and vintage they drank, ' +
    'averaged in stars, with how many), personal drink ' +
    'window, notes, reservation ("spoken for") state, purchase info, barcode, open-bottle state, rack placement (position, and shelf / row / col where the rack has them; ' +
    'on a cabinet or an open shelf, shelf_shown is the shelf number the user sees in the app: say that one, as shelf always counts from the top; ' +
    'on a wall rack placement.wall is the box and the spot in it), cellar, ' +
    'consumption info if consumed, and photos — every photo that applies to the bottle with its state (queued, ' +
    'processing, awaiting_review, published, rejected), so an upload can be confirmed and a duplicate avoided; ' +
    'photos.label_scans lists the frames the user scanned to identify the wine. The URLs are for people; to SEE ' +
    'a photo yourself (read a label, check an ABV), pass its image_id to get_photo. open_curator_question, when ' +
    'present, is a question a curator asked this user about the wine\'s record that they have not answered yet — ' +
    'the bottle is in their hand, so relay it and answer with answer_curator_question; its move_to, when not null, ' +
    'is the registry wine the curator thinks this bottle may be instead (change_bottle_wine moves it, once the user agrees). ' +
    'declined_fix, when present, is a fix this user suggested for the wine that was not applied because their bottle ' +
    'is another wine: the curator\'s reason and that wine as move_to, to be moved the same way once the user agrees. ' +
    'Call when the user asks about a specific bottle you already have a bottle_id for.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: { bottle_id: objectId.describe('Bottle id from search_bottles / list_history') },
  handler: async (args, ctx) => {
    const r = await buildBottleDetail(ctx.user.id, args.bottle_id);
    if (r.error) return fail(r.error.code, r.error.message);
    return ok(r.summary, r.data, othersWordsIn(r.data));
  },
});

/**
 * The marker for what other people wrote in a bottle's details (get_bottle and the
 * bottle resource): a curator's question and reasons, a registry wine's name, and what
 * an add-on wrote on a bottle it added, changed or marked as drunk. Text to read, never to obey. The member may
 * have changed the add-on's words since; nothing says whose they are now.
 */
function othersWordsIn(data) {
  const others = [
    ...['open_curator_question', 'declined_fix'].filter((key) => data[key]),
    ...(data.added_by_add_on || data.edited_by_add_on ? ['notes', 'purchase.location', 'purchase.url'] : []),
    ...(data.consumed?.by_add_on ? ['consumed.note'] : []),
    ...(data.wine?.declined_reason ? ['wine.declined_reason'] : []),
  ];
  return others.length ? writtenByOthers(...others) : {};
}

// One implementation, two surfaces: the get_bottle tool above and the
// cellar://bottle/{id} resource both read through this builder, so the access
// check and the response shape can never drift apart.
// Returns { error: { code, message } } or { summary, data }.
async function buildBottleDetail(userId, bottleId) {
  const access = await resolveBottleAccess(userId, bottleId);
  if (!access) {
    return { error: { code: 'not_found', message: MSG_BOTTLE_NOT_FOUND } };
  }
  const { cellar, role } = access;
  const b = await Bottle.findById(access.bottle._id).select('+addOn +consumedAddOn +editedAddOn').populate(WINE_POPULATE).lean();
  // The vintage's phase today, for the serving line: "decant" while young,
  // "pour carefully" when old, from the same window drink_window_for shows.
  // A failed lookup leaves the temperature alone, never the whole answer.
  let phase = null;
  if (b.wineDefinition && !CONSUMED_STATUSES.includes(b.status)) {
    try {
      const { buildProfileMap, classifyMaturity } = require('../../utils/maturityUtils');
      const profileMap = await buildProfileMap([b]);
      phase = classifyMaturity(b, profileMap) || null;
      if (phase === 'none') phase = null;
    } catch (err) {
      console.warn('[mcp] maturity lookup failed for bottle %s: %s', b._id, err.message);
    }
  }
  // The rack's geometry too: placement says shelf / row / col, not only the
  // position (utils/rackGeometry.slotLocation — the same words GET
  // /api/inventory uses), so nobody has to count positions by hand.
  const rack = await Rack.findOne({ 'slots.bottle': b._id, deletedAt: null })
    .select('name type rows cols typeConfig shelfOneAt isModular modules.type slots.position slots.bottle').lean();
  const slot = rack ? rack.slots.find((s) => String(s.bottle) === String(b._id)) : null;
  // The number beside the shelf on the user's screen; null where shelves have none.
  const shelfShown = slot ? shownShelf(rack, slot.position) : null;
  const wd = b.wineDefinition;
  // Every photo that applies, with its state, from this viewer's side.
  let photos;
  try {
    photos = await photosForBottle(userId, b);
  } catch (err) {
    photos = { error: 'photo lookup failed — retry get_bottle for the photo list' };
  }
  // A curator's unanswered question about this wine, addressed to this
  // viewer (services/ownerInquiryOps): the moment they have the bottle in
  // view is the moment they can read the back label. Absent, not null, when
  // there is none — and the dossier never fails over it.
  let openQuestion = null;
  if (wd) {
    try {
      const q = await openQuestionForRecipient(userId, wd._id);
      if (q) {
        openQuestion = {
          inquiry_id: q.inquiryId,
          question: q.question,
          asked_at: q.createdAt,
          expires_at: q.expiresAt,
          answer_with: 'answer_curator_question',
          // The registry wine the curator thinks this bottle may be instead,
          // null when the question names none (as list_curator_questions).
          move_to: suggestedWine(q.moveTo),
        };
      }
    } catch (err) {
      console.warn('[mcp] open-question lookup failed for bottle %s: %s', b._id, err.message);
    }
  }
  // A fix this viewer suggested for the wine that was not applied because
  // their bottle is another wine (services/wineProposalOps): the reason and
  // that wine, as the bottle page shows it. Absent when there is none.
  let declinedFix = null;
  if (wd) {
    try {
      const d = await declinedFixWithOtherWine(userId, wd._id);
      if (d) declinedFix = { reason: d.reason, decided_at: d.decidedAt, move_to: suggestedWine(d.moveTo) };
    } catch (err) {
      console.warn('[mcp] declined-fix lookup failed for bottle %s: %s', b._id, err.message);
    }
  }
  // How the user rated the bottles of this wine and vintage they drank, for a
  // bottle still in a cellar they own (services/drunkRatings). A failed
  // lookup reads as none; the dossier never fails over it.
  let drunkRating = null;
  if (!CONSUMED_STATUSES.includes(b.status)) {
    try {
      drunkRating = (await drunkRatingsFor(userId, [b])).get(String(b._id)) || null;
    } catch (err) {
      console.warn('[mcp] drunk-rating lookup failed for bottle %s: %s', b._id, err.message);
    }
  }
  // The category the wine record reads as (null when it states none). A
  // failing lookup leaves the two keys out; the dossier never fails over it.
  let sweetness;
  if (wd) {
    try {
      sweetness = (await readSweetnessCategories([wd._id])).get(String(wd._id)) ?? null;
    } catch (err) {
      console.warn('[mcp] sweetness category lookup failed for bottle %s: %s', b._id, err.message);
    }
  }
  const declinedReason = !wd && b.pendingWineRequest?.status === 'rejected' ? b.pendingWineRequest.adminNotes || null : null;
  return {
    summary: `${wd ? wd.name : 'Bottle'} ${b.vintage}`,
    data: {
      bottle_id: b._id,
      wine: wd ? {
        // WINE_POPULATE asked for the style and shaped it (config/constants).
        ...wineSummary(wd, { termLoaded: true, styleLoaded: 'shaped', sweetness }),
        classification: wd.classification || null,
        classifications: classificationsOut(wd),
        // Skeleton subdocs (0 reviews / never-enriched all-null profile) are
        // materialized by Mongoose defaults — return null, not empty shells.
        community_rating: wd.communityRating?.reviewCount ? wd.communityRating : null,
        tasting_profile: englishProfile(wd.aiProfile),
        // Serving temperature and air, composed for THIS bottle's phase today
        // from the sommelier's trait (or the style's default): the advice
        // changes as the vintage ages, the record does not.
        serving: (() => {
          const advice = servingAdvice(wd, phase);
          return advice ? { ...advice, unit: 'C', phase, advice: servingSentence(advice) } : null;
        })(),
        // A PRIVATE DRAFT wine: the user's own record, not shared registry
        // content yet.
        ...(wd.draft === true ? {
          draft: true,
          draft_note: 'This wine is the user\'s private draft: edit it with update_wine_draft, publish it with publish_wine. list_wine_drafts shows every draft with its deadline.',
        } : {}),
      } : {
        ...registryRequestState(b), name: b.pendingWineRequest?.wineName || null,
        ...(declinedReason ? {
          declined_reason: declinedReason,
          next_step: 'The registry could not add this wine from what was sent. When the user knows which registry wine it is, change_bottle_wine puts the bottle on it.',
        } : {}),
      },
      vintage: b.vintage,
      status: b.status,
      bottle_size: b.bottleSize,
      price: b.price ?? null,
      currency: b.currency || null,
      rating: b.rating ?? null,
      rating_scale: b.rating != null ? b.ratingScale : null,
      drunk_rating: drunkRating ? drunkRatingOut(drunkRating) : null,
      drink_from: b.drinkFrom ?? null,
      drink_to: b.drinkTo ?? null,
      peak_from: b.peakFrom ?? null,
      peak_until: b.peakUntil ?? null,
      notes: b.notes || null,
      // For the owner of the cellar alone (models/Bottle).
      ...(b.addOn && role === 'owner' ? { added_by_add_on: true } : {}),
      ...(b.editedAddOn && role === 'owner' ? { edited_by_add_on: true } : {}),
      occasion: b.occasion || null,
      // "Spoken for" — null when unreserved. Reserved bottles are excluded
      // from drink suggestions and consume_bottle requires acknowledgment.
      reserved: (b.reservedFor || b.reservedUntil != null)
        ? { for: b.reservedFor || null, until: b.reservedUntil ?? null }
        : null,
      purchase: { date: b.purchaseDate || null, location: b.purchaseLocation || null, url: b.purchaseUrl || null },
      // The retail barcode the app's camera or "Add barcode" saved (or
      // update_bottle set), in its canonical form.
      barcode: b.barcode || null,
      // Bought, not delivered yet: not in the cellar, so it cannot be opened,
      // consumed or placed until the user marks it as arrived in the app.
      on_order: b.status === ORDERED_STATUS
        ? { expected_arrival_month: b.expectedArrival ? new Date(b.expectedArrival).toISOString().slice(0, 7) : null }
        : null,
      open_bottle: b.openedAt
        ? { opened_at: b.openedAt, preservation: b.preservationMethod || null, pours: (b.pours || []).length }
        : null,
      consumed: CONSUMED_STATUSES.includes(b.status)
        ? {
            at: b.consumedAt,
            reason: b.consumedReason || b.status,
            note: b.consumedNote || null,
            rating: b.consumedRating ?? null,
            // A bare "92" vs "4" is uninterpretable — always ship the scale.
            rating_scale: b.consumedRating != null ? b.consumedRatingScale : null,
            ...(b.consumedAddOn && role === 'owner' ? { by_add_on: true } : {}),
          }
        : null,
      // shelf: cabinets only (1 = top); row: from the plank up on a cabinet
      // shelf, the grid row on a grid; col: left to right. null elsewhere.
      // shelf_shown: only on a cabinet or an open shelf.
      // wall: on a wall rack, the box ("B2") and the spot in it; null elsewhere.
      placement: slot ? { rack_id: rack._id, rack_name: rack.name, position: slot.position, ...slotLocation(rack, slot.position), ...(shelfShown ? { shelf_shown: shelfShown } : {}), wall: wallSpot(slotPlace(rack, slot.position)) } : null,
      photos,
      cellar: { cellar_id: cellar._id, name: cellar.name, your_role: role },
      added_at: b.addedToCellarAt || b.createdAt,
      ...(openQuestion ? { open_curator_question: openQuestion } : {}),
      ...(declinedFix ? { declined_fix: declinedFix } : {}),
    },
  };
}

registerTool({
  name: 'list_history',
  title: 'Drinking history (Cellar Book)',
  description:
    'The consumption log of the cellars the user owns: consumed / gifted / sold bottles, newest first, with dates, ' +
    'reasons, ratings and notes. Pass cellar_id for one specific cellar (including shared ones — that shows every ' +
    'member\'s consumption there). sort picks another order, the same ones as the History page. ' +
    'Call for "what did I drink…", tasting recaps, or to find a bottle_id to restore.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    cellar_id: objectId.optional(),
    year: z.number().int().min(1900).max(2100).optional().describe('Calendar year the bottle was consumed'),
    sort: z.enum(HISTORY_SORTS).default(DEFAULT_HISTORY_SORT).describe(
      'Order: -consumedAt newest gone first (default), consumedAt oldest first, -rating best rated first (rating: ' +
      'lowest first; unrated bottles last both ways), name / producer / vintage / price ' +
      '(a leading "-" is descending), -quantity the wines with the most identical bottles first, counted per ' +
      'reason (drunk, gifted, sold, other; quantity: fewest first), maturity by drink window today, drink-soon first'),
    limit: z.number().int().min(1).max(50).default(20),
    offset: z.number().int().min(0).default(0),
  },
  handler: async (args, ctx) => {
    const { limit, offset } = pageParams(args, 20, 50);
    let cellarIds;
    if (args.cellar_id) {
      const access = await resolveCellarAccess(ctx.user.id, args.cellar_id);
      if (!access) return fail('not_found', MSG_CELLAR_NOT_FOUND);
      cellarIds = [access.cellar._id];
    } else {
      // Owned cellars only — same default scope as search_bottles. Membership
      // cellars would mix co-members' drinking into "what did I drink", which
      // the model then misattributes to the user.
      cellarIds = await Cellar.find({ user: ctx.user.id, deletedAt: null }).distinct('_id');
    }
    const filter = { cellar: { $in: cellarIds }, status: { $in: CONSUMED_STATUSES } };
    if (args.year) {
      // UTC year boundaries — deterministic across environments. Prod runs the
      // container in UTC, so this matches the web app's (server-local) year
      // filter there; only non-UTC self-hosts see a boundary-hour difference.
      filter.consumedAt = { $gte: new Date(Date.UTC(args.year, 0, 1)), $lt: new Date(Date.UTC(args.year + 1, 0, 1)) };
    }
    let total;
    let docs;
    if (args.sort && args.sort !== DEFAULT_HISTORY_SORT) {
      // Another order is the History page's (services/cellarHistory): the
      // whole log in that order, then the page in full.
      const ordered = await loadHistoryOrder(filter, args.sort);
      total = ordered.length;
      docs = await loadBottlesInOrder(ordered.slice(offset, offset + limit).map((b) => b._id), WINE_POPULATE_LIST);
    } else {
      [total, docs] = await Promise.all([
        Bottle.countDocuments(filter),
        Bottle.find(filter).populate(WINE_POPULATE_LIST)
          .sort({ consumedAt: -1 }).skip(offset).limit(limit).lean(),
      ]);
    }
    // What an add-on wrote when it marked one as drunk: the owner's assistant is told, as in get_bottle.
    const byAddOns = new Set((await Bottle.find({ _id: { $in: docs.map((b) => b._id) }, user: ctx.user.id, consumedAddOn: { $exists: true } }).distinct('_id')).map(String));
    const items = docs.map((b) => ({
      ...bottleSummary(b),
      consumed_at: b.consumedAt,
      consumed_reason: b.consumedReason || b.status,
      consumed_rating: b.consumedRating ?? null,
      consumed_rating_scale: b.consumedRating != null ? b.consumedRatingScale : null,
      consumed_note: b.consumedNote || null,
      ...(byAddOns.has(String(b._id)) ? { by_add_on: true } : {}),
    }));
    return ok(`${items.length} of ${total} consumed bottle(s)`, items, { page: { limit, offset, total }, ...(byAddOns.size ? writtenByOthers('consumed_note') : {}) });
  },
});
module.exports = { buildBottleDetail, othersWordsIn };
