/**
 * A rack as the light set-up sees it (utils/rackLightRows).
 *
 * WHY THIS TEST EXISTS:
 * The server fills a light map's places from these rows, so they must be the
 * places Cellarion itself numbers that way (utils/rackGeometry): a grid row by
 * row from the top left, a shelf's front cells after the rows above. Places no
 * row holds yet (top layers, back rows) are listed, not dropped silently. And
 * the stored shape must notice every change that moves a place — a resize, a
 * new type, a renumbering, a change of the parts of typeConfig that number —
 * and nothing else.
 */
const { lightRows, rackShape, sameShape } = require('./rackLightRows');

const grid = (over = {}) => ({ type: 'grid', rows: 7, cols: 7, isModular: false, typeConfig: {}, ...over });

describe('lightRows', () => {
  test('a grid: one row for each rack row, place 1 top left, row by row', () => {
    const { rows, left } = lightRows(grid());
    expect(rows).toHaveLength(7);
    expect(rows[0]).toEqual({ row: 1, places: [1, 2, 3, 4, 5, 6, 7] });
    expect(rows[1].places[0]).toBe(8);
    expect(rows[6]).toEqual({ row: 7, places: [43, 44, 45, 46, 47, 48, 49] });
    expect(left).toEqual([]);
  });

  test('a grid with a double-height row: the base rows keep their numbers, the top layer is left out', () => {
    const { rows, left } = lightRows(grid({ rows: 4, cols: 6, typeConfig: { doubleHeightRows: [2] } }));
    expect(rows.map((r) => r.places[0])).toEqual([1, 7, 13, 19]);
    expect(left).toEqual([25, 26, 27, 28, 29]);
  });

  test('a shelf of single cells numbers like a grid; a back row is left out', () => {
    expect(lightRows({ type: 'shelf', rows: 2, cols: 3, typeConfig: {} }).rows)
      .toEqual([{ row: 1, places: [1, 2, 3] }, { row: 2, places: [4, 5, 6] }]);
    const backed = lightRows({ type: 'shelf', rows: 2, cols: 3, typeConfig: { backCols: 2, bottlesPerCell: 1 } });
    expect(backed.rows).toEqual([{ row: 1, places: [1, 2, 3] }, { row: 2, places: [6, 7, 8] }]);
    expect(backed.left).toEqual([4, 5, 9, 10]);
  });

  test.each([
    ['a shelf with several bottles to a cell', { type: 'shelf', rows: 2, cols: 3, typeConfig: { bottlesPerCell: 2 } }],
    ['a modular rack', grid({ isModular: true, modules: [{ type: 'grid', rows: 2, cols: 2 }] })],
    ['a wall', { type: 'wall', rows: 4, cols: 4, typeConfig: { boxes: [] } }],
    ['a hex rack', { type: 'hex', rows: 4, cols: 5 }],
    ['a cabinet', { type: 'cabinet', rows: 3, cols: 6, typeConfig: { shelfRows: [1, 1, 1] } }],
    ['an X rack', { type: 'x-rack', rows: 1, cols: 1, typeConfig: { bottlesPerSection: 6 } }],
    ['a rack without sizes', { type: 'grid' }],
  ])('%s is not supported yet', (_, rack) => {
    expect(lightRows(rack)).toBeNull();
  });

  test('a rack saved before type existed counts as a grid', () => {
    expect(lightRows({ rows: 1, cols: 2 }).rows).toEqual([{ row: 1, places: [1, 2] }]);
  });
});

describe('the shape a map remembers', () => {
  const base = grid({ typeConfig: { doubleHeightRows: [3], hexFlip: false, hexEqualRows: false } });

  test('holds the type, the sizes, the renumbering and the numbering parts of typeConfig', () => {
    expect(rackShape(base)).toEqual({
      type: 'grid', rows: 7, cols: 7, isModular: false, renumberedAt: null,
      config: '{"doubleHeightRows":[3]}',
    });
    expect(rackShape({ type: 'shelf', rows: 2, cols: 3, typeConfig: {} }).config).toBe('{"backCols":0,"bottlesPerCell":1}');
  });

  test('the same rack, read again, matches', () => {
    expect(sameShape(rackShape(base), { ...base, typeConfig: { doubleHeightRows: [3] } })).toBe(true);
    // A stored shape comes back from the database with its date as a Date.
    const at = new Date('2026-02-01T10:00:00.000Z');
    const renumbered = { ...base, renumberedAt: at };
    expect(sameShape({ ...rackShape(renumbered), renumberedAt: new Date(at.getTime()) }, renumbered)).toBe(true);
  });

  test.each([
    ['resized: a row more', { rows: 8 }],
    ['resized: a column fewer', { cols: 6 }],
    ['another type', { type: 'shelf' }],
    ['made modular', { isModular: true }],
    ['renumbered', { renumberedAt: new Date('2026-03-01T00:00:00.000Z') }],
    ['another double-height row', { typeConfig: { doubleHeightRows: [3, 5] } }],
  ])('%s: no longer matches', (_, change) => {
    expect(sameShape(rackShape(base), { ...base, ...change })).toBe(false);
  });

  test('what does not number places leaves it matching: name, zones, disabled places, drawing flags', () => {
    expect(sameShape(rackShape(base), {
      ...base, name: 'Another name', zones: [{ name: 'Reds', positions: [1] }], disabledPositions: [4],
      typeConfig: { doubleHeightRows: [3], hexFlip: true },
    })).toBe(true);
  });

  test('a shelf that gets a back row no longer matches', () => {
    const shelf = { type: 'shelf', rows: 2, cols: 3, typeConfig: {} };
    expect(sameShape(rackShape(shelf), { ...shelf, typeConfig: { backCols: 1 } })).toBe(false);
  });

  test('no stored shape never matches', () => {
    expect(sameShape(null, base)).toBe(false);
  });
});
