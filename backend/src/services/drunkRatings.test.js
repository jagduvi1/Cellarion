/**
 * services/drunkRatings — how a member rated the bottles of a wine and
 * vintage they drank, carried to the bottles of it still in their cellar.
 */
jest.mock('../models/Cellar', () => ({ find: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn() }));

const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const {
  averageDrunkRatings, drunkRatingsFor, drunkRatingForNewBottle, drunkRatingsForDisplay, ratingWithDrunk, attachDrunkRatings, lotKey, sortByRating,
} = require('./drunkRatings');
const { filterByRating } = require('../utils/ratingUtils');

const ME = 'u1';
const OWNED = 'c1';
const SHARED = 'c2';
const WINE = 'w1';

const drunk = (over = {}) => ({ wineDefinition: WINE, vintage: '2019', status: 'drank', consumedRating: 4, consumedRatingScale: '5', ...over });
const held = (id, over = {}) => ({ _id: id, cellar: OWNED, wineDefinition: { _id: WINE }, vintage: '2019', status: 'active', ...over });

function mockOwned(ids) {
  Cellar.find.mockReturnValue({ distinct: jest.fn().mockResolvedValue(ids) });
}
function mockDrunk(rows) {
  const q = { select: jest.fn(() => q), lean: jest.fn().mockResolvedValue(rows) };
  Bottle.find.mockReturnValue(q);
}

beforeEach(() => jest.clearAllMocks());

describe('averageDrunkRatings', () => {
  test('averages the drunk bottles of one wine and vintage on the 0–100 scale', () => {
    const out = averageDrunkRatings([drunk({ consumedRating: 4 }), drunk({ consumedRating: 4.5 })]);
    expect(out.get(`${WINE}|2019`)).toEqual({ rating: 81.3, count: 2 });
  });

  test('ratings on different scales average on the shared scale', () => {
    const out = averageDrunkRatings([drunk({ consumedRating: 4 }), drunk({ consumedRating: 91, consumedRatingScale: '100' })]);
    expect(out.get(`${WINE}|2019`)).toEqual({ rating: 75, count: 2 });
  });

  test('vintages are never merged', () => {
    const out = averageDrunkRatings([drunk({ vintage: '2015', consumedRating: 2 }), drunk({ consumedRating: 4 })]);
    expect(out.get(`${WINE}|2019`)).toEqual({ rating: 75, count: 1 });
    expect(out.get(`${WINE}|2015`)).toEqual({ rating: 25, count: 1 });
  });

  test('only drunk bottles with a rating count — not gifted or sold ones, not unrated ones', () => {
    const out = averageDrunkRatings([
      drunk({ status: 'gifted', consumedRating: 1 }),
      drunk({ status: 'sold', consumedRating: 1 }),
      drunk({ consumedRating: null }),
      drunk({ consumedRating: 4 }),
    ]);
    expect(out.get(`${WINE}|2019`)).toEqual({ rating: 75, count: 1 });
  });

  test('a drunk bottle rated only before it was opened counts with that rating', () => {
    const out = averageDrunkRatings([drunk({ consumedRating: undefined, rating: 4, ratingScale: '5' })]);
    expect(out.get(`${WINE}|2019`)).toEqual({ rating: 75, count: 1 });
  });

  test('a bottle without a vintage is NV', () => {
    expect(lotKey({ wineDefinition: WINE })).toBe(`${WINE}|NV`);
    expect(lotKey({ vintage: '2019' })).toBeNull();
  });

  test('an unknown vintage is no lot: its rating carries to no other bottle', () => {
    expect(lotKey({ wineDefinition: WINE, vintage: 'Unknown' })).toBeNull();
    const out = averageDrunkRatings([drunk({ vintage: 'Unknown', consumedRating: 2 })]);
    expect(out.size).toBe(0);
  });
});

describe('drunkRatingsFor', () => {
  test('gives the bottles in the member\'s own cellars the rating of the ones they drank', async () => {
    mockOwned([OWNED]);
    mockDrunk([drunk({ consumedRating: 4 }), drunk({ consumedRating: 4.5 })]);
    const out = await drunkRatingsFor(ME, [held('b1'), held('b2')]);
    expect(out.get('b1')).toEqual({ rating: 81.3, count: 2 });
    expect(out.get('b2')).toEqual({ rating: 81.3, count: 2 });
    // Drunk bottles, from the member's own cellars, of the wines on screen.
    expect(Cellar.find).toHaveBeenCalledWith({ user: ME, deletedAt: null });
    expect(Bottle.find).toHaveBeenCalledWith({ cellar: { $in: [OWNED] }, status: 'drank', wineDefinition: { $in: [WINE] } });
  });

  test('a bottle in a cellar shared with the member gets none, and nothing is read for it', async () => {
    mockOwned([OWNED]);
    const out = await drunkRatingsFor(ME, [held('b1', { cellar: SHARED })]);
    expect(out.size).toBe(0);
    expect(Bottle.find).not.toHaveBeenCalled();
  });

  test('drunk bottles and bottles still waiting for their wine get none', async () => {
    mockOwned([OWNED]);
    const out = await drunkRatingsFor(ME, [held('b1', { status: 'drank' }), held('b2', { wineDefinition: null })]);
    expect(out.size).toBe(0);
    expect(Bottle.find).not.toHaveBeenCalled();
  });

  test('a bottle on order or of an unknown vintage gets none', async () => {
    mockOwned([OWNED]);
    const out = await drunkRatingsFor(ME, [held('b1', { status: 'ordered' }), held('b2', { vintage: 'Unknown' })]);
    expect(out.size).toBe(0);
    expect(Bottle.find).not.toHaveBeenCalled();
  });

  test('for a screen that only shows it, a failed lookup reads as none instead of failing the answer', async () => {
    Cellar.find.mockImplementation(() => { throw new Error('db down'); });
    await expect(drunkRatingsFor(ME, [held('b1')])).rejects.toThrow('db down');
    expect((await drunkRatingsForDisplay(ME, [held('b1')], 'test')).size).toBe(0);
  });

  test('a member who owns no cellar, or no user at all, reads nothing', async () => {
    mockOwned([]);
    expect((await drunkRatingsFor(ME, [held('b1')])).size).toBe(0);
    expect((await drunkRatingsFor(null, [held('b1')])).size).toBe(0);
    expect(Bottle.find).not.toHaveBeenCalled();
  });
});

describe('ratingWithDrunk and the rating filter', () => {
  const ratings = new Map([['b2', { rating: 81.3, count: 2 }]]);

  test('the bottle\'s own rating wins; an unrated one reads its drunk rating', () => {
    expect(ratingWithDrunk({ _id: 'b1', status: 'active', rating: 3, ratingScale: '5' }, ratings)).toBe(50);
    expect(ratingWithDrunk({ _id: 'b2', status: 'active' }, ratings)).toBe(81.3);
    // A stored 0 is "unrated", never a score.
    expect(ratingWithDrunk({ _id: 'b2', status: 'active', rating: 0 }, ratings)).toBe(81.3);
    expect(ratingWithDrunk({ _id: 'b3', status: 'active' }, ratings)).toBeNull();
  });

  test('filterByRating reads the drunk rating only when asked to', () => {
    const bottles = [{ _id: 'b2', status: 'active' }];
    expect(filterByRating(bottles, { minRating: '80' })).toEqual([]);
    expect(filterByRating(bottles, { minRating: '80' }, (b) => ratingWithDrunk(b, ratings))).toEqual(bottles);
  });

  test('sortByRating orders by the rating with drunk ratings; an unrated bottle counts lowest', () => {
    const byId = { a: 50, b: 81.3, c: null };
    const bottles = [{ _id: 'a' }, { _id: 'b' }, { _id: 'c' }];
    const ratingOf = (x) => byId[x._id];
    expect(sortByRating([...bottles], ratingOf, -1).map((x) => x._id)).toEqual(['b', 'a', 'c']);
    expect(sortByRating([...bottles], ratingOf, 1).map((x) => x._id)).toEqual(['c', 'a', 'b']);
  });

  test('sortByRating after a search keeps the better match first; the rating orders equal matches', () => {
    const exact = { bucket: 2, typos: 0, proximity: 0, attribute: 0 };
    const typo = { bucket: 2, typos: 1, proximity: 0, attribute: 0 };
    const ranks = new Map([['a', exact], ['b', typo], ['c', exact]]);
    const byId = { a: 50, b: 95, c: 70 };
    const bottles = [{ _id: 'b' }, { _id: 'a' }, { _id: 'c' }];
    const sorted = sortByRating(bottles, (x) => byId[x._id], -1, ranks);
    expect(sorted.map((x) => x._id)).toEqual(['c', 'a', 'b']);
  });

  test('attachDrunkRatings sets drunkRating on the bottles that have one', () => {
    const bottles = [{ _id: 'b1' }, { _id: 'b2' }];
    attachDrunkRatings(bottles, ratings);
    expect(bottles[0].drunkRating).toBeUndefined();
    expect(bottles[1].drunkRating).toEqual({ rating: 81.3, count: 2 });
  });
});

describe('drunkRatingForNewBottle', () => {
  test('a bottle about to be added to an owned cellar gets the rating of that vintage drunk', async () => {
    mockOwned([OWNED]);
    mockDrunk([drunk({ consumedRating: 4 }), drunk({ consumedRating: 4.5 })]);
    expect(await drunkRatingForNewBottle(ME, { cellar: OWNED, wineDefinition: WINE, vintage: '2019' }))
      .toEqual({ rating: 81.3, count: 2 });
  });

  test('another vintage of the wine drunk gives nothing', async () => {
    mockOwned([OWNED]);
    mockDrunk([drunk({ vintage: '2015' })]);
    expect(await drunkRatingForNewBottle(ME, { cellar: OWNED, wineDefinition: WINE, vintage: '2019' })).toBeNull();
  });

  test('a cellar the member does not own gives nothing, as on the cards', async () => {
    mockOwned([OWNED]);
    mockDrunk([drunk()]);
    expect(await drunkRatingForNewBottle(ME, { cellar: SHARED, wineDefinition: WINE, vintage: '2019' })).toBeNull();
    expect(Bottle.find).not.toHaveBeenCalled();
  });

  test('an unknown vintage is no lot', async () => {
    mockOwned([OWNED]);
    mockDrunk([drunk({ vintage: 'Unknown' })]);
    expect(await drunkRatingForNewBottle(ME, { cellar: OWNED, wineDefinition: WINE, vintage: 'Unknown' })).toBeNull();
  });
});
