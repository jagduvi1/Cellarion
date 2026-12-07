// bulk_add — the batch write with the PREVIEW → APPLY contract:
// a hallucinated "add 60 bottles" is caught at the preview, before a single
// row changes. Two calls:
//
//   1. mode:'preview' (default) — resolves every item against the registry
//      (matchOnly — creates nothing), validates every field, and returns a
//      per-item plan + a preview_id. The model MUST show this plan to the
//      user for approval.
//   2. mode:'apply' { preview_id } — re-loads the stored plan (same user,
//      unconsumed, fresh), charges the mutation budget for the WHOLE batch
//      upfront, then executes serially (no parallel enrichment burst).
//      One ledger row for the whole batch → undo_last reverts it as a unit.
//
// findOrCreateWine is required lazily (meilisearch-ESM jest chain, see
// tools/write.js).
const { z } = require('zod');
const McpActionLog = require('../../models/McpActionLog');
const { registerTool } = require('../registry');
const { addBottle } = require('../../services/bottleOps');
const { logAudit } = require('../../services/audit');
const { announceMintedWine } = require('../../services/wineCommit');
const { mcpWinesWaitForCheck, mcpWineCreateDetail, waitsForCheck } = require('../mintWine');
const { isValidId } = require('../../utils/validation');
const { parseAndValidateVintage, parseDrinkYear } = require('../../utils/validation');
const { resolveRating } = require('../../utils/ratingUtils');
const { parseCurrency } = require('../../config/currencies');
const WineDefinition = require('../../models/WineDefinition');
const { findVisibleWine } = require('../../services/wineVisibility');
const { isSafeUrl } = require('../../utils/sanitize');
const { NEW_WINE_SHAPE, resolveMcpBottleSize, SIZE_HELP, isRealDay } = require('./write');
const { ok, fail, objectId, MSG_CELLAR_NOT_FOUND, resolveCellarAccess, wineSummary } = require('../toolUtil');
const { logAction, trimOutstandingPreviews } = require('../actionLedger');
const { takeMutationSlot, ipKeyFor } = require('../mutationBudget');

const MAX_ITEMS = 24; // two cases — keeps one batch well inside the write budget
const PREVIEW_FRESH_MS = 15 * 60 * 1000;
// Unconsumed previews kept per user; older ones are deleted when a new one is
// made. Five is plenty for an agent that previews a
// couple of batches before applying them.
const MAX_OUTSTANDING_PREVIEWS = 5;
// Preview is not free: it runs up to MAX_ITEMS registry resolutions and parks
// the whole request in the ledger. Charge a quarter of the batch (min 1) — a
// full-case preview→apply round trip costs 6 + 24 of the 60-slot window.
const previewCost = (n) => Math.max(1, Math.ceil(n / 4));

const ITEM_SHAPE = z.object({
  wine_id: z.string().optional(),
  new_wine: z.object(NEW_WINE_SHAPE).optional(),
  confirm_new_wine: z.boolean().optional(),
  vintage: z.string().max(10).optional(),
  bottle_size: z.string().max(40).optional().describe('A volume ("1.5 L", "375ml") or a format name ("magnum", "half"); 750 ml when left out'),
  price: z.number().min(0).optional(),
  currency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
  purchase_location: z.string().max(500).optional().describe('Shop, merchant or place bought'),
  purchase_url: z.string().max(2048).optional().describe('https link to the purchase or product page'),
  purchase_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Day bought, YYYY-MM-DD (today when left out)'),
  notes: z.string().max(5000).optional(),
  rating: z.number().min(0).max(100).optional(),
  rating_scale: z.enum(['5', '20', '100']).optional(),
  drink_from: z.number().int().optional(),
  drink_to: z.number().int().optional(),
});

/** Pure field validation shared by preview (report) and trusted at apply. */
function validateItemFields(item) {
  const v = parseAndValidateVintage(item.vintage);
  if (!v.ok) return v.error;
  const f = parseDrinkYear(item.drink_from, 'drink_from');
  if (!f.ok) return f.error;
  const t = parseDrinkYear(item.drink_to, 'drink_to');
  if (!t.ok) return t.error;
  if (f.value && t.value && f.value > t.value) return 'drink_from cannot be after drink_to';
  const r = resolveRating(item.rating, item.rating_scale);
  if (r.error) return r.error;
  // Checked here, in the preview: addBottle refuses an unsupported code, and at
  // apply a new wine is created BEFORE the bottle.
  const c = parseCurrency(item.currency);
  if (!c.ok) return c.error;
  // The same three checks add_bottle makes before it mints a wine.
  if (item.bottle_size && !resolveMcpBottleSize(item.bottle_size)) {
    return `bottle_size "${item.bottle_size}" is not a size Cellarion can read. Use one of: ${SIZE_HELP}.`;
  }
  if (item.purchase_url && !isSafeUrl(item.purchase_url)) return 'purchase_url must be a valid http or https URL';
  if (item.purchase_date !== undefined && !isRealDay(item.purchase_date)) {
    return `purchase_date "${item.purchase_date}" is not a day in the calendar. Use YYYY-MM-DD.`;
  }
  return null;
}

async function planItem(item, userId, roles) {
  if (!item.wine_id && !item.new_wine) return { status: 'invalid', error: 'wine_id or new_wine required' };
  if (item.wine_id && item.new_wine) return { status: 'invalid', error: 'wine_id OR new_wine, not both' };
  const fieldError = validateItemFields(item);
  if (fieldError) return { status: 'invalid', error: fieldError };

  if (item.wine_id) {
    if (!isValidId(item.wine_id)) return { status: 'invalid', error: 'wine_id must be a 24-hex id' };
    // Visible-to-this-caller (services/wineVisibility) — same rule as
    // add_bottle: own pending row yes, a stranger's no. planItem is the
    // preview AND the plan the commit executes, so gating here gates both.
    const wine = await findVisibleWine(item.wine_id, {
      userId, roles, select: '+sweetnessStyle', populate: ['country', 'region', 'grapes', { path: 'labelSweetness', select: 'name band scale regulated -_id' }, { path: 'sweetnessStyle.term', select: 'name band scale regulated' }],
    });
    if (!wine) return { status: 'invalid', error: `no registry wine ${item.wine_id}` };
    return { status: 'ready', wine_id: String(wine._id), wine: wineSummary(wine, { termLoaded: true, styleLoaded: true }) };
  }

  if (!item.new_wine.type && item.new_wine.category !== 'other') {
    return { status: 'invalid', error: 'new_wine.type is required unless category is "other" (a drink that is not wine)' };
  }
  const { findOrCreateWine } = require('../../services/findOrCreateWine');
  // producer is optional on NEW_WINE_SHAPE; findOrCreateWine's .trim() runs
  // before any option is consulted, so a preview must hand it '' not undefined.
  const res = await findOrCreateWine(
    { ...item.new_wine, producer: item.new_wine.producer || '' },
    userId,
    // With `unchecked` the caller's own wine still waiting for a check is a
    // match too, as it is at apply (findOrCreateWine).
    { matchOnly: true, unchecked: mcpWinesWaitForCheck() }
  );
  if (res.wine) {
    // Registry already knows it — upgrade the item to the existing wine.
    return { status: 'ready', wine_id: String(res.wine._id), wine: wineSummary(res.wine, { termLoaded: true }), matched_existing: true };
  }
  if (res.candidates?.length) {
    if (item.confirm_new_wine) return { status: 'will_create', new_wine: item.new_wine, despite_candidates: true };
    return {
      status: 'blocked_similar',
      error: 'similar wines exist — pick a wine_id or set confirm_new_wine on this item',
      candidates: res.candidates.map((c) => ({ ...wineSummary(c.wine, { termLoaded: true }), score: c.score })),
    };
  }
  return { status: 'will_create', new_wine: item.new_wine };
}

registerTool({
  name: 'bulk_add',
  title: 'Add many bottles at once (preview, then apply)',
  description:
    `Adds up to ${MAX_ITEMS} bottles in one batch — for cases, deliveries, or import-style entry. TWO steps: first call ` +
    'with items (mode defaults to preview) — nothing is written; you get a per-item plan (matched wines, wines that ' +
    'would be newly created, problems). SHOW THE PLAN TO THE USER and get their approval. Then call again with ' +
    "mode:'apply' and the preview_id. The whole batch is one undo_last unit. Prefer resolve_wine-verified wine_ids in " +
    'items; new_wine items follow the same registry rules as add_bottle. An item may carry bottle_size and where it ' +
    'was bought (purchase_location, purchase_url, purchase_date), as in add_bottle.',
  scope: 'write',
  // Charges the write budget ITSELF — one slot per item on apply, nothing on
  // preview — so the generic per-call charge in server.js must skip it or a
  // 12-bottle case would cost 14.
  selfBudgeted: true,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    mode: z.enum(['preview', 'apply']).default('preview'),
    cellar_id: objectId.optional().describe('Required for preview'),
    items: z.array(ITEM_SHAPE).min(1).max(MAX_ITEMS).optional().describe('Required for preview'),
    draft: z.boolean().optional().describe('Preview only: keep every NEW wine of this batch as the user\'s private draft (see add_bottle draft / publish_wine). Fixed at preview; apply cannot change it.'),
    preview_id: z.string().optional().describe('Required for apply — from the preview response'),
  },
  handler: async (args, ctx) => {
    if ((args.mode || 'preview') === 'preview') {
      if (!args.cellar_id || !args.items?.length) {
        return fail('invalid_input', 'preview needs cellar_id and items[]');
      }
      const access = await resolveCellarAccess(ctx.user.id, args.cellar_id, 'editor');
      if (!access) return fail('not_found', MSG_CELLAR_NOT_FOUND);

      // Charged BEFORE the registry resolutions below — they are the work a
      // looping client would otherwise get for free.
      if (!takeMutationSlot(String(ctx.user.id), previewCost(args.items.length), ipKeyFor(ctx))) {
        return fail('rate_limited', 'Too many previews in a short time — wait a few minutes before previewing again, or apply the last one.');
      }
      await trimOutstandingPreviews(ctx.user.id, 'bulk_preview', MAX_OUTSTANDING_PREVIEWS);

      const plan = [];
      for (let i = 0; i < args.items.length; i++) {
        // Serial on purpose: bounded work, and registry lookups stay gentle.
        const p = await planItem(args.items[i], ctx.user.id, ctx.user.roles);
        // The size as Cellarion read it ("magnum" → 1500ml), so the plan the
        // user approves says what will be stored.
        const size = args.items[i].bottle_size ? resolveMcpBottleSize(args.items[i].bottle_size) : null;
        plan.push({ index: i, vintage: args.items[i].vintage || 'NV', ...(size ? { bottle_size: size } : {}), ...p });
      }
      const counts = plan.reduce((acc, p) => ((acc[p.status] = (acc[p.status] || 0) + 1), acc), {});
      const applyable = !plan.some((p) => p.status === 'invalid' || p.status === 'blocked_similar');

      const row = await McpActionLog.create({
        user: ctx.user.id,
        tokenId: ctx.req?.apiToken?.id || null,
        tool: 'bulk_add',
        action: 'bulk_preview',
        cellar: access.cellar._id,
        detail: { counts, applyable },
        // The apply call re-reads items + plan from here — the client cannot
        // swap items between preview and apply. `draft` is fixed here too.
        prev: { cellarId: String(access.cellar._id), items: args.items, plan, draft: args.draft === true },
        result: null,
      });
      return ok(
        `Preview: ${args.items.length} item(s) — ${counts.ready || 0} ready, ${counts.will_create || 0} new wine(s)${args.draft === true && counts.will_create ? ' (as private drafts)' : ''}, ${counts.blocked_similar || 0} blocked, ${counts.invalid || 0} invalid${applyable ? '' : ' — NOT applyable yet'}`,
        {
          preview_id: String(row._id),
          applyable,
          ...(args.draft === true ? { draft: true } : {}),
          plan,
          guidance: applyable
            ? 'Show this plan to the user. On their approval call bulk_add with mode:"apply" and this preview_id.'
            : 'Fix the blocked/invalid items (use listed candidate wine_ids or correct the fields) and preview again.',
        }
      );
    }

    // ── apply ──
    if (!args.preview_id || !isValidId(args.preview_id)) {
      return fail('invalid_input', 'apply needs the preview_id from a fresh preview');
    }
    const preview = await McpActionLog.findOne({
      _id: args.preview_id,
      user: ctx.user.id,
      action: 'bulk_preview',
      reversed: false,
    });
    if (!preview) return fail('not_found', 'No such (unused) preview — run a fresh preview.');
    if (Date.now() - preview.createdAt.getTime() > PREVIEW_FRESH_MS) {
      return fail('conflict', 'That preview has expired (15 min) — run a fresh preview.');
    }
    const { cellarId, items, plan, draft } = preview.prev || {};
    if (!items?.length || plan.some((p) => p.status === 'invalid' || p.status === 'blocked_similar')) {
      return fail('conflict', 'That preview is not applyable — fix the flagged items and preview again.');
    }
    const access = await resolveCellarAccess(ctx.user.id, cellarId, 'editor');
    if (!access) return fail('not_found', MSG_CELLAR_NOT_FOUND);

    // Whole batch charged upfront — all-or-nothing against the write budget.
    if (!takeMutationSlot(String(ctx.user.id), items.length, ipKeyFor(ctx))) {
      return fail('rate_limited', `Not enough write budget left for ${items.length} adds this window — wait a few minutes, or split the batch.`);
    }
    // ATOMIC claim — plain doc.save() gives no concurrency guard here (no
    // optimisticConcurrency on this model), so consume the preview with a
    // conditional findOneAndUpdate: exactly ONE concurrent apply wins; the
    // loser gets null. prev is cleared in the same op (the ~items-sized blob
    // has no value after consumption; we already hold a copy in memory).
    const claimed = await McpActionLog.findOneAndUpdate(
      { _id: preview._id, reversed: false },
      { $set: { reversed: true, prev: null } }
    );
    if (!claimed) {
      return fail('conflict', 'That preview was just used by another request.');
    }

    const { findOrCreateWine } = require('../../services/findOrCreateWine');
    const added = [];
    const winesCreated = [];
    let winesWaiting = 0;
    const failures = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const p = plan[i];
      try {
        let wineDoc;
        if (p.status === 'ready') {
          // The term populated, so the summary can state it (or its absence).
          wineDoc = await WineDefinition.findById(p.wine_id).populate({ path: 'labelSweetness', select: 'name band scale regulated -_id' });
          if (!wineDoc) { failures.push({ index: i, error: 'wine disappeared' }); continue; }
        } else {
          // Soft-zone stays live at apply time UNLESS the user explicitly
          // confirmed this item at preview (despite_candidates): candidates
          // that appeared since — most often a near-duplicate spelling minted
          // by an EARLIER item of this same batch — block the create instead
          // of silently bypassing the registry guard.
          if (!item.new_wine.type && item.new_wine.category !== 'other') {
            failures.push({ index: i, error: 'new_wine.type is required unless category is "other" (a drink that is not wine)' });
            continue;
          }
          const res = await findOrCreateWine(item.new_wine, ctx.user.id, {
            confirmCreate: !!p.despite_candidates, skipSiblingMatch: false, createdVia: 'mcp',
            // Same commit-path rule as add_bottle: an incomplete identity files
            // a pendingIdentity row for sommelier completion instead of losing
            // the bottle mid-batch.
            allowPending: true,
            // Private drafts, as fixed at preview.
            draft: draft === true,
            // The Other category: born outside the shared wine registry.
            nonWine: item.new_wine.category === 'other',
            // As add_bottle: a new wine waits for a curator's check where the
            // server reviews contributions (never a draft or an Other drink).
            unchecked: mcpWinesWaitForCheck(),
          });
          if (!res.wine) { failures.push({ index: i, error: 'similar wines appeared since the preview — resolve this item individually with resolve_wine' }); continue; }
          wineDoc = res.wine;
          if (res.created) {
            winesCreated.push(String(wineDoc._id));
            if (waitsForCheck(wineDoc)) winesWaiting += 1;
            logAudit(ctx.req, 'wine.create', { type: 'wine', id: wineDoc._id }, mcpWineCreateDetail(wineDoc, res, { bulk: true }));
            announceMintedWine(wineDoc); // pending rows and drafts excluded
          }
        }
        const result = await addBottle(access.cellar, wineDoc, {
          vintage: item.vintage,
          bottleSize: item.bottle_size ? resolveMcpBottleSize(item.bottle_size) : undefined,
          price: item.price,
          currency: item.currency,
          purchaseLocation: item.purchase_location,
          purchaseUrl: item.purchase_url,
          purchaseDate: item.purchase_date,
          notes: item.notes,
          rating: item.rating,
          ratingScale: item.rating_scale,
          drinkFrom: item.drink_from,
          drinkTo: item.drink_to,
        }, ctx.req, { via: 'mcp' });
        if (result.error) failures.push({ index: i, error: result.error.message });
        else {
          added.push(String(result.bottle._id));
          // category "other" on a record the registry already had as wine.
          if (item.new_wine) {
            const { applyOtherCategoryAfterAdd } = require('../../services/nonWineOps');
            await applyOtherCategoryAfterAdd({ wine: wineDoc, newWine: item.new_wine, userId: ctx.user.id, req: ctx.req, via: 'mcp' });
          }
        }
      } catch (err) {
        failures.push({ index: i, error: err.message });
      }
    }

    const envelope = {
      summary: `Bulk add: ${added.length} bottle(s) added${winesCreated.length ? `, ${winesCreated.length} new registry wine(s)${winesWaiting ? ` (${winesWaiting} waiting for a curator's check)` : ''}` : ''}${failures.length ? `, ${failures.length} FAILED` : ''} in "${access.cellar.name}"`,
      data: {
        added_bottle_ids: added,
        wines_created: winesCreated.length,
        // New wines other members see once a curator has checked them; the
        // user's bottles and the wines themselves work at once.
        ...(winesWaiting ? { wines_waiting_for_check: winesWaiting } : {}),
        failures,
        undo: 'undo_last reverts the whole batch (while all its bottles are still active)',
      },
    };
    await logAction(ctx, {
      tool: 'bulk_add',
      action: 'bulk_add',
      cellar: access.cellar._id,
      // createdWineIds: the ids (not just the count) so undo can garbage-collect
      // a wine THIS batch minted when nothing else references it (registryGc).
      detail: { bottles: added, count: added.length, wines_created: winesCreated.length, createdWineIds: winesCreated, failures: failures.length, previewId: String(preview._id) },
      result: envelope,
    });
    return ok(envelope.summary, envelope.data);
  },
});
