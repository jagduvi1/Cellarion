/**
 * Rows added to or taken out of a rack in use: every bottle keeps its row and
 * its place in it, whatever its new number, or the edit is refused.
 */
const { rowWidths, planRowsEdit } = require('./rackRows');
const { totalSlots } = require('./rackGeometry');

const SHELF = { type: 'shelf', rows: 3, cols: 4, typeConfig: {} };

describe('rowWidths', () => {
  test('adds up to the places the rack has, for every kind it knows', () => {
    const racks = [
      SHELF,
      { type: 'grid', rows: 4, cols: 5 },
      { type: 'shelf', rows: 3, cols: 4, typeConfig: { backCols: 3, bottlesPerCell: 2 } },
      { type: 'stack', rows: 6, cols: 1 },
      { type: 'hex', rows: 5, cols: 6, typeConfig: {} },
      { type: 'hex', rows: 4, cols: 6, typeConfig: { hexFlip: true } },
      { type: 'hex', rows: 4, cols: 6, typeConfig: { hexEqualRows: true } },
    ];
    for (const rack of racks) {
      expect(rowWidths(rack).reduce((a, b) => a + b, 0)).toBe(totalSlots(rack.type, rack.rows, rack.cols, rack.typeConfig));
    }
  });

  test('knows no rows for a rack that is not numbered row after row', () => {
    expect(rowWidths({ type: 'grid', rows: 4, cols: 5, typeConfig: { doubleHeightRows: [2] } })).toBeNull();
    for (const type of ['wall', 'cabinet', 'cube', 'x-rack', 'triangle']) expect(rowWidths({ type, rows: 4, cols: 5 })).toBeNull();
    expect(rowWidths({ ...SHELF, isModular: true })).toBeNull();
  });
});

describe('planRowsEdit', () => {
  test('a row taken out at the top moves every bottle one row up', () => {
    const plan = planRowsEdit(SHELF, 2, { bottles: [5, 12], marked: [2, 8], origins: [1, 2] });
    expect([...plan.move]).toEqual([[5, 1], [12, 8], [8, 4]]);
    expect(plan.renumbers).toBe(true);
  });

  test('a row added at the top moves every bottle one row down', () => {
    const plan = planRowsEdit(SHELF, 4, { bottles: [1, 12], origins: [null, 0, 1, 2] });
    expect([...plan.move]).toEqual([[1, 5], [12, 16]]);
  });

  test('a row added at the bottom gives nothing a new number', () => {
    const plan = planRowsEdit(SHELF, 4, { bottles: [1, 12], origins: [0, 1, 2, null] });
    expect([...plan.move]).toEqual([[1, 1], [12, 12]]);
    expect(plan.renumbers).toBe(false);
  });

  test('a row that holds bottles cannot go', () => {
    expect(planRowsEdit(SHELF, 2, { bottles: [1, 2, 9], origins: [1, 2] })).toEqual({ lost: 2 });
  });

  test('a honeycomb is only changed where the rows that stay keep their width', () => {
    const hex = { type: 'hex', rows: 3, cols: 4, typeConfig: {} };
    expect(planRowsEdit(hex, 2, { origins: [1, 2] })).toEqual({ widths: true });
    expect(planRowsEdit(hex, 2, { bottles: [7], origins: [0, 1] }).move.get(7)).toBe(7);
    const flipped = { ...hex, typeConfig: { hexFlip: true } };
    expect(planRowsEdit(flipped, 2, { origins: [0, 1] })).toEqual({ widths: true });
    expect(planRowsEdit(flipped, 2, { bottles: [5], origins: [1, 2] }).move.get(5)).toBe(1);
  });
});
