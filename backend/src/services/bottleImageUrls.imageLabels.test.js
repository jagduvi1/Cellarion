/**
 * attachBottleImageUrls → imageLabels: the label crop of each picture a card
 * may show, for the label view of the cards (User.preferences.cardImage).
 */
jest.mock('../models/Bottle', () => ({ find: jest.fn(() => ({ select: () => ({ lean: async () => [] }) })) }));
jest.mock('../models/BottleImage', () => ({ find: jest.fn() }));
jest.mock('./vintageImages', () => ({ findVintageOfficials: jest.fn(async () => new Map()) }));

const BottleImage = require('../models/BottleImage');
const { attachBottleImageUrls } = require('./bottleImageUrls');

const USER = '64b000000000000000000001';
const WINE = '64b0000000000000000000aa';
const B1 = '64b0000000000000000000b1';
const B2 = '64b0000000000000000000b2';
const chain = (rows) => {
  const q = { sort: () => q, select: () => q, lean: async () => rows };
  return q;
};

beforeEach(() => jest.clearAllMocks());

test('each picture a card may show comes with its label crop; a picture without one is left out', async () => {
  const own = '/api/uploads/processed/own.webp';
  const registry = '/api/uploads/processed/registry.webp';
  BottleImage.find
    // the viewer's own photos
    .mockReturnValueOnce(chain([{ _id: 'p1', bottle: B1, wineDefinition: WINE, processedUrl: own }]))
    // the label lookup
    .mockReturnValueOnce(chain([{ processedUrl: own, label: { url: '/api/uploads/labels/own.webp' } }]));

  const out = await attachBottleImageUrls([
    { _id: B1, wineDefinition: { _id: WINE, image: registry } },
    { _id: B2, wineDefinition: { _id: WINE, image: registry } },
  ], USER);

  const labelQuery = BottleImage.find.mock.calls[1][0];
  expect(labelQuery).toEqual({ processedUrl: { $in: [own, registry] }, 'label.url': { $type: 'string' } });
  // The registry picture has no crop: it is left out, and a card showing it shows it whole.
  expect(out[0].imageLabels).toEqual({ [own]: '/api/uploads/labels/own.webp' });
  // B2's own last resort is the same photo (another bottle's), so its crop comes along.
  expect(out[1].otherVintageImageUrl).toBe(own);
  expect(out[1].imageLabels).toEqual({ [own]: '/api/uploads/labels/own.webp' });
});

test('no pictures, no label lookup; a failed lookup leaves every card whole instead of failing the list', async () => {
  BottleImage.find.mockReturnValueOnce(chain([]));
  const none = await attachBottleImageUrls([{ _id: B1, wineDefinition: null }], USER);
  expect(BottleImage.find).toHaveBeenCalledTimes(1);
  expect(none[0].imageLabels).toEqual({});

  const own = '/api/uploads/processed/own.webp';
  BottleImage.find
    .mockReturnValueOnce(chain([{ _id: 'p1', bottle: B1, wineDefinition: WINE, processedUrl: own }]))
    .mockImplementationOnce(() => { throw new Error('db down'); });
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  const out = await attachBottleImageUrls([{ _id: B1, wineDefinition: WINE }], USER);
  spy.mockRestore();
  expect(out[0].pendingImageUrl).toBe(own);
  expect(out[0].imageLabels).toEqual({});
});
