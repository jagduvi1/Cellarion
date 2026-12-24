/**
 * The number a member sees beside a shelf (Rack.shelfOneAt).
 *
 * WHY THIS TEST EXISTS:
 * Shelf view, the cabinet form and the MCP answers must all say the same
 * number for one shelf, or an assistant sends the user to the wrong one. The
 * frontend has its own copy of the rule (frontend/src/utils/shelfNumber.js);
 * both sides run the same cases.
 */
const {
  shelfNumber, shownShelf, shelfOneAtOf, hasNumberedShelves, validateShelfOneAt, slotLocation, getMaxPosition,
} = require('./rackGeometry');
const { cases } = require('./shelfNumber.cases.json');

test.each(cases)('shelf index $index of $shelves, shelf 1 at the $shelfOneAt: number $number', ({ index, shelves, shelfOneAt, number }) => {
  expect(shelfNumber(index, shelves, shelfOneAt)).toBe(number);
});

describe('shownShelf', () => {
  // Shelves of 1, 2 and 1 rows, 6 across: positions 1–6, 7–18, 19–24.
  const cabinet = (shelfOneAt) => ({ type: 'cabinet', rows: 3, cols: 6, typeConfig: { shelfRows: [1, 2, 1] }, shelfOneAt });

  test('a cabinet: counted from the end the rack says, from the bottom when it says nothing', () => {
    expect([6, 7, 18, 19].map((p) => shownShelf(cabinet('top'), p))).toEqual([1, 2, 2, 3]);
    expect([6, 7, 18, 19].map((p) => shownShelf(cabinet('bottom'), p))).toEqual([3, 2, 2, 1]);
    expect([6, 7, 18, 19].map((p) => shownShelf(cabinet(undefined), p))).toEqual([3, 2, 2, 1]);
  });

  test('counted from the top it is the shelf the public API gives, which never follows the setting', () => {
    for (let p = 1; p <= getMaxPosition(cabinet('top')); p++) {
      expect(shownShelf(cabinet('top'), p)).toBe(slotLocation(cabinet('top'), p).shelf);
      expect(slotLocation(cabinet('bottom'), p)).toEqual(slotLocation(cabinet('top'), p));
    }
  });

  test('an open shelf: front row, back row and bottles sharing a place are all on their shelf', () => {
    // 4 shelves of (3 in front + 2 behind) places of 2 bottles: 10 to a shelf.
    const shelf = { type: 'shelf', rows: 4, cols: 3, typeConfig: { backCols: 2, bottlesPerCell: 2 }, shelfOneAt: 'top' };
    expect([1, 10, 11, 40].map((p) => shownShelf(shelf, p))).toEqual([1, 1, 2, 4]);
    expect([1, 10, 11, 40].map((p) => shownShelf({ ...shelf, shelfOneAt: 'bottom' }, p))).toEqual([4, 4, 3, 1]);
    expect(shownShelf({ type: 'shelf', rows: 3, cols: 5 }, 6)).toBe(2);
  });

  test('null for a position the rack does not have and for a rack without numbered shelves', () => {
    for (const p of [0, 25, 1.5, null, undefined, '3']) expect(shownShelf(cabinet('top'), p)).toBeNull();
    expect(shownShelf({ type: 'grid', rows: 3, cols: 3 }, 1)).toBeNull();
    expect(shownShelf({ ...cabinet('top'), isModular: true }, 1)).toBeNull();
    expect(shownShelf(null, 1)).toBeNull();
  });
});

test('which racks have numbered shelves, and which shelf is shelf 1 on them', () => {
  expect(['grid', 'x-rack', 'hex', 'triangle', 'stack', 'cube', 'shelf', 'cabinet', 'wall'].filter((type) => hasNumberedShelves({ type }))).toEqual(['shelf', 'cabinet']);
  expect(shelfOneAtOf({ type: 'shelf', shelfOneAt: 'top' })).toBe('top');
  expect(shelfOneAtOf({ type: 'shelf' })).toBe('bottom');
  expect(shelfOneAtOf({ type: 'grid', shelfOneAt: 'top' })).toBeNull();
  expect(shelfOneAtOf({ type: 'cabinet', isModular: true })).toBeNull();
});

test('validateShelfOneAt takes top and bottom for a shelf or a cabinet, and nothing else', () => {
  for (const type of ['shelf', 'cabinet']) {
    expect(validateShelfOneAt('top', type, false)).toBeNull();
    expect(validateShelfOneAt('bottom', type, false)).toBeNull();
    for (const bad of [null, '', 'Top', 'left', 1, true, ['top'], { $ne: 'top' }]) {
      expect(validateShelfOneAt(bad, type, false)).toBe('shelfOneAt must be "top" or "bottom"');
    }
  }
  expect(validateShelfOneAt('top', 'grid', false)).toBe('shelfOneAt applies to shelf and cabinet racks only');
  expect(validateShelfOneAt('top', undefined, false)).toMatch(/shelf and cabinet racks only/);
  expect(validateShelfOneAt('top', 'cabinet', true)).toMatch(/shelf and cabinet racks only/);
  expect(validateShelfOneAt(undefined, 'grid', false)).toBeNull();
});
