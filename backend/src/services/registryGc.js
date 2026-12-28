/**
 * Garbage-collect a registry wine that an UNDONE action minted — the fix for
 * the launch-day report: undoing a bulk_add removed the bottles but left the
 * freshly-created WineDefinition and its auto-seeded pending maturity profile
 * orphaned in the somm queue.
 *
 * DELIBERATELY CONSERVATIVE. The registry is shared, so the wine is deleted
 * only when every guard agrees nothing else has grown around it:
 *   - zero bottles reference it (ANY user, ANY status — active or history);
 *   - no photo of it is registry content — the wine's chosen picture or any
 *     approved public photo (the shared rule, services/photoRetention); such
 *     a photo outlives its bottle and belongs to every owner, so keep;
 *   - every maturity profile is still the auto-seeded 'pending' stub
 *     (a somm reviewed one → keep everything);
 *   - no member content points at it: a wishlist item, a review, a journal
 *     pairing, a wine-list entry and the rest (services/wineReferences). An
 *     import to the wishlist creates a wine with no bottle at all, and so does
 *     telling Cellarion about a wine.
 * If any guard fails the wine simply stays — the undo of the bottles is
 * already complete and correct.
 *
 * Cleanup on success: pending profiles, the wine's remaining images — the
 * uploader's own: pending, private, label scans — (rows + files), embedding
 * rows with their vectors (best-effort), the Meilisearch
 * document, the WineDefinition itself, and a wine.undo_create audit entry.
 *
 * Callers pass wine ids their OWN ledger row recorded as created (add_bottle
 * detail.wine_created / bulk_add detail.createdWineIds) — never arbitrary ids.
 * Account erasure (services/userData/sharedRegistry.js) and the daily sweep
 * (services/uncheckedWineSweepJob.js) pass wines that no curator had checked
 * yet, and so does services/wineTips for a wine that was told and is known by
 * now, each with its own audit action and with `onlyIf`: a filter the wine
 * must still match when it is deleted, so a wine a curator published in the
 * meantime stays.
 *
 * Returns { removed: boolean, reason?: string }. Never throws.
 */
const mongoose = require('mongoose');
const WineDefinition = require('../models/WineDefinition');
const WineVintageProfile = require('../models/WineVintageProfile');
const Bottle = require('../models/Bottle');
const BottleImage = require('../models/BottleImage');
const DeletedBottle = require('../models/DeletedBottle');
const { logAudit } = require('./audit');
const { REGISTRY_PHOTO } = require('./photoRetention');
const { forgetTextsOf } = require('./wineTexts');

/**
 * Everything the mint created with a wine, once the wine itself is gone and not
 * before: one that stays after all keeps its photos and its profiles.
 */
async function cleanUpAfter(wineId) {
  await WineVintageProfile.deleteMany({ wineDefinition: wineId, status: 'pending' });

  // Embeddings: the rows hold the vectors, so deleting them is the whole
  // cleanup. Best-effort.
  try {
    const WineEmbedding = require('../models/WineEmbedding');
    await WineEmbedding.deleteMany({ wineDefinition: wineId });
  } catch { /* embedding cleanup is best-effort */ }
  await forgetTextsOf(wineId);

  // The images left are the uploader's own (rows + files). unlinkImageFiles
  // is best-effort.
  const images = await BottleImage.find({ wineDefinition: wineId });
  if (!images.length) return;
  const { unlinkImageFiles } = require('./imageProcessor');
  for (const img of images) {
    try { await unlinkImageFiles(img); } catch { /* file may already be gone */ }
  }
  await BottleImage.deleteMany({ wineDefinition: wineId });
}

async function gcOrphanMintedWine(wineId, req, { action = 'wine.undo_create', via = 'undo', onlyIf = null } = {}) {
  try {
    if (!mongoose.isValidObjectId(wineId)) return { removed: false, reason: 'invalid id' };
    const wine = await WineDefinition.findById(wineId).select('name producer verifiedChecks pendingIdentity uncheckedIdentity draft');
    if (!wine) return { removed: false, reason: 'already gone' };
    if (onlyIf && Object.entries(onlyIf).some(([field, value]) => wine[field] !== value)) {
      return { removed: false, reason: 'no longer in the state it was to be removed in' };
    }

    const bottleCount = await Bottle.countDocuments({ wineDefinition: wineId });
    if (bottleCount > 0) return { removed: false, reason: `${bottleCount} bottle(s) still reference it` };
    // A bottle in someone's "Recently deleted" may still come back to it.
    const trashedCount = await DeletedBottle.countDocuments({ wineDefinition: wineId });
    if (trashedCount > 0) return { removed: false, reason: `${trashedCount} recently deleted bottle(s) may be restored to it` };

    const registryPhotos = await BottleImage.countDocuments({ wineDefinition: wineId, ...REGISTRY_PHOTO });
    if (registryPhotos > 0) return { removed: false, reason: 'has a published photo' };

    const reviewedProfiles = await WineVintageProfile.countDocuments({
      wineDefinition: wineId,
      status: { $ne: 'pending' },
    });
    if (reviewedProfiles > 0) return { removed: false, reason: 'a maturity profile was reviewed' };

    // An admin cleared a data-quality check on this row — never let a user's
    // undo silently delete curated registry data.
    if ((wine.verifiedChecks || []).length > 0) {
      return { removed: false, reason: 'an admin verified a data-quality check on it' };
    }

    // Member content other than bottles. A failed look-up counts as "in use".
    const { firstMemberReference } = require('./wineReferences');
    const reference = await firstMemberReference(wineId);
    if (reference) return { removed: false, reason: `member content still references it (${reference})` };

    // Asked again right before the delete, as the look-ups above take a moment: a
    // bottle added meanwhile must not be left pointing at nothing, nor a member's
    // telling. The bottles last: the other look-up is a dozen queries.
    if (await firstMemberReference(wineId) || await Bottle.countDocuments({ wineDefinition: wineId }) > 0) {
      return { removed: false, reason: 'a bottle or other member content was added while it was being removed' };
    }
    const deleted = await WineDefinition.deleteOne({ _id: wineId, ...(onlyIf || {}) });
    if (deleted && deleted.deletedCount === 0) {
      return { removed: false, reason: 'it changed while it was being removed' };
    }
    require('./search').removeWine(wineId);
    logAudit(req, action,
      { type: 'wine', id: wineId },
      { name: wine.name, producer: wine.producer, via });

    // The wine is gone; what is left of it is not worth failing for.
    await cleanUpAfter(wineId).catch((err) => console.warn('[registryGc] clean-up after a removed wine failed (non-fatal):', err.message));

    return { removed: true };
  } catch (err) {
    // The bottles' undo already succeeded — a GC failure must never fail it.
    console.warn('[registryGc] gcOrphanMintedWine failed (non-fatal):', err.message);
    return { removed: false, reason: 'gc error' };
  }
}

module.exports = { gcOrphanMintedWine };
