// Wine-list MCP tools: the restaurant/sommelier menu feature over MCP.
// list_wine_lists / get_wine_list [read] + add_to_list / update_list_pricing
// [write].
//
// A wine list belongs to its cellar: everyone the cellar is shared with can
// read it, its owner and editors can change it (services/wineListAccess, the
// rule of routes/wineLists.js too). No somm role is asked, so these are
// scope-gated personal tools, not role-gated like somm.js.
// Layout/branding/publishing stay in the app; the MCP slice is the curation
// workflow: "what's on my list?", "add the 2019 Barolo at 95", "make the
// Riesling by-glass at 14".
//
// An entry lives in ONE of two containers depending on structureMode:
// custom → sections[].entries, auto → autoGroupEntries (the UI keeps the
// inactive container around when the user switches modes). Writes target the
// ACTIVE container; the pricing update searches both so a mode flip never
// strands an entry.
const { z } = require('zod');
const WineList = require('../../models/WineList');
const WineDefinition = require('../../models/WineDefinition');
const { registerTool } = require('../registry');
const { logAudit } = require('../../services/audit');
const { ok, fail, objectId, pageParams, wineSummary, accessibleCellars, writtenByOthers } = require('../toolUtil');
const { logAction, replay } = require('../actionLedger');
// Single source for the glass-price rule — identical to the web
// editor's, and floored at one step so a cheap wine never suggests 0.
const { suggestGlassPrice } = require('../../utils/glassPrice');
const { getCellarRole } = require('../../utils/cellarAccess');
const { wineListAccess } = require('../../services/wineListAccess');
// get_wine_list reads the SAME rendered structure the app and the PDF use —
// nested auto-mode headings and live per-entry stock, so a client sees the
// grouping of the menu it is reading.
const { loadWineMap, entryKey, listableWineFilter } = require('../../services/wineListData');
const { buildSections, groupingLevels } = require('../../services/wineListPdf');
const { loadOwnFields, withMemberNames } = require('../../services/wineListFieldValues');
const { isFieldRef, keyIdOf, valuesText } = require('../../utils/wineListFields');

// A list that is not there and one the user has no access to read alike. Where a
// tool changes the list, so does one they may only look at, as on the rack tools.
const MSG_LIST_NOT_FOUND = 'No such wine list. Use list_wine_lists for valid ids.';
const MSG_LIST_NOT_EDITABLE = 'No such wine list, or the user may only look at it. list_wine_lists gives valid ids, with can_edit.';

/** Do others than its owner have access to this cellar? Its lists then hold their texts too. */
const isShared = (cellar) => (cellar.members || []).length > 0;

// The active entry container for writes; [{ section, entries }] for reads.
function activeContainers(list) {
  if (list.structureMode === 'custom') {
    return list.sections.map((s) => ({ section: s.title, entries: s.entries }));
  }
  return [{ section: null, entries: list.autoGroupEntries }];
}

function countEntries(list) {
  return list.structureMode === 'custom'
    ? (list.sections || []).reduce((n, s) => n + (s.entries?.length || 0), 0)
    : (list.autoGroupEntries || []).length;
}

// The grouping of an auto-mode list, as stored: an own field reads
// `personal.<key id>` and own_fields says what it is called (`nameOf`, reference
// → name), null when the menu leaves it out (the field is gone, or its owner has
// no access to the cellar any more).
function groupingOut(grouping, nameOf) {
  const levels = grouping.levels?.length ? grouping.levels : groupingLevels(grouping);
  const within = grouping.withinGroup || 'country-region-name';
  const refs = [...new Set([...levels, within].filter(isFieldRef))];
  return {
    levels,
    collapse_single_group: grouping.collapseSingle !== false,
    within_group: within,
    ...(refs.length ? { own_fields: Object.fromEntries(refs.map((ref) => [ref, nameOf.get(ref) ?? null])) } : {}),
  };
}

const entryOut = (e) => ({
  wine: e.wine && typeof e.wine === 'object' && e.wine.name
    ? { wine_id: e.wine._id, name: e.wine.name, producer: e.wine.producer || null, type: e.wine.type || null }
    : { wine_id: e.wine },
  vintage: e.vintage || 'NV',
  bottle_size: e.bottleSize || '750ml',
  list_price: e.listPrice ?? null,
  by_glass: !!e.byGlass,
  glass_price: e.byGlass ? (e.glassPrice ?? null) : undefined,
});

// Find every entry for a wine in the ACTIVE container only — the same set
// get_wine_list renders. Scanning both containers made a
// wine present in both (a list mode-flipped from auto to custom) look like a
// duplicate with identical disambiguators (permanently un-editable), and let
// update_list_pricing edit an entry hidden from the rendered menu. The
// inactive container's stale entries are ignored, matching what the user sees.
// Returns [{ entry, section }].
function findEntries(list, wineId, { vintage, bottleSize } = {}) {
  const hits = [];
  for (const { section, entries } of activeContainers(list)) {
    for (const e of entries || []) {
      if (String(e.wine?._id || e.wine) !== String(wineId)) continue;
      if (vintage !== undefined && (e.vintage || 'NV') !== vintage) continue;
      if (bottleSize !== undefined && (e.bottleSize || '750ml') !== bottleSize) continue;
      hits.push({ entry: e, section });
    }
  }
  return hits;
}

registerTool({
  name: 'list_wine_lists',
  title: 'List the wine lists of the user\'s cellars',
  description:
    'Lists the wine lists (restaurant/menu lists built from cellar stock) of every cellar the user has access to, ' +
    'shared ones included: name, cellar, entry count, published state, currency, and can_edit (false in a cellar the ' +
    'user may only view). Newest-updated first. Use the returned list_id with get_wine_list, and with add_to_list ' +
    'and update_list_pricing where can_edit is true.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    limit: z.number().int().min(1).max(50).default(20),
    offset: z.number().int().min(0).default(0),
  },
  handler: async (args, ctx) => {
    const { limit, offset } = pageParams(args, 20, 50);
    const cellars = new Map((await accessibleCellars(ctx.user.id)).map((c) => [String(c._id), c]));
    const filter = { cellar: { $in: [...cellars.keys()] } };
    const [total, lists] = await Promise.all([
      WineList.countDocuments(filter),
      WineList.find(filter)
        .sort({ updatedAt: -1 }).skip(offset).limit(limit)
        .select('name cellar structureMode sections autoGroupEntries isPublished layout.currency updatedAt')
        .lean(),
    ]);
    const data = lists.map((l) => ({
      list_id: l._id,
      name: l.name,
      cellar_id: l.cellar,
      cellar_name: cellars.get(String(l.cellar)).name,
      can_edit: getCellarRole(cellars.get(String(l.cellar)), ctx.user.id) !== 'viewer',
      structure_mode: l.structureMode,
      entry_count: countEntries(l),
      is_published: !!l.isPublished,
      currency: l.layout?.currency || 'USD',
      updated_at: l.updatedAt,
    }));
    const others = lists.some((l) => isShared(cellars.get(String(l.cellar))));
    return ok(`${total} wine list(s)${data.length ? ` (showing ${data.length})` : ''}`, data,
      { page: { limit, offset, total }, ...(others ? writtenByOthers('name', 'cellar_name') : {}) });
  },
});

registerTool({
  name: 'get_wine_list',
  title: 'Get a wine list with its entries',
  description:
    'One wine list in full: entries (wine, vintage, bottle size, bottle price, by-glass price, live cellar stock ' +
    'and last_bottle) grouped exactly as the menu renders them — custom-mode sections by title, auto-mode ' +
    'headings by their path (e.g. "Red Wines › Italy › Piedmont", from the list\'s grouping levels) — plus the ' +
    'grouping, the glass-pricing rule, currency and whether prices are hidden on the shared menu. A list that uses ' +
    'own data fields (of anyone with access to the cellar) has their values per entry in own_fields, one that shows ' +
    'the notes on the bottles (show_notes) the note under each wine in note. Publishing, ' +
    'share links, branding, grouping and PDF layout are managed in the app, not over MCP.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: { list_id: objectId.describe('From list_wine_lists') },
  handler: async (args, ctx) => {
    const access = await wineListAccess(ctx.user.id, args.list_id);
    if (!access) return fail('not_found', MSG_LIST_NOT_FOUND);
    const { cellar } = access;
    const list = access.wineList.toObject();

    // Wine names and stock come from the list's cellar, keyed like the
    // renderer; an entry whose wine is gone keeps its bare wine_id.
    const [wineMap, ownFields] = await Promise.all([loadWineMap(list, cellar), loadOwnFields(list, cellar)]);
    const lang = list.language || 'en';
    // Reference → what the field is called, with whose it is only where two members' fields have one name.
    const refs = [...ownFields.keys.keys()];
    const nameOf = new Map((await withMemberNames([...ownFields.keys.values()]))
      .map((k, i) => [refs[i], k.member ? `${k.name} (${k.member})` : k.name]));
    // { "<field name>": the value(s) as the menu prints them }, for the fields the list uses.
    const ownFieldsOf = (key) => {
      const values = ownFields.values.get(key);
      const texts = [...ownFields.keys].map(([ref, k]) => [nameOf.get(ref), valuesText(k, values?.[keyIdOf(ref)], lang)]).filter(([, text]) => text);
      return texts.length ? { own_fields: Object.fromEntries(texts) } : {};
    };
    const liveEntry = (e) => {
      const info = wineMap.get(entryKey(e));
      const out = entryOut(info
        ? { ...e, wine: { _id: e.wine, name: info.wine.name, producer: info.wine.producer, type: info.wine.type } }
        : e);
      if (info) {
        out.stock = info.stock;
        out.last_bottle = info.stock === 1;
        Object.assign(out, ownFieldsOf(entryKey(e)));
        if (list.layout?.showNotes && info.note) out.note = info.note;
      }
      return out;
    };

    let groups;
    let grouping = null;
    if (list.structureMode === 'custom') {
      groups = activeContainers(list).map((c) => ({
        section: c.section,
        entries: (c.entries || []).map(liveEntry),
      }));
    } else {
      // The headings the app renders, each leaf labelled by its path. Stock
      // and glass-section display rules are the menu's business, not the
      // curator's: every entry is listed here, with its stock alongside.
      const rendered = buildSections(
        { ...list, layout: { ...(list.layout || {}), hideOutOfStock: false, glassSectionFirst: false } },
        wineMap,
        ownFields
      );
      // First entry wins on a duplicated key, matching what the renderer shows first
      const byKey = new Map();
      for (const e of list.autoGroupEntries || []) {
        const k = entryKey(e);
        if (!byKey.has(k)) byKey.set(k, e);
      }
      const seen = new Set();
      const path = [];
      groups = [];
      for (const section of rendered) {
        path.length = section.level;
        path[section.level] = section.title;
        if (!section.wines.length) continue;
        groups.push({
          section: path.join(' › '),
          entries: section.wines.map((w) => { seen.add(w.key); return liveEntry(byKey.get(w.key)); }),
        });
      }
      const unresolved = (list.autoGroupEntries || []).filter((e) => !seen.has(entryKey(e)));
      if (unresolved.length) groups.push({ section: null, entries: unresolved.map(liveEntry) });
      grouping = groupingOut(list.autoGrouping || {}, nameOf);
    }

    const data = {
      list_id: list._id,
      name: list.name,
      cellar_id: list.cellar,
      cellar_name: cellar.name,
      can_edit: access.role !== 'viewer',
      structure_mode: list.structureMode,
      grouping,
      is_published: !!list.isPublished,
      currency: list.layout?.currency || 'USD',
      hide_prices: !!list.layout?.hidePrices,
      mark_last_bottle: !!list.layout?.markLastBottle,
      show_stock: !!list.layout?.showStock,
      show_notes: !!list.layout?.showNotes,
      glass_pricing_rule: {
        glasses_per_bottle: list.layout?.glassesPerBottle ?? 6,
        markup_percent: list.layout?.glassMarkup ?? 0,
        rounding: list.layout?.glassRounding || '1',
      },
      sections: groups,
    };
    return ok(`"${list.name}" — ${countEntries(list)} entries in ${groups.length} group(s)`, data,
      isShared(cellar) ? writtenByOthers('name', 'cellar_name', 'sections.section', 'sections.entries.own_fields', 'sections.entries.note') : {});
  },
});

registerTool({
  name: 'add_to_list',
  title: 'Add a wine to a wine list',
  description:
    'Adds one wine (by wine_id from search_bottles/search_registry results) to a wine list the user can edit, at a ' +
    'bottle price. In a ' +
    'custom-structured list, name the section (created if new; omit it when the list has exactly one). by_glass with ' +
    'no glass_price derives the suggested glass price from the list\'s pricing rule. Duplicate wine+vintage+size on ' +
    'the list → use update_list_pricing instead. Reversible via undo_last. Pass an idempotency_key when retrying.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    list_id: objectId.describe('From list_wine_lists'),
    wine_id: objectId.describe('Registry wine id'),
    vintage: z.string().max(20).default('NV'),
    bottle_size: z.string().max(20).default('750ml'),
    list_price: z.number().min(0).optional(),
    by_glass: z.boolean().default(false),
    glass_price: z.number().min(0).optional(),
    section: z.string().max(200).optional().describe('Custom-mode section title (created if new)'),
    idempotency_key: z.string().max(100).optional(),
  },
  handler: async (args, ctx) => {
    const replayed = await replay(ctx, args.idempotency_key, 'add_to_list');
    if (replayed) return replayed;

    const [access, wine] = await Promise.all([
      wineListAccess(ctx.user.id, args.list_id, 'editor'),
      // The rule of the app's editor (services/wineListData): every published
      // wine, plus the caller's OWN pending-identity rows — created by them or
      // held in a cellar of theirs. A stranger's hidden row, and another
      // member's private draft, read as not_found.
      listableWineFilter([ctx.user.id], [args.wine_id])
        .then((filter) => WineDefinition.findOne(filter).select('+sweetnessStyle').populate(['country', 'region', { path: 'labelSweetness', select: 'name band scale regulated -_id' }, { path: 'sweetnessStyle.term', select: 'name band scale regulated' }])),
    ]);
    if (!access?.allowed) return fail('not_found', MSG_LIST_NOT_EDITABLE);
    const list = access.wineList;
    if (!wine) return fail('not_found', 'No such registry wine. Find the wine_id via search_registry or a bottle\'s wine.');

    // Trim to match the schema (trim: true) BEFORE we save and record the
    // ledger detail — otherwise the saved entry is "2019" while the undo
    // detail keeps "2019 ", and winelist_add undo's strict compare misses the
    // entry, and the dupe check leaks near-duplicates.
    const vintage = (args.vintage || 'NV').trim() || 'NV';
    const bottleSize = (args.bottle_size || '750ml').trim() || '750ml';
    const dupes = findEntries(list, wine._id, { vintage, bottleSize });
    if (dupes.length) {
      return fail('conflict', `${wine.name} ${vintage} (${bottleSize}) is already on "${list.name}"${dupes[0].section ? ` in section "${dupes[0].section}"` : ''} — use update_list_pricing to change its prices.`);
    }

    // Resolve the target container (see module comment).
    let container;
    let sectionTitle = null;
    if (list.structureMode === 'custom') {
      const wanted = (args.section || '').trim();
      if (!wanted) {
        if (list.sections.length === 1) {
          container = list.sections[0].entries;
          sectionTitle = list.sections[0].title;
        } else {
          const titles = list.sections.map((s) => `"${s.title}"`).join(', ') || '(none yet — pass any section name to create it)';
          return fail('invalid_input', `This list uses custom sections — pass section. Existing: ${titles}.`);
        }
      } else {
        let sec = list.sections.find((s) => s.title.toLowerCase() === wanted.toLowerCase());
        if (!sec) {
          list.sections.push({ title: wanted, sortOrder: list.sections.length, entries: [] });
          sec = list.sections[list.sections.length - 1];
        }
        container = sec.entries;
        sectionTitle = sec.title;
      }
    } else {
      container = list.autoGroupEntries;
    }

    const glassGiven = args.glass_price != null;
    const glassPrice = args.by_glass
      ? (glassGiven ? args.glass_price : suggestGlassPrice(args.list_price, list.layout))
      : undefined;
    container.push({
      wine: wine._id,
      vintage,
      bottleSize,
      listPrice: args.list_price,
      byGlass: !!args.by_glass,
      glassPrice: glassPrice ?? undefined,
      glassPriceManual: args.by_glass ? glassGiven : false,
      sortOrder: container.length,
    });

    try {
      await list.save();
    } catch (err) {
      if (err?.name === 'VersionError') return fail('conflict', 'The list changed while adding — re-read it with get_wine_list and retry.');
      if (err?.name === 'ValidationError') return fail('invalid_input', err.message);
      throw err;
    }

    // Same resource shape as the REST routes, so the row is findable per list and per cellar.
    logAudit(ctx.req, 'winelist.entry.add', { type: 'winelist', id: list._id, cellarId: list.cellar }, { wine: String(wine._id), vintage, via: 'mcp' });
    const currency = list.layout?.currency || 'USD';
    const priceBits = [
      args.list_price != null ? `${args.list_price} ${currency}` : 'no bottle price',
      args.by_glass ? `by glass ${glassPrice != null ? `${glassPrice} ${currency}` : ''}${!glassGiven && glassPrice != null ? ' (suggested)' : ''}`.trim() : null,
    ].filter(Boolean).join(', ');
    const envelope = {
      summary: `Added ${wine.name} ${vintage} to "${list.name}"${sectionTitle ? ` (${sectionTitle})` : ''} — ${priceBits}`,
      data: {
        list_id: list._id,
        section: sectionTitle,
        wine: wineSummary(wine, { termLoaded: true, styleLoaded: true }),
        vintage,
        bottle_size: bottleSize,
        list_price: args.list_price ?? null,
        by_glass: !!args.by_glass,
        glass_price: args.by_glass ? (glassPrice ?? null) : undefined,
        glass_price_suggested: args.by_glass && !glassGiven && glassPrice != null ? true : undefined,
      },
    };
    await logAction(ctx, {
      tool: 'add_to_list',
      action: 'winelist_add',
      cellar: list.cellar,
      detail: { listId: String(list._id), listName: list.name, wineId: String(wine._id), vintage, bottleSize, section: sectionTitle },
      result: envelope,
      idempotencyKey: args.idempotency_key || null,
    });
    return ok(envelope.summary, envelope.data);
  },
});

registerTool({
  name: 'update_list_pricing',
  title: 'Update a wine-list entry\'s pricing',
  description:
    'Changes the bottle price and/or by-glass availability+price of one existing entry on a wine list the user can ' +
    'edit. Identify the entry ' +
    'by list_id + wine_id (add vintage / bottle_size only if the wine appears more than once). Setting by_glass ' +
    'without glass_price derives the suggested glass price from the list\'s rule; glass_price null clears the manual ' +
    'override. Reversible via undo_last.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    list_id: objectId.describe('From list_wine_lists'),
    wine_id: objectId,
    vintage: z.string().max(20).optional(),
    bottle_size: z.string().max(20).optional(),
    list_price: z.number().min(0).nullable().optional(),
    by_glass: z.boolean().optional(),
    glass_price: z.number().min(0).nullable().optional(),
    idempotency_key: z.string().max(100).optional(),
  },
  handler: async (args, ctx) => {
    if (args.list_price === undefined && args.by_glass === undefined && args.glass_price === undefined) {
      return fail('invalid_input', 'Nothing to change — pass list_price, by_glass and/or glass_price.');
    }
    const replayed = await replay(ctx, args.idempotency_key, 'update_list_pricing');
    if (replayed) return replayed;

    const access = await wineListAccess(ctx.user.id, args.list_id, 'editor');
    if (!access?.allowed) return fail('not_found', MSG_LIST_NOT_EDITABLE);
    const list = access.wineList;

    const hits = findEntries(list, args.wine_id, {
      ...(args.vintage !== undefined ? { vintage: args.vintage.trim() } : {}),
      ...(args.bottle_size !== undefined ? { bottleSize: args.bottle_size.trim() } : {}),
    });
    if (!hits.length) return fail('not_found', 'That wine is not on this list. See get_wine_list; add it with add_to_list.');
    if (hits.length > 1) {
      const variants = hits.map((h) => `${h.entry.vintage || 'NV'} ${h.entry.bottleSize || '750ml'}${h.section ? ` (${h.section})` : ''}`).join('; ');
      return fail('invalid_input', `That wine appears ${hits.length} times on the list — disambiguate with vintage/bottle_size. Variants: ${variants}.`);
    }

    const { entry, section } = hits[0];
    const prev = {
      listPrice: entry.listPrice ?? null,
      byGlass: !!entry.byGlass,
      glassPrice: entry.glassPrice ?? null,
      glassPriceManual: !!entry.glassPriceManual,
    };

    if (args.list_price !== undefined) entry.listPrice = args.list_price === null ? undefined : args.list_price;
    if (args.by_glass !== undefined) entry.byGlass = args.by_glass;
    if (args.glass_price !== undefined) {
      entry.glassPrice = args.glass_price === null ? undefined : args.glass_price;
      entry.glassPriceManual = args.glass_price !== null;
    }
    // Turning by-glass on (or clearing the manual price) with no explicit
    // price → derive the suggestion from the current bottle price.
    if (entry.byGlass && entry.glassPrice == null) {
      const suggested = suggestGlassPrice(entry.listPrice, list.layout);
      if (suggested != null) { entry.glassPrice = suggested; entry.glassPriceManual = false; }
    }

    try {
      await list.save();
    } catch (err) {
      if (err?.name === 'VersionError') return fail('conflict', 'The list changed while updating — re-read it with get_wine_list and retry.');
      if (err?.name === 'ValidationError') return fail('invalid_input', err.message);
      throw err;
    }

    logAudit(ctx.req, 'winelist.entry.update', { type: 'winelist', id: list._id, cellarId: list.cellar }, { wine: String(args.wine_id), via: 'mcp' });
    const currency = list.layout?.currency || 'USD';
    const envelope = {
      summary: `Updated pricing on "${list.name}" — bottle ${entry.listPrice ?? '—'} ${currency}${entry.byGlass ? `, glass ${entry.glassPrice ?? '—'} ${currency}` : ', not by glass'}`,
      data: {
        list_id: list._id,
        section,
        wine_id: String(args.wine_id),
        vintage: entry.vintage || 'NV',
        bottle_size: entry.bottleSize || '750ml',
        list_price: entry.listPrice ?? null,
        by_glass: !!entry.byGlass,
        glass_price: entry.byGlass ? (entry.glassPrice ?? null) : undefined,
      },
    };
    await logAction(ctx, {
      tool: 'update_list_pricing',
      action: 'winelist_price',
      cellar: list.cellar,
      detail: {
        listId: String(list._id), listName: list.name,
        wineId: String(args.wine_id), vintage: entry.vintage || 'NV', bottleSize: entry.bottleSize || '750ml',
      },
      prev,
      result: envelope,
      idempotencyKey: args.idempotency_key || null,
    });
    return ok(envelope.summary, envelope.data);
  },
});

module.exports = {};
