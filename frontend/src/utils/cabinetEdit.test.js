/**
 * The edit dialog's model of a cabinet in use (utils/cabinetEdit).
 *
 * WHY THIS TEST EXISTS:
 * A shelf that is moved, added or taken out must take every setting of its
 * own along, and the shelf it was: the server reads `shelfOrigins` to put
 * each bottle back on its shelf, so a list that is one off moves bottles to
 * another shelf. And the dialog's warning reads the server's rule a second
 * time (cabinetEditUsage mirrors backend planCabinetEdit): the cases below
 * are the ones the backend test pins, so the two cannot drift apart unseen.
 */
import {
  cabinetFormFromRack, moveShelf, removeShelf, addShelf, shelfOriginsOf, cabinetEditUsage, cabinetShapeChanged, CABINET_MAX_SHELVES,
} from './cabinetEdit';
import { cabinetBays } from './rackLayouts';

const rack = (rows, cols, typeConfig, positions = []) => ({
  type: 'cabinet', rows, cols, typeConfig, slots: positions.map((position) => ({ position, bottle: { _id: `b${position}` } })),
});
const baysOf = (form) => cabinetBays(form.rows, form.cols, form.typeConfig);

// Three shelves, each different in every setting.
const MIXED = rack(3, 6, {
  shelfRows: [1, 4, 2], twoDeep: true, shelfCols: [4, 6, 5],
  shelfAlternate: [false, true, false], shelfTwoDeep: [true, true, false], shelfSideways: ['', '', 'front'],
});

describe('the shelves of the form', () => {
  test('a stored cabinet opens with every shelf continuing itself, and sends no shelfOrigins', () => {
    const form = cabinetFormFromRack(MIXED);
    expect(form).toMatchObject({ rows: 3, cols: 6, origins: [0, 1, 2] });
    expect(baysOf(form)).toEqual(cabinetBays(MIXED.rows, MIXED.cols, MIXED.typeConfig));
    expect(shelfOriginsOf(form, 3)).toBeUndefined();
  });

  test('a shelf moved up or down takes all its settings and its origin along', () => {
    const before = baysOf(cabinetFormFromRack(MIXED));
    const down = moveShelf(cabinetFormFromRack(MIXED), 0, 1);
    expect(baysOf(down)).toEqual([before[1], before[0], before[2]]);
    expect(down.origins).toEqual([1, 0, 2]);
    expect(shelfOriginsOf(down, 3)).toEqual([2, 1, 3]);
    const up = moveShelf(down, 2, -1);
    expect(baysOf(up)).toEqual([before[1], before[2], before[0]]);
    expect(shelfOriginsOf(up, 3)).toEqual([2, 3, 1]);
    // Moved back: the list is not sent again.
    const back = moveShelf(moveShelf(up, 2, -1), 1, -1);
    expect(baysOf(back)).toEqual(before);
    expect(shelfOriginsOf(back, 3)).toBeUndefined();
  });

  test('a move past the top or the bottom changes nothing', () => {
    const form = cabinetFormFromRack(MIXED);
    expect(moveShelf(form, 0, -1)).toBe(form);
    expect(moveShelf(form, 2, 1)).toBe(form);
  });

  test('a shelf taken out leaves the others as they were; the last shelf stays', () => {
    const before = baysOf(cabinetFormFromRack(MIXED));
    const two = removeShelf(cabinetFormFromRack(MIXED), 1);
    expect(two.rows).toBe(2);
    expect(baysOf(two)).toEqual([before[0], before[2]]);
    expect(shelfOriginsOf(two, 3)).toEqual([1, 3]);
    const one = removeShelf(two, 0);
    expect(baysOf(one)).toEqual([before[2]]);
    expect(removeShelf(one, 0)).toBe(one);
  });

  test('a new shelf comes in at the bottom: one row, the width of the cabinet, following its settings', () => {
    const before = baysOf(cabinetFormFromRack(MIXED));
    const four = addShelf(cabinetFormFromRack(MIXED));
    expect(four.rows).toBe(4);
    expect(baysOf(four)).toEqual([...before, { rows: 1, cols: 6, alternate: false, sideways: '', twoDeep: true }]);
    expect(shelfOriginsOf(four, 3)).toEqual([1, 2, 3, null]);
    // Moved to the top it is still the new one.
    const onTop = moveShelf(moveShelf(moveShelf(four, 3, -1), 2, -1), 1, -1);
    expect(shelfOriginsOf(onTop, 3)).toEqual([null, 1, 2, 3]);
  });

  test('a cabinet holds at most twenty shelves', () => {
    let form = cabinetFormFromRack(rack(1, 4, { shelfRows: [1] }));
    for (let i = 0; i < 30; i++) form = addShelf(form);
    expect(form.rows).toBe(CABINET_MAX_SHELVES);
    expect(form.origins).toHaveLength(CABINET_MAX_SHELVES);
  });

  test('shelves that all agree are the cabinet setting again, so its boxes go on setting them all', () => {
    // The one-deep shelf goes: what is left lies two deep, with no list.
    const twoDeep = removeShelf(cabinetFormFromRack(MIXED), 2);
    expect(twoDeep.typeConfig.twoDeep).toBe(true);
    expect(twoDeep.typeConfig.shelfTwoDeep).toBeUndefined();
    expect(twoDeep.typeConfig.shelfSideways).toBeUndefined();
    // Only the alternating shelf is left: the cabinet alternates.
    const alternating = removeShelf(twoDeep, 0);
    expect(alternating.typeConfig.alternate).toBe(true);
    expect(alternating.typeConfig.shelfAlternate).toBeUndefined();
    // Every shelf as wide as the cabinet: they follow its width.
    expect(alternating.typeConfig.shelfCols).toBeUndefined();
    expect(baysOf({ ...alternating, cols: 5 })[0].cols).toBe(5);
  });
});

// The dialog sends the shelves only when this says so: a rename from a page
// that holds an old copy of the rack must not re-send that copy's shelves.
describe('cabinetShapeChanged', () => {
  const plain = (typeConfig) => rack(3, 5, typeConfig);

  test('a form nobody touched is no change, however the stored shape is spelled', () => {
    for (const r of [MIXED, plain({ shelfRows: [2, 2, 2] }), plain({ shelfRows: [2, 2, 2], twoDeep: true, shelfTwoDeep: [false, false, false] }),
      plain({ shelfRows: [2, 2, 2], alternate: true, shelfAlternate: [true, true, true], headToTail: true }), plain({ shelfRows: [2, 2, 2], shelfCols: [5, 5, 5], hexFlip: false })]) {
      expect(cabinetShapeChanged(r, cabinetFormFromRack(r))).toBe(false);
    }
  });

  test('any change of the shelves is one: a setting, the width, a shelf moved, added or taken out', () => {
    const r = plain({ shelfRows: [2, 2, 2], twoDeep: true });
    const form = cabinetFormFromRack(r);
    expect(cabinetShapeChanged(r, { ...form, typeConfig: { ...form.typeConfig, shelfRows: [2, 2, 3] } })).toBe(true);
    expect(cabinetShapeChanged(r, { ...form, typeConfig: { ...form.typeConfig, stagger: false } })).toBe(true);
    expect(cabinetShapeChanged(r, { ...form, cols: 6 })).toBe(true);
    expect(cabinetShapeChanged(r, addShelf(form))).toBe(true);
    expect(cabinetShapeChanged(r, removeShelf(form, 2))).toBe(true);
    // Two shelves alike change place: the stored shape reads the same, the bottles do not.
    expect(cabinetShapeChanged(r, moveShelf(form, 0, 1))).toBe(true);
  });

  test('a change made and undone again is none', () => {
    const r = plain({ shelfRows: [2, 2, 2], twoDeep: true });
    const form = cabinetFormFromRack(r);
    expect(cabinetShapeChanged(r, moveShelf(moveShelf(form, 0, 1), 1, -1))).toBe(false);
    expect(cabinetShapeChanged(r, removeShelf(addShelf(form), 3))).toBe(false);
  });
});

describe('cabinetEditUsage: the bottles a change would leave without a place', () => {
  // Four shelves, 5 across: a 4-wide shelf (positions 1–8), an alternating
  // 4-wide bay (9–22: rows of 4 / 3 / 3 / 4), an alternating 3-wide shelf
  // (23–27: 3 / 2), and a full-width bay of three rows (28–42).
  const CONFIG = { shelfRows: [2, 4, 2, 3], twoDeep: true, shelfCols: [4, 4, 3, 5], shelfAlternate: [false, true, true, false] };
  const loaded = (positions) => rack(4, 5, CONFIG, positions);
  const withConfig = (r, patch) => ({ ...cabinetFormFromRack(r), typeConfig: { ...CONFIG, ...patch } });
  const lost = (usage) => usage.map((u) => u.lost);
  const held = (usage) => usage.map((u) => u.held);

  test('an unchanged cabinet counts the bottles of each shelf and loses none', () => {
    const r = loaded([1, 8, 9, 22, 27, 28, 42]);
    const usage = cabinetEditUsage(r, cabinetFormFromRack(r));
    expect(held(usage)).toEqual([2, 2, 1, 2]);
    expect(lost(usage)).toEqual([[], [], [], []]);
  });

  test('a narrower shelf loses the last place of each row; fewer rows lose the rows on top', () => {
    const r = loaded([1, 5, 32, 33, 37, 38, 39]);
    expect(lost(cabinetEditUsage(r, withConfig(r, { shelfCols: [4, 4, 3, 4] })))).toEqual([[], [], [], [32, 37]]);
    expect(lost(cabinetEditUsage(r, withConfig(r, { shelfRows: [1, 4, 2, 2] })))).toEqual([[5], [], [], [38, 39]]);
  });

  test('rows that start to alternate lose only the place a narrow row lacks', () => {
    // Shelf 4 one deep and alternating: 5 / 4 / 5.
    const r = loaded([33, 36, 37, 42]);
    const usage = cabinetEditUsage(r, withConfig(r, { shelfAlternate: [false, true, true, true], shelfTwoDeep: [true, true, true, false] }));
    expect(lost(usage)).toEqual([[], [], [], [37]]);
  });

  test('two deep on a shelf whose rows alternate decides which rows are the narrow ones', () => {
    // Shelf 2 two deep 4 / 3 / 3 / 4, one deep 4 / 3 / 4 / 3: row 4 loses its last place.
    const r = loaded([19, 21, 22]);
    expect(lost(cabinetEditUsage(r, withConfig(r, { shelfTwoDeep: [true, false, true, true] })))).toEqual([[], [22], [], []]);
  });

  test('a bottle across the front of a stacked one-deep shelf leaves one place fewer on the levels above', () => {
    const r = rack(2, 4, { shelfRows: [3, 1], twoDeep: false }, [8, 13]);
    const form = { ...cabinetFormFromRack(r), typeConfig: { shelfRows: [3, 1], twoDeep: false, shelfSideways: ['front', ''] } };
    expect(lost(cabinetEditUsage(r, form))).toEqual([[8], []]);
  });

  test('a narrower cabinet takes the places of the shelves that follow its width', () => {
    const r = rack(2, 5, { shelfRows: [2, 2], twoDeep: true }, [5, 11]);
    expect(lost(cabinetEditUsage(r, { ...cabinetFormFromRack(r), cols: 4 }))).toEqual([[5], []]);
  });

  test('bottles go with their shelf when it moves, and a new shelf holds none', () => {
    const r = loaded([1, 28, 42]);
    // The bottom bay to the top, a new shelf under it.
    let form = cabinetFormFromRack(r);
    form = moveShelf(moveShelf(moveShelf(form, 3, -1), 2, -1), 1, -1);
    form = moveShelf(moveShelf(moveShelf(addShelf(form), 4, -1), 3, -1), 2, -1);
    expect(form.origins).toEqual([3, null, 0, 1, 2]);
    const usage = cabinetEditUsage(r, form);
    expect(held(usage)).toEqual([2, 0, 1, 0, 0]);
    expect(lost(usage)).toEqual([[], [], [], [], []]);
  });

  test('an empty cabinet has nothing to lose', () => {
    const r = loaded([]);
    expect(cabinetEditUsage(r, withConfig(r, { shelfRows: [1, 1, 1, 1] }))).toEqual(Array(4).fill({ held: 0, lost: [] }));
  });
});
