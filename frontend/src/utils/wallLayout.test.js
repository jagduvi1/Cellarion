/**
 * The drawing of a 'wall' rack against the server's counting of it.
 *
 * WHY THIS TEST EXISTS:
 * The server numbers a wall's slots (backend utils/wallGeometry.js) and this
 * side draws them (utils/wallLayout.js); neither calls the other. A slot the
 * server counts and the page does not draw is a bottle nobody can find, and a
 * slot drawn in another box than the server means is a bottle shown in the
 * wrong bin. So both run the same cases file, the counting halves are
 * compared on walls made up here, and the drawing is held to the two things
 * the position contract promises: a box's slots lie inside that box, and a
 * pile's slots lie inside their own section, the lowest one first. A pile
 * built for fewer bottles than its box has room for is also held to looking
 * tidy: its last row lies in the middle, mirrored where the section is.
 */
import { describe, test, expect } from 'vitest';
import backendWall from '../../../backend/src/utils/wallGeometry.js';
import caseFile from '../../../backend/src/utils/wallGeometry.cases.json';
import {
  wallLayout, wallTotalSlots, wallBoxes, boxCapacity, boxLabel, wallPlace, slotPlace, BOX_KINDS, PILE_SECTIONS, SECTION_NAMES,
  WALL_MAX_SLOTS,
} from './wallLayout';
import { computeLayout, getTotalSlots, SLOT_RADIUS, CELL_SIZE, minSlotDistance } from './rackLayouts';

const { cases } = caseFile;

// A wall with one box of every content, the pile boxes of several sizes.
const everyKind = (perSection) => ({
  rows: 2,
  cols: 4,
  boxes: [
    { x: 0, y: 0, w: 1, h: 1, kind: 'x', perSection },
    { x: 1, y: 0, w: 1, h: 1, kind: 'slash', perSection },
    { x: 2, y: 0, w: 1, h: 1, kind: 'backslash', perSection },
    { x: 3, y: 0, w: 1, h: 1, kind: 'bin', perSection },
    { x: 0, y: 1, w: 2, h: 1, kind: 'shelves', rows: 2, cols: 7 },
    { x: 2, y: 1, w: 1, h: 1, kind: 'rack', rows: 3, cols: 3 },
    { x: 3, y: 1, w: 1, h: 1, kind: 'closed' },
  ],
});

describe('the drawing counts a wall as the server does', () => {
  test.each(cases.map((c) => [c.name, c]))('%s', (_name, c) => {
    const typeConfig = { boxes: c.boxes };
    const layout = wallLayout(c.rows, c.cols, typeConfig);
    expect(layout.totalSlots).toBe(c.total);
    expect(wallTotalSlots(c.rows, c.cols, typeConfig)).toBe(c.total);
    expect(layout.slots.map((s) => s.position)).toEqual(Array.from({ length: c.total }, (_, i) => i + 1));
    expect(layout.wall.boxes.map((b) => [b.label, b.start, b.capacity])).toEqual(c.ranges);
  });

  test('the two sides share the box contents, the piles of each and the order of the boxes', () => {
    expect(BOX_KINDS).toEqual(backendWall.BOX_KINDS);
    expect(PILE_SECTIONS).toEqual(backendWall.PILE_SECTIONS);
    for (const perSection of [1, 6, 14, 37, 60]) {
      const w = everyKind(perSection);
      const config = { boxes: w.boxes };
      expect(wallTotalSlots(w.rows, w.cols, config)).toBe(backendWall.wallTotalSlots(w.rows, w.cols, config));
      expect(wallBoxes(w.rows, w.cols, config).map(boxLabel)).toEqual(backendWall.wallBoxes(w.rows, w.cols, config).map(backendWall.boxLabel));
      for (const b of w.boxes) expect(boxCapacity(b)).toBe(backendWall.boxCapacity(b));
    }
  });

  test('a position is told as the same box and spot on both sides, for every slot of every case', () => {
    expect(SECTION_NAMES).toEqual(backendWall.SECTION_NAMES);
    for (const c of [...cases, everyKind(7)]) {
      const config = { boxes: c.boxes };
      const total = wallTotalSlots(c.rows, c.cols, config);
      for (let position = 0; position <= total + 1; position++) {
        expect(wallPlace(c.rows, c.cols, config, position)).toEqual(backendWall.wallPlace(c.rows, c.cols, config, position));
      }
    }
    const w = everyKind(7);
    const rack = { type: 'wall', rows: w.rows, cols: w.cols, typeConfig: { boxes: w.boxes } };
    expect(slotPlace(rack, 8)).toEqual({ box: 'A1', kind: 'x', section: 'left', slot: 1, row: null, col: null });
    expect(slotPlace({ ...rack, type: 'grid' }, 8)).toBeNull();
    expect(slotPlace(null, 8)).toBeNull();
  });

  test('the layout engine every rack view calls knows the wall', () => {
    const c = cases[0];
    expect(getTotalSlots('wall', c.rows, c.cols, { boxes: c.boxes })).toBe(c.total);
    expect(computeLayout('wall', c.rows, c.cols, { boxes: c.boxes }).totalSlots).toBe(c.total);
  });
});

describe('where the slots of a wall are drawn', () => {
  const insideBy = (p, box, margin) => p.cx >= box.x + margin && p.cx <= box.x + box.width - margin
    && p.cy >= box.y + margin && p.cy <= box.y + box.height - margin;

  test.each([1, 6, 14, 37, 60])('with %i bottles a pile, every slot lies inside its own box and no two overlap', (perSection) => {
    const w = everyKind(perSection);
    const layout = wallLayout(w.rows, w.cols, { boxes: w.boxes });
    for (const box of layout.wall.boxes) {
      const own = layout.slots.slice(box.start, box.start + box.capacity);
      expect(own).toHaveLength(box.capacity);
      for (const s of own) expect(insideBy(s, box, SLOT_RADIUS)).toBe(true);
    }
    // Circles of one radius that do not overlap have centres at least two radii apart.
    expect(minSlotDistance(layout.slots)).toBeGreaterThanOrEqual(2 * SLOT_RADIUS);
  });

  test('the slots of an X lie in the triangle the contract names, top, left, right, bottom', () => {
    const layout = wallLayout(1, 1, { boxes: [{ x: 0, y: 0, w: 1, h: 1, kind: 'x', perSection: 6 }] });
    const [box] = layout.wall.boxes;
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    const side = (s) => {
      const dx = s.cx - cx, dy = s.cy - cy;
      if (Math.abs(dy) > Math.abs(dx)) return dy < 0 ? 'top' : 'bottom';
      return dx < 0 ? 'left' : 'right';
    };
    const sides = layout.slots.map(side);
    expect(sides.slice(0, 6).every((x) => x === 'top')).toBe(true);
    expect(sides.slice(6, 12).every((x) => x === 'left')).toBe(true);
    expect(sides.slice(12, 18).every((x) => x === 'right')).toBe(true);
    expect(sides.slice(18, 24).every((x) => x === 'bottom')).toBe(true);
  });

  test('a diagonal box keeps its two halves apart: a slash is upper left then lower right, a backslash upper right then lower left', () => {
    for (const [kind, firstIsLeft] of [['slash', true], ['backslash', false]]) {
      const layout = wallLayout(1, 1, { boxes: [{ x: 0, y: 0, w: 1, h: 1, kind, perSection: 10 }] });
      const [box] = layout.wall.boxes;
      // Above the plank or below it: the plank runs corner to corner.
      const aboveSlash = (s) => (s.cx - box.x) + (s.cy - box.y) < box.width;
      const aboveBackslash = (s) => (s.cx - box.x) > (s.cy - box.y);
      const above = kind === 'slash' ? aboveSlash : aboveBackslash;
      expect(layout.slots.slice(0, 10).every(above)).toBe(true);
      expect(layout.slots.slice(10).every((s) => !above(s))).toBe(true);
      expect(firstIsLeft).toBe(kind === 'slash');
    }
  });

  test('a pile fills from the bottom: no slot of a pile lies lower than the one before it', () => {
    const layout = wallLayout(1, 3, {
      boxes: [
        { x: 0, y: 0, w: 1, h: 1, kind: 'bin', perSection: 20 },
        { x: 1, y: 0, w: 1, h: 1, kind: 'slash', perSection: 14 },
        { x: 2, y: 0, w: 1, h: 1, kind: 'x', perSection: 6 },
      ],
    });
    const piles = [[0, 20], [20, 34], [34, 48], [48, 54], [54, 60], [60, 66], [66, 72]];
    for (const [from, to] of piles) {
      const ys = layout.slots.slice(from, to).map((s) => s.cy);
      for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeLessThanOrEqual(ys[i - 1] + 1e-6);
    }
  });

  test('a rack box and shelves are numbered row by row from the top left', () => {
    const layout = wallLayout(1, 2, {
      boxes: [
        { x: 0, y: 0, w: 1, h: 1, kind: 'rack', rows: 2, cols: 3 },
        { x: 1, y: 0, w: 1, h: 1, kind: 'shelves', rows: 2, cols: 3 },
      ],
    });
    for (const from of [0, 6]) {
      const s = layout.slots.slice(from, from + 6);
      expect(s[0].cx).toBeLessThan(s[1].cx);
      expect(s[1].cx).toBeLessThan(s[2].cx);
      expect(s[0].cy).toBeCloseTo(s[2].cy);
      expect(s[3].cy).toBeGreaterThan(s[0].cy);
      expect(s[3].cx).toBeCloseTo(s[0].cx);
    }
  });

  test('the wall is true to scale: the cell follows the fullest box, and a square of six a triangle holds fourteen a half', () => {
    const six = wallLayout(1, 2, {
      boxes: [{ x: 0, y: 0, w: 1, h: 1, kind: 'x', perSection: 6 }, { x: 1, y: 0, w: 1, h: 1, kind: 'slash', perSection: 14 }],
    });
    const alone = wallLayout(1, 1, { boxes: [{ x: 0, y: 0, w: 1, h: 1, kind: 'x', perSection: 6 }] });
    expect(six.wall.cell).toBe(alone.wall.cell);
    const fuller = wallLayout(1, 2, {
      boxes: [{ x: 0, y: 0, w: 1, h: 1, kind: 'x', perSection: 6 }, { x: 1, y: 0, w: 1, h: 1, kind: 'slash', perSection: 30 }],
    });
    expect(fuller.wall.cell).toBeGreaterThan(alone.wall.cell);
    expect(fuller.wall.boxes[0].width).toBe(fuller.wall.boxes[1].width);
  });

  test('a box that covers several cells is drawn that large, and the cells no box covers are listed as empty wall', () => {
    const layout = wallLayout(2, 3, {
      boxes: [{ x: 0, y: 0, w: 2, h: 2, kind: 'rack', rows: 4, cols: 4 }, { x: 2, y: 0, w: 1, h: 1, kind: 'closed' }],
    });
    const [big, door] = layout.wall.boxes;
    expect(big.width).toBe(2 * layout.wall.cell);
    expect(big.height).toBe(2 * layout.wall.cell);
    expect(door.doors).toHaveLength(1);
    expect(layout.wall.emptyCells.map((c) => `${c.col},${c.row}`)).toEqual(['2,1']);
    expect(layout.viewBox.width).toBeGreaterThan(3 * layout.wall.cell);
  });

  test('a closed box two cells wide has a pair of doors, an X two planks, a diagonal one, shelves one plank fewer than shelves', () => {
    const layout = wallLayout(1, 6, {
      boxes: [
        { x: 0, y: 0, w: 2, h: 1, kind: 'closed' },
        { x: 2, y: 0, w: 1, h: 1, kind: 'x', perSection: 3 },
        { x: 3, y: 0, w: 1, h: 1, kind: 'slash', perSection: 3 },
        { x: 4, y: 0, w: 1, h: 1, kind: 'shelves', rows: 3, cols: 2 },
        { x: 5, y: 0, w: 1, h: 1, kind: 'bin', perSection: 3 },
      ],
    });
    const by = Object.fromEntries(layout.wall.boxes.map((b) => [b.kind, b]));
    expect(by.closed.doors).toHaveLength(2);
    expect(by.x.planks).toHaveLength(2);
    expect(by.slash.planks).toHaveLength(1);
    expect(by.shelves.planks).toHaveLength(2);
    expect(by.bin.planks).toHaveLength(0);
  });

  test('the wall carries its column letters along the top and its row numbers down the side, clear of every box; a single cell carries none', () => {
    const layout = wallLayout(2, 3, { boxes: [{ x: 0, y: 0, w: 3, h: 2, kind: 'bin', perSection: 30 }] });
    expect(layout.wall.axes.map((a) => a.label)).toEqual(['A', 'B', 'C', '1', '2']);
    const [box] = layout.wall.boxes;
    for (const a of layout.wall.axes) expect(a.x < box.x || a.y < box.y).toBe(true);
    expect(wallLayout(1, 1, { boxes: [{ x: 0, y: 0, w: 1, h: 1, kind: 'x', perSection: 6 }] }).wall.axes).toEqual([]);
  });

  test('a wall with nothing valid in it still has a size, and no slots', () => {
    for (const config of [undefined, {}, { boxes: [] }, { boxes: [{ kind: 'x' }] }]) {
      const layout = wallLayout(2, 2, config);
      expect(layout.totalSlots).toBe(0);
      expect(layout.viewBox.width).toBeGreaterThan(0);
      expect(layout.wall.emptyCells).toHaveLength(4);
    }
  });

  test('the wall draws its slots at the size every other rack does', () => {
    // utils/wallLayout.js keeps its own copy of these two numbers.
    expect(SLOT_RADIUS).toBe(20);
    expect(CELL_SIZE).toBe(48);
  });
});

describe('the places a pile box shows', () => {
  // utils/wallLayout.js keeps these inside: a pile's centre-to-centre pitch,
  // the height between its rows, and how far a slot's centre keeps from
  // every plank.
  const PITCH = 44;
  const ROW_H = PITCH * Math.sqrt(3) / 2;
  const CLEAR = SLOT_RADIUS + 4;
  const EPS = 1e-6;

  // The areas a pile box's planks make, in the contract's order.
  const sectionsOf = (box) => {
    const x0 = box.x + box.inset, y0 = box.y + box.inset;
    const x1 = box.x + box.width - box.inset, y1 = box.y + box.height - box.inset;
    const TL = [x0, y0], TR = [x1, y0], BR = [x1, y1], BL = [x0, y1], C = [(x0 + x1) / 2, (y0 + y1) / 2];
    if (box.kind === 'x') return [[TL, TR, C], [TL, C, BL], [TR, BR, C], [BL, C, BR]];
    if (box.kind === 'slash') return [[TL, TR, BL], [BL, TR, BR]];
    if (box.kind === 'backslash') return [[TL, TR, BR], [TL, BR, BL]];
    return [[TL, TR, BR, BL]];
  };
  // How far a point lies inside a convex area: its distance to the nearest edge, negative outside.
  const depthIn = (poly, x, y) => {
    const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
    const cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
    return Math.min(...poly.map((a, i) => {
      const b = poly[(i + 1) % poly.length];
      const nx = -(b[1] - a[1]), ny = b[0] - a[0], len = Math.hypot(nx, ny);
      const side = (px, py) => (nx * (px - a[0]) + ny * (py - a[1])) / len;
      return side(cx, cy) >= 0 ? side(x, y) : -side(x, y);
    }));
  };
  // The piles of every pile box of a wall: { box, section, poly, places }.
  const pilesOf = (rows, cols, boxes) => {
    const layout = wallLayout(rows, cols, { boxes });
    return layout.wall.boxes.filter((b) => PILE_SECTIONS[b.kind]).flatMap((box) => {
      const per = box.capacity / PILE_SECTIONS[box.kind];
      return sectionsOf(box).map((poly, section) => ({
        box, section, poly, places: layout.slots.slice(box.start + section * per, box.start + (section + 1) * per),
      }));
    });
  };
  const axisOf = (box) => box.x + box.width / 2;
  const mirrored = (a, b, axis) => a.length === b.length
    && a.every((p) => b.some((q) => Math.abs(q.cx - (2 * axis - p.cx)) < EPS && Math.abs(q.cy - p.cy) < EPS));
  const unpaired = (places, axis) => places.filter((p) => !places.some((q) => Math.abs(q.cx - (2 * axis - p.cx)) < EPS
    && Math.abs(q.cy - p.cy) < EPS));
  // No bottle fits anywhere below the line y in this area.
  const nothingBelow = (poly, box, y) => {
    for (let x = box.x; x <= box.x + box.width; x += 0.5) if (depthIn(poly, x, y + 0.5) >= CLEAR) return false;
    return true;
  };
  // The same box with every pile size from 1 up, in a wall whose cell a
  // large bin sets, and alone at the cell its own size asks for.
  const upTo = (most) => Array.from({ length: most }, (_, i) => i + 1);
  const walls = (kind, perSection) => [
    [1, 2, [{ x: 0, y: 0, w: 1, h: 1, kind, perSection }, { x: 1, y: 0, w: 1, h: 1, kind: 'bin', perSection: 60 }]],
    [1, 1, [{ x: 0, y: 0, w: 1, h: 1, kind, perSection }]],
  ];

  test('every place lies in its own section, clear of every plank, and no two overlap', () => {
    for (const kind of ['x', 'slash', 'backslash', 'bin']) {
      for (const n of upTo(30)) {
        for (const [rows, cols, boxes] of walls(kind, n)) {
          for (const { poly, places } of pilesOf(rows, cols, boxes)) {
            for (const p of places) expect(depthIn(poly, p.cx, p.cy)).toBeGreaterThanOrEqual(CLEAR - EPS);
          }
          expect(minSlotDistance(wallLayout(rows, cols, { boxes }).slots)).toBeGreaterThanOrEqual(2 * SLOT_RADIUS);
        }
      }
    }
  });

  test('a pile is laid from its lowest line up, every bottle resting in the dips of the row beneath or on a plank', () => {
    for (const kind of ['x', 'slash', 'backslash', 'bin']) {
      for (const n of upTo(30)) {
        for (const [rows, cols, boxes] of walls(kind, n)) {
          pilesOf(rows, cols, boxes).filter((p) => p.box.kind === kind).forEach(({ box, poly, places }) => {
            // Slot 1 lies on the lowest line, and no slot lies lower than the one before it.
            expect(nothingBelow(poly, box, places[0].cy)).toBe(true);
            for (let j = 1; j < places.length; j++) expect(places[j].cy).toBeLessThanOrEqual(places[j - 1].cy + EPS);
            for (const p of places.filter((q) => q.cy < places[0].cy - EPS)) {
              for (const dx of [-PITCH / 2, PITCH / 2]) {
                const x = p.cx + dx, y = p.cy + ROW_H;
                const held = places.some((q) => Math.abs(q.cx - x) < EPS && Math.abs(q.cy - y) < EPS);
                // A dip with no bottle in it must be a place no bottle fits: the plank is there.
                expect(held || depthIn(poly, x, y) < CLEAR - EPS).toBe(true);
              }
            }
          });
        }
      }
    }
  });

  test('the top and bottom piles of an X and an open bin are their own mirror image, but for one bottle at most, in the top row', () => {
    let symmetric = 0, checked = 0;
    for (const kind of ['x', 'bin']) {
      for (const n of upTo(40)) {
        for (const [rows, cols, boxes] of walls(kind, n)) {
          for (const { box, section, places } of pilesOf(rows, cols, boxes)) {
            if (box.kind !== kind || (kind === 'x' && (section === 1 || section === 2))) continue;
            checked += 1;
            const odd = unpaired(places, axisOf(box));
            expect(odd.length).toBeLessThanOrEqual(1);
            if (odd.length === 0) { symmetric += 1; continue; }
            // What no layout can mend: an odd bottle over a row that has no
            // middle dip. It lies in the top row, half a place or more off the middle.
            expect(odd[0].cy).toBeCloseTo(Math.min(...places.map((p) => p.cy)), 6);
            expect(Math.abs(odd[0].cx - axisOf(box))).toBeGreaterThanOrEqual(PITCH / 2 - EPS);
          }
        }
      }
    }
    // Most sizes come out exactly mirrored.
    expect(symmetric / checked).toBeGreaterThan(0.8);
  });

  test("an X's left and right piles mirror each other, and a slash box mirrors a backslash box", () => {
    for (const n of upTo(40)) {
      for (const [rows, cols, boxes] of walls('x', n)) {
        const [, left, right] = pilesOf(rows, cols, boxes);
        expect(mirrored(left.places, right.places, axisOf(left.box))).toBe(true);
      }
    }
    for (const n of upTo(40)) {
      const boxes = [
        { x: 0, y: 0, w: 1, h: 1, kind: 'slash', perSection: n },
        { x: 1, y: 0, w: 1, h: 1, kind: 'backslash', perSection: n },
        { x: 2, y: 0, w: 1, h: 1, kind: 'bin', perSection: 60 },
      ];
      const piles = pilesOf(1, 3, boxes);
      for (const section of [0, 1]) {
        const slash = piles.find((p) => p.box.kind === 'slash' && p.section === section);
        const back = piles.find((p) => p.box.kind === 'backslash' && p.section === section);
        // Moved onto the slash box, the backslash box's places mirror about the slash box's centre line.
        const shift = back.box.x - slash.box.x;
        const moved = back.places.map((p) => ({ cx: p.cx - shift, cy: p.cy }));
        expect(mirrored(slash.places, moved, axisOf(slash.box))).toBe(true);
      }
    }
  });

  describe('in a wall whose fullest box sets a cell with room to spare', () => {
    const c = cases.find((k) => k.name.startsWith('piles built for fewer bottles'));
    const piles = pilesOf(c.rows, c.cols, c.boxes);
    const pileAt = (label, section) => piles.find((p) => p.box.label === label && p.section === section);
    const rowsOf = (places) => [...new Set(places.map((p) => p.cy.toFixed(6)))].map((y) => places.filter((p) => p.cy.toFixed(6) === y));

    test('a bottom row that is not full closes up around the middle of the floor', () => {
      // An X of three a triangle at a cell made for ten: the bottom pile lies on the floor alone.
      const { box, places } = pileAt('A1', 3);
      expect(rowsOf(places)).toHaveLength(1);
      expect(places.map((p) => p.cx - axisOf(box))).toEqual([-PITCH, 0, PITCH].map((v) => expect.closeTo(v, 6)));
      // An open bin of five, the same.
      const bin = pileAt('C2', 0);
      expect(bin.places.map((p) => p.cx - axisOf(bin.box))).toEqual([-2, -1, 0, 1, 2].map((v) => expect.closeTo(v * PITCH, 6)));
    });

    test('an even number over a row with a middle dip leaves that dip free and lies half to each side', () => {
      // An X of five: one bottle, two on it, and the last two either side of the free middle.
      const { box, places } = pileAt('B1', 0);
      const rowCounts = rowsOf(places).map((r) => r.length);
      expect(rowCounts).toEqual([1, 2, 2]);
      const top = rowsOf(places)[2].map((p) => p.cx - axisOf(box));
      expect(top).toEqual([-PITCH, PITCH].map((v) => expect.closeTo(v, 6)));
    });

    test('a higher row that is not full takes the dips in its middle', () => {
      // An X of ten a triangle: the top pile's fourth row takes four of its six dips, the middle four.
      const { box, places } = pileAt('D1', 0);
      const top = rowsOf(places).at(-1).map((p) => p.cx - axisOf(box));
      expect(top).toEqual([-3, -1, 1, 3].map((v) => expect.closeTo(v * PITCH / 2, 6)));
    });
  });

  test('an odd number over a row without a middle dip lays its odd bottle on the middle pair, in the row above', () => {
    // An X of nine a triangle in a cell made for an X of twenty-five: 1, 2, 3,
    // then three over a row of six dips: two in the middle and one on them.
    const [top] = pilesOf(1, 2, [
      { x: 0, y: 0, w: 1, h: 1, kind: 'x', perSection: 9 }, { x: 1, y: 0, w: 1, h: 1, kind: 'x', perSection: 25 },
    ]);
    const axis = axisOf(top.box);
    expect(unpaired(top.places, axis)).toEqual([]);
    const [a, b, peak] = top.places.slice(6);
    expect([a.cx - axis, b.cx - axis]).toEqual([-PITCH / 2, PITCH / 2].map((v) => expect.closeTo(v, 6)));
    expect(peak.cx).toBeCloseTo(axis, 6);
    expect(peak.cy).toBeCloseTo(a.cy - ROW_H, 6);
  });
});

describe('a box that states no valid size', () => {
  // The server counts such a box as holding nothing. Drawn all the same, its
  // slots would take the numbers of the boxes after it, and every bottle
  // there would be shown in the wrong place.
  const good = { x: 1, y: 0, w: 1, h: 1, kind: 'bin', perSection: 5 };
  test.each([
    ['an X with no size', { x: 0, y: 0, w: 1, h: 1, kind: 'x' }],
    ['a size given as text', { x: 0, y: 0, w: 1, h: 1, kind: 'x', perSection: '6' }],
    ['a pile past the limit', { x: 0, y: 0, w: 1, h: 1, kind: 'slash', perSection: 61 }],
    ['a rack with no rows', { x: 0, y: 0, w: 1, h: 1, kind: 'rack', cols: 4 }],
  ])('%s is drawn empty, and the box after it keeps its numbers', (_name, bad) => {
    const typeConfig = { boxes: [bad, good] };
    const layout = wallLayout(1, 2, typeConfig);
    expect(backendWall.wallTotalSlots(1, 2, typeConfig)).toBe(5);
    expect(layout.totalSlots).toBe(5);
    expect(layout.slots.map((s) => s.position)).toEqual([1, 2, 3, 4, 5]);
    for (const s of layout.slots) {
      expect(Number.isFinite(s.cx) && Number.isFinite(s.cy)).toBe(true);
      expect(s.cx).toBeGreaterThan(layout.wall.origin.x + layout.wall.cell);
    }
    expect(layout.wall.cell).toBeLessThan(400);
  });

  test('the most a wall may hold is the server\'s number', () => {
    expect(WALL_MAX_SLOTS).toBe(backendWall.WALL_MAX_SLOTS);
  });
});
