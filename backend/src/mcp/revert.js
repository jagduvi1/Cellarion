// Shared reversal engine for MCP mutations. undo_last (the MCP tool, reverses
// the NEWEST) and the in-app "Recent AI activity" timeline (reverts a SPECIFIC
// row the user clicked) both go through revertLedgerRow, so the reversal logic
// — access re-checks, atomic claims, prev-snapshot restores — lives once.
//
// Every reversal re-verifies current state and refuses (conflict) if the world
// moved on since the action; nothing here trusts that `row` is the newest.
const McpActionLog = require('../models/McpActionLog');
const Bottle = require('../models/Bottle');
const { CONSUMED_STATUSES, ORDERED_STATUS } = require('../config/constants');
const Rack = require('../models/Rack');
const { logAudit } = require('../services/audit');
const { consumeBottle, restoreBottle, RESTORE_WINDOW_MS } = require('../services/bottleOps');
const { logAction } = require('./actionLedger');
const { resolveBottleAccess } = require('./toolUtil');

// Release a claim made before a mutation that then failed, so the ledger row
// stays un-reversed and the undo can be retried: a row left reversed:true
// after a failed save() (a VersionError) would read as undone while nothing
// was restored, and the retry would find nothing.
// The idempotencyKey was nulled at claim time and stays null; that only means
// the ORIGINAL action can't idempotency-replay, which is fine — it already ran.
async function unclaim(rowId) {
  await McpActionLog.updateOne({ _id: rowId }, { $set: { reversed: false } }).catch(() => {});
}

// An undone personal-data write changes what shared-cellar members see, so
// it moves their data version like the forward write did (services/
// personalData.bumpPersonalDataViewers — the inventory ETag). Lazy-required
// and never throws: a version that does not move must not fail an undo.
async function bumpPersonalData(userId, audience, keyId = null) {
  try {
    const personalData = require('../services/personalData');
    if (keyId) await personalData.bumpKeyViewers(userId, keyId);
    else await personalData.bumpPersonalDataViewers(userId, audience);
  } catch { /* the tag still moves at its max age */ }
}
const entryAudienceOf = (level, bottle) => (level === 'wine' ? { wineLevel: true } : { bottleIds: [bottle] });

// Actions a caller may reverse given their scopes. Reversing a write-class
// action needs the write grant (a consume-only token must never gain
// delete-a-bottle power through undo).
const CONSUME_REVERSIBLE = ['consume', 'restore', 'open', 'pour', 'close'];
const WRITE_REVERSIBLE = ['add', 'update', 'lot_update', 'bulk_add', 'arrive', 'arrive_bulk', 'somm_maturity', 'somm_maturity_remove',
  'somm_wine_profile', 'somm_price', 'somm_price_decline', 'somm_proposal',
  'cellar_create', 'rack_create', 'place', 'unplace', 'move', 'arrange', 'tasting_note', 'attach_image',
  'winelist_add', 'winelist_price', 'personal_data', 'delete', 'change_wine', 'default_image'];

function reversibleActionsFor(scopes) {
  return (scopes || []).includes('write') ? [...CONSUME_REVERSIBLE, ...WRITE_REVERSIBLE] : CONSUME_REVERSIBLE;
}

const bottleLabel = (b) => `bottle ${b._id} (vintage ${b.vintage})`;

// Why an arrival cannot be undone, or null while the bottle is still simply in
// the cellar it arrived in: not drunk, opened or moved to another cellar
// since, and not placed in a rack (a bottle on order never sits in one).
async function arrivalUndoBlocker(bottle, cellarId) {
  if (bottle.status !== 'active' || String(bottle.cellar) !== String(cellarId) || bottle.openedAt || (bottle.pours && bottle.pours.length)) {
    return 'the bottle has been drunk, opened or moved since it arrived';
  }
  if (await Rack.exists({ 'slots.bottle': bottle._id })) {
    return 'the bottle has been placed in a rack since — take it out of the rack first';
  }
  return null;
}

// Put an arrived bottle back on order, with the dates the arrival replaced.
// Returns { conflict: true } when another request changed the bottle first.
async function putBackOnOrder(bottle, prev, ctx) {
  bottle.status = ORDERED_STATUS;
  bottle.arrivedAt = undefined;
  bottle.addedToCellarAt = prev.addedToCellarAt || undefined;
  // The "has it arrived?" reminder: as it was, so it is not sent twice.
  bottle.arrivalNotifiedAt = prev.arrivalNotifiedAt || undefined;
  try {
    await bottle.save();
  } catch (err) {
    if (err?.name === 'VersionError') return { conflict: true };
    throw err;
  }
  logAudit(ctx.req, 'bottle.arrive.undo', { type: 'bottle', id: bottle._id, cellarId: bottle.cellar }, { via: 'mcp' });
  return {};
}

/**
 * Reverse ONE ledger row. `row` must already be the caller's, un-reversed, not
 * a viaUndo record, and within the window (the callers enforce that when they
 * pick it). helpers = { ok, fail } envelope builders (tool vs REST supply
 * their own). Returns whatever ok/fail return.
 */
async function revertLedgerRow(row, ctx, { ok, fail }) {
  // Structural (cellar/rack create, placement, move, arrange) — bespoke, no single bottle.
  if (['cellar_create', 'rack_create', 'place', 'unplace', 'move', 'arrange'].includes(row.action)) {
    const { undoStructural } = require('./structuralUndo');
    return undoStructural(row, ctx, { ok, fail, logAction });
  }

  // Attach image — delete the BottleImage row (and its files) the tool created.
  // Access re-checked; only images NOT assigned to a shared registry wine are
  // removable (an attach never assigns, so this always holds for our own row).
  if (row.action === 'attach_image') {
    const BottleImage = require('../models/BottleImage');
    const { unlinkImageFiles } = require('../services/imageProcessor');
    const access = await resolveBottleAccess(ctx.user.id, row.bottle, 'editor');
    if (!access) return fail('conflict', 'The bottle from that photo is no longer accessible; nothing was changed.');
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That action is already being undone by another request.');

    const image = await BottleImage.findOne({ _id: row.detail?.imageId, uploadedBy: ctx.user.id, assignedToWine: false });
    let removed = false;
    if (image) {
      try { await unlinkImageFiles(image); } catch { /* files may be gone; row removal is what matters */ }
      await BottleImage.deleteOne({ _id: image._id });
      removed = true;
    }
    const envelope = {
      summary: `Undid photo attach${removed ? ' — image removed' : ' — image was already gone'}`,
      data: { undone: 'attach_bottle_image', image_removed: removed },
    };
    await logAction(ctx, { tool: 'undo_last', action: 'attach_image', viaUndo: true, bottle: row.bottle, cellar: row.cellar, detail: { undid: String(row._id) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // delete_bottle — bring the bottle back under its own id from the snapshot
  // the delete stored. The bottle no longer exists, so access is checked on
  // its CELLAR (editor), not through resolveBottleAccess.
  if (row.action === 'delete') {
    const { resolveCellarAccess } = require('./toolUtil');
    const { restoreDeletedBottle } = require('../services/bottleOps');
    const snapshot = row.prev || {};
    if (!snapshot.bottle) {
      // mcpSnapshotRetentionJob cleared it: the undo window has passed.
      return fail('conflict', 'That delete can no longer be undone: its undo window has passed.');
    }
    const cellarId = snapshot.bottle.cellar;
    if (!cellarId || !(await resolveCellarAccess(ctx.user.id, cellarId, 'editor'))) {
      return fail('conflict', 'The cellar of that bottle is no longer yours to edit; nothing was changed.');
    }
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
    let result;
    try {
      result = await restoreDeletedBottle(snapshot, ctx.req);
    } catch (err) {
      await unclaim(row._id);
      throw err;
    }
    if (result.error) {
      await unclaim(row._id);
      return fail('conflict', `Cannot undo that delete: ${result.error.message}. Nothing was changed.`);
    }
    const { bottle } = result;
    const ownPhotos = row.detail?.own_photos_deleted || 0;
    const envelope = {
      summary: `Undid delete — ${bottleLabel(bottle)} is back${result.placed ? ` in its rack slot ${result.position}` : (snapshot.rack ? ' (unplaced: its old slot is not free any more)' : '')}${ownPhotos ? `; its ${ownPhotos} own photo(s) could not be restored` : ''}`,
      data: { undone: 'delete_bottle', bottle_id: bottle._id, status: bottle.status, placed: result.placed, position: result.position, photos_restored: false },
    };
    await logAction(ctx, { tool: 'undo_last', action: 'add', viaUndo: true, bottle: bottle._id, cellar: bottle.cellar, detail: { undid: String(row._id) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // change_bottle_wine — move every bottle the action moved back to the wine
  // it came from (prev: { [bottleId]: fromWineId }), through the same service.
  if (row.action === 'change_wine') {
    const { changeBottleWine } = require('../services/bottleOps');
    const { findVisibleWine } = require('../services/wineVisibility');
    const prevById = row.prev && typeof row.prev === 'object' ? row.prev : {};
    const moves = Object.entries(prevById).filter(([, fromId]) => !!fromId);
    if (!moves.length) return fail('conflict', 'That change has no recorded previous wine; nothing was changed.');
    const setTo = row.detail && row.detail.to ? String(row.detail.to) : null;
    // Resolve everything BEFORE claiming. A bottle moved again since (the
    // app's "Change wine…", another tool) keeps that later choice — the undo
    // must not silently revert it; same for one no longer editable, or whose
    // old wine is gone or hidden now. Those are dropped, not retried.
    const wineCache = new Map();
    const oldWine = async (fromId) => {
      if (!wineCache.has(fromId)) wineCache.set(fromId, await findVisibleWine(fromId, { userId: ctx.user.id, roles: ctx.user.roles }));
      return wineCache.get(fromId);
    };
    const todo = [];
    const dropped = [];
    for (const [bottleId, fromId] of moves) {
      const access = await resolveBottleAccess(ctx.user.id, bottleId, 'editor');
      if (!access) { dropped.push({ bottle_id: bottleId, reason: 'no longer accessible' }); continue; }
      const current = access.bottle.wineDefinition ? String(access.bottle.wineDefinition._id || access.bottle.wineDefinition) : null;
      if (current === String(fromId)) continue; // already back where it was
      if (setTo && current !== setTo) { dropped.push({ bottle_id: bottleId, reason: 'moved to another wine since' }); continue; }
      const wine = await oldWine(String(fromId));
      if (!wine) { dropped.push({ bottle_id: bottleId, reason: 'the previous wine is gone' }); continue; }
      todo.push({ bottle: access.bottle, wine, fromId: String(fromId) });
    }
    if (!todo.length) {
      return fail('conflict', `None of those bottles can be moved back${dropped.length ? ` (${dropped.map((d) => d.reason).filter((r, i, a) => a.indexOf(r) === i).join('; ')})` : ''}. Nothing was changed.`);
    }
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
    const restored = [];
    const failures = [];
    for (const t of todo) {
      try {
        const r = await changeBottleWine(t.bottle, t.wine, ctx.req);
        if (r.error && r.error.code !== 'same_wine') failures.push({ bottle_id: String(t.bottle._id), error: r.error.message });
        else restored.push(String(t.bottle._id));
      } catch (err) { failures.push({ bottle_id: String(t.bottle._id), error: err.message }); }
    }
    if (failures.length) {
      // Same as the lot update undo: the row stays undoable for exactly the
      // bottles that failed, so undo_last again finishes the job.
      const outstanding = {};
      for (const f of failures) outstanding[f.bottle_id] = prevById[f.bottle_id];
      await McpActionLog.updateOne({ _id: row._id }, { $set: { reversed: false, prev: outstanding } }).catch(() => {});
      if (!restored.length) {
        return fail('conflict', `Cannot move those bottles back right now: ${failures[0].error} Nothing was changed — retry.`);
      }
    }
    const envelope = {
      summary: `Undid change wine — ${restored.length} bottle(s) back on their previous wine` +
        (failures.length ? `, ${failures.length} not yet (undo_last again moves those)` : '') +
        (dropped.length ? `, ${dropped.length} left as they are (${dropped.map((d) => d.reason).filter((r, i, a) => a.indexOf(r) === i).join('; ')})` : ''),
      data: { undone: 'change_bottle_wine', restored, ...(failures.length ? { failures } : {}), ...(dropped.length ? { left_as_is: dropped } : {}) },
    };
    await logAction(ctx, { tool: 'undo_last', action: 'change_wine', viaUndo: true, bottle: row.bottle, cellar: row.cellar, detail: { undid: String(row._id) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // set_bottle_default_image — put the previous default picture back (or none).
  if (row.action === 'default_image') {
    const access = await resolveBottleAccess(ctx.user.id, row.bottle, 'editor');
    if (!access) return fail('conflict', 'The bottle from that action is no longer accessible; nothing was changed.');
    // A photo chosen since (in the app, or another call) wins over the undo.
    const current = access.bottle.defaultImage ? String(access.bottle.defaultImage) : null;
    const setTo = row.detail?.imageId ? String(row.detail.imageId) : null;
    if (current !== setTo) {
      return fail('conflict', 'The bottle\'s default photo has been changed since; nothing was changed.');
    }
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
    const { setBottleDefaultImage } = require('../services/imageOps');
    const prevImage = row.prev?.defaultImage || null;
    let r;
    try {
      r = await setBottleDefaultImage(access.bottle, prevImage, ctx.req);
      if (r.error) {
        // The old picture may be gone since; falling back to "no default" is
        // still a faithful undo of choosing the new one.
        const cleared = await setBottleDefaultImage(access.bottle, null, ctx.req);
        if (cleared.error) { await unclaim(row._id); return fail('conflict', `Cannot undo that: ${cleared.error.message}`); }
      }
    } catch (err) {
      await unclaim(row._id); // nothing persisted → the undo can be retried
      if (err?.name === 'VersionError') return fail('conflict', 'The bottle changed mid-undo — retry.');
      throw err;
    }
    const envelope = {
      summary: `Undid default photo — ${prevImage && !r.error ? 'the previous photo is the default again' : 'the bottle has no chosen default photo again'}`,
      data: { undone: 'set_bottle_default_image', bottle_id: access.bottle._id, default_image: r.error ? null : prevImage },
    };
    await logAction(ctx, { tool: 'undo_last', action: 'default_image', viaUndo: true, bottle: access.bottle._id, cellar: access.bottle.cellar, detail: { undid: String(row._id) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // Tasting note — remove the journal entry (via the shared journalOps delete,
  // so the reversal is audited exactly like a manual deletion) and restore the
  // previous rating.
  if (row.action === 'tasting_note') {
    const { deleteEntry } = require('../services/journalOps');

    // Occasion rows (detail.bottles) — ONE entry, ratings on several bottles.
    // Access is re-checked for every bottle whose rating would be restored;
    // the entry itself is the caller's own, so bottles that got no rating
    // don't gate the undo (unlike the single-bottle path below, where the one
    // bottle IS the action).
    if (Array.isArray(row.detail?.bottles)) {
      const ratings = row.prev?.ratings || [];
      const restorable = [];
      for (const r of ratings) {
        const a = await resolveBottleAccess(ctx.user.id, r.bottle, 'editor');
        if (!a) return fail('conflict', `Bottle ${r.bottle} from that note is no longer accessible; nothing was changed.`);
        restorable.push({ r, bottle: a.bottle });
      }
      const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
      if (!claimed) return fail('conflict', 'That action is already being undone by another request.');

      let del;
      try {
        del = await deleteEntry(ctx.user.id, row.detail?.journalId, ctx.req, { auditMeta: { via: 'undo' } });
      } catch (err) {
        await unclaim(row._id); // nothing restored yet → let the undo be retried
        if (err?.name === 'VersionError') return fail('conflict', 'The journal entry changed mid-undo — retry.');
        throw err;
      }
      let restored = 0; let skipped = 0; let failed = 0;
      for (const { r, bottle } of restorable) {
        // Same changed-since guard as the single-bottle path: only restore
        // while the bottle still carries the rating THIS action set (r.set).
        const current = r.field === 'rating'
          ? { value: bottle.rating ?? null, scale: bottle.ratingScale || '5' }
          : { value: bottle.consumedRating ?? null, scale: bottle.consumedRatingScale || '5' };
        if (r.set && (current.value !== r.set.value || current.scale !== r.set.scale)) { skipped += 1; continue; }
        if (r.field === 'rating') {
          const { updateBottleFields } = require('../services/bottleOps');
          const result = await updateBottleFields(bottle, { rating: r.rating, ratingScale: r.ratingScale || undefined }, ctx.req);
          if (result.error) failed += 1; else restored += 1;
        } else {
          try {
            bottle.consumedRating = r.consumedRating ?? undefined;
            bottle.consumedRatingScale = r.consumedRatingScale || undefined;
            await bottle.save();
            restored += 1;
          } catch {
            failed += 1; // a throw counts like a returned error → honest ratings_failed report
          }
        }
      }
      const parts = [];
      if (restored) parts.push(`${restored} rating(s) restored`);
      if (skipped) parts.push(`${skipped} rating(s) left as-is (changed again since)`);
      if (failed) parts.push(`${failed} rating(s) could NOT be restored`);
      const envelope = {
        summary: `Undid tasting note (${row.detail.count || row.detail.bottles.length} wines)${del.deleted ? ' — journal entry removed' : ' — entry was already gone'}${parts.length ? `, ${parts.join(', ')}` : ''}`,
        data: { undone: 'capture_tasting_note', entry_removed: !!del.deleted, ratings_restored: restored, ratings_skipped: skipped, ...(failed ? { ratings_failed: failed } : {}) },
      };
      await logAction(ctx, { tool: 'undo_last', action: 'tasting_note', viaUndo: true, cellar: row.cellar, detail: { undid: String(row._id) }, result: envelope });
      return ok(envelope.summary, envelope.data);
    }

    const access = await resolveBottleAccess(ctx.user.id, row.bottle, 'editor');
    if (!access) return fail('conflict', 'The bottle from that note is no longer accessible; nothing was changed.');
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That action is already being undone by another request.');

    let del;
    try {
      del = await deleteEntry(ctx.user.id, row.detail?.journalId, ctx.req, { auditMeta: { via: 'undo' } });
    } catch (err) {
      await unclaim(row._id); // nothing restored yet → let the undo be retried
      if (err?.name === 'VersionError') return fail('conflict', 'The journal entry changed mid-undo — retry.');
      throw err;
    }
    let ratingRestored = false;
    let ratingSkipped = false;
    if (row.prev && row.prev.field) {
      const { bottle } = access;
      // Changed-since guard: only restore the previous rating while the bottle
      // still carries the rating THIS action set (row.result records it). If
      // the user re-rated by hand since, their newer intent wins over the undo.
      const set = row.result?.data?.rating_recorded;
      const current = row.prev.field === 'rating'
        ? { value: bottle.rating ?? null, scale: bottle.ratingScale || '5' }
        : { value: bottle.consumedRating ?? null, scale: bottle.consumedRatingScale || '5' };
      if (set && (current.value !== set.value || current.scale !== set.scale)) {
        ratingSkipped = true;
      } else if (row.prev.field === 'rating') {
        const { updateBottleFields } = require('../services/bottleOps');
        const result = await updateBottleFields(bottle, { rating: row.prev.rating, ratingScale: row.prev.ratingScale || undefined }, ctx.req);
        ratingRestored = !result.error;
      } else {
        try {
          bottle.consumedRating = row.prev.consumedRating ?? undefined;
          bottle.consumedRatingScale = row.prev.consumedRatingScale || undefined;
          await bottle.save();
          ratingRestored = true;
        } catch { /* stays false → reported as "rating could NOT be restored" */ }
      }
    }
    const ratingNote = !row.prev?.field ? ''
      : ratingSkipped ? ', rating left as-is (it was changed again since)'
        : ratingRestored ? ', previous rating restored' : ', rating could NOT be restored';
    const envelope = {
      summary: `Undid tasting note${del.deleted ? ' — journal entry removed' : ' — entry was already gone'}${ratingNote}`,
      data: { undone: 'capture_tasting_note', entry_removed: !!del.deleted, rating_restored: row.prev?.field ? ratingRestored : undefined },
    };
    await logAction(ctx, { tool: 'undo_last', action: 'tasting_note', viaUndo: true, bottle: row.bottle, cellar: row.cellar, detail: { undid: String(row._id) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // Wine-list curation — entry add/pricing, undone by the one who made it for as
  // long as they can edit the list's cellar. The entry is located by the
  // wine+vintage+size key recorded in detail (entries have no _id).
  if (row.action === 'winelist_add' || row.action === 'winelist_price') {
    const WineList = require('../models/WineList');
    const { wineListAccess } = require('../services/wineListAccess');
    const d = row.detail || {};
    const access = await wineListAccess(ctx.user.id, d.listId, 'editor');
    // A list that was deleted is one thing, a list out of the user's reach another:
    // that one still has the change, and the undo works again if access comes back.
    if (!access?.allowed && await WineList.exists({ _id: d.listId })) {
      return fail('conflict', 'The cellar of that wine list is not one you can edit now; nothing was changed.');
    }
    const list = access?.wineList ?? null;

    const matches = (e) => String(e.wine) === String(d.wineId)
      && (e.vintage || 'NV') === (d.vintage || 'NV')
      && (e.bottleSize || '750ml') === (d.bottleSize || '750ml');
    // What the action answered then: where it wrote, and the prices it left.
    const left = row.result?.data || {};
    // A list keeps the wines of the way it is not grouped now, so the same wine
    // can stand in both places. The one to undo is where the action wrote: a
    // section (it has a title), or the wines the list groups by itself. Any
    // section will do, for one can be renamed and a wine moved to another.
    const wroteIn = left.section !== undefined ? left.section : d.section;
    const containers = list ? [
      ...(wroteIn !== null ? (list.sections || []).map((s) => s.entries) : []),
      ...(wroteIn == null ? [list.autoGroupEntries || []] : []),
    ] : [];
    // Has the entry still the prices this action gave it? Several people can edit
    // one list: what one of them saved since stays.
    const pricedSince = (e) => (e.listPrice ?? null) !== (left.list_price ?? null)
      || !!e.byGlass !== !!left.by_glass
      || (!!e.byGlass && (e.glassPrice ?? null) !== (left.glass_price ?? null));
    const MSG_PRICED_SINCE = 'The prices of that wine were changed on the list since; nothing was changed.';

    if (row.action === 'winelist_add') {
      const line = containers.flatMap((entries) => entries.filter(matches))[0];
      if (line && pricedSince(line)) return fail('conflict', MSG_PRICED_SINCE);
      // Missing list or entry → the added line is already gone; claiming the
      // row as reversed is the honest terminal state (same as attach_image).
      const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
      if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
      let removed = false;
      for (const entries of containers) {
        const i = entries.findIndex(matches);
        if (i !== -1) { entries.splice(i, 1); removed = true; break; }
      }
      if (removed) {
        try {
          await list.save();
        } catch (err) {
          await unclaim(row._id); // failed → let the undo be retried
          if (err?.name === 'VersionError') return fail('conflict', 'The list changed mid-undo — retry.');
          throw err;
        }
      }
      if (removed) logAudit(ctx.req, 'winelist.entry.update', { type: 'winelist', id: list._id, cellarId: list.cellar }, { wine: String(d.wineId), removed: true, via: 'undo' });
      const envelope = {
        summary: `Undid add to "${d.listName || 'wine list'}"${removed ? ' — entry removed' : ' — entry was already gone'}`,
        data: { undone: 'add_to_list', list_id: d.listId, entry_removed: removed },
      };
      await logAction(ctx, { tool: 'undo_last', action: 'winelist_add', viaUndo: true, cellar: row.cellar, detail: { undid: String(row._id) }, result: envelope });
      return ok(envelope.summary, envelope.data);
    }

    // winelist_price — restore the prev pricing snapshot; if the list or the
    // entry is gone there is nothing to restore onto.
    let entry = null;
    for (const entries of containers) {
      entry = entries.find(matches) || entry;
    }
    if (!entry) return fail('conflict', 'That wine-list entry no longer exists; nothing was changed.');
    if (pricedSince(entry)) return fail('conflict', MSG_PRICED_SINCE);
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
    const prev = row.prev || {};
    entry.listPrice = prev.listPrice === null || prev.listPrice === undefined ? undefined : prev.listPrice;
    entry.byGlass = !!prev.byGlass;
    entry.glassPrice = prev.glassPrice === null || prev.glassPrice === undefined ? undefined : prev.glassPrice;
    entry.glassPriceManual = !!prev.glassPriceManual;
    try {
      await list.save();
    } catch (err) {
      await unclaim(row._id); // failed → let the undo be retried
      if (err?.name === 'VersionError') return fail('conflict', 'The list changed mid-undo — retry.');
      throw err;
    }
    logAudit(ctx.req, 'winelist.entry.update', { type: 'winelist', id: list._id, cellarId: list.cellar }, { wine: String(d.wineId), via: 'undo' });
    const envelope = {
      summary: `Undid pricing change on "${d.listName || 'wine list'}" — previous prices restored`,
      data: { undone: 'update_list_pricing', list_id: d.listId, restored: prev },
    };
    await logAction(ctx, { tool: 'undo_last', action: 'winelist_price', viaUndo: true, cellar: row.cellar, detail: { undid: String(row._id) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // Personal typed key/value data — entries are always the caller's
  // own (only the author ever writes them), so every op is author-scoped and
  // needs no cellar-role re-check.
  if (row.action === 'personal_data') {
    const PersonalDataEntry = require('../models/PersonalDataEntry');
    const d = row.detail || {};

    if (d.op === 'create') {
      // Missing entry → already gone; claiming is the honest terminal state.
      const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
      if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
      const del = await PersonalDataEntry.findOneAndDelete({ _id: d.entryId, author: ctx.user.id });
      if (del) await bumpPersonalData(ctx.user.id, entryAudienceOf(del.targetType, del.bottle));
      const envelope = {
        summary: `Undid personal data add${del ? ` — "${d.key}" removed` : ' — entry was already gone'}`,
        data: { undone: 'add_personal_data', entry_removed: !!del },
      };
      await logAction(ctx, { tool: 'undo_last', action: 'personal_data', viaUndo: true, bottle: row.bottle, cellar: row.cellar, detail: { undid: String(row._id) }, result: envelope });
      return ok(envelope.summary, envelope.data);
    }

    if (d.op === 'update') {
      const entry = await PersonalDataEntry.findOne({ _id: d.entryId, author: ctx.user.id });
      if (!entry) return fail('conflict', 'That entry no longer exists; nothing was changed.');
      const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
      if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
      entry.value = row.prev?.value;
      try {
        await entry.save();
      } catch (err) {
        await unclaim(row._id); // failed → let the undo be retried
        if (err?.name === 'VersionError') return fail('conflict', 'The entry changed mid-undo — retry.');
        throw err;
      }
      await bumpPersonalData(ctx.user.id, entryAudienceOf(entry.targetType, entry.bottle));
      const envelope = {
        summary: `Undid personal data update — "${d.key}" restored to ${JSON.stringify(row.prev?.value)}`,
        data: { undone: 'update_personal_data', entry_id: d.entryId, restored: row.prev?.value },
      };
      await logAction(ctx, { tool: 'undo_last', action: 'personal_data', viaUndo: true, bottle: row.bottle, cellar: row.cellar, detail: { undid: String(row._id) }, result: envelope });
      return ok(envelope.summary, envelope.data);
    }

    if (d.op === 'delete') {
      const PersonalDataKey = require('../models/PersonalDataKey');
      const prev = row.prev || {};
      // The key must still exist (keys are never deleted by this feature, but
      // an account purge could have raced us).
      const key = await PersonalDataKey.findOne({ _id: prev.keyId, user: ctx.user.id });
      if (!key) return fail('conflict', 'The key for that entry no longer exists; nothing was recreated.');
      const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
      if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
      let recreated;
      try {
        recreated = await PersonalDataEntry.create({
          author: ctx.user.id,
          key: key._id,
          targetType: prev.level,
          ...(prev.level === 'wine' ? { wineDefinition: prev.wineDefinition } : { bottle: prev.bottle }),
          value: prev.value,
        });
      } catch (err) {
        await unclaim(row._id); // failed → let the undo be retried
        throw err;
      }
      await bumpPersonalData(ctx.user.id, entryAudienceOf(prev.level, prev.bottle));
      const envelope = {
        summary: `Undid personal data delete — "${d.key}" recreated`,
        data: { undone: 'delete_personal_data', entry_id: recreated._id },
      };
      await logAction(ctx, { tool: 'undo_last', action: 'personal_data', viaUndo: true, bottle: row.bottle, cellar: row.cellar, detail: { undid: String(row._id) }, result: envelope });
      return ok(envelope.summary, envelope.data);
    }

    if (d.op === 'key_update') {
      const PersonalDataKey = require('../models/PersonalDataKey');
      const key = await PersonalDataKey.findOne({ _id: d.keyId, user: ctx.user.id });
      if (!key) return fail('conflict', 'That key no longer exists; nothing was changed.');
      const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
      if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
      // prev carries ONLY the fields that action changed (a rename-only row
      // has no unit, and vice versa), so undoing a rename never touches a unit
      // set elsewhere. A unit restore obeys the same rule as the forward path:
      // never on a key that holds entries.
      const prev = row.prev || {};
      const restoresUnit = Object.prototype.hasOwnProperty.call(prev, 'unit') && (prev.unit || null) !== (key.unit || null);
      if (restoresUnit) {
        const PersonalDataEntry = require('../models/PersonalDataEntry');
        const entries = await PersonalDataEntry.countDocuments({ key: key._id });
        if (entries > 0) {
          await unclaim(row._id);
          return fail('conflict', `"${key.name}" now holds ${entries} entr${entries === 1 ? 'y' : 'ies'} — its unit is part of what each value means and cannot be changed back. Nothing was changed.`);
        }
      }
      // The old allowed values of a list key come back under the forward
      // rule too: a value an entry holds TODAY must stay on the list.
      const restoresOptions = Object.prototype.hasOwnProperty.call(prev, 'enumOptions') && key.type === 'enum';
      if (restoresOptions) {
        const PersonalDataEntry = require('../models/PersonalDataEntry');
        const back = Array.isArray(prev.enumOptions) ? prev.enumOptions : [];
        const dropped = (key.enumOptions || []).filter((o) => !back.includes(o));
        const inUse = dropped.length ? await PersonalDataEntry.distinct('value', { key: key._id, value: { $in: dropped } }) : [];
        if (inUse.length > 0) {
          await unclaim(row._id);
          return fail('conflict', `${inUse.map((v) => `"${v}"`).join(', ')} ${inUse.length === 1 ? 'is' : 'are'} now used by an entry — the old list cannot come back. Nothing was changed.`);
        }
      }
      if (prev.name) { key.name = prev.name; key.nameKey = prev.name.toLowerCase(); }
      if (restoresUnit) key.unit = prev.unit || undefined;
      if (restoresOptions) key.enumOptions = Array.isArray(prev.enumOptions) ? prev.enumOptions : undefined;
      try {
        await key.save();
      } catch (err) {
        await unclaim(row._id); // failed → let the undo be retried
        if (err?.code === 11000) return fail('conflict', `A key called "${prev.name}" exists again — rename it first, then retry.`);
        throw err;
      }
      await bumpPersonalData(ctx.user.id, null, key._id);
      const envelope = {
        summary: `Undid key change — "${key.name}"${restoresUnit ? ` (unit ${JSON.stringify(key.unit || null)})` : ''}${restoresOptions ? ` (allowed values: ${(key.enumOptions || []).join(', ')})` : ''} restored`,
        data: {
          undone: 'update_personal_key',
          key_id: key._id,
          restored: { name: key.name, unit: key.unit || null, ...(restoresOptions ? { options: key.enumOptions || null } : {}) },
        },
      };
      await logAction(ctx, { tool: 'undo_last', action: 'personal_data', viaUndo: true, detail: { undid: String(row._id) }, result: envelope });
      return ok(envelope.summary, envelope.data);
    }

    if (d.op === 'key_delete') {
      const PersonalDataKey = require('../models/PersonalDataKey');
      const prev = row.prev || {};
      const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
      if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
      let recreated;
      try {
        // Same id as before, so an analytics field id noted earlier still resolves.
        recreated = await PersonalDataKey.create({
          _id: prev._id, user: ctx.user.id, name: prev.name, type: prev.type,
          unit: prev.unit || undefined, enumOptions: prev.enumOptions || undefined,
        });
      } catch (err) {
        await unclaim(row._id); // failed → let the undo be retried
        if (err?.code === 11000) return fail('conflict', `A key called "${prev.name}" exists again; nothing was recreated.`);
        throw err;
      }
      await bumpPersonalData(ctx.user.id);
      const envelope = {
        summary: `Undid key delete — "${recreated.name}" recreated`,
        data: { undone: 'delete_personal_key', key_id: recreated._id },
      };
      await logAction(ctx, { tool: 'undo_last', action: 'personal_data', viaUndo: true, detail: { undid: String(row._id) }, result: envelope });
      return ok(envelope.summary, envelope.data);
    }

    return fail('unavailable', 'That personal-data action cannot be undone.');
  }

  // Somm curation of a wine's tasting profile — restores the previous values
  // AND the previous provenance, so undoing a correction hands the row back to
  // the AI enrichment job exactly as it was (source 'ai' → eligible again).
  if (row.action === 'somm_wine_profile') {
    const roles = ctx.user?.roles || [];
    if (!roles.includes('somm') && !roles.includes('admin')) {
      return fail('forbidden_scope', 'Undoing sommelier curation needs the sommelier (or admin) role.');
    }
    const WineDefinition = require('../models/WineDefinition');
    const { restoreProfile } = require('../services/wineProfileOps');
    const wine = await WineDefinition.findById(row.detail?.wineId);
    if (!wine) return fail('conflict', 'That wine no longer exists; nothing to undo.');

    // Claim before mutating, like every other branch here: without it the row
    // stays un-reversed, so undo_last keeps selecting the same edit forever and
    // a concurrent twin can restore the same snapshot twice.
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That action is already being undone by another request.');

    restoreProfile(wine, row.prev || {});
    try {
      await wine.save();
    } catch (err) {
      await unclaim(row._id); // failed → let the undo be retried
      if (err?.name === 'VersionError') return fail('conflict', 'The wine changed mid-undo — retry.');
      throw err;
    }
    require('../services/search').indexWine(wine._id).catch(() => {});
    // The undo changes the embedding text back — the vectors must follow, same as
    // on the original correction.
    require('../services/embeddingJob').reembedActiveVintages(wine._id).catch(() => {});
    // The somm undos audit like the writes they reverse, as registry rows
    // (no cellarId: a member's cellar history never shows them). `via: 'undo'`
    // because this engine serves undo_last and the in-app revert alike.
    logAudit(ctx.req, 'somm.wineProfile.update.undo', { type: 'wine', id: wine._id }, {
      wine: `${wine.producer} — ${wine.name}`,
      source: wine.aiProfile?.source || 'ai',
      via: 'undo',
      ledgerRow: String(row._id),
    });

    const envelope = {
      summary: `Undid tasting-profile edit — ${wine.producer} — ${wine.name} back to ${wine.aiProfile?.source || 'ai'}-sourced`,
      data: { undone: 'set_wine_profile', wine_id: String(wine._id), source: wine.aiProfile?.source || 'ai' },
    };
    await logAction(ctx, { tool: 'undo_last', action: row.action, viaUndo: true, detail: { undid: String(row._id) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // Somm queue removal — re-seeds the pending stub. An upsert, not an insert:
  // if a new bottle add already brought the pair back (or a concurrent undo
  // raced this one on the unique wine+vintage index), the row is simply found
  // and the undo still lands on "it is in the queue again".
  if (row.action === 'somm_maturity_remove') {
    const roles = ctx.user?.roles || [];
    if (!roles.includes('somm') && !roles.includes('admin')) {
      return fail('forbidden_scope', 'Undoing sommelier curation needs the sommelier (or admin) role.');
    }
    const prev = row.prev || {};
    if (!prev.wineDefinition || !prev.vintage) {
      return fail('conflict', 'That removal recorded no wine+vintage; nothing to undo.');
    }
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That action is already being undone by another request.');

    try {
      // The pending stub comes back by upsert; the service fails loudly so
      // the ledger row can be unclaimed and retried (services/maturityOps).
      await require('../services/maturityOps').reseedPendingRow(prev);
    } catch (err) {
      await unclaim(row._id); // nothing restored yet → let the undo be retried
      throw err;
    }
    logAudit(ctx.req, 'somm.maturity.remove.undo', { type: 'wine', id: prev.wineDefinition },
      { vintage: prev.vintage, via: 'undo', ledgerRow: String(row._id) });

    const envelope = {
      summary: `Undid queue removal — vintage ${prev.vintage} is pending again`,
      data: { undone: 'remove_from_maturity_queue', vintage: prev.vintage, status: 'pending' },
    };
    await logAction(ctx, { tool: 'undo_last', action: row.action, viaUndo: true, detail: { undid: String(row._id) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // Somm price-request decline — restores the deleted request from the prev
  // snapshot (upsert on the unique wine+vintage index, like the queue-removal
  // undo above) and lifts the suppression IF this decline created it (a skip
  // that pre-existed the decline is someone else's judgement and stays).
  // The "declined" notifications already sent to requesters stand — same
  // policy as undoing set_vintage_price, whose "price added" ones also stand.
  if (row.action === 'somm_price_decline') {
    const roles = ctx.user?.roles || [];
    if (!roles.includes('somm') && !roles.includes('admin')) {
      return fail('forbidden_scope', 'Undoing sommelier curation needs the sommelier (or admin) role.');
    }
    const prev = row.prev || {};
    if (!prev.wineDefinition || !prev.vintage) {
      return fail('conflict', 'That decline recorded no wine+vintage; nothing to undo.');
    }
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That action is already being undone by another request.');

    let restored;
    try {
      // The request comes back by upsert and only the suppression THIS decline
      // created is lifted, scoped to the caller (services/priceOps).
      restored = await require('../services/priceOps').restoreDeclinedRequest(prev, ctx.user.id);
    } catch (err) {
      await unclaim(row._id); // nothing restored yet → let the undo be retried
      throw err;
    }
    logAudit(ctx.req, 'somm.price.decline.undo', { type: 'wine', id: prev.wineDefinition },
      { vintage: prev.vintage, skipLifted: !!prev.skipCreated, via: 'undo', ledgerRow: String(row._id) });

    const envelope = {
      summary: `Undid price-request decline — vintage ${prev.vintage} is back in the price queue and can be requested again`,
      data: { undone: 'reject_price_request', vintage: prev.vintage, requesters_restored: restored?.requestersRestored ?? (prev.requesters || []).length },
    };
    await logAction(ctx, { tool: 'undo_last', action: row.action, viaUndo: true, detail: { undid: String(row._id) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // Somm correction proposal — withdraws it by DELETING the row, but only
  // while it is still pending: once an admin decided, the decision (and its
  // audit trail) stands and the undo refuses. The delete is status-gated so a
  // decision landing between the pre-check and the delete still wins.
  if (row.action === 'somm_proposal') {
    const roles = ctx.user?.roles || [];
    if (!roles.includes('somm') && !roles.includes('admin')) {
      return fail('forbidden_scope', 'Undoing sommelier curation needs the sommelier (or admin) role.');
    }
    const WineCorrectionProposal = require('../models/WineCorrectionProposal');
    const proposal = await WineCorrectionProposal.findById(row.detail?.proposalId).select('status kind wineDefinition');
    if (!proposal) return fail('conflict', 'That proposal no longer exists; nothing was changed.');
    if (proposal.status !== 'pending') {
      // 'closed' is not a decision: the wine was merged or deleted under the
      // proposal, and the surviving record is where a fix belongs.
      // 'approved' covers the proposals that applied on filing as well, so it
      // is not worded as an admin decision.
      const why = proposal.status === 'closed'
        ? 'That proposal was closed when its wine was merged or deleted — file again against the surviving record if the fix is still needed'
        : proposal.status === 'approved'
          ? (proposal.kind === 'non_wine'
            ? 'That non-wine flag has already been applied — an admin restores the wine in Admin → Wines → Proposals (Decided)'
            : 'That proposal has already been applied — file a further correction to change it')
          : `That proposal has already been ${proposal.status} by an admin — the decision stands`;
      return fail('conflict', `${why}; nothing was undone.`);
    }
    // Claim before mutating, like every other branch here.
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That action is already being undone by another request.');

    let del;
    try {
      del = await WineCorrectionProposal.deleteOne({ _id: proposal._id, status: 'pending' });
    } catch (err) {
      await unclaim(row._id); // nothing deleted yet → let the undo be retried
      throw err;
    }
    if (!del.deletedCount) {
      // Decided in the race window between the pre-check and the delete.
      await unclaim(row._id);
      return fail('conflict', 'That proposal was just decided by an admin — the decision stands; nothing was undone.');
    }
    logAudit(ctx.req, 'somm.wineProposal.create.undo', { type: 'wine', id: proposal.wineDefinition },
      { proposalId: proposal._id, kind: proposal.kind, via: 'undo', ledgerRow: String(row._id) });

    const envelope = {
      summary: `Withdrew the pending ${proposal.kind} proposal — it no longer awaits admin review`,
      data: { undone: 'propose_wine_correction', proposal_id: String(proposal._id), withdrawn: true },
    };
    await logAction(ctx, { tool: 'undo_last', action: row.action, viaUndo: true, detail: { undid: String(row._id) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // Somm curation — registry data, role re-checked.
  if (row.action === 'somm_maturity' || row.action === 'somm_price') {
    const roles = ctx.user?.roles || [];
    if (!roles.includes('somm') && !roles.includes('admin')) {
      return fail('forbidden_scope', 'Undoing sommelier curation needs the sommelier (or admin) role.');
    }
    let profile = null;
    if (row.action === 'somm_maturity') {
      const WineVintageProfile = require('../models/WineVintageProfile');
      profile = await WineVintageProfile.findById(row.detail?.profileId);
      if (!profile) return fail('conflict', 'That maturity profile no longer exists; nothing was changed.');
    }
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That action is already being undone by another request.');

    let envelope;
    if (row.action === 'somm_price') {
      let del;
      try {
        del = await require('../services/priceOps').removePriceSnapshot({ entryId: row.detail?.entryId, actorId: ctx.user.id });
      } catch (err) {
        await unclaim(row._id); // nothing removed → let the undo be retried
        throw err;
      }
      logAudit(ctx.req, 'somm.price.add.undo', { type: 'wine', id: row.detail?.wineId },
        { vintage: row.detail?.vintage, entryId: row.detail?.entryId, removed: !!del.deletedCount, via: 'undo', ledgerRow: String(row._id) });
      envelope = { summary: del.deletedCount ? `Undid price entry — snapshot for vintage ${row.detail?.vintage} removed` : 'Price snapshot was already gone; ledger marked undone.', data: { undone: 'set_vintage_price', removed: !!del.deletedCount } };
    } else {
      const prev = row.prev || {};
      try {
        // The snapshot re-applied field for field, saved, and the owners'
        // data version moved (services/maturityOps).
        await require('../services/maturityOps').restoreWindow(profile, prev);
      } catch (err) {
        await unclaim(row._id); // failed → let the undo be retried
        if (err?.name === 'VersionError') return fail('conflict', 'The profile changed mid-undo — retry.');
        // The row left the queue between the load above and this save.
        if (err?.name === 'DocumentNotFoundError') return fail('conflict', 'That maturity profile no longer exists; nothing was changed.');
        throw err;
      }
      // reset_maturity_row ledgers as somm_maturity too, marked detail.reset.
      logAudit(ctx.req, row.detail?.reset ? 'somm.maturity.reset.undo' : 'somm.maturity.review.undo',
        { type: 'wine', id: profile.wineDefinition },
        { vintage: row.detail?.vintage, status: profile.status, via: 'undo', ledgerRow: String(row._id) });
      envelope = { summary: `Undid maturity review — vintage ${row.detail?.vintage} back to ${profile.status}`, data: { undone: 'set_vintage_maturity', profile_id: String(profile._id), status: profile.status } };
    }
    await logAction(ctx, { tool: 'undo_last', action: row.action, viaUndo: true, detail: { undid: String(row._id) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // Bulk add — many bottles, all-or-nothing pre-verify then claim.
  if (row.action === 'bulk_add') {
    const { removeBottleCascade } = require('../services/bottleOps');
    const ids = row.detail?.bottles || [];
    if (!ids.length) return fail('conflict', 'That bulk add recorded no bottles; nothing to undo.');
    const resolved = [];
    for (const id of ids) {
      const a = await resolveBottleAccess(ctx.user.id, id, 'editor');
      if (!a) return fail('conflict', `Bottle ${id} from that batch is no longer accessible; nothing was changed.`);
      if (a.bottle.status !== 'active') return fail('conflict', `Bottle ${id} from that batch has been ${a.bottle.status} since; undo it individually first. Nothing was changed.`);
      resolved.push(a.bottle);
    }
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That batch is already being undone by another request.');
    const removed = [];
    const failures = [];
    for (const b of resolved) {
      try {
        const r = await removeBottleCascade(b, ctx.req, 'bottle.undo');
        if (r.error) failures.push({ bottle_id: String(b._id), error: r.error.message });
        else removed.push(String(b._id));
      } catch (err) { failures.push({ bottle_id: String(b._id), error: err.message }); }
    }
    // A batch that MINTED registry wines rolls them back too, when nothing
    // else references them (the launch-day orphaned-wine + pending-maturity-
    // profile report). Conservative guards + best-effort in registryGc.
    const winesRemoved = [];
    if (!failures.length && Array.isArray(row.detail?.createdWineIds)) {
      const { gcOrphanMintedWine } = require('../services/registryGc');
      for (const wid of row.detail.createdWineIds) {
        const gc = await gcOrphanMintedWine(wid, ctx.req);
        if (gc.removed) winesRemoved.push(String(wid));
      }
    }
    const envelope = { summary: `Undid bulk add — ${removed.length} bottle(s) removed${winesRemoved.length ? `, ${winesRemoved.length} newly-created registry wine(s) rolled back` : ''}${failures.length ? `, ${failures.length} FAILED (remove those manually)` : ''}`, data: { undone: 'bulk_add', removed_bottle_ids: removed, ...(winesRemoved.length ? { removed_wine_ids: winesRemoved } : {}), ...(failures.length ? { failures } : {}) } };
    await logAction(ctx, { tool: 'undo_last', action: 'undo_add', viaUndo: true, cellar: row.cellar, detail: { undid: String(row._id), count: resolved.length, ...(winesRemoved.length ? { winesRemoved } : {}) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // Lot update (update_bottle apply_to_lot) — the drink window / price written
  // to every bottle of a wine and vintage at once. prev is keyed by bottle id;
  // every bottle is re-verified before anything is restored, then the whole
  // lot goes back together (a partial restore would leave the lot uneven,
  // which is the very thing the feature exists to prevent).
  if (row.action === 'lot_update') {
    const { updateBottleFields } = require('../services/bottleOps');
    const prevById = row.prev && typeof row.prev === 'object' ? row.prev : {};
    const ids = Object.keys(prevById);
    if (!ids.length) return fail('conflict', 'That lot update has no recorded previous values; nothing was changed.');
    // The bottles are independent: one removed since (added by mistake, then
    // undone) has nothing to restore and must not block the rest. A bottle
    // that still exists but is no longer editable does block — restoring
    // around it would leave the lot uneven on purpose.
    const resolved = [];
    const missing = [];
    for (const id of ids) {
      const exists = await Bottle.exists({ _id: id });
      if (!exists) { missing.push(id); continue; }
      const a = await resolveBottleAccess(ctx.user.id, id, 'editor');
      if (!a) return fail('conflict', `Bottle ${id} from that lot update is no longer accessible; nothing was changed.`);
      resolved.push(a.bottle);
    }
    if (!resolved.length) return fail('conflict', 'Every bottle of that lot update has been removed since; nothing to restore.');
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That lot update is already being undone by another request.');
    const restored = [];
    const failures = [];
    for (const b of resolved) {
      try {
        const r = await updateBottleFields(b, prevById[String(b._id)] || {}, ctx.req, { restoringPrev: true });
        if (r.error) failures.push({ bottle_id: String(b._id), error: r.error.message });
        else restored.push(String(b._id));
      } catch (err) { failures.push({ bottle_id: String(b._id), error: err.message }); }
    }
    if (failures.length) {
      // Keep the row undoable for exactly what is still outstanding, so a
      // claimed-but-partial undo can be retried. Nothing restored → plain
      // unclaim; some restored → prev shrinks to the failed bottles so the
      // next undo touches only those.
      const outstanding = {};
      for (const f of failures) outstanding[f.bottle_id] = prevById[f.bottle_id];
      await McpActionLog.updateOne({ _id: row._id }, { $set: { reversed: false, prev: outstanding } }).catch(() => {});
      if (!restored.length) {
        return fail('conflict', `Cannot undo that lot update right now: ${failures[0].error} Nothing was changed — retry.`);
      }
    }
    const envelope = {
      summary: `Undid lot update — previous values restored on ${restored.length} bottle(s)` +
        (failures.length ? `, ${failures.length} not yet (undo_last again restores those)` : '') +
        (missing.length ? `, ${missing.length} removed since (nothing to restore)` : ''),
      data: {
        undone: 'update_bottle', restored_bottle_ids: restored,
        ...(failures.length ? { failures, retry: 'undo_last again restores the bottles that failed' } : {}),
        ...(missing.length ? { removed_bottle_ids: missing } : {}),
      },
    };
    await logAction(ctx, { tool: 'undo_last', action: 'lot_update', viaUndo: true, bottle: row.bottle, cellar: row.cellar, detail: { undid: String(row._id), count: restored.length, ...(failures.length ? { outstanding: failures.length } : {}) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // Delivery of several bottles (mark_arrived with several ids) — prev is keyed
  // by bottle id, with the cellar each arrived in. Like bulk_add, the whole
  // delivery is verified before anything changes and then goes back together:
  // one bottle that was placed or drunk refuses the undo rather than leaving a
  // half-undone delivery. A bottle deleted since has nothing to restore and
  // does not block the rest.
  if (row.action === 'arrive_bulk') {
    const prevById = row.prev && typeof row.prev === 'object' ? row.prev : {};
    const ids = Object.keys(prevById);
    if (!ids.length) return fail('conflict', 'That delivery recorded no bottles; nothing was changed.');
    const resolved = [];
    const missing = [];
    for (const id of ids) {
      if (!(await Bottle.exists({ _id: id }))) { missing.push(id); continue; }
      const a = await resolveBottleAccess(ctx.user.id, id, 'editor');
      if (!a) return fail('conflict', `Bottle ${id} from that delivery is no longer accessible; nothing was changed.`);
      const blocker = await arrivalUndoBlocker(a.bottle, prevById[id].cellar);
      if (blocker) return fail('conflict', `That delivery cannot be undone: ${blocker} (bottle ${id}). Nothing was changed.`);
      resolved.push(a.bottle);
    }
    if (!resolved.length) return fail('conflict', 'Every bottle of that delivery has been removed since; nothing to restore.');
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That delivery is already being undone by another request.');
    const restored = [];
    const failures = [];
    for (const b of resolved) {
      try {
        const r = await putBackOnOrder(b, prevById[String(b._id)], ctx);
        if (r.conflict) failures.push({ bottle_id: String(b._id), error: 'changed by another request just now' });
        else restored.push(String(b._id));
      } catch (err) { failures.push({ bottle_id: String(b._id), error: err.message }); }
    }
    if (failures.length) {
      // Keep the row undoable for exactly what is still outstanding: some
      // restored → prev shrinks to the failed bottles, so the next undo
      // touches only those; none restored → plain unclaim.
      const outstanding = {};
      for (const f of failures) outstanding[f.bottle_id] = prevById[f.bottle_id];
      await McpActionLog.updateOne({ _id: row._id }, { $set: { reversed: false, prev: outstanding } }).catch(() => {});
      if (!restored.length) {
        return fail('conflict', `Cannot undo that delivery right now: ${failures[0].error}. Nothing was changed — retry.`);
      }
    }
    const envelope = {
      summary: `Undid delivery — ${restored.length} bottle(s) are on order again` +
        (failures.length ? `, ${failures.length} not yet (undo_last again restores those)` : '') +
        (missing.length ? `, ${missing.length} removed since (nothing to restore)` : ''),
      data: {
        undone: 'mark_arrived', restored_bottle_ids: restored, status: ORDERED_STATUS,
        ...(failures.length ? { failures, retry: 'undo_last again restores the bottles that failed' } : {}),
        ...(missing.length ? { removed_bottle_ids: missing } : {}),
      },
    };
    await logAction(ctx, { tool: 'undo_last', action: 'unarrive', viaUndo: true, bottle: row.bottle, cellar: row.cellar, detail: { undid: String(row._id), count: restored.length, ...(failures.length ? { outstanding: failures.length } : {}) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // Open-bottle tracking: open / pour / close. Changed-since
  // guards compare against what THIS action recorded, so an undo never
  // clobbers open-state the user changed by hand in between.
  if (['open', 'pour', 'close'].includes(row.action)) {
    const { closeBottle, putBackInSlot, removeFromRacks } = require('../services/bottleOps');
    const { logAudit } = require('../services/audit');
    const access = await resolveBottleAccess(ctx.user.id, row.bottle, 'editor');
    if (!access) return fail('conflict', 'The bottle from that action is no longer accessible; nothing was changed.');
    const { bottle } = access;

    // Consumed since the action: the open-bottle fields on a consumed record
    // are preserved DRINKING HISTORY (consume deliberately keeps them) — an
    // undo must never rewrite or erase them. Same invariant the restore-undo
    // branch enforces on status.
    if (CONSUMED_STATUSES.includes(bottle.status)) {
      return fail('conflict', 'That cannot be undone: the bottle has been consumed since, and its open-bottle history is part of the consumption record now. Use restore_bottle first if the consume itself was the mistake. Nothing was changed.');
    }

    if (row.action === 'open') {
      const openedAt = row.detail?.openedAt ? new Date(row.detail.openedAt).getTime() : null;
      if (!bottle.openedAt || !openedAt || new Date(bottle.openedAt).getTime() !== openedAt) {
        return fail('conflict', 'That open cannot be undone: the bottle\'s open state changed since. Use close_bottle to clear it explicitly. Nothing was changed.');
      }
      if ((bottle.pours || []).length > 0) {
        return fail('conflict', 'That open cannot be undone: pours have been recorded since and undoing would discard them. Use close_bottle if you really want the open state (and its pours) cleared. Nothing was changed.');
      }
      const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
      if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
      let result;
      try {
        result = await closeBottle(bottle, ctx.req);
      } catch (err) {
        await unclaim(row._id); // nothing persisted → let the undo be retried (M1 class)
        if (err?.name === 'VersionError') return fail('conflict', 'The bottle changed mid-undo — retry.');
        throw err;
      }
      if (result.error) {
        await unclaim(row._id); // nothing changed → let the undo be retried
        return fail('conflict', `Cannot undo that open: ${result.error.message}`);
      }
      const back = result.putBack;
      const envelope = {
        summary: `Undid open — ${bottleLabel(bottle)} is unopened again${back ? `, back in slot ${back.position}` : ''}`,
        data: { undone: 'open_bottle', bottle_id: bottle._id, open: false, put_back: back ? { rack_id: back.rackId, rack_name: back.rackName || null, position: back.position } : null },
      };
      await logAction(ctx, { tool: 'undo_last', action: 'close', viaUndo: true, bottle: bottle._id, cellar: bottle.cellar, detail: { undid: String(row._id) }, result: envelope });
      return ok(envelope.summary, envelope.data);
    }

    if (row.action === 'pour') {
      if (!bottle.openedAt) return fail('conflict', 'That pour cannot be undone: the bottle is no longer marked open. Nothing was changed.');
      const count = row.detail?.count || 1;
      const ml = row.detail?.ml;
      const pours = bottle.pours || [];
      // Only remove while the tail still IS this action's pours (same ml, at
      // least count of them) — a hand-recorded pour since then wins.
      const tail = pours.slice(-count);
      if (tail.length < count || (ml != null && tail.some((p) => p.ml !== ml))) {
        return fail('conflict', 'That pour cannot be undone: the recorded pours changed since. Nothing was changed.');
      }
      const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
      if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
      let closedToo = false;
      let back = null;
      const from = bottle.openedFromSlot
        ? { rack: bottle.openedFromSlot.rack, position: bottle.openedFromSlot.position }
        : null;
      try {
        bottle.pours.splice(bottle.pours.length - count, count);
        // The pour that implicitly OPENED the bottle undoes the open too — but
        // only while nothing else touched the open state (no pours left, same
        // openedAt as the implicit open recorded).
        const implicitAt = row.detail?.implicitOpen && row.detail?.openedAt ? new Date(row.detail.openedAt).getTime() : null;
        if (implicitAt && bottle.pours.length === 0 && bottle.openedAt && new Date(bottle.openedAt).getTime() === implicitAt) {
          bottle.openedAt = null;
          bottle.preservationMethod = undefined;
          bottle.openBottleNotifiedAt = null;
          bottle.openedFromSlot = null;
          closedToo = true;
        }
        await bottle.save();
      } catch (err) {
        await unclaim(row._id); // nothing persisted → let the undo be retried
        if (err?.name === 'VersionError') return fail('conflict', 'The bottle changed mid-undo — retry.');
        throw err;
      }
      // The implicit open took it out of its rack: back into that slot, as
      // closeBottle does, while the slot is free.
      if (closedToo && from) back = await putBackInSlot(bottle._id, bottle.cellar, from);
      const undone = { type: 'bottle', id: bottle._id, cellarId: bottle.cellar };
      if (back) logAudit(ctx.req, 'bottle.open_undo', undone, { putBackInRack: true });
      else logAudit(ctx.req, closedToo ? 'bottle.open_undo' : 'bottle.pour_undo', undone);
      const envelope = {
        summary: `Undid pour — ${count > 1 ? `${count} glasses` : 'a glass'} removed from ${bottleLabel(bottle)}${closedToo ? ' (and its implicit open cleared)' : ''}${back ? `, back in slot ${back.position}` : ''}`,
        data: { undone: 'pour_glass', bottle_id: bottle._id, pours_removed: count, open: !closedToo },
      };
      await logAction(ctx, { tool: 'undo_last', action: 'pour', viaUndo: true, bottle: bottle._id, cellar: bottle.cellar, detail: { undid: String(row._id) }, result: envelope });
      return ok(envelope.summary, envelope.data);
    }

    // close — restore the prev open-state snapshot (openedAt, method, pours,
    // notified marker). Refuse if the bottle was re-opened since: the newer
    // open state is the user's current intent.
    if (bottle.openedAt) {
      return fail('conflict', 'That close cannot be undone: the bottle has been opened again since. Nothing was changed.');
    }
    const prev = row.prev || {};
    if (!prev.openedAt) return fail('conflict', 'That close recorded no previous open state; nothing to restore.');
    // A rack whose shape was edited since the close: the slot the bottle had
    // left has another number now, so it comes back open without one.
    const renumbered = prev.openedFromSlot && row.createdAt
      ? await Rack.exists({ _id: prev.openedFromSlot.rack, renumberedAt: { $gt: row.createdAt } })
      : null;
    const slotStillMeant = !renumbered;
    const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
    if (!claimed) return fail('conflict', 'That action is already being undone by another request.');
    try {
      bottle.openedAt = new Date(prev.openedAt);
      bottle.preservationMethod = prev.preservationMethod || undefined;
      bottle.pours = (prev.pours || []).map((p) => ({ at: p.at, ml: p.ml }));
      bottle.openBottleNotifiedAt = prev.openBottleNotifiedAt ? new Date(prev.openBottleNotifiedAt) : null;
      bottle.openedFromSlot = prev.openedFromSlot && slotStillMeant
        ? { rack: prev.openedFromSlot.rack, position: prev.openedFromSlot.position }
        : null;
      await bottle.save();
    } catch (err) {
      await unclaim(row._id); // nothing persisted → let the undo be retried
      if (err?.name === 'VersionError') return fail('conflict', 'The bottle changed mid-undo — retry.');
      throw err;
    }
    // The close put it back in its slot: out again, as it was while open —
    // only while it still sits in exactly that slot (moved since: leave it).
    const putBack = row.detail?.putBack;
    if (putBack && prev.openedFromSlot) {
      const stillThere = await Rack.exists({
        _id: prev.openedFromSlot.rack,
        slots: { $elemMatch: { bottle: bottle._id, position: prev.openedFromSlot.position } },
      });
      if (stillThere) await removeFromRacks(bottle._id);
    }
    logAudit(ctx.req, 'bottle.open', { type: 'bottle', id: bottle._id, cellarId: bottle.cellar }, { preservationMethod: bottle.preservationMethod, via: 'undo' });
    const envelope = {
      summary: `Undid close — ${bottleLabel(bottle)} is open again (${bottle.preservationMethod || 'unknown method'}, ${bottle.pours.length} pour(s) restored)`,
      data: { undone: 'close_bottle', bottle_id: bottle._id, open: true, pours: bottle.pours.length },
    };
    await logAction(ctx, { tool: 'undo_last', action: 'open', viaUndo: true, bottle: bottle._id, cellar: bottle.cellar, detail: { undid: String(row._id) }, result: envelope });
    return ok(envelope.summary, envelope.data);
  }

  // Bottle-centric: consume / restore / add / update.
  const access = await resolveBottleAccess(ctx.user.id, row.bottle, 'editor');
  if (!access) return fail('conflict', 'The bottle from that action is no longer accessible; nothing was changed.');
  const { bottle } = access;

  let envelope;
  let reverseEntry;
  if (row.action === 'add') {
    const { removeBottleCascade } = require('../services/bottleOps');
    const result = await removeBottleCascade(bottle, ctx.req, 'bottle.undo');
    if (result.error) return fail('conflict', `Cannot undo that add: ${result.error.message} Nothing was changed.`);
    // If THIS add minted the registry wine (detail.wine_created), roll the
    // wine + its seeded maturity profile back too when nothing else uses it.
    let wineRolledBack = false;
    if (row.detail?.wine_created && row.detail?.wine) {
      const { gcOrphanMintedWine } = require('../services/registryGc');
      wineRolledBack = (await gcOrphanMintedWine(row.detail.wine, ctx.req)).removed;
    }
    envelope = { summary: `Undid add — ${bottleLabel(bottle)} removed from the cellar${wineRolledBack ? ' (its newly-created registry wine was rolled back too)' : ''}`, data: { undone: 'add_bottle', bottle_id: bottle._id, ...(wineRolledBack ? { removed_wine_id: String(row.detail.wine) } : {}) } };
    reverseEntry = { action: 'undo_add', prev: null };
  } else if (row.action === 'update') {
    const { updateBottleFields } = require('../services/bottleOps');
    const prevFields = row.prev || {};
    if (Object.keys(prevFields).length === 0) return fail('conflict', 'That update has no recorded previous values; nothing was changed.');
    const result = await updateBottleFields(bottle, prevFields, ctx.req, { restoringPrev: true });
    if (result.error) return fail('conflict', `Cannot undo that update: ${result.error.message}`);
    envelope = { summary: `Undid update on ${bottleLabel(bottle)} — restored: ${Object.keys(prevFields).join(', ')}`, data: { undone: 'update_bottle', bottle_id: bottle._id, restored: result.changes } };
    reverseEntry = { action: 'update', prev: result.prev };
  } else if (row.action === 'consume') {
    // consumedAt rides along so that undoing THIS undo re-consumes on the day
    // the user actually recorded, not on the day of the undo.
    const prevSnapshot = { reason: bottle.consumedReason || bottle.status, note: bottle.consumedNote, rating: bottle.consumedRating, ratingScale: bottle.consumedRatingScale, consumedAt: bottle.consumedAt || undefined };
    const result = await restoreBottle(bottle, ctx.req);
    if (result.error) return fail('conflict', `Cannot undo that consume: ${result.error.message}`);
    envelope = { summary: `Undid consume — ${bottleLabel(bottle)} is back in the cellar (unplaced)`, data: { undone: 'consume_bottle', bottle_id: bottle._id, status: 'active' } };
    reverseEntry = { action: 'restore', prev: prevSnapshot };
  } else if (row.action === 'arrive') {
    // Back on order — only while it is still simply in the cellar it arrived in.
    const blocker = await arrivalUndoBlocker(bottle, row.cellar);
    if (blocker) return fail('conflict', `That arrival cannot be undone: ${blocker}. Nothing was changed.`);
    const undone = await putBackOnOrder(bottle, row.prev || {}, ctx);
    if (undone.conflict) return fail('conflict', 'The bottle was changed by another request just now; nothing was undone. Try again.');
    envelope = { summary: `Undid arrival — ${bottleLabel(bottle)} is on order again`, data: { undone: 'mark_arrived', bottle_id: bottle._id, status: ORDERED_STATUS } };
    reverseEntry = { action: 'unarrive', prev: null };
  } else { // restore
    if (CONSUMED_STATUSES.includes(bottle.status)) {
      return fail('conflict', 'That restore cannot be undone: the bottle has been consumed again since. Nothing was changed.');
    }
    const prev = row.prev || {};
    const result = await consumeBottle(bottle, { reason: prev.reason || 'drank', note: prev.note, rating: prev.rating, ratingScale: prev.ratingScale, consumedAt: prev.consumedAt }, ctx.req);
    if (result.error) return fail('conflict', `Cannot undo that restore: ${result.error.message}`);
    envelope = { summary: `Undid restore — ${bottleLabel(bottle)} is consumed again (${bottle.status})`, data: { undone: 'restore_bottle', bottle_id: bottle._id, status: bottle.status } };
    reverseEntry = { action: 'consume', prev: null };
  }

  // Claim + record. The reversal already happened above; on the rare race where
  // another request reversed the row first, the mutation is idempotent-ish
  // (re-removing/re-restoring a bottle already in that state is a no-op-conflict
  // the reversal fns guard), and the second logAction is harmless bookkeeping.
  const claimed = await McpActionLog.findOneAndUpdate({ _id: row._id, reversed: false }, { $set: { reversed: true, idempotencyKey: null } });
  if (!claimed) return fail('conflict', 'That action was just reversed by another request.');
  await logAction(ctx, { tool: 'undo_last', ...reverseEntry, viaUndo: true, bottle: bottle._id, cellar: bottle.cellar, detail: { undid: String(row._id) }, result: envelope });
  return ok(envelope.summary, envelope.data);
}

/** Find + reverse the caller's newest reversible un-reversed action (undo_last). */
async function revertLatest(ctx, helpers) {
  const row = await McpActionLog.findOne({
    user: ctx.user.id,
    reversed: false,
    viaUndo: { $ne: true },
    action: { $in: reversibleActionsFor(ctx.scopes) },
    createdAt: { $gte: new Date(Date.now() - RESTORE_WINDOW_MS) },
  }).sort({ createdAt: -1 });
  if (!row) return helpers.fail('not_found', 'No recent MCP action to undo — nothing has been changed through MCP in the last few days.');
  return revertLedgerRow(row, ctx, helpers);
}

module.exports = { revertLedgerRow, revertLatest, reversibleActionsFor, WRITE_REVERSIBLE, CONSUME_REVERSIBLE };
