/**
 * Permanent cellar deletion — the single cascade used by BOTH the admin
 * permanent-delete route and the 30-day retention job, so the two paths can
 * never diverge.
 *
 * Cascade order matters:
 *  - image files are unlinked BEFORE their BottleImage docs are deleted (the
 *    docs hold the only reference to the files on disk). Registry photos
 *    (services/photoRetention: the wine's picture, or any photo approved as
 *    public) are kept — only their dead bottle ref is detached — matching
 *    the userDataRegistry pattern.
 *  - wine lists are deleted HERE, not on soft-delete: the soft delete is
 *    reversible, so curated lists (and their uploaded logo files) must
 *    survive until the retention window closes.
 */
const Bottle = require('../models/Bottle');
const BottleImage = require('../models/BottleImage');
const Rack = require('../models/Rack');
const CellarLayout = require('../models/CellarLayout');
const CellarValueSnapshot = require('../models/CellarValueSnapshot');
const ImportSession = require('../models/ImportSession');
const ImportArchive = require('../models/ImportArchive');
const PendingShare = require('../models/PendingShare');
const WineList = require('../models/WineList');
const ClimateDevice = require('../models/ClimateDevice');
const LightController = require('../models/LightController');
const RackLightMap = require('../models/RackLightMap');
const Cellar = require('../models/Cellar');
const WineRequest = require('../models/WineRequest');
const { deleteLogoFilesFor } = require('./wineListLogos');
const { unlinkImageFiles } = require('./imageProcessor');
const { REGISTRY_PHOTO, OWN_PHOTO } = require('./photoRetention');

/**
 * Hard-delete a cellar and everything that only exists because of it.
 * The caller is responsible for authorization and for verifying the cellar
 * is soft-deleted; this function just executes the cascade.
 *
 * @param {import('mongoose').Types.ObjectId|string} cellarId
 * @returns {{ racksDeleted: number, bottlesDeleted: number, imagesDeleted: number }}
 */
async function purgeCellarPermanently(cellarId) {
  const bottleIds = await Bottle.find({ cellar: cellarId }).distinct('_id');

  // Wine requests that exist only because of this cellar's bottles go with
  // them — a request whose every referencing bottle is being purged can never
  // be resolved into anything (soft-delete already withdrew it from the admin
  // queue; this closes the loop). Resolved/rejected requests are HISTORY and
  // stay; a request also feeding another cellar's bottles stays pending
  // there. Computed BEFORE Bottle.deleteMany below, or the "referenced
  // elsewhere" check would see an already-emptied collection.
  const reqIds = await Bottle.distinct('pendingWineRequest', {
    cellar: cellarId, pendingWineRequest: { $ne: null },
  });
  if (reqIds.length > 0) {
    const elsewhere = await Bottle.distinct('pendingWineRequest', {
      cellar: { $ne: cellarId }, pendingWineRequest: { $in: reqIds },
    });
    const elsewhereSet = new Set(elsewhere.map(String));
    const onlyHere = reqIds.filter((id) => !elsewhereSet.has(String(id)));
    if (onlyHere.length > 0) {
      await WineRequest.deleteMany({
        _id: { $in: onlyHere },
        status: { $in: ['pending', 'withdrawn'] },
      });
    }
  }

  let imagesDeleted = 0;
  if (bottleIds.length > 0) {
    const own = await BottleImage.find({ bottle: { $in: bottleIds }, ...OWN_PHOTO })
      .select('originalUrl processedUrl label').lean();
    for (const img of own) await unlinkImageFiles(img);
    const [delResult] = await Promise.all([
      BottleImage.deleteMany({ bottle: { $in: bottleIds }, ...OWN_PHOTO }),
      BottleImage.updateMany({ bottle: { $in: bottleIds }, ...REGISTRY_PHOTO }, { $unset: { bottle: '' } }),
    ]);
    imagesDeleted = delResult.deletedCount;
  }

  // The cellar's "Recently deleted" goes with it, own photos included — a
  // trashed bottle cannot be restored into a cellar that no longer exists.
  // Lazy: services/bottleTrash pulls in the whole bottleOps chain.
  const { purgeTrashRows } = require('./bottleTrash');
  await purgeTrashRows({ cellar: cellarId });

  await deleteLogoFilesFor(WineList, { cellar: cellarId });

  const [rackResult, bottleResult] = await Promise.all([
    Rack.deleteMany({ cellar: cellarId }),
    Bottle.deleteMany({ cellar: cellarId }),
    CellarLayout.deleteMany({ cellar: cellarId }),
    CellarValueSnapshot.deleteMany({ cellar: cellarId }),
    ImportSession.deleteMany({ cellar: cellarId }),
    // The import archive is diagnostic data ABOUT this cellar; it cannot
    // outlive the cellar it describes (models/ImportArchive).
    ImportArchive.deleteMany({ cellar: cellarId }),
    PendingShare.deleteMany({ cellar: cellarId }),
    WineList.deleteMany({ cellar: cellarId }),
    // Detach any climate device or light controller that was assigned to
    // this cellar — the device itself belongs to the user, not the cellar, so
    // it survives; leaving the ref would point it at a nonexistent cellar.
    // Same as the member-remove/downgrade detach paths in routes/cellarMembers.js.
    ClimateDevice.updateMany({ cellar: cellarId }, { $set: { cellar: null } }),
    LightController.updateMany({ cellar: cellarId }, { $set: { cellar: null } }),
    // A light map belongs to its rack: it goes with the cellar's racks.
    RackLightMap.deleteMany({ cellar: cellarId }),
  ]);

  await Cellar.deleteOne({ _id: cellarId });

  return {
    racksDeleted: rackResult.deletedCount,
    bottlesDeleted: bottleResult.deletedCount,
    imagesDeleted,
  };
}

module.exports = { purgeCellarPermanently };
