/**
 * Undo GC of a minted registry wine (the launch-day orphan report): every
 * guard must hold the wine in place, and the happy path must clean up the
 * profile stubs, images, embeddings, search doc and the wine itself.
 */

jest.mock('../models/WineDefinition', () => ({ findById: jest.fn(), deleteOne: jest.fn().mockResolvedValue({}) }));
jest.mock('../models/WineVintageProfile', () => ({ countDocuments: jest.fn(), deleteMany: jest.fn().mockResolvedValue({}) }));
jest.mock('../models/Bottle', () => ({ countDocuments: jest.fn() }));
jest.mock('../models/DeletedBottle', () => ({ countDocuments: jest.fn() }));
jest.mock('../models/BottleImage', () => ({ countDocuments: jest.fn(), find: jest.fn(), deleteMany: jest.fn().mockResolvedValue({}) }));
jest.mock('../models/WineEmbedding', () => ({ find: jest.fn(), deleteMany: jest.fn().mockResolvedValue({}) }));
jest.mock('../models/WineTextTranslation', () => ({ deleteMany: jest.fn().mockResolvedValue({}) }));
jest.mock('./search', () => ({ removeWine: jest.fn() }));
// What members attached to the wine besides bottles (its own unit is the
// real-database test services/uncheckedWines.mongo.test.js).
jest.mock('./wineReferences', () => ({ firstMemberReference: jest.fn().mockResolvedValue(null) }));
jest.mock('./imageProcessor', () => ({ unlinkImageFiles: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./audit', () => ({ logAudit: jest.fn() }));

const WineDefinition = require('../models/WineDefinition');
const WineVintageProfile = require('../models/WineVintageProfile');
const Bottle = require('../models/Bottle');
const DeletedBottle = require('../models/DeletedBottle');
const BottleImage = require('../models/BottleImage');
const WineEmbedding = require('../models/WineEmbedding');
const WineTextTranslation = require('../models/WineTextTranslation');
const searchService = require('./search');
const { logAudit } = require('./audit');
const { firstMemberReference } = require('./wineReferences');
const { gcOrphanMintedWine } = require('./registryGc');

const WINE_ID = 'a'.repeat(24);
const REQ = { user: { id: 'u1' }, headers: {} };

const selectable = (doc) => ({ select: jest.fn().mockReturnValue(doc) });

beforeEach(() => {
  jest.clearAllMocks();
  WineDefinition.findById.mockReturnValue(selectable({ _id: WINE_ID, name: 'Barolo', producer: 'Cantina Bartolo Mascarello' }));
  Bottle.countDocuments.mockResolvedValue(0);
  DeletedBottle.countDocuments.mockResolvedValue(0);
  BottleImage.countDocuments.mockResolvedValue(0);
  BottleImage.find.mockResolvedValue([]);
  firstMemberReference.mockResolvedValue(null);
  WineVintageProfile.countDocuments.mockResolvedValue(0);
  WineEmbedding.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([]) }) });
});

describe('gcOrphanMintedWine guards', () => {
  test('invalid id / already-gone wine → not removed, nothing touched', async () => {
    expect((await gcOrphanMintedWine('nope', REQ)).removed).toBe(false);
    WineDefinition.findById.mockReturnValue(selectable(null));
    expect((await gcOrphanMintedWine(WINE_ID, REQ)).removed).toBe(false);
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
  });

  test('ANY bottle referencing the wine (any user, any status) keeps it', async () => {
    Bottle.countDocuments.mockResolvedValue(1);
    const res = await gcOrphanMintedWine(WINE_ID, REQ);
    expect(res.removed).toBe(false);
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
    expect(WineVintageProfile.deleteMany).not.toHaveBeenCalled();
  });

  test("a bottle in someone's Recently deleted keeps it (a restore needs the wine)", async () => {
    DeletedBottle.countDocuments.mockResolvedValue(2);
    const res = await gcOrphanMintedWine(WINE_ID, REQ);
    expect(res.removed).toBe(false);
    expect(res.reason).toMatch(/recently deleted/);
    expect(DeletedBottle.countDocuments).toHaveBeenCalledWith({ wineDefinition: WINE_ID });
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
  });

  test('a member who tells Cellarion about it while it is being cleaned up keeps it', async () => {
    firstMemberReference.mockResolvedValueOnce(null).mockResolvedValueOnce('WineTip');
    expect((await gcOrphanMintedWine(WINE_ID, REQ)).removed).toBe(false);
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
  });

  test('a wine that stays at the last look keeps its photos and profiles', async () => {
    BottleImage.find.mockResolvedValue([{ _id: 'img1', originalUrl: '/api/uploads/originals/a.webp' }]);
    for (const saved of [
      () => firstMemberReference.mockResolvedValueOnce(null).mockResolvedValueOnce('WineTip'),
      () => WineDefinition.deleteOne.mockResolvedValueOnce({ deletedCount: 0 }),
    ]) {
      saved();
      expect((await gcOrphanMintedWine(WINE_ID, REQ)).removed).toBe(false);
    }
    expect(require('./imageProcessor').unlinkImageFiles).not.toHaveBeenCalled();
    for (const Model of [BottleImage, WineVintageProfile, WineEmbedding]) expect(Model.deleteMany).not.toHaveBeenCalled();
  });

  test('an admin-approved official wine image keeps it', async () => {
    BottleImage.countDocuments.mockResolvedValue(1);
    expect((await gcOrphanMintedWine(WINE_ID, REQ)).removed).toBe(false);
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
  });

  describe('photos: the shared registry-photo rule decides (services/photoRetention)', () => {
    // countDocuments evaluates the guard's real query against these rows, so
    // the test pins what the query MEANS, not how it is spelled. Covers the
    // operators the rule uses: equality, $ne, $or, $nor.
    const matches = (doc, q) => Object.entries(q).every(([k, v]) => {
      if (k === '$or') return v.some((sub) => matches(doc, sub));
      if (k === '$nor') return !v.some((sub) => matches(doc, sub));
      if (v && typeof v === 'object' && '$ne' in v) return doc[k] !== v.$ne;
      return doc[k] === v;
    });
    const photo = (over) => ({ wineDefinition: WINE_ID, kind: 'bottle', status: 'pending', visibility: 'private', assignedToWine: false, ...over });
    const withPhotos = (rows) => {
      BottleImage.countDocuments.mockImplementation(async (q) => rows.filter((r) => matches(r, q)).length);
      BottleImage.find.mockResolvedValue(rows);
    };

    test('an approved public photo that is not the wine\'s picture keeps the wine, and no photo is touched', async () => {
      withPhotos([photo({ status: 'approved', visibility: 'public' })]);
      const res = await gcOrphanMintedWine(WINE_ID, REQ);
      expect(res).toEqual({ removed: false, reason: 'has a published photo' });
      const { unlinkImageFiles } = require('./imageProcessor');
      expect(unlinkImageFiles).not.toHaveBeenCalled();
      expect(BottleImage.deleteMany).not.toHaveBeenCalled();
      expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
    });

    test('the wine\'s chosen picture keeps it too', async () => {
      withPhotos([photo({ assignedToWine: true })]);
      expect((await gcOrphanMintedWine(WINE_ID, REQ)).removed).toBe(false);
      expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
    });

    test('the uploader\'s own photos (pending, private, a label scan) go with the minted wine', async () => {
      withPhotos([
        photo({}),
        photo({ status: 'approved', visibility: 'private' }),
        photo({ kind: 'label-scan', status: 'approved', visibility: 'public' }),
      ]);
      const res = await gcOrphanMintedWine(WINE_ID, REQ);
      expect(res.removed).toBe(true);
      expect(require('./imageProcessor').unlinkImageFiles).toHaveBeenCalledTimes(3);
      expect(BottleImage.deleteMany).toHaveBeenCalledWith({ wineDefinition: WINE_ID });
    });
  });

  test('a somm-reviewed maturity profile keeps it', async () => {
    WineVintageProfile.countDocuments.mockResolvedValue(1);
    expect((await gcOrphanMintedWine(WINE_ID, REQ)).removed).toBe(false);
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
  });

  test('an admin-verified data-quality check keeps it (user undo must not delete curated data)', async () => {
    WineDefinition.findById.mockReturnValue(selectable({
      _id: WINE_ID, name: 'Opus One', producer: 'Opus One',
      verifiedChecks: ['name-equals-producer.v1'],
    }));
    const res = await gcOrphanMintedWine(WINE_ID, REQ);
    expect(res.removed).toBe(false);
    expect(res.reason).toContain('verified');
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
  });

  test('the findById projection includes verifiedChecks (or the guard would always pass)', async () => {
    await gcOrphanMintedWine(WINE_ID, REQ);
    const selectMock = WineDefinition.findById.mock.results[0].value.select;
    expect(selectMock.mock.calls[0][0]).toContain('verifiedChecks');
  });
});

describe('gcOrphanMintedWine happy path', () => {
  test('removes pending profiles, embeddings (the rows hold the vectors), search doc, wine — and audits', async () => {
    const res = await gcOrphanMintedWine(WINE_ID, REQ);
    expect(res.removed).toBe(true);
    expect(WineVintageProfile.deleteMany).toHaveBeenCalledWith({ wineDefinition: WINE_ID, status: 'pending' });
    expect(WineEmbedding.deleteMany).toHaveBeenCalledWith({ wineDefinition: WINE_ID });
    expect(WineTextTranslation.deleteMany).toHaveBeenCalledWith({ wineDefinition: WINE_ID });
    expect(searchService.removeWine).toHaveBeenCalledWith(WINE_ID);
    expect(WineDefinition.deleteOne).toHaveBeenCalledWith({ _id: WINE_ID });
    expect(logAudit).toHaveBeenCalledWith(REQ, 'wine.undo_create',
      { type: 'wine', id: WINE_ID },
      { name: 'Barolo', producer: 'Cantina Bartolo Mascarello', via: 'undo' });
  });

  test('a failed embedding cleanup does not stop the rest (best-effort vectors)', async () => {
    WineEmbedding.deleteMany.mockRejectedValueOnce(new Error('embeddings hiccup'));
    const res = await gcOrphanMintedWine(WINE_ID, REQ);
    expect(res.removed).toBe(true);
    expect(WineDefinition.deleteOne).toHaveBeenCalled();
  });

  test('never throws — an unexpected model error reports removed:false', async () => {
    Bottle.countDocuments.mockRejectedValue(new Error('mongo hiccup'));
    const res = await gcOrphanMintedWine(WINE_ID, REQ);
    expect(res.removed).toBe(false);
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
  });
});

describe('member content and the state the wine was to be removed in', () => {
  test('a wishlist item, a review or any other member content keeps the wine', async () => {
    firstMemberReference.mockResolvedValue('WishlistItem');
    const res = await gcOrphanMintedWine(WINE_ID, REQ);
    expect(res).toEqual({ removed: false, reason: 'member content still references it (WishlistItem)' });
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
    expect(WineVintageProfile.deleteMany).not.toHaveBeenCalled();
  });

  test('a look-up that fails counts as "in use": nothing is deleted', async () => {
    firstMemberReference.mockRejectedValue(new Error('db down'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await gcOrphanMintedWine(WINE_ID, REQ)).removed).toBe(false);
    warn.mockRestore();
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
  });

  test('onlyIf: a wine that left the state since it was listed stays', async () => {
    WineDefinition.findById.mockReturnValue(selectable({ _id: WINE_ID, name: 'Barolo', producer: 'P', uncheckedIdentity: false }));
    const res = await gcOrphanMintedWine(WINE_ID, null, { onlyIf: { uncheckedIdentity: true } });
    expect(res.removed).toBe(false);
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
  });

  test('onlyIf is repeated in the delete itself, and a delete that matched nothing is not a removal', async () => {
    WineDefinition.findById.mockReturnValue(selectable({ _id: WINE_ID, name: 'Barolo', producer: 'P', uncheckedIdentity: true }));
    WineDefinition.deleteOne.mockResolvedValueOnce({ deletedCount: 0 });
    const res = await gcOrphanMintedWine(WINE_ID, null, { action: 'wine.unchecked_orphan_delete', via: 'sweep', onlyIf: { uncheckedIdentity: true } });
    expect(WineDefinition.deleteOne).toHaveBeenCalledWith({ _id: WINE_ID, uncheckedIdentity: true });
    expect(res.removed).toBe(false);
    expect(logAudit).not.toHaveBeenCalled();
  });

  test('a bottle added during the last look for other member content keeps the wine too', async () => {
    firstMemberReference.mockResolvedValueOnce(null).mockImplementationOnce(async () => { Bottle.countDocuments.mockResolvedValue(1); return null; });
    expect((await gcOrphanMintedWine(WINE_ID, REQ)).removed).toBe(false);
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
  });

  test('a bottle added while the clean-up ran keeps the wine', async () => {
    Bottle.countDocuments.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    const res = await gcOrphanMintedWine(WINE_ID, REQ);
    expect(res.removed).toBe(false);
    expect(WineDefinition.deleteOne).not.toHaveBeenCalled();
  });
});
