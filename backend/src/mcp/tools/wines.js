// Shared wine-registry read tools. Privilege parity with REST: GET /api/wines
// caps non-admin searches at 10 results (USER_SEARCH_LIMIT) — the MCP tool
// enforces the same cap, so a token never out-privileges the web UI.
//
// services/search is required lazily (ESM meilisearch — see tools/index.js).
const { z } = require('zod');
const WineDefinition = require('../../models/WineDefinition');
const { registerTool } = require('../registry');
const { isValidId } = require('../../utils/validation');
const { ok, fail, wineSummary, hasContent, objectId, classificationsOut, proposalFieldName, sharedRegistryWineOut, SHARED_REGISTRY_NOTE } = require('../toolUtil');
const { logAction } = require('../actionLedger');
const { siteBaseUrl } = require('../../utils/siteUrl');
const { decorateGrapes } = require('../../utils/grapeDisplay');
const { publicProfileSummary } = require('../../services/registryTiering');
const { withoutLocalized } = require('../../utils/profileLanguage');
const { gateMcpRead, CAP_MESSAGE } = require('../../services/registryReadTracker');
const { absoluteImageUrl, isInlineImage } = require('../../services/photoState');
const { findOwnHiddenWineIds, isOwnHiddenWine } = require('../../services/ownHiddenWines');
const { readSweetnessCategories } = require('../../services/sweetnessCategory');
const registryBridge = require('../../services/registryBridge');
const { logger } = require('../../services/audit');

// A caller's own quarantined drink (services/ownHiddenWines): not in the
// shared registry, so it says so wherever it is returned.
const OWN_HIDDEN_NOTE = 'Not in the shared registry: a drink other than wine that only this user has. They can still '
  + 'add bottles of it — pass this wine_id to add_bottle.';
const WAITING_NOTE = 'Not in the shared registry yet: this user\'s new wine waits for a curator\'s check, and other '
  + 'members see it once it is checked. Their bottles of it work normally; more can be added with this wine_id.';

const REGISTRY_LIMIT = 10; // == USER_SEARCH_LIMIT in routes/wines.js

// Fields safe to expose: never normalizedKey / createdBy / productNumber*.
// `draft` is selected so get_wine can SAY a row is the caller's private draft
// (the query below already guarantees only the creator can reach one).
const SAFE_SELECT = 'name producer slug country region appellation classification classifications labelSweetness sweetnessStyle grapes type colour communityRating aiProfile lwin image imageCredit draft';
// Every registry read populates the same taxonomy rows (country, region, grapes, classification tiers, the label sweetness term).
const TAXONOMY_POPULATE = ['country', 'region', 'grapes', { path: 'classifications', select: 'name kind' }, { path: 'labelSweetness', select: 'name band scale regulated -_id' }, { path: 'sweetnessStyle.term', select: 'name band scale regulated' }];

// Registry reads on this surface are 'public' scope — served to any token and
// to the anonymous /api/mcp/public surface — so there is no caller identity to
// compare against a pending row's creator. The rule is therefore absolute here:
// pendingIdentity rows are not registry content until they are completed.
// (Pending rows are not in Meilisearch either; this covers the Mongo paths.)
const VISIBLE = { nonWine: { $ne: true }, pendingIdentity: { $ne: true } };
// Search never returns a canary (registry lockdown: a customer must not be
// able to find a wine that does not exist); get_wine by id still serves one,
// because a direct fetch is the path a copier walks.
const SEARCH_VISIBLE = { ...VISIBLE, canary: { $ne: true } };

registerTool({
  name: 'search_registry',
  title: 'Search the shared wine registry',
  description:
    'Searches Cellarion\'s shared wine database (vintage-neutral wines, community data) by name, producer, region or ' +
    'grape. Returns up to 10 matches. Call to identify a wine the user mentions, before recommending, or to check ' +
    'whether a wine exists in the registry. This searches ALL known wines — use search_bottles for what the user owns. ' +
    'A signed-in user\'s own drinks that are not wine (beer, cider, soft drinks — hidden from the shared registry) are ' +
    'listed first with only_in_your_cellar: true, so they can add more of them. On a self-hosted install connected to ' +
    'the shared registry, the registry\'s wines this install does not hold yet follow, with not_on_this_install: true ' +
    'and a registry_id: copy_registry_wine copies one in and gives its wine_id.',
  // 'public': registry data is public-site content (every wine has a public
  // URL) — served to ANY authenticated token and to the anonymous
  // /api/mcp/public surface.
  scope: 'public',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    query: z.string().min(2).max(200).describe('Wine name, producer, appellation or grape'),
  },
  handler: async (args, ctx) => {
    const searchService = require('../../services/search');
    let wines = [];
    let viaEngine = false;
    // The caller's own quarantined drinks first — never on the anonymous
    // surface, never anyone else's.
    let ownHidden = [];
    if (ctx?.user && !ctx.anonymous) {
      try {
        const ids = await findOwnHiddenWineIds(ctx.user.id, args.query);
        if (ids.length) {
          ownHidden = await WineDefinition.find({ _id: { $in: ids }, nonWine: true })
            .select(SAFE_SELECT).populate(TAXONOMY_POPULATE).lean();
        }
      } catch { /* the registry search still answers */ }
    }
    if (searchService.getIsAvailable()) {
      try {
        const res = await searchService.searchTyped(args.query, { limit: REGISTRY_LIMIT });
        const docs = await WineDefinition.find({ _id: { $in: res.ids }, ...SEARCH_VISIBLE })
          .select(SAFE_SELECT).populate(TAXONOMY_POPULATE).lean();
        const byId = new Map(docs.map((d) => [String(d._id), d]));
        wines = res.ids.map((id) => byId.get(String(id))).filter(Boolean);
        viaEngine = true;
      } catch { /* fall through to Mongo text search */ }
    }
    if (!viaEngine) {
      wines = await WineDefinition.find(
        { $text: { $search: args.query }, ...SEARCH_VISIBLE },
        { score: { $meta: 'textScore' } }
      )
        .select(SAFE_SELECT).sort({ score: { $meta: 'textScore' } })
        .limit(REGISTRY_LIMIT).populate(TAXONOMY_POPULATE).lean();
    }
    const data = [
      ...ownHidden.map((w) => ({ ...wineSummary(w, { termLoaded: true, styleLoaded: true }), only_in_your_cellar: true, note: OWN_HIDDEN_NOTE })),
      ...wines.map((w) => ({
        ...wineSummary(w, { termLoaded: true, styleLoaded: true }),
        classification: w.classification || null,
        classifications: classificationsOut(w),
        community_rating: w.communityRating?.reviewCount ? w.communityRating : null,
      })),
    ];
    // Self-hosted with the Registry Bridge: the shared registry's wines this
    // install does not hold yet, as the app's add-bottle search lists them
    // (GET /api/wines registryWines). Signed-in callers only: each search
    // spends one unit of this install's bridge quota.
    let shared = [];
    if (ctx?.user && !ctx.anonymous && registryBridge.isEnabled()) {
      shared = await registryBridge.registrySearch(args.query).catch((err) => {
        logger.warn({ err }, '[mcp] search_registry: the shared registry search failed');
        return [];
      });
      data.push(...shared.map((w) => ({ ...sharedRegistryWineOut(w), note: SHARED_REGISTRY_NOTE })));
    }
    const ownPart = ownHidden.length ? ` + ${ownHidden.length} of the user's own drink(s) not in the registry` : '';
    const sharedPart = shared.length ? ` + ${shared.length} from the shared registry, not on this install yet` : '';
    return ok(`${wines.length} registry match(es) (max ${REGISTRY_LIMIT})${ownPart}${sharedPart}`, data);
  },
});

registerTool({
  name: 'get_wine',
  title: 'Get one registry wine',
  description:
    'Full registry record for one wine: producer, region, appellation, classification, grapes, community rating, ' +
    'the AI tasting profile when the wine has been enriched (for signed-in callers with body, tannin, acidity and ' +
    'sweetness as words; where a wine is assessed more closely, bodyLevel, tanninLevel, acidityLevel and ' +
    'sweetnessLevel place each on five steps, 1 = light, low or dry to 5 = full, high or sweet; the level is the ' +
    'closer reading, so a wine called full may sit at 4), and the registry ' +
    'image (url + credit) when one is ' +
    'published — null means the wine has no public picture yet; to see the picture yourself, call get_photo with ' +
    'the wine_id. Vintage-neutral (bottles carry the vintage). For signed-in callers, pending_correction says ' +
    'whether a correction suggestion is awaiting review on this wine (one is allowed per wine, across all users), ' +
    'which fields it covers and whether it is the caller\'s own — check it before composing suggest_wine_correction. ' +
    'Call after search_registry when the user wants depth on a specific wine.',
  // 'public' — same rationale as search_registry: this is the public wine
  // page's data over MCP.
  scope: 'public',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: { wine_id: z.string().describe('Registry wine id from search_registry or a bottle\'s wine') },
  handler: async (args, ctx) => {
    if (!isValidId(args.wine_id)) return fail('invalid_input', 'wine_id must be a 24-hex Mongo id.');
    // The exclusion is a QUERY clause, not a post-filter on the result:
    // SAFE_SELECT is an INCLUSIVE projection without pendingIdentity, so under
    // .lean() a post-filter would read undefined and never fire — and this
    // tool is 'public' scope, served by the UNAUTHENTICATED /api/mcp/public
    // surface, where this clause stands between an anonymous caller and a
    // stranger's half-identified wine. nonWine rides along in the same clause.
    // Compare publicContent.js's drink_window_for, which selects the flag.
    // Registry lockdown: every read is counted per reader per day; an
    // anonymous address past the daily distinct cap is refused. The anonymous
    // surface gets the prose-only profile — the structured dataset stays with
    // signed-in connections.
    const anonymous = !!ctx?.anonymous || !ctx?.user;
    // A signed-in caller may read their OWN private draft and their OWN wine
    // waiting for a curator's check (the one add_bottle just created) — the
    // two exceptions to the absolute pending exclusion, both in the QUERY and
    // keyed on the creator, so nobody else's row can ever match. The app's
    // wine page shows a creator their own rows as well (services/wineVisibility
    // canSeeWine). The anonymous surface keeps the absolute rule.
    const visible = anonymous
      ? VISIBLE
      : { nonWine: { $ne: true }, $or: [{ pendingIdentity: { $ne: true } }, { draft: true, createdBy: ctx.user.id }, { uncheckedIdentity: true, createdBy: ctx.user.id }] };
    let raw = await WineDefinition.findOne({ _id: args.wine_id, ...visible })
      .select(`${SAFE_SELECT} uncheckedIdentity`).populate(TAXONOMY_POPULATE).lean();
    // The caller's own quarantined drink: search_registry lists it for them,
    // so reading it by id works too. Anyone else gets the same not_found.
    let ownHidden = false;
    if (!raw && !anonymous && await isOwnHiddenWine(ctx.user.id, args.wine_id)) {
      raw = await WineDefinition.findOne({ _id: args.wine_id, nonWine: true })
        .select(SAFE_SELECT).populate(TAXONOMY_POPULATE).lean();
      ownHidden = !!raw;
    }
    // Same not_found a missing id gets, so a hidden row's existence never leaks.
    if (!raw) {
      return fail('not_found', 'No registry wine with that id. Find wines via search_registry.');
    }
    // Grapes surface as the regionally correct label for THIS wine's place
    // ("Tinta Roriz" on a Douro Port) — storage stays canonical, and the
    // grapes field keeps its array-of-strings shape.
    // The read asked for the style (SAFE_SELECT): a row without one answers
    // null, and one this read cannot vouch for leaves no key.
    const w = decorateGrapes(raw, { styleAsked: true });
    const gate = await gateMcpRead(ctx, w._id);
    if (!gate.allowed) return fail('rate_limited', CAP_MESSAGE);
    // The English profile only: a translated copy (utils/profileLanguage) is
    // for the member screens, never for MCP.
    const canonical = withoutLocalized(w.aiProfile);
    const profile = hasContent(canonical) ? canonical : null;
    // The one-pending-per-wine rule must be discoverable without composing a
    // correction and having it refused. Signed-in callers see the queue state (fields + whether it is theirs; never whose
    // otherwise, never the proposed values). Omitted for the anonymous
    // surface — queue state is not public-site content.
    // A draft has no queue state: it is edited directly, never corrected. Nor
    // does a wine waiting for a check: a curator settles it in the pending queue.
    const waiting = !anonymous && w.uncheckedIdentity === true;
    const pendingCorrection = anonymous || w.draft === true || waiting
      ? undefined
      : await require('../../services/wineProposalOps').pendingForWine(w._id, ctx.user.id);
    // The category the record reads as (null when it states none), from the
    // reader's own load of the wine (services/sweetnessCategory). A failing
    // lookup leaves the two keys out; the wine is still answered.
    let sweetness;
    try {
      sweetness = (await readSweetnessCategories([w._id])).get(String(w._id)) ?? null;
    } catch (err) {
      console.warn('[mcp] sweetness category lookup failed for wine %s: %s', w._id, err.message);
    }
    return ok(`${w.name}${w.producer ? ` — ${w.producer}` : ''}`, {
      ...wineSummary(w, { termLoaded: true, styleLoaded: 'shaped', sweetness }),
      classification: w.classification || null,
      classifications: classificationsOut(w),
      lwin7: w.lwin?.lwin7 || null,
      community_rating: w.communityRating?.reviewCount ? w.communityRating : null,
      tasting_profile: anonymous ? publicProfileSummary(profile) : profile,
      // Wine-level serving advice: the temperature (sommelier's or the
      // style's), and the air trait without a phase — a wine has vintages
      // at different ages; get_bottle composes the decanting advice per bottle.
      serving: (() => {
        const { servingAdvice, servingSentence } = require('../../utils/servingUtils');
        const advice = servingAdvice(w, null);
        return advice
          ? { ...advice, unit: 'C', needs_air: (w.aiProfile && w.aiProfile.needsAir) || null, advice: servingSentence(advice) }
          : null;
      })(),
      // The same picture the public wine page shows; a caller's own pending
      // photos are on get_bottle → photos, never here. The credit stays with
      // signed-in callers, as on the REST public projection; an inline data:
      // image is not shipped (up to 500 kB) — the page shows it.
      image: w.image
        ? {
            url: absoluteImageUrl(w.image),
            ...(isInlineImage(w.image) ? { inline: true, see: 'public_url' } : {}),
            ...(anonymous ? {} : { credit: w.imageCredit || null }),
          }
        : null,
      // A draft has no public page and no queue state: it is the caller's own
      // record. Neither does an own quarantined drink, or a wine waiting for a check.
      public_url: w.draft === true || ownHidden || waiting ? null : (w.slug ? `${siteBaseUrl()}/wines/${w.slug}` : null),
      ...(ownHidden ? { only_in_your_cellar: true, note: OWN_HIDDEN_NOTE } : {}),
      ...(waiting ? { waiting_for_check: true, note: WAITING_NOTE } : {}),
      // The fields in the correction tools' own spelling (sweetness_style).
      ...(anonymous ? {} : {
        pending_correction: w.draft === true || waiting || !pendingCorrection
          ? (w.draft === true || waiting ? null : pendingCorrection)
          : { ...pendingCorrection, fields: (pendingCorrection.fields || []).map(proposalFieldName) },
      }),
      // (a draft answers null above: nothing to read, nothing to file)
      ...(w.draft === true ? {
        draft: true,
        draft_note: 'This is the user\'s PRIVATE DRAFT — not in the shared registry yet. Edit it with update_wine_draft; publish it with publish_wine (list_wine_drafts shows every draft with its deadline).',
      } : {}),
    });
  },
});

// ── The Other category on the user's word ────────────────────────────────────
registerTool({
  name: 'mark_not_wine',
  title: 'Move a drink that is not wine to the Other category',
  description:
    'For a cider, beer, spirit or soft drink the user keeps under a wine record: moves the record out of the shared ' +
    'wine registry into the user\'s Other category. Their bottles, racks and notes stay as they are; the drink keeps ' +
    'no wine type and gets no drink window or tasting profile. Applies at once when at most three members hold ' +
    'bottles of it; otherwise it files a curator proposal and the answer says so. Only a member holding a bottle of ' +
    'it may call this. NOT undoable via undo_last — an admin restores a row that was wine after all. On the user\'s ' +
    'own PRIVATE DRAFT it applies at once and the draft stays private (draft: true in the answer); ' +
    'update_wine_draft category "wine" takes it back. For a drink the user is adding now, pass category "other" ' +
    'on add_bottle new_wine instead.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    wine_id: objectId.describe('The record\'s wine_id, from get_bottle or search_bottles'),
  },
  handler: async (args, ctx) => {
    const { markNotWineByMember } = require('../../services/nonWineOps');
    const r = await markNotWineByMember({ wineId: args.wine_id, userId: ctx.user.id, req: ctx.req, via: 'mcp' });
    if (!r.ok) {
      const code = r.code === 'not_found' ? 'not_found'
        : (r.code === 'forbidden' || r.code === 'banned') ? 'forbidden'
          : r.code === 'limit' ? 'rate_limited' : r.code === 'conflict' ? 'conflict' : 'invalid_input';
      return fail(code, r.message);
    }
    const note = r.draft ? {
      applied: 'Moved to Other: the private draft stays private and in the user\'s cellar, and stays out of the shared wine registry when published.',
      already: 'This draft is already in the Other category.',
    }[r.status] : {
      applied: 'Moved to Other: it has left the shared wine registry and stays in the user\'s cellar.',
      already: 'This record is already in the Other category.',
      filed: `${r.holders} members hold bottles of it, so a curator will decide; nothing changed yet.`,
      pending: 'A curator proposal to mark it as not wine is already waiting; nothing changed yet.',
    }[r.status];
    const data = {
      wine_id: String(args.wine_id), status: r.status, category: r.category,
      ...(r.holders !== undefined ? { holders: r.holders } : {}),
      ...(r.draft ? { draft: true } : {}),
    };
    // The member's "Recent AI activity" and the admin aggregate read the
    // ledger: a registry move on the user's word shows there like every
    // other write. Not undo-eligible.
    if (r.status !== 'already') {
      await logAction(ctx, {
        tool: 'mark_not_wine', action: 'not_wine',
        detail: { wineId: String(args.wine_id), status: r.status },
        result: { summary: note, data },
      });
    }
    return ok(note, data);
  },
});
