import { bottleCopyPayload } from './bottleCopy';

// "More of this bottle" (Add more bottles, an order's Change quantity): what
// a copy carries to POST /api/bottles.

const BOTTLE = {
  _id: 'b1', cellar: { _id: 'c1' }, wineDefinition: { _id: 'w1', name: 'Barolo' }, vintage: '2016', bottleSize: '750ml',
  price: 120, currency: 'EUR', purchaseDate: '2026-05-01T00:00:00.000Z', purchaseLocation: 'A shop',
  notes: 'From the release', occasion: 'Anniversary', rating: 5, drinkFrom: 2030, rackPosition: 'A1',
};

test('a copy carries the wine, the format and the purchase, never the rating, the window or the rack place', () => {
  expect(bottleCopyPayload(BOTTLE)).toEqual({
    cellar: 'c1', wineDefinition: 'w1', vintage: '2016', bottleSize: '750ml', currency: 'EUR',
    price: 120, purchaseDate: '2026-05-01T00:00:00.000Z', purchaseLocation: 'A shop',
    notes: 'From the release', occasion: 'Anniversary',
  });
});

test('without the details only the wine, the format and the currency travel', () => {
  expect(bottleCopyPayload(BOTTLE, { copyDetails: false })).toEqual({
    cellar: 'c1', wineDefinition: 'w1', vintage: '2016', bottleSize: '750ml', currency: 'EUR',
  });
});

test.each([
  ['a year typed with a digit too many', '+020244-03-01T00:00:00.000Z'],
  ['a year before 1900', '1850-05-01T00:00:00.000Z'],
  ['a year far ahead', '2999-01-01T00:00:00.000Z'],
])('a stored purchase date the server refuses on a new bottle stays behind (%s): the copy is added without it', (_what, purchaseDate) => {
  const payload = bottleCopyPayload({ ...BOTTLE, purchaseDate });
  expect(payload).not.toHaveProperty('purchaseDate');
  // The rest of the purchase still travels.
  expect(payload).toMatchObject({ price: 120, purchaseLocation: 'A shop', notes: 'From the release' });
});
