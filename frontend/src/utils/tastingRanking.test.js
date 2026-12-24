import { fitOrder, placeHeld, placesGiven, storedOrder } from './tastingRanking';

// An order is given with every glass of its flight in it, and once the flight is
// revealed the server says every place among the sound wines: a glass from a
// faulty bottle has none (backend services/tastingTally soundPlaces). What the
// phone still holds is measured against that, so nobody reads that their order
// came too late when it is the very one that was counted.

const glass = (letter, rank, over = {}) => ({ letter, flight: 1, revealed: true, my: rank ? { rank } : { rank: null }, ...over });
const FAULTY = { faulty: true };
// The taster gave B, X, A. X is faulty, so A is second of the two that count.
const revealed = [glass('A', 2), glass('B', 1), glass('X', null, FAULTY)];

test('an order that was counted is not one that came too late because a faulty bottle in it was not', () => {
  expect(storedOrder(revealed, 1)).toEqual(['B', 'A']);
  expect(fitOrder(['B', 'X', 'A'], revealed, 1)).toEqual({ done: true });
  // Where the faulty one stood decides nothing, so nothing of the order was lost with it.
  expect(fitOrder(['X', 'B', 'A'], revealed, 1)).toEqual({ done: true });
  expect(fitOrder(['A', 'X', 'B'], revealed, 1)).toEqual({ lost: 'late' });
});

test('while the flight is hidden an order is compared whole, the faulty glass with it', () => {
  const hidden = [glass('A', 3, { revealed: false }), glass('B', 1, { revealed: false }), glass('X', 2, { revealed: false, ...FAULTY })];
  expect(fitOrder(['B', 'X', 'A'], hidden, 1)).toEqual({ done: true });
  expect(fitOrder(['X', 'B', 'A'], hidden, 1)).toEqual({ order: ['X', 'B', 'A'] });
});

test('a place somebody is typing is the one the server has when it is that wine\'s place in the order that was counted', () => {
  const orders = [['B', 'X', 'A'], ['A', 'B', 'X']];
  expect(['A', 'B', 'X'].map((letter) => placeHeld(revealed, 1, letter, orders))).toEqual([3, 1, 2]);
  // No order it knows is the one that counted: then it is the place the server says.
  expect(placeHeld(revealed, 1, 'A', [['A', 'B', 'X']])).toBe(2);
  expect(placeHeld([glass('A', null), glass('B', null)], 1, 'A', [['A', 'B']])).toBeNull();
});

test('"2 of 2": how many wines a taster ranked counts the ones that have a place', () => {
  const scores = (rank) => [{ taster: 't1', rank }];
  const glasses = [glass('A', null, { scores: scores(2) }), glass('B', null, { scores: scores(1) }), glass('X', null, { ...FAULTY, scores: scores(null) })];
  expect(placesGiven(glasses, 1, 't1')).toBe(2);
});
