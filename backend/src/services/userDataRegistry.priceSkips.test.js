/**
 * Erasure and the price queue's declines (PriceTrackingSkip).
 *
 * A decline is what keeps a wine + vintage out of the price queue and refuses
 * a new tracking request for it (services/priceOps, routes/bottlePriceTracking).
 * Deleting the curator's account must not put the pairs they declined back in
 * play: the row stays, only the person is anonymised.
 */

// services/search.js eagerly requires the ESM-only `meilisearch` package,
// which Jest can't parse — mock it (same pattern as userDataRegistry.test.js).
jest.mock('./search', () => ({
  indexDiscussion: jest.fn(),
}));

const { REGISTRY } = require('./userDataRegistry');
const PriceTrackingSkip = require('../models/PriceTrackingSkip');

const entry = REGISTRY.find((e) => e.model.modelName === 'PriceTrackingSkip');

afterEach(() => jest.restoreAllMocks());

test('a deleted curator\'s declines stay, re-pointed to the deleted-user account', async () => {
  const update = jest.spyOn(PriceTrackingSkip, 'updateMany').mockResolvedValue({});
  const remove = jest.spyOn(PriceTrackingSkip, 'deleteMany').mockResolvedValue({});

  await entry.purge({ userId: 'curator-id', deletedUserId: 'deleted-user-id' });

  expect(update).toHaveBeenCalledWith({ skippedBy: 'curator-id' }, { $set: { skippedBy: 'deleted-user-id' } });
  expect(remove).not.toHaveBeenCalled();
  expect(entry.category).toBe('creator-ref');
});

test('the curator\'s own declines are still in their export', async () => {
  const rows = [{ wineDefinition: 'w1', vintage: '2019', reason: 'No secondary market', skippedAt: new Date('2026-03-01'), skippedBy: 'curator-id' }];
  const find = jest.spyOn(PriceTrackingSkip, 'find').mockReturnValue({ select: () => ({ limit: () => ({ lean: async () => rows }) }) });

  const fragment = await entry.exportFragment({ userId: 'curator-id', truncated: {} });

  expect(find).toHaveBeenCalledWith({ skippedBy: 'curator-id' });
  expect(fragment.priceTracking.skips).toEqual([
    { wineDefinition: 'w1', vintage: '2019', reason: 'No secondary market', skippedAt: new Date('2026-03-01') },
  ]);
});
