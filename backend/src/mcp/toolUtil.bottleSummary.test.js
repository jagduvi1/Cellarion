/**
 * bottleSummary — the bottle line item every MCP list returns. peak_from /
 * peak_until are writable through update_bottle, so every read carries
 * them: an assistant that sets them must be able to see them again.
 */
jest.mock('../utils/reservationUtils', () => ({ isReserved: () => false }));

const { bottleSummary } = require('./toolUtil');

test('the drink window and the peak pair both come back on a bottle summary', () => {
  const out = bottleSummary({
    _id: 'b1', wineDefinition: { name: 'Magari', producer: "Ca' Marcanda", type: 'red' },
    vintage: '2019', status: 'active', cellar: 'c1',
    drinkFrom: 2024, drinkTo: 2034, peakFrom: 2027, peakUntil: 2031,
  });
  expect(out).toMatchObject({ drink_from: 2024, drink_to: 2034, peak_from: 2027, peak_until: 2031 });
});

test('an unset peak reads as null, not undefined, so a client can tell "no window" from "field missing"', () => {
  const out = bottleSummary({ _id: 'b2', wineDefinition: { name: 'X' }, vintage: 'NV', status: 'active', cellar: 'c1' });
  expect(out.peak_from).toBeNull();
  expect(out.peak_until).toBeNull();
});

describe('a bottle without a registry wine says where its request stands', () => {
  const waiting = (request) => bottleSummary({ _id: 'b3', wineDefinition: null, pendingWineRequest: request, vintage: '2022', status: 'active', cellar: 'c1' }).wine;

  test('still under review', () => {
    expect(waiting({ wineName: 'Emozione', status: 'pending' })).toEqual({ name: 'Emozione', pending_registry_review: true });
    expect(waiting(null)).toEqual({ name: 'Unknown wine', pending_registry_review: true });
  });

  test('declined: the name its owner gave it stays, and nobody is looking at it any more', () => {
    expect(waiting({ wineName: 'Emozione', status: 'rejected' })).toEqual({
      name: 'Emozione', pending_registry_review: false, registry_request_declined: true,
    });
  });
});
