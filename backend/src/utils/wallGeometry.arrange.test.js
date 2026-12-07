/**
 * The order in which an arrangement fills a wall rack.
 *
 * WHY THIS TEST EXISTS:
 * "Organize this rack" puts the bottle to drink first into the first place of
 * a fill order. On a plain rack that order is the slot numbers. In a wall the
 * numbers of a pile count from the lowest bottle up, so filling by number
 * puts the bottle to drink first at the bottom of the pile, under all the
 * others; and filling by height across the wall leaves bottles hanging at
 * the top of piles with nothing under them. wallFillOrder fills box after
 * box, gives a pile its lowest places and lays the first bottle on top. Both
 * surfaces (the Arrange preview and MCP auto_arrange) take their order from it.
 */
const { wallFillOrder, wallTotalSlots, nextFreeInBox, freePlaceBelow } = require('./wallGeometry');
const { buildArrangePlan } = require('./rackArrange');

// A1: an X of three a pile (1–12). B1: two shelves of three (13–18).
// A2, two cells wide: an open bin of five (19–23).
const ROWS = 2;
const COLS = 2;
const TC = {
  boxes: [
    { x: 0, y: 0, w: 1, h: 1, kind: 'x', perSection: 3 },
    { x: 1, y: 0, w: 1, h: 1, kind: 'shelves', rows: 2, cols: 3 },
    { x: 0, y: 1, w: 2, h: 1, kind: 'bin', perSection: 5 },
  ],
};
const order = (opts) => wallFillOrder(ROWS, COLS, TC, opts);

describe('the fill order of a wall', () => {
  test('a pile gets its lowest places, and the first bottle lies on top', () => {
    // Five bottles: three fill the top pile of A1, two start the left pile.
    expect(order({ count: 5 }).slice(0, 5)).toEqual([3, 2, 1, 5, 4]);
    // One bottle: it lies alone at the bottom of the first pile.
    expect(order({ count: 1 })[0]).toBe(1);
  });

  test('boxes are filled one after another, each before the next', () => {
    // 14 bottles: the X (12), then the first two places of the top shelf.
    expect(order({ count: 14 }).slice(0, 14)).toEqual([3, 2, 1, 6, 5, 4, 9, 8, 7, 12, 11, 10, 13, 14]);
  });

  test('every usable position is listed once, the ones that stay empty last', () => {
    const all = order({ count: 5 });
    expect(all).toHaveLength(wallTotalSlots(ROWS, COLS, TC));
    expect(new Set(all).size).toBe(all.length);
    expect(order({ count: 0 })).toHaveLength(23);
  });

  test('a switched-off position is skipped, and the pile closes up under it', () => {
    const got = order({ count: 3, disabled: [1, 14] });
    expect(got).not.toContain(1);
    expect(got).not.toContain(14);
    // The top pile has two usable places left; the third bottle starts the next pile.
    expect(got.slice(0, 3)).toEqual([3, 2, 4]);
  });

  test('from the bottom right the last box comes first, and a rack box is read from that corner', () => {
    const got = order({ count: 7, corner: 'bottom-right' });
    // The bin (five), first bottle on top; then the lower shelf from the right.
    expect(got.slice(0, 7)).toEqual([23, 22, 21, 20, 19, 18, 17]);
  });

  test('the piles of an X are taken from the corner: the nearer side pile first, the lower pile first from below', () => {
    const x = { boxes: [{ x: 0, y: 0, w: 1, h: 1, kind: 'x', perSection: 1 }] };
    // One bottle a pile, so the order of the positions is the order of the piles: 1 top, 2 left, 3 right, 4 bottom.
    const from = (corner) => wallFillOrder(1, 1, x, { count: 4, corner });
    expect(from('top-left')).toEqual([1, 2, 3, 4]);
    expect(from('top-right')).toEqual([1, 3, 2, 4]);
    expect(from('bottom-left')).toEqual([4, 2, 3, 1]);
    expect(from('bottom-right')).toEqual([4, 3, 2, 1]);
  });

  test('a closed box and a wall without boxes give no places', () => {
    expect(wallFillOrder(1, 1, { boxes: [{ x: 0, y: 0, w: 1, h: 1, kind: 'closed' }] }, { count: 3 })).toEqual([]);
    expect(wallFillOrder(1, 1, undefined, { count: 3 })).toEqual([]);
  });

  test('the plan built from it puts the bottle to drink first on top of the first pile', () => {
    const bottle = (id, maturityStatus) => ({ _id: id, maturityStatus, vintage: '2015', wineDefinition: { name: id, type: 'red' } });
    // Stored the wrong way round: the one to keep longest lies on top.
    const entries = [
      { position: 1, bottle: bottle('late', 'late') },
      { position: 2, bottle: bottle('peak', 'peak') },
      { position: 3, bottle: bottle('young', 'not-ready') },
    ];
    const { target } = buildArrangePlan(entries, 23, [], 'maturity', order({ count: entries.length }));
    const at = Object.fromEntries(target.map((t) => [t.bottleId, t.position]));
    expect(at).toEqual({ late: 3, peak: 2, young: 1 });
  });
});

// One bottle at a time (MCP place_bottle): an AI moving many bottles into a
// wall chose spot numbers itself and left bottles lying high in a pile with
// nothing under them. Given a box, the server picks the spot the fill order
// would; given a spot with a free place under it in its pile, the caller is
// told that place.
describe('placing one bottle in a box of a wall', () => {
  const next = (box, opts = {}) => nextFreeInBox(ROWS, COLS, TC, { box, ...opts });

  test('a box without a spot takes its first free place in the fill order: the lowest of a pile, the piles of an X top, left, right, bottom', () => {
    expect(next('A1')).toEqual({ position: 1 });
    expect(next('A1', { taken: [1] })).toEqual({ position: 2 });
    // The top pile is full: the left pile's lowest place.
    expect(next('A1', { taken: [1, 2, 3] })).toEqual({ position: 4 });
    // A hole low in a pile is filled before anything above it.
    expect(next('A1', { taken: [1, 3] })).toEqual({ position: 2 });
    // An open bin, and a shelves box read row by row from the top left.
    expect(next('A2', { taken: [19, 20] })).toEqual({ position: 21 });
    expect(next('B1', { taken: [13] })).toEqual({ position: 14 });
    // The name of the box in either case.
    expect(next(' a1 ')).toEqual({ position: 1 });
  });

  test('a pile can be named, and a switched-off place is passed over', () => {
    expect(next('A1', { pile: 'right' })).toEqual({ position: 7 });
    expect(next('A1', { pile: 'bottom', taken: [10], disabled: [11] })).toEqual({ position: 12 });
    expect(next('A1', { pile: 'left', disabled: [4] })).toEqual({ position: 5 });
  });

  test('it is the same place an arrangement of one more bottle would fill first in that box', () => {
    const taken = [1, 2, 3, 4];
    const inBox = wallFillOrder(ROWS, COLS, TC).filter((p) => p >= 1 && p <= 12 && !taken.includes(p));
    expect(next('A1', { taken }).position).toBe(inBox[0]);
  });

  test('a box that is full, missing, closed or asked for a pile it does not have says so', () => {
    expect(next('A2', { taken: [19, 20, 21, 22, 23] })).toEqual({ error: 'Box A2 has no free spot', code: 'full' });
    expect(next('A1', { pile: 'top', taken: [1, 2, 3] })).toEqual({ error: 'Box A1, top pile, has no free spot', code: 'full' });
    expect(next('C9')).toMatchObject({ code: 'invalid', error: 'This wall has no box "C9"' });
    expect(nextFreeInBox(1, 2, { boxes: [{ x: 0, y: 0, w: 1, h: 1, kind: 'closed' }, { x: 1, y: 0, w: 1, h: 1, kind: 'bin', perSection: 2 }] }, { box: 'A1' }))
      .toEqual({ error: 'Box A1 holds no bottles', code: 'invalid' });
    expect(next('A1', { pile: 'upper' })).toEqual({ error: 'Box A1 has the piles top, left, right, bottom', code: 'invalid' });
    expect(next('A2', { pile: 'top' })).toEqual({ error: 'Box A2 is one pile: give the box alone', code: 'invalid' });
    expect(next('B1', { pile: 'top' })).toEqual({ error: 'Box B1 is one grid of slots: give the box alone', code: 'invalid' });
  });

  test('a spot in a pile with a free place under it names the lowest such place', () => {
    expect(freePlaceBelow(ROWS, COLS, TC, 3, { taken: [] })).toBe(1);
    expect(freePlaceBelow(ROWS, COLS, TC, 3, { taken: [1] })).toBe(2);
    expect(freePlaceBelow(ROWS, COLS, TC, 3, { taken: [1, 2] })).toBeNull();
    // Only its own pile counts: the left pile starts at 4.
    expect(freePlaceBelow(ROWS, COLS, TC, 4, { taken: [] })).toBeNull();
    expect(freePlaceBelow(ROWS, COLS, TC, 6, { taken: [5] })).toBe(4);
    // A switched-off place is no hole.
    expect(freePlaceBelow(ROWS, COLS, TC, 6, { taken: [5], disabled: [4] })).toBeNull();
    expect(freePlaceBelow(ROWS, COLS, TC, 23, { taken: [19, 20, 21] })).toBe(22);
  });

  test('a rack or shelves box, and a position the wall does not have, have no place under them', () => {
    expect(freePlaceBelow(ROWS, COLS, TC, 18, { taken: [] })).toBeNull();
    expect(freePlaceBelow(ROWS, COLS, TC, 24, { taken: [] })).toBeNull();
    expect(freePlaceBelow(ROWS, COLS, TC, 0, { taken: [] })).toBeNull();
  });
});
