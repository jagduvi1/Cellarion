/**
 * The safety copies of the wine list entry migration
 * (scripts/migrate-wine-list-entries.js) are the owner's data: they expire,
 * and a deleted account takes its copies with it.
 */

// services/search.js eagerly requires the ESM-only `meilisearch` package,
// which Jest can't parse — mock it (same pattern as userDataRegistry.test.js).
jest.mock('./search', () => ({
  indexDiscussion: jest.fn(),
}));

const mongoose = require('mongoose');
const { BACKUP_COLLECTION, ensureBackupExpiry, deleteBackupsOfUser } = require('./wineListBackups');
const { REGISTRY } = require('./userDataRegistry');
const WineList = require('../models/WineList');

const USER = '64b000000000000000000001';
const CELLAR = '64b0000000000000000000c1';

afterEach(() => jest.restoreAllMocks());

test('a copy expires 30 days after it was written', async () => {
  const backups = { createIndex: jest.fn().mockResolvedValue('backedUpAt_1') };

  await ensureBackupExpiry(backups);

  expect(backups.createIndex).toHaveBeenCalledWith({ backedUpAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });
});

test('the copies of one member, and of the cellars they own, are found by the ids as the raw documents hold them', async () => {
  const backups = { deleteMany: jest.fn().mockResolvedValue({ deletedCount: 2 }) };

  await deleteBackupsOfUser(USER, [CELLAR], backups);

  const [{ $or: [byUser, byCellar] }] = backups.deleteMany.mock.calls[0];
  expect([byUser.user, byCellar.cellar.$in[0]].every((id) => id instanceof mongoose.Types.ObjectId)).toBe(true);
  expect([String(byUser.user), String(byCellar.cellar.$in[0])]).toEqual([USER, CELLAR]);
});

test('a deleted account takes the copies of its wine lists with it', async () => {
  const deleteMany = jest.fn().mockResolvedValue({ deletedCount: 1 });
  const collection = jest.spyOn(mongoose.connection, 'collection').mockReturnValue({ deleteMany });
  jest.spyOn(WineList, 'distinct').mockResolvedValue([]);
  jest.spyOn(WineList, 'find').mockReturnValue({ select: () => ({ lean: async () => [] }) });
  const deleteLists = jest.spyOn(WineList, 'deleteMany').mockResolvedValue({ deletedCount: 1 });

  const entry = REGISTRY.find((e) => e.model.modelName === 'WineList');
  const userId = new mongoose.Types.ObjectId(USER);
  await entry.purge({ userId, cellarIds: [CELLAR] });

  expect(collection).toHaveBeenCalledWith(BACKUP_COLLECTION);
  expect(String(deleteMany.mock.calls[0][0].$or[0].user)).toBe(USER);
  expect(deleteLists).toHaveBeenCalledWith({ $or: [{ cellar: { $in: [CELLAR] } }, { user: userId }] });
});
