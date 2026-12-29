/**
 * The vintages a member has of one wine, over every cellar they may open:
 * counts per vintage, never merged, an empty vintage as NV, the phase only
 * when every bottle of the vintage reads the same.
 */
jest.mock('../models/Cellar', () => ({ find: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn() }));
jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn() }));

const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const WineVintageProfile = require('../models/WineVintageProfile');
const { ownVintages } = require('./ownVintages');

const WINE = '64b0000000000000000000aa';
const HOME = '64b0000000000000000000c1';
const CABIN = '64b0000000000000000000c2';
const lean = (rows) => ({ select: () => ({ lean: async () => rows }) });
const year = new Date().getFullYear();
let bottleFilter;
const given = (rows, cellars = [{ _id: HOME, name: 'Home' }, { _id: CABIN, name: 'Cabin' }]) => {
  Cellar.find.mockReturnValue(lean(cellars));
  Bottle.find.mockImplementation((f) => { bottleFilter = f; return lean(rows); });
  WineVintageProfile.find.mockReturnValue({ lean: async () => [
    { wineDefinition: WINE, vintage: '2016', status: 'reviewed', peakFrom: year - 1, peakUntil: year + 1 },
  ] });
};
const b = (over) => ({ cellar: HOME, vintage: '2016', status: 'active', ...over });

test('counts per vintage and cellar, newest first, NV last; the fullest cellar leads', async () => {
  given([b(), b({ cellar: CABIN }), b({ cellar: CABIN }), b({ vintage: '2019', status: 'ordered' }), b({ vintage: '2012', status: 'drank' }), b({ vintage: '' }), b({ vintage: null })]);
  const found = await ownVintages('u1', WINE);
  expect(found.map((v) => [v.vintage, v.bottles, v.onOrder, v.drunk])).toEqual([
    ['2019', 0, 1, 0], ['2016', 3, 0, 0], ['2012', 0, 0, 1], ['NV', 2, 0, 0],
  ]);
  expect(found[1].cellars).toEqual([{ id: CABIN, name: 'Cabin', bottles: 2 }, { id: HOME, name: 'Home', bottles: 1 }]);
  expect(String(bottleFilter.wineDefinition)).toBe(WINE);
  expect(bottleFilter.cellar.$in).toEqual([HOME, CABIN]);
});

test('the phase shows when every bottle of the vintage reads the same, and not when an own window differs', async () => {
  given([b(), b()]);
  expect((await ownVintages('u1', WINE))[0].status).toBe('peak');
  given([b(), b({ drinkFrom: year + 5, drinkTo: year + 9 })]);
  expect((await ownVintages('u1', WINE))[0].status).toBeNull();
});

test('no cellar: nothing, and no bottle is looked up', async () => {
  given([], []);
  Bottle.find.mockClear();
  expect(await ownVintages('u1', WINE)).toEqual([]);
  expect(Bottle.find).not.toHaveBeenCalled();
});
