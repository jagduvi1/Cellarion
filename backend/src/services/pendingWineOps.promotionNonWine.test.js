/**
 * runPromotionFollowThrough for a drink in Other (WineDefinition.nonWine).
 *
 * A private draft its creator filed under Other publishes through this
 * function like any draft. Such a row has no public wine page, so it is not
 * announced to IndexNow (the add path's rule, services/wineCommit). Index
 * membership is still settled by indexWine, which keeps the row out.
 */
jest.mock('../models/WineDefinition', () => ({ find: jest.fn(), findById: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../models/BottleImage', () => ({ find: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn(), distinct: jest.fn().mockResolvedValue([]) }));
jest.mock('../models/Country', () => ({ findOne: jest.fn() }));
jest.mock('./labelScanAccess', () => ({ stampPromotedScanRetention: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./crossFieldScan', () => ({ detectCrossFieldForValues: jest.fn().mockResolvedValue(null) }));
jest.mock('./search', () => ({ indexWine: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./embeddingJob', () => ({ reembedActiveVintages: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./enrichmentJob', () => ({ enrichWineById: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./indexNow', () => ({ submitUrls: jest.fn() }));
jest.mock('../utils/vintageProfile', () => ({ ensurePendingVintageProfile: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./findOrCreateWine', () => ({ findOrCreateRegion: jest.fn() }));
jest.mock('./appellationResolve', () => ({ resolveCanonicalAppellation: jest.fn(async (v) => v) }));
jest.mock('./wineProfileOps', () => ({
  resolveGrapeIdsStrict: jest.fn(),
  GRAPES_MAX: 20,
  GRAPE_NAME_MAX: 200,
  WINE_TYPES: ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'],
}));
jest.mock('../config/aiConfig', () => ({ get: jest.fn(() => ({ enrichmentOnAdd: 'off' })) }));

const { submitUrls } = require('./indexNow');
const { indexWine } = require('./search');
const { runPromotionFollowThrough } = require('./pendingWineOps');

beforeEach(() => jest.clearAllMocks());

test('a drink in Other is not announced to IndexNow; the index call still runs and keeps it out', async () => {
  await runPromotionFollowThrough({ _id: 'wine-1', slug: 'traubensaft', nonWine: true });
  expect(submitUrls).not.toHaveBeenCalled();
  expect(indexWine).toHaveBeenCalledWith('wine-1');
});

test('a wine is announced as before', async () => {
  await runPromotionFollowThrough({ _id: 'wine-2', slug: 'finca-x-crianza' });
  expect(submitUrls).toHaveBeenCalledWith('/wines/finca-x-crianza');
});
