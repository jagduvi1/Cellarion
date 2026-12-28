/**
 * The safety copies of the one-off wine list entry migration
 * (scripts/migrate-wine-list-entries.js): each list it rewrites is first
 * copied, whole, into a collection no model describes. A copy holds what the
 * list held (its owner, cellar, sections and prices), so it is the owner's
 * data like the list itself, and it must not outlive its purpose.
 */
const mongoose = require('mongoose');

const BACKUP_COLLECTION = 'winelists_premigration_backup';
const BACKUP_TTL_DAYS = 30;

/** The raw collection of the copies. Called by the migration script. */
function backupCollection() {
  return mongoose.connection.collection(BACKUP_COLLECTION);
}

/**
 * Gives the copies their expiry: MongoDB removes each one BACKUP_TTL_DAYS
 * after it was written (`backedUpAt`). Creating the index again is a no-op, so
 * the migration script calls it on every run; a run on an install migrated
 * earlier puts the expiry on the copies it already holds. Returns the driver's
 * index name.
 */
function ensureBackupExpiry(backups = backupCollection()) {
  return backups.createIndex({ backedUpAt: 1 }, { expireAfterSeconds: BACKUP_TTL_DAYS * 24 * 60 * 60 });
}

/**
 * Erasure: removes the copies of one member's lists, so a deleted account
 * leaves none behind inside the expiry window (or on an install whose copies
 * predate the expiry): those that name the member, and those of the cellars
 * they own (`cellarIds`), which name an earlier owner when the cellar was handed
 * over. Called by the WineList entry of the user-data registry
 * (services/userData/accountAndCellar.js). The copies are raw documents, so
 * the ids are cast here. Returns the driver's delete result.
 */
function deleteBackupsOfUser(userId, cellarIds = [], backups = backupCollection()) {
  const oid = (id) => new mongoose.Types.ObjectId(String(id));
  return backups.deleteMany({ $or: [{ user: oid(userId) }, { cellar: { $in: cellarIds.map(oid) } }] });
}

module.exports = { BACKUP_COLLECTION, BACKUP_TTL_DAYS, backupCollection, ensureBackupExpiry, deleteBackupsOfUser };
