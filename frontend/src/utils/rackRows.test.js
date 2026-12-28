/**
 * The rows of a rack: which edits the dialog offers, what it sends, and the
 * number written beside each row.
 */
import { addRow, bottlesInEndRow, removeRow, rowEnds, rowNumbers, rowOriginsFromRack, rowsUpdate, rowWidths } from './rackRows';
import { computeLayout, getTotalSlots } from './rackLayouts';

const shelf = (over = {}) => ({ type: 'shelf', rows: 4, cols: 3, typeConfig: {}, slots: [4, 6, 7].map((position) => ({ position })), ...over });
const numbersOf = (rack) => rowNumbers(rack, computeLayout(rack.type, rack.rows, rack.cols, rack.typeConfig));

test('the widths add up to the places the rack has', () => {
  for (const rack of [
    shelf(), shelf({ typeConfig: { backCols: 2, bottlesPerCell: 4 } }), { type: 'grid', rows: 5, cols: 6 }, { type: 'stack', rows: 7, cols: 1 },
    { type: 'hex', rows: 5, cols: 6, typeConfig: {} }, { type: 'hex', rows: 4, cols: 6, typeConfig: { hexFlip: true } }, { type: 'hex', rows: 4, cols: 6, typeConfig: { hexEqualRows: true } },
  ]) {
    expect(rowWidths(rack).reduce((a, b) => a + b, 0)).toBe(getTotalSlots(rack.type, rack.rows, rack.cols, rack.typeConfig));
  }
});

describe('rows that come and go', () => {
  test('at both ends of a shelf, at the outer end of a honeycomb, and not where a rack has no plain rows', () => {
    expect(rowEnds(shelf())).toEqual(['top', 'bottom']);
    expect(rowEnds({ type: 'hex', rows: 3, cols: 5, typeConfig: {} })).toEqual(['bottom']);
    expect(rowEnds({ type: 'hex', rows: 3, cols: 5, typeConfig: { hexFlip: true } })).toEqual(['top']);
    for (const type of ['wall', 'cabinet', 'cube', 'triangle', 'x-rack']) expect(rowEnds({ type, rows: 3, cols: 5 })).toEqual([]);
    expect(rowEnds({ type: 'grid', rows: 3, cols: 5, typeConfig: { doubleHeightRows: [1] } })).toEqual([]);
  });

  test('the bottles that keep a row from going are counted, whatever was added or removed before', () => {
    const rack = shelf();
    const start = rowOriginsFromRack(rack);
    expect(bottlesInEndRow(rack, start, 'top')).toBe(0);
    expect(bottlesInEndRow(rack, removeRow(start, 'top'), 'top')).toBe(2);
    expect(bottlesInEndRow(rack, removeRow(start, 'bottom'), 'bottom')).toBe(1);
    expect(bottlesInEndRow(rack, addRow(removeRow(start, 'top'), 'top'), 'top')).toBe(0);
  });

  test('what is sent: which row each row was, and the numbering it was read with; nothing when nothing changed', () => {
    const rack = shelf({ renumberedAt: '2026-01-02T03:04:05.000Z' });
    const start = rowOriginsFromRack(rack);
    expect(rowsUpdate(rack, start)).toBeNull();
    expect(rowsUpdate(rack, addRow(removeRow(start, 'top'), 'bottom'))).toEqual({
      rows: 4, cols: 3, shelfOrigins: [2, 3, 4, null], expectRenumberedAt: '2026-01-02T03:04:05.000Z',
    });
    expect(rowsUpdate(shelf(), addRow(start, 'top')).expectRenumberedAt).toBeNull();
  });
});

describe('the number beside a row', () => {
  test('the shelves of an open shelf count from the end the rack says, the rows of a grid from the top', () => {
    expect(numbersOf(shelf()).map((r) => r.number)).toEqual([4, 3, 2, 1]);
    expect(numbersOf(shelf({ shelfOneAt: 'top' })).map((r) => r.number)).toEqual([1, 2, 3, 4]);
    expect(numbersOf({ type: 'grid', rows: 3, cols: 5 }).map((r) => r.number)).toEqual([1, 2, 3]);
  });

  test('stands level with its row, and in the middle of a cabinet shelf that holds several', () => {
    const rack = { type: 'grid', rows: 3, cols: 2 };
    const { slots } = computeLayout('grid', 3, 2);
    expect(numbersOf(rack).map((r) => r.y)).toEqual([slots[0].cy, slots[2].cy, slots[4].cy]);
    const cabinet = { type: 'cabinet', rows: 2, cols: 4, typeConfig: { shelfRows: [1, 3], twoDeep: false } };
    const drawn = computeLayout('cabinet', 2, 4, cabinet.typeConfig).slots;
    const lower = drawn.filter((s) => s.position > 4).map((s) => s.cy);
    expect(numbersOf(cabinet).map((r) => r.number)).toEqual([2, 1]);
    expect(numbersOf(cabinet)[1].y).toBeCloseTo((Math.min(...lower) + Math.max(...lower)) / 2);
  });

  test('says nothing for a stack, a rack of one row or a wall', () => {
    expect(numbersOf({ type: 'stack', rows: 5, cols: 1 })).toEqual([]);
    expect(numbersOf({ type: 'grid', rows: 1, cols: 6 })).toEqual([]);
    expect(rowNumbers({ type: 'wall', rows: 3, cols: 3 }, { slots: [] })).toEqual([]);
  });
});
