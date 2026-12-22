/**
 * planCabinetEdit — changing the shelves of a cabinet that holds bottles.
 *
 * WHY THIS TEST EXISTS:
 * A cabinet is numbered shelf after shelf, row after row, so a change to one
 * shelf renumbers every slot after it. The plan decides where each bottle
 * goes; a wrong plan puts a bottle on the map where it does not lie. The rule
 * is pinned as an invariant through slotLocation (the words a person reads:
 * shelf, row, place in the row): a bottle that moves keeps its row and its
 * place in the row on the shelf that continues its own, and a bottle whose
 * place is gone refuses the edit.
 */
const { planCabinetEdit, shelfOriginsProblem, slotLocation, getMaxPosition } = require('./rackGeometry');

const cabinet = (rows, cols, typeConfig) => ({ type: 'cabinet', rows, cols, typeConfig });
const all = (rack) => Array.from({ length: getMaxPosition(rack) }, (_, i) => i + 1);

// Every old position the plan moves lands on the same row and place of the
// shelf that continues its shelf; every position it leaves out has no such
// place in the new shape.
function expectPlacesKept(before, after, origins) {
  const continuedBy = new Map();
  for (let n = 0; n < after.rows; n++) {
    const old = origins ? origins[n] : n;
    if (old !== null) continuedBy.set(old, n);
  }
  const plan = planCabinetEdit(before, after, { marked: all(before), origins });
  const afterByPlace = new Map(all(after).map((p) => {
    const loc = slotLocation(after, p);
    return [`${loc.shelf}:${loc.row}:${loc.col}`, p];
  }));
  for (const p of all(before)) {
    const loc = slotLocation(before, p);
    const shelf = continuedBy.has(loc.shelf - 1) ? continuedBy.get(loc.shelf - 1) + 1 : null;
    const expected = shelf === null ? undefined : afterByPlace.get(`${shelf}:${loc.row}:${loc.col}`);
    expect({ p, to: plan.move.get(p) }).toEqual({ p, to: expected });
    expect(plan.dropped.has(p)).toBe(expected === undefined);
  }
  // No two old positions share a new one.
  expect(new Set(plan.move.values()).size).toBe(plan.move.size);
  return plan;
}

describe('planCabinetEdit', () => {
  // Four shelves, 5 across: a 4-wide shelf (positions 1–8), an alternating
  // 4-wide bay (9–22: rows of 4 / 3 / 3 / 4), an alternating 3-wide shelf
  // (23–27: 3 / 2), and a full-width bay of three rows (28–42).
  const BEFORE = cabinet(4, 5, {
    shelfRows: [2, 4, 2, 3], twoDeep: true, shelfCols: [4, 4, 3, 5], shelfAlternate: [false, true, true, false],
  });
  const withConfig = (patch, rows = 4) => cabinet(rows, 5, { ...BEFORE.typeConfig, ...patch });

  test('the same shape moves nothing and gives no slot a new number', () => {
    const plan = expectPlacesKept(BEFORE, withConfig({}));
    expect([...plan.move].every(([from, to]) => from === to)).toBe(true);
    expect(plan.dropped.size).toBe(0);
    expect(plan.renumbers).toBe(false);
  });

  test('a row added to a shelf shifts every slot after that shelf, and none on or before it', () => {
    const after = withConfig({ shelfRows: [3, 4, 2, 3] });
    const plan = expectPlacesKept(BEFORE, after);
    expect(plan.renumbers).toBe(true);
    expect(plan.dropped.size).toBe(0);
    // Shelf 1 holds positions 1–8; its new row is 9–12, so the rest is 4 later.
    expect(plan.move.get(8)).toBe(8);
    expect(plan.move.get(9)).toBe(13);
    expect(plan.move.get(getMaxPosition(BEFORE))).toBe(getMaxPosition(BEFORE) + 4);
  });

  test('rows added to the LAST shelf give no existing slot a new number', () => {
    const plan = expectPlacesKept(BEFORE, withConfig({ shelfRows: [2, 4, 2, 5] }));
    expect(plan.renumbers).toBe(false);
  });

  test('drawing-only changes renumber nothing: nesting, head to tail, two deep on a plain shelf', () => {
    expect(planCabinetEdit(BEFORE, withConfig({ stagger: false })).renumbers).toBe(false);
    const oneDeepBottom = withConfig({ shelfTwoDeep: [true, true, true, false], headToTail: true });
    expect(expectPlacesKept(BEFORE, oneDeepBottom).renumbers).toBe(false);
  });

  test('a narrower shelf, or fewer rows, refuses the edit for the bottles whose place is gone and names the shelf', () => {
    // Shelf 4 is 5 wide with rows at 28–32, 33–37, 38–42.
    expect(getMaxPosition(BEFORE)).toBe(42);
    const narrower = withConfig({ shelfCols: [4, 4, 3, 4] });
    expect(planCabinetEdit(BEFORE, narrower, { bottles: [28, 31] }).lost).toBeUndefined();
    expect(planCabinetEdit(BEFORE, narrower, { bottles: [1, 32, 37] })).toEqual({ lost: { count: 2, shelves: [4], outside: 0 } });
    const fewerRows = withConfig({ shelfRows: [1, 4, 2, 2] });
    expect(planCabinetEdit(BEFORE, fewerRows, { bottles: [5, 33, 38, 39] })).toEqual({ lost: { count: 3, shelves: [1, 4], outside: 0 } });
    // What only marks a slot (switched off, in a zone) is dropped instead.
    const plan = planCabinetEdit(BEFORE, fewerRows, { bottles: [1], marked: [5, 38, 28] });
    expect(plan.lost).toBeUndefined();
    expect([...plan.dropped].sort((a, b) => a - b)).toEqual([5, 38]);
    expect(plan.move.get(28)).toBe(24);
    expectPlacesKept(BEFORE, narrower);
    expectPlacesKept(BEFORE, fewerRows);
  });

  test('rows that start or stop alternating keep each bottle in its row; only the place a narrow row lacks is lost', () => {
    // Shelf 4 one deep and alternating: 5 / 4 / 5. Row 2 loses its fifth place.
    const after = withConfig({ shelfAlternate: [false, true, true, true], shelfTwoDeep: [true, true, true, false] });
    expectPlacesKept(BEFORE, after);
    expect(planCabinetEdit(BEFORE, after, { bottles: [33, 36, 42] }).lost).toBeUndefined();
    expect(planCabinetEdit(BEFORE, after, { bottles: [37] })).toEqual({ lost: { count: 1, shelves: [4], outside: 0 } });
    // Shelf 3 (3 wide, 2 rows) stops alternating: its second row gains a place.
    const plain = withConfig({ shelfAlternate: [false, true, false, false] });
    const plan = expectPlacesKept(BEFORE, plain);
    expect(plan.dropped.size).toBe(0);
    expect(plan.renumbers).toBe(true);
  });

  test('two deep on a shelf whose rows alternate decides which rows are the narrow ones: bottles keep their row', () => {
    // Shelf 2, 4 wide, 4 rows: two deep 4 / 3 / 3 / 4, one deep 4 / 3 / 4 / 3.
    const after = withConfig({ shelfTwoDeep: [true, false, true, true] });
    const plan = expectPlacesKept(BEFORE, after);
    expect(plan.renumbers).toBe(true);
    // Row 4 holds 19–22 two deep; one deep it holds three, so its last place is gone.
    expect(planCabinetEdit(BEFORE, after, { bottles: [19, 21] }).lost).toBeUndefined();
    expect(planCabinetEdit(BEFORE, after, { bottles: [22] })).toEqual({ lost: { count: 1, shelves: [2], outside: 0 } });
  });

  test('a bottle across the front of a stacked one-deep shelf: the levels above hold one fewer', () => {
    const before = cabinet(2, 4, { shelfRows: [3, 1], twoDeep: false });
    const after = cabinet(2, 4, { shelfRows: [3, 1], twoDeep: false, shelfSideways: ['front', ''] });
    const plan = expectPlacesKept(before, after);
    expect(plan.renumbers).toBe(true);
    expect(planCabinetEdit(before, after, { bottles: [8] })).toEqual({ lost: { count: 1, shelves: [1], outside: 0 } });
    expect(planCabinetEdit(before, after, { bottles: [13] }).move.get(13)).toBe(11);
  });

  test('a cabinet made wider or narrower follows each shelf: one with its own width stays, the others follow', () => {
    const wider = cabinet(4, 6, BEFORE.typeConfig);
    // Every shelf states its own width here, so nothing changes.
    expect(planCabinetEdit(BEFORE, wider).renumbers).toBe(false);
    const free = cabinet(2, 4, { shelfRows: [2, 2], twoDeep: true });
    const plan = expectPlacesKept(free, cabinet(2, 5, free.typeConfig));
    expect(plan.renumbers).toBe(true);
    expect(planCabinetEdit(cabinet(2, 5, free.typeConfig), free, { bottles: [5] })).toEqual({ lost: { count: 1, shelves: [1], outside: 0 } });
  });

  describe('shelves added, removed and reordered (origins)', () => {
    test('without origins the shelves keep their order: more shelves are new at the bottom, fewer drop the bottom ones', () => {
      const more = withConfig({ shelfRows: [2, 4, 2, 3, 2], shelfCols: [4, 4, 3, 5, 5], shelfAlternate: [false, true, true, false, false] }, 5);
      const grown = expectPlacesKept(BEFORE, more);
      expect(grown.renumbers).toBe(false);
      const fewer = withConfig({ shelfRows: [2, 4, 2], shelfCols: [4, 4, 3], shelfAlternate: [false, true, true] }, 3);
      expectPlacesKept(BEFORE, fewer);
      expect(planCabinetEdit(BEFORE, fewer, { bottles: [27] }).lost).toBeUndefined();
      expect(planCabinetEdit(BEFORE, fewer, { bottles: [28, 42] })).toEqual({ lost: { count: 2, shelves: [4], outside: 0 } });
    });

    test('a shelf moved to another height takes its bottles along', () => {
      // The bottom bay goes to the top.
      const after = cabinet(4, 5, {
        shelfRows: [3, 2, 4, 2], twoDeep: true, shelfCols: [5, 4, 4, 3], shelfAlternate: [false, false, true, true],
      });
      const origins = [3, 0, 1, 2];
      const plan = expectPlacesKept(BEFORE, after, origins);
      expect(plan.renumbers).toBe(true);
      expect(plan.dropped.size).toBe(0);
      expect(plan.move.get(28)).toBe(1);
      expect(plan.move.get(1)).toBe(16);
    });

    test('a shelf taken out refuses the edit while it holds a bottle; a new shelf starts empty', () => {
      // Shelf 2 (positions 9–22) goes; a new 5-wide shelf comes in at the top.
      const after = cabinet(4, 5, {
        shelfRows: [1, 2, 2, 3], twoDeep: true, shelfCols: [5, 4, 3, 5], shelfAlternate: [false, false, true, false],
      });
      const origins = [null, 0, 2, 3];
      const plan = expectPlacesKept(BEFORE, after, origins);
      expect([...plan.dropped].sort((a, b) => a - b)).toEqual(Array.from({ length: 14 }, (_, i) => i + 9));
      expect(plan.move.get(1)).toBe(6);
      expect(planCabinetEdit(BEFORE, after, { bottles: [1, 23, 40], origins }).lost).toBeUndefined();
      expect(planCabinetEdit(BEFORE, after, { bottles: [9, 22, 23], origins })).toEqual({ lost: { count: 2, shelves: [2], outside: 0 } });
    });

    test('a bottle at a position the cabinet never had refuses the edit too, counted apart with no shelf to name', () => {
      expect(planCabinetEdit(BEFORE, withConfig({}), { bottles: [43] })).toEqual({ lost: { count: 0, shelves: [], outside: 1 } });
      const fewerRows = withConfig({ shelfRows: [1, 4, 2, 3] });
      expect(planCabinetEdit(BEFORE, fewerRows, { bottles: [5, 43] })).toEqual({ lost: { count: 1, shelves: [1], outside: 1 } });
    });
  });
});

describe('shelfOriginsProblem', () => {
  test('not sent is fine; a list names each shelf the cabinet has now at most once, or null for a new shelf', () => {
    expect(shelfOriginsProblem(undefined, 3, 3)).toBeNull();
    expect(shelfOriginsProblem(null, 3, 4)).toBeNull();
    expect(shelfOriginsProblem([1, 2, 3], 3, 3)).toBeNull();
    expect(shelfOriginsProblem([3, null, 1, 2], 3, 4)).toBeNull();
    expect(shelfOriginsProblem([2], 3, 1)).toBeNull();
  });

  test('a list of another length, an unknown shelf, or a shelf named twice is refused', () => {
    expect(shelfOriginsProblem([1, 2], 3, 3)).toMatch(/one entry per shelf of the new shape/);
    expect(shelfOriginsProblem('1,2,3', 3, 3)).toMatch(/one entry per shelf of the new shape/);
    expect(shelfOriginsProblem([0, 1, 2], 3, 3)).toMatch(/1 to 3/);
    expect(shelfOriginsProblem([1, 2, 4], 3, 3)).toMatch(/1 to 3/);
    expect(shelfOriginsProblem([1, 2.5, 3], 3, 3)).toMatch(/1 to 3/);
    expect(shelfOriginsProblem([1, '2', 3], 3, 3)).toMatch(/1 to 3/);
    expect(shelfOriginsProblem([1, 1, null], 3, 3)).toBe('shelfOrigins names shelf 1 more than once');
  });
});
