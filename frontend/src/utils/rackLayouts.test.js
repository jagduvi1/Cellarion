import {
  computeLayout, computeModularLayout, getModularTotalSlots, getTotalSlots,
  SLOT_RADIUS, validDoubleHeightRows, DOUBLE_ROW_HEADROOM, cabinetShelfRows,
  cabinetRowWidth, cabinetBayCapacity, cabinetBays, cabinetBayUnits, cabinetHeadToTail,
  cabinetShelfSideways, cabinetSlotSideways, cabinetRestsBehindAcross, cabinetRowOffset,
  cabinetShelfTwoDeep, cabinetRowLevel, cabinetRowIsBack, cabinetBayLevels,
  CELL_SIZE, getSubOffsets, getSubRadius, multiBottleCells, cellNumberSize,
} from './rackLayouts';

describe('computeLayout', () => {
  describe('grid', () => {
    it('returns rows × cols slots', () => {
      const layout = computeLayout('grid', 4, 8);
      expect(layout.totalSlots).toBe(32);
      expect(layout.slots).toHaveLength(32);
    });

    it('1×1 grid has one slot', () => {
      const layout = computeLayout('grid', 1, 1);
      expect(layout.totalSlots).toBe(1);
    });

    it('positions are contiguous 1..N', () => {
      const layout = computeLayout('grid', 3, 4);
      const positions = layout.slots.map(s => s.position);
      expect(positions).toEqual([1,2,3,4,5,6,7,8,9,10,11,12]);
    });
  });

  describe('grid — double-height rows', () => {
    // POSITION NUMBERING CONTRACT: base grid keeps positions 1..rows*cols
    // row-major exactly as a plain grid; top-layer positions are APPENDED
    // after rows*cols in ascending row order, cols-1 per double row.
    const CELL = 48; // SLOT_R*2 + SLOT_GAP

    it('appends cols-1 top slots per double row (4x6, row 2 → 29)', () => {
      const layout = computeLayout('grid', 4, 6, { doubleHeightRows: [2] });
      expect(layout.totalSlots).toBe(29);
      expect(layout.slots.map(s => s.position))
        .toEqual(Array.from({ length: 29 }, (_, i) => i + 1));
    });

    it('base positions 1..rows*cols keep plain-grid order and x coordinates', () => {
      const plain = computeLayout('grid', 4, 6);
      const dbl = computeLayout('grid', 4, 6, { doubleHeightRows: [2] });
      for (let i = 0; i < 24; i++) {
        expect(dbl.slots[i].position).toBe(plain.slots[i].position);
        expect(dbl.slots[i].cx).toBe(plain.slots[i].cx);
      }
    });

    it('top-layer slots sit staggered between and above their base row', () => {
      const layout = computeLayout('grid', 4, 6, { doubleHeightRows: [2] });
      const baseRow2 = layout.slots.filter(s => s.position >= 7 && s.position <= 12);
      const tops = layout.slots.filter(s => s.isTop);
      expect(tops.map(s => s.position)).toEqual([25, 26, 27, 28, 29]);
      tops.forEach((s, i) => {
        expect(s.cx).toBeCloseTo((baseRow2[i].cx + baseRow2[i + 1].cx) / 2);
        expect(s.cy).toBeCloseTo(baseRow2[i].cy - CELL * DOUBLE_ROW_HEADROOM);
      });
    });

    it('grows taller per double row; rows below the double row shift down', () => {
      const plain = computeLayout('grid', 4, 6);
      const dbl = computeLayout('grid', 4, 6, { doubleHeightRows: [2] });
      const extra = CELL * DOUBLE_ROW_HEADROOM;
      expect(dbl.viewBox.height).toBeCloseTo(plain.viewBox.height + extra);
      expect(dbl.slots[0].cy).toBe(plain.slots[0].cy);            // row 1 unchanged
      expect(dbl.slots[6].cy).toBeCloseTo(plain.slots[6].cy + extra);   // row 2 shifted
      expect(dbl.slots[23].cy).toBeCloseTo(plain.slots[23].cy + extra); // row 4 shifted
    });

    it('emits explicit shelfYs so planks skip the top layers', () => {
      const layout = computeLayout('grid', 4, 6, { doubleHeightRows: [2] });
      expect(layout.shelfYs).toHaveLength(3); // rows-1 planks, top layer not counted
    });

    it('filters invalid rows; cols = 1 contributes nothing', () => {
      expect(computeLayout('grid', 4, 6, { doubleHeightRows: [0, 99] }).totalSlots).toBe(24);
      expect(computeLayout('grid', 4, 1, { doubleHeightRows: [2] }).totalSlots).toBe(4);
    });

    it('getTotalSlots matches computeLayout and the backend formula', () => {
      const tc = { doubleHeightRows: [1, 3] };
      expect(getTotalSlots('grid', 4, 6, tc)).toBe(4 * 6 + 2 * (6 - 1));
      expect(getTotalSlots('grid', 4, 6, tc)).toBe(computeLayout('grid', 4, 6, tc).totalSlots);
    });

    it('validDoubleHeightRows dedupes, sorts and filters', () => {
      expect(validDoubleHeightRows(4, 6, [3, 1, 3, 0, 99])).toEqual([1, 3]);
      expect(validDoubleHeightRows(4, 1, [2])).toEqual([]);
      expect(validDoubleHeightRows(4, 6, undefined)).toEqual([]);
    });
  });

  describe('x-rack', () => {
    it('default bottlesPerSection (10) → 40 slots', () => {
      expect(computeLayout('x-rack', 1, 1).totalSlots).toBe(40);
    });

    it('bottlesPerSection 6 → 24 slots', () => {
      expect(computeLayout('x-rack', 1, 1, { bottlesPerSection: 6 }).totalSlots).toBe(24);
    });

    it('bottlesPerSection 1 → 4 slots', () => {
      expect(computeLayout('x-rack', 1, 1, { bottlesPerSection: 1 }).totalSlots).toBe(4);
    });

    it('has contiguous positions', () => {
      const layout = computeLayout('x-rack', 1, 1, { bottlesPerSection: 6 });
      const positions = layout.slots.map(s => s.position).sort((a, b) => a - b);
      expect(positions).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
    });
  });

  describe('hex', () => {
    it('3 rows, 4 cols → 11 slots', () => {
      expect(computeLayout('hex', 3, 4).totalSlots).toBe(11);
    });

    it('1 row, 5 cols → 5 slots', () => {
      expect(computeLayout('hex', 1, 5).totalSlots).toBe(5);
    });

    it('4 rows, 3 cols → 10 slots', () => {
      expect(computeLayout('hex', 4, 3).totalSlots).toBe(10);
    });

    describe('hexFlip', () => {
      it('is a no-op for an odd row count (the unflipped sequence is a palindrome)', () => {
        const unflipped = computeLayout('hex', 3, 4);
        const flipped = computeLayout('hex', 3, 4, { hexFlip: true });
        expect(flipped).toEqual(unflipped);
      });

      it('swaps which row is short for an even row count, without changing total slots', () => {
        const unflipped = computeLayout('hex', 4, 3);
        const flipped = computeLayout('hex', 4, 3, { hexFlip: true });
        expect(flipped.totalSlots).toBe(unflipped.totalSlots);

        const rowSize = (layout) => layout.slots.filter(s => s.cy === layout.slots[0].cy).length;
        // Unflipped row 0 is full width (3 cols); flipped row 0 mirrors the
        // old last row, which is short (2 cols).
        expect(rowSize(unflipped)).toBe(3);
        expect(rowSize(flipped)).toBe(2);
      });
    });

    // The equal-row staggered shelf (e.g. Liebherr GrandCru top/bottom
    // shelves: 4-4-4-4, offset — effectively 4.5 bottles wide).
    describe('hexEqualRows', () => {
      const rowsOf = (layout) => {
        const ys = [...new Set(layout.slots.map(s => s.cy))].sort((a, b) => a - b);
        return ys.map(y => layout.slots.filter(s => s.cy === y));
      };

      it('every row holds the full column count — total = rows × cols', () => {
        expect(computeLayout('hex', 4, 4, { hexEqualRows: true }).totalSlots).toBe(16);
        expect(computeLayout('hex', 4, 4).totalSlots).toBe(14); // classic, unchanged
      });

      it('offset rows keep the half-slot stagger at full width', () => {
        const [row0, row1] = rowsOf(computeLayout('hex', 2, 4, { hexEqualRows: true }));
        expect(row0).toHaveLength(4);
        expect(row1).toHaveLength(4);
        const cell = row0[1].cx - row0[0].cx;
        expect(row1[0].cx - row0[0].cx).toBeCloseTo(cell / 2);
      });

      it('the viewBox is wide enough for the staggered full-width rows', () => {
        for (const cols of [1, 4]) {
          const layout = computeLayout('hex', 2, cols, { hexEqualRows: true });
          const maxCx = Math.max(...layout.slots.map(s => s.cx));
          expect(layout.viewBox.width).toBeGreaterThanOrEqual(maxCx + SLOT_RADIUS);
        }
      });

      it('composes with hexFlip: the flip decides which rows are offset', () => {
        const plain = computeLayout('hex', 2, 4, { hexEqualRows: true });
        const flipped = computeLayout('hex', 2, 4, { hexEqualRows: true, hexFlip: true });
        expect(flipped.totalSlots).toBe(plain.totalSlots);
        // Unflipped: row 0 flush left, row 1 offset. Flipped: the reverse.
        expect(rowsOf(plain)[0][0].cx).toBeLessThan(rowsOf(flipped)[0][0].cx);
        expect(rowsOf(plain)[1][0].cx).toBeGreaterThan(rowsOf(flipped)[1][0].cx);
      });

      it('getTotalSlots mirrors the layout and the backend formula', () => {
        expect(getTotalSlots('hex', 4, 4, { hexEqualRows: true })).toBe(16);
        expect(getTotalSlots('hex', 4, 4, { hexEqualRows: true, hexFlip: true })).toBe(16);
        expect(getTotalSlots('hex', 4, 4)).toBe(14);
        expect(getTotalSlots('hex', 4, 4, { hexFlip: true })).toBe(14);
      });

      it('counts equal-row hex modules inside modular racks', () => {
        expect(getModularTotalSlots([
          { type: 'hex', rows: 4, cols: 4, typeConfig: { hexEqualRows: true } },
          { type: 'hex', rows: 4, cols: 4 },
        ])).toBe(16 + 14);
      });
    });
  });

  describe('triangle', () => {
    it('base 4 → 10 slots', () => {
      expect(computeLayout('triangle', 1, 4).totalSlots).toBe(10);
    });

    it('base 5 → 15 slots', () => {
      expect(computeLayout('triangle', 1, 5).totalSlots).toBe(15);
    });

    it('base 1 → 1 slot', () => {
      expect(computeLayout('triangle', 1, 1).totalSlots).toBe(1);
    });
  });

  describe('stack', () => {
    it('returns rows slots', () => {
      expect(computeLayout('stack', 6, 1).totalSlots).toBe(6);
    });

    it('1 high → 1 slot', () => {
      expect(computeLayout('stack', 1, 1).totalSlots).toBe(1);
    });
  });

  describe('cube', () => {
    it('2×2 outer, default 2×2 modules → 16', () => {
      expect(computeLayout('cube', 2, 2).totalSlots).toBe(16);
    });

    it('3×2 outer, 3×3 modules → 54', () => {
      expect(computeLayout('cube', 3, 2, { moduleRows: 3, moduleCols: 3 }).totalSlots).toBe(54);
    });
  });

  describe('shelf', () => {
    it('3 rows, 2 cols → 6 slots (bpc=1 default)', () => {
      expect(computeLayout('shelf', 3, 2).totalSlots).toBe(6);
    });

    it('2 rows, 3 cols with bpc=4 → 24 slots', () => {
      const layout = computeLayout('shelf', 2, 3, { bottlesPerCell: 4 });
      expect(layout.totalSlots).toBe(24);
      expect(layout.bottlesPerCell).toBe(4);
    });

    it('positions sharing same cell have identical coordinates', () => {
      const layout = computeLayout('shelf', 1, 1, { bottlesPerCell: 4 });
      expect(layout.totalSlots).toBe(4);
      const uniqueCoords = new Set(layout.slots.map(s => `${s.cx},${s.cy}`));
      expect(uniqueCoords.size).toBe(1);
    });
  });

  // The layout leaves a multi-bottle cell's bottles on the cell centre; every
  // 2D map fans them out with these (a reported overlap: the print map drew
  // them as given, on top of each other).
  describe('multi-bottle cells', () => {
    const R = SLOT_RADIUS;
    const key = (p) => `${p.dx ?? p.cx},${p.dy ?? p.cy}`;

    it('getSubOffsets: one distinct offset per bottle, inside the cell, for every allowed count', () => {
      for (let bpc = 2; bpc <= 20; bpc++) {
        const offsets = getSubOffsets(bpc, R);
        expect(offsets).toHaveLength(bpc);
        expect(new Set(offsets.map(key)).size).toBe(bpc);
        for (const o of offsets) {
          expect(Math.abs(o.dx)).toBeLessThanOrEqual(R * 0.42 + 1e-9);
          expect(Math.abs(o.dy)).toBeLessThanOrEqual(R * 0.42 + 1e-9);
        }
      }
      expect(getSubOffsets(2, R)).toEqual([{ dx: -R * 0.42, dy: 0 }, { dx: R * 0.42, dy: 0 }]);
    });

    it('getSubRadius shrinks with the count', () => {
      expect(getSubRadius(2, R)).toBeCloseTo(R * 0.45);
      expect(getSubRadius(4, R)).toBeCloseTo(R * 0.4);
      expect(getSubRadius(5, R)).toBeCloseTo(R * 0.3);
      expect(getSubRadius(20, 14)).toBeCloseTo(14 * 0.3);
    });

    it('is null where each cell holds one bottle', () => {
      expect(multiBottleCells(computeLayout('grid', 2, 3))).toBeNull();
      expect(multiBottleCells(computeLayout('shelf', 2, 3, { backCols: 2 }))).toBeNull();
      expect(multiBottleCells(computeLayout('shelf', 2, 3, { bottlesPerCell: 1 }))).toBeNull();
      expect(multiBottleCells(computeLayout('cabinet', 2, 4, { shelfRows: [2, 1] }))).toBeNull();
    });

    it('a 1×1 shelf of 5: one cell, five bottles fanned out around its centre', () => {
      const layout = computeLayout('shelf', 1, 1, { bottlesPerCell: 5, backCols: 0 });
      const cells = multiBottleCells(layout);
      expect(cells).toHaveLength(1);
      const [cell] = cells;
      expect([cell.cx, cell.cy]).toEqual([layout.slots[0].cx, layout.slots[0].cy]);
      expect(cell.isBack).toBe(false);
      expect(cell.r).toBeCloseTo(getSubRadius(5, R));
      expect(cell.size).toBe(CELL_SIZE - 6);
      expect(cell.pitch).toBeCloseTo(R * 0.42);
      expect(cell.bottles.map(b => b.position)).toEqual([1, 2, 3, 4, 5]);
      expect(new Set(cell.bottles.map(key)).size).toBe(5);
      getSubOffsets(5, R).forEach((o, i) => {
        expect(cell.bottles[i].cx).toBeCloseTo(cell.cx + o.dx);
        expect(cell.bottles[i].cy).toBeCloseTo(cell.cy + o.dy);
      });
    });

    it('every position once; back-row cells are fanned out at the back radius', () => {
      const layout = computeLayout('shelf', 2, 3, { bottlesPerCell: 4, backCols: 2 });
      const cells = multiBottleCells(layout);
      expect(cells).toHaveLength(2 * (3 + 2));
      const positions = cells.flatMap(c => c.bottles.map(b => b.position)).sort((a, b) => a - b);
      expect(positions).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
      const back = cells.filter(c => c.isBack);
      expect(back).toHaveLength(4);
      for (const c of back) {
        expect(c.r).toBeCloseTo(getSubRadius(4, layout.backRadius));
        expect(c.size).toBeCloseTo(layout.backRadius * 2 + 4);
      }
      for (const c of cells.filter(x => !x.isBack)) expect(c.r).toBeCloseTo(getSubRadius(4, R));
    });

    it('cellNumberSize: the radius ratio, shrunk where a long number would reach the next bottle', () => {
      const five = multiBottleCells(computeLayout('shelf', 1, 1, { bottlesPerCell: 5 }))[0];
      expect(cellNumberSize(five, 0.66, 1)).toBeCloseTo(five.r * 0.66);
      // A stacked shelf of ten per cell with three-digit positions sits tighter.
      const ten = multiBottleCells(computeLayout('shelf', 6, 7, { bottlesPerCell: 10 }))[0];
      const size = cellNumberSize(ten, 0.66, 3);
      expect(size).toBeLessThan(ten.r * 0.66);
      expect(3 * 0.6 * size).toBeLessThan(ten.pitch);
    });
  });

  describe('unknown type falls back to grid', () => {
    it('returns rows × cols', () => {
      expect(computeLayout('nonexistent', 3, 5).totalSlots).toBe(15);
    });
  });

  // ── Cabinet (wine fridge) ─────────────────────────────────────────
  // POSITION NUMBERING CONTRACT: shelves top to bottom; inside a bay row 1
  // rests on the plank; position = cols × Σ shelfRows[k<i] + (row − 1) × cols
  // + slot. twoDeep pairs rows front/back per level without renumbering.
  describe('cabinet', () => {
    const tc = { shelfRows: [1, 3, 2], twoDeep: true }; // 6 + 18 + 12 = 36
    const layout = computeLayout('cabinet', 3, 6, tc);
    const at = (p) => layout.slots.find(s => s.position === p);

    it('numbers bays top to bottom and rows from the plank up', () => {
      expect(layout.totalSlots).toBe(36);
      // top bay (1 row): positions 1..6 on one y
      expect(new Set(layout.slots.slice(0, 6).map(s => s.cy)).size).toBe(1);
      // middle bay starts at 7 and sits BELOW the top bay
      expect(at(7).cy).toBeGreaterThan(at(1).cy);
      // inside the middle bay, row 3 (positions 19..24) is drawn ABOVE row 1 (7..12)
      expect(at(19).cy).toBeLessThan(at(7).cy);
      // bottom bay (25..36) is below the middle bay's lowest row
      expect(at(25).cy).toBeGreaterThan(at(7).cy);
    });

    it('twoDeep: even rows are the back row of their level — smaller, staggered, slightly higher', () => {
      expect(at(7).isBack).toBeUndefined();
      expect(at(13).isBack).toBe(true);             // row 2 of the middle bay
      expect(at(13).cy).toBeLessThan(at(7).cy);      // peeks above its front row
      expect(at(13).cy).toBeGreaterThan(at(19).cy);  // but stays below the level above
      expect(at(13).cx).toBeGreaterThan(at(7).cx);   // half-cell stagger
      expect(layout.backRadius).toBeDefined();
      // row 3 (level 2 front) rests on bottles, not wood → no scallop bumps
      expect(at(19).isTop).toBe(true);
      expect(at(7).isTop).toBeUndefined();
    });

    it('single-deep: every row is its own level, no back rows', () => {
      const single = computeLayout('cabinet', 2, 4, { shelfRows: [2, 1], twoDeep: false });
      expect(single.totalSlots).toBe(12);
      expect(single.slots.some(s => s.isBack)).toBe(false);
      expect(single.backRadius).toBeUndefined();
      const p = (n) => single.slots.find(s => s.position === n);
      expect(p(5).cy).toBeLessThan(p(1).cy); // row 2 above row 1 in the top bay
      expect(p(9).cy).toBeGreaterThan(p(1).cy); // bottom bay below
    });

    it('head to tail: every other bottle of a one-deep row lies neck forward, numbering unchanged', () => {
      const plain = computeLayout('cabinet', 2, 4, { shelfRows: [2, 1], twoDeep: false });
      const h2t = computeLayout('cabinet', 2, 4, { shelfRows: [2, 1], twoDeep: false, headToTail: true });
      // Drawing only: same slots, same places.
      expect(h2t.totalSlots).toBe(plain.totalSlots);
      expect(h2t.slots.map(({ position, cx, cy }) => [position, cx, cy]))
        .toEqual(plain.slots.map(({ position, cx, cy }) => [position, cx, cy]));
      // The 2nd and 4th bottle of each row, every row.
      expect(h2t.slots.filter((s) => s.isNeck).map((s) => s.position)).toEqual([2, 4, 6, 8, 10, 12]);
      expect(plain.slots.some((s) => s.isNeck)).toBe(false);
      expect(h2t.cabinet.headToTail).toBe(true);
    });

    // A slim fridge may lay one bottle across the front
    // of each shelf and fills its bin with bottles lying across.
    it('shelfSideways: lying bottles are marked in their own cells, numbering and places unchanged', () => {
      const base = { shelfRows: [1, 2, 2], shelfCols: [5, 4, 4], twoDeep: false };
      const plain = computeLayout('cabinet', 3, 5, base);
      const side = computeLayout('cabinet', 3, 5, { ...base, shelfSideways: ['front', '', 'all'] });
      expect(side.totalSlots).toBe(plain.totalSlots);
      expect(side.viewBox).toEqual(plain.viewBox);
      expect(side.slots.map(({ position, cx, cy }) => [position, cx, cy]))
        .toEqual(plain.slots.map(({ position, cx, cy }) => [position, cx, cy]));
      // Shelf 1 (positions 1..5): only its first bottle lies across. Shelf 3
      // (positions 14..21): every bottle does.
      expect(side.slots.filter((s) => s.isSideways).map((s) => s.position)).toEqual([1, 14, 15, 16, 17, 18, 19, 20, 21]);
      expect(side.cabinet.bays.map((b) => b.sideways)).toEqual(['front', '', 'all']);
      expect(plain.slots.some((s) => s.isSideways)).toBe(false);
    });

    it('shelfSideways with head to tail: the bottles behind an across bottle alternate from the first of them', () => {
      const lay = computeLayout('cabinet', 1, 5, { shelfRows: [1], twoDeep: false, headToTail: true, shelfSideways: ['front'] });
      // 1 lies across; 2, 4 base forward; 3, 5 neck forward.
      expect(lay.slots.filter((s) => s.isNeck).map((s) => s.position)).toEqual([3, 5]);
      expect(lay.slots.find((s) => s.position === 1).isNeck).toBeUndefined();
    });

    it('cabinetShelfSideways / cabinetSlotSideways: fitted list, one rule for every view', () => {
      expect(cabinetShelfSideways(3, { shelfSideways: ['all', 'up'] })).toEqual(['all', '', '']);
      expect(cabinetShelfSideways(2, {})).toEqual(['', '']);
      expect(cabinetSlotSideways({ sideways: 'front' }, 1, 0)).toBe(true);
      expect(cabinetSlotSideways({ sideways: 'front' }, 1, 1)).toBe(false);
      expect(cabinetSlotSideways({ sideways: 'front' }, 2, 0)).toBe(false);
      expect(cabinetSlotSideways({ sideways: 'all' }, 3, 2)).toBe(true);
      expect(cabinetSlotSideways({ sideways: '' }, 1, 0)).toBe(false);
    });

    // 1 across + 4, with 3 in the grooves on top (not 4 stacked on the 3
    // beside the bottle across). Mirrors the backend.
    it('a bottle across a stacked one-deep shelf: the levels above count and draw from the bottles behind it', () => {
      const front = { twoDeep: false, sideways: 'front' };
      expect([1, 2, 3].map((r) => cabinetRowWidth(r, 5, { ...front, alternate: true }))).toEqual([5, 3, 4]);
      expect([1, 2, 3].map((r) => cabinetRowWidth(r, 5, { ...front, alternate: false }))).toEqual([5, 4, 4]);
      expect(cabinetBayCapacity(2, 5, { ...front, alternate: true })).toBe(8);
      expect([1, 2, 3, 4].map((r) => cabinetRowWidth(r, 6, { twoDeep: true, alternate: true, sideways: 'front' }))).toEqual([6, 5, 5, 6]);
      expect(cabinetRestsBehindAcross({ sideways: 'front', cols: 5, twoDeep: false }, 2)).toBe(true);
      expect(cabinetRestsBehindAcross({ sideways: 'front', cols: 5, twoDeep: false }, 1)).toBe(false);
      expect(cabinetRestsBehindAcross({ sideways: 'front', cols: 5, twoDeep: true }, 2)).toBe(false);
      // A bay that does not say lies two deep, like a cabinet that does not.
      expect(cabinetRestsBehindAcross({ sideways: 'front', cols: 5 }, 2)).toBe(false);
      expect(cabinetRestsBehindAcross({ sideways: 'all', cols: 5, twoDeep: false }, 2)).toBe(false);
      // A one-wide shelf has nothing behind the bottle across, and moving its
      // levels a cell over would draw them outside the bay.
      expect(cabinetRestsBehindAcross({ sideways: 'front', cols: 1, twoDeep: false }, 2)).toBe(false);
      const narrow = computeLayout('cabinet', 1, 1, { shelfRows: [3], twoDeep: false, shelfSideways: ['front'] });
      expect(narrow.slots.map((s) => s.cx)).toEqual(computeLayout('cabinet', 1, 1, { shelfRows: [3], twoDeep: false }).slots.map((s) => s.cx));
      // Drawn one cell in (the bottle across), then nested as usual.
      const bay = { rows: 3, cols: 5, alternate: true, sideways: 'front', twoDeep: false };
      expect([1, 2, 3].map((r) => cabinetRowOffset(bay, r, { stagger: true }))).toEqual([0, 1.5, 1]);
      // Any other bay is nudged for nesting only.
      expect([1, 2].map((r) => cabinetRowOffset({ rows: 2, cols: 5, alternate: false, sideways: '', twoDeep: false }, r, { stagger: true }))).toEqual([0, 0.5]);

      // The map: the level above sits between the bottles behind the one across.
      const tc = { shelfRows: [2], shelfCols: [5], shelfAlternate: [true], twoDeep: false, shelfSideways: ['front'] };
      expect(getTotalSlots('cabinet', 1, 5, tc)).toBe(8);
      const lay = computeLayout('cabinet', 1, 5, tc);
      const at = (p) => lay.slots.find((s) => s.position === p);
      expect(at(1).isSideways).toBe(true);
      [6, 7, 8].forEach((p, i) => expect(at(p).cx).toBeCloseTo((at(i + 2).cx + at(i + 3).cx) / 2));
    });

    it('head to tail never applies to a two-deep shelf (rows lie neck to neck there)', () => {
      const oneDeep = { twoDeep: false };
      const deep = { twoDeep: true };
      expect(cabinetHeadToTail({ headToTail: true }, oneDeep)).toBe(true);
      expect(cabinetHeadToTail({ headToTail: true }, deep)).toBe(false);
      expect(cabinetHeadToTail({}, oneDeep)).toBe(false);
      // Asked without a bay, or of one that does not say: never.
      expect(cabinetHeadToTail({ twoDeep: false, headToTail: true })).toBe(false);
      expect(cabinetHeadToTail({ headToTail: true }, {})).toBe(false);
      const twoDeep = computeLayout('cabinet', 1, 4, { shelfRows: [2], twoDeep: true, headToTail: true });
      expect(twoDeep.slots.some((s) => s.isNeck)).toBe(false);
      expect(twoDeep.cabinet.headToTail).toBe(false);
    });

    // A shelf lies two deep or one deep on its own (typeConfig.shelfTwoDeep);
    // a shelf without an entry follows the cabinet. Mirrors the backend.
    describe('two deep per shelf', () => {
      it('a shelf follows its own entry, and the cabinet where it has none', () => {
        expect(cabinetShelfTwoDeep(3, { twoDeep: true, shelfTwoDeep: [true, false] })).toEqual([true, false, true]);
        expect(cabinetShelfTwoDeep(3, { twoDeep: false, shelfTwoDeep: [true] })).toEqual([true, false, false]);
        expect(cabinetShelfTwoDeep(2, {})).toEqual([true, true]);
        expect(cabinetShelfTwoDeep(2, { shelfTwoDeep: ['yes', 0] })).toEqual([true, true]);
        expect(cabinetBays(2, 6, { shelfRows: [2, 3], shelfTwoDeep: [true, false] }).map((b) => b.twoDeep)).toEqual([true, false]);
      });

      it('rows pair up front and back only on a two-deep bay', () => {
        const deep = { rows: 5, twoDeep: true };
        const single = { rows: 5, twoDeep: false };
        expect([1, 2, 3, 4, 5].map((r) => cabinetRowLevel(deep, r))).toEqual([1, 1, 2, 2, 3]);
        expect([1, 2, 3, 4, 5].map((r) => cabinetRowIsBack(deep, r))).toEqual([false, true, false, true, false]);
        expect(cabinetBayLevels(deep)).toBe(3);
        expect([1, 2, 3].map((r) => cabinetRowLevel(single, r))).toEqual([1, 2, 3]);
        expect([1, 2, 3].some((r) => cabinetRowIsBack(single, r))).toBe(false);
        expect(cabinetBayLevels(single)).toBe(5);
        // A bay that does not say lies two deep.
        expect(cabinetBayLevels({ rows: 4 })).toBe(2);
      });

      it('a cabinet without the list is drawn as before, and a list that repeats the cabinet changes nothing', () => {
        for (const tc of [
          { shelfRows: [4, 3, 2], twoDeep: true, alternate: true },
          { shelfRows: [3, 1, 2], twoDeep: false, headToTail: true, shelfSideways: ['front', '', 'front'] },
          { shelfRows: [2, 2, 2] },
        ]) {
          const deep = tc.twoDeep !== false;
          const same = computeLayout('cabinet', 3, 6, { ...tc, shelfTwoDeep: [deep, deep, deep] });
          const plain = computeLayout('cabinet', 3, 6, tc);
          expect(same.slots).toEqual(plain.slots);
          expect(same.viewBox).toEqual(plain.viewBox);
          expect(same.backRadius).toBe(plain.backRadius);
        }
      });

      it('one-deep shelf under a two-deep one: its rows are levels, counted by its own depth, and only the deep shelf has back rows', () => {
        // Top: 2 rows two deep (5 in front of 5). Bottom: 3 rows one deep, alternating: 5 / 4 / 5.
        const tc = { shelfRows: [2, 3], shelfAlternate: [false, true], twoDeep: true, shelfTwoDeep: [true, false], headToTail: true };
        expect(getTotalSlots('cabinet', 2, 5, tc)).toBe(24);
        const lay = computeLayout('cabinet', 2, 5, tc);
        const at = (p) => lay.slots.find((s) => s.position === p);
        expect(lay.cabinet.bays.map((b) => [b.twoDeep, b.levels])).toEqual([[true, 1], [false, 3]]);
        expect(lay.slots.filter((s) => s.isBack).map((s) => s.position)).toEqual([6, 7, 8, 9, 10]);
        expect(lay.backRadius).toBeDefined();
        // The bottom shelf stacks three levels: each row higher than the one before.
        expect(at(16).cy).toBeLessThan(at(11).cy);
        expect(at(20).cy).toBeLessThan(at(16).cy);
        expect(at(20).isTop).toBe(true);
        // Head to tail shows on the one-deep shelf only.
        expect(lay.cabinet.headToTail).toBe(true);
        expect(lay.slots.filter((s) => s.isNeck).every((s) => s.position > 10)).toBe(true);
        expect(at(12).isNeck).toBe(true);
        // Every slot stays inside the drawing.
        lay.slots.forEach((slot) => {
          expect(slot.cx + SLOT_RADIUS).toBeLessThanOrEqual(lay.viewBox.width);
          expect(slot.cx - SLOT_RADIUS).toBeGreaterThanOrEqual(0);
          expect(slot.cy + SLOT_RADIUS).toBeLessThanOrEqual(lay.viewBox.height);
        });
        // The same shelf two deep holds 5 in front of 4, then 4.
        expect(getTotalSlots('cabinet', 2, 5, { ...tc, headToTail: false, shelfTwoDeep: [true, true] })).toBe(23);
      });

      it('a cabinet whose every shelf is one deep by the list draws no back row', () => {
        const lay = computeLayout('cabinet', 2, 4, { shelfRows: [2, 2], twoDeep: true, shelfTwoDeep: [false, false] });
        expect(lay.backRadius).toBeUndefined();
        expect(lay.slots.some((s) => s.isBack)).toBe(false);
        expect(lay.slots).toEqual(computeLayout('cabinet', 2, 4, { shelfRows: [2, 2], twoDeep: false }).slots);
      });
    });

    it('stagger (default): stacked levels nest — offset half a bottle, sitting closer together, same positions', () => {
      const square = computeLayout('cabinet', 3, 6, { ...tc, stagger: false });
      // Numbering is identical with and without stagger — it is drawing only.
      expect(layout.slots.map(s => s.position)).toEqual(square.slots.map(s => s.position));
      expect(layout.totalSlots).toBe(square.totalSlots);
      expect(layout.cabinet.stagger).toBe(true);
      expect(square.cabinet.stagger).toBe(false);

      const at = (l, p) => l.slots.find(s => s.position === p);
      // Middle bay rows: 1 = level 1 front (7..12), 2 = level 1 back (13..18),
      // 3 = level 2 front (19..24). Only EVEN levels are nudged, so level 1 —
      // front and back alike — keeps its x and level 2 moves half a cell.
      expect(at(layout, 7).cx).toBe(at(square, 7).cx);
      expect(at(layout, 13).cx).toBe(at(square, 13).cx);
      expect(at(layout, 19).cx).toBeGreaterThan(at(square, 19).cx);
      // Nested levels sit closer to the level below than squared ones do.
      const nestedGap = at(layout, 7).cy - at(layout, 19).cy;
      const squareGap = at(square, 7).cy - at(square, 19).cy;
      expect(nestedGap).toBeLessThan(squareGap);
      expect(nestedGap).toBeGreaterThan(0);
      // The staggered shelf is half a bottle wider, and nothing escapes it.
      expect(layout.viewBox.width).toBeGreaterThan(square.viewBox.width);
      layout.slots.forEach((slot) => {
        expect(slot.cx).toBeLessThanOrEqual(layout.viewBox.width);
      });
      // A bay of a single row has nothing to nest, so it is unaffected —
      // horizontally AND vertically (the first level rests on the plank).
      const oneRow = computeLayout('cabinet', 1, 4, { shelfRows: [1] });
      const oneRowSquare = computeLayout('cabinet', 1, 4, { shelfRows: [1], stagger: false });
      expect(oneRow.slots.map(s => s.cx)).toEqual(oneRowSquare.slots.map(s => s.cx));
      expect(oneRow.slots.map(s => s.cy)).toEqual(oneRowSquare.slots.map(s => s.cy));
      expect(oneRow.viewBox.height).toBe(oneRowSquare.viewBox.height);
      // Only the levels above the first close up: a 3-level bay nests twice.
      const three = computeLayout('cabinet', 1, 4, { shelfRows: [3], twoDeep: false });
      const threeSquare = computeLayout('cabinet', 1, 4, { shelfRows: [3], twoDeep: false, stagger: false });
      expect(three.viewBox.height).toBeLessThan(threeSquare.viewBox.height);
      // Exactly one nesting step per level ABOVE the first: a 3-level bay
      // closes up twice as much as a 2-level bay. (The bay is anchored at its
      // top, so a shorter bay legitimately lifts its own plank.)
      const twoLvl = computeLayout("cabinet", 1, 4, { shelfRows: [2], twoDeep: false });
      const twoLvlSquare = computeLayout("cabinet", 1, 4, { shelfRows: [2], twoDeep: false, stagger: false });
      const step = twoLvlSquare.viewBox.height - twoLvl.viewBox.height;
      expect(step).toBeGreaterThan(0);
      expect(threeSquare.viewBox.height - three.viewBox.height).toBeCloseTo(step * 2, 6);
    });

    it('draws one plank line between bays and exposes the bay list', () => {
      expect(layout.shelfYs).toHaveLength(2);
      expect(layout.cabinet.bays.map(b => b.rows)).toEqual([1, 3, 2]);
      expect(layout.cabinet.bays.map(b => b.levels)).toEqual([1, 2, 1]);
      expect(computeLayout('cabinet', 1, 3, { shelfRows: [2] }).shelfYs).toBeUndefined();
    });

    // A Liebherr GrandCru 5001 stacks 6 in front
    // of 5, then 5 in front of 6 — rows alternate cols / cols−1, the narrow
    // ones lying in the grooves of the wide ones. Changes capacity and the
    // numbering, so unlike stagger it is pinned slot by slot.
    describe('alternate', () => {
      const alt = computeLayout('cabinet', 1, 6, { shelfRows: [4], twoDeep: true, alternate: true });
      const at = (p) => alt.slots.find(s => s.position === p);

      it('rows are 6, 5, 5, 6 wide and numbered straight on — 22 slots, not 24', () => {
        expect(alt.totalSlots).toBe(22);
        expect(alt.slots.map(s => s.position)).toEqual(Array.from({ length: 22 }, (_, i) => i + 1));
        expect(getTotalSlots('cabinet', 1, 6, { shelfRows: [4], twoDeep: true, alternate: true })).toBe(22);
        // row 1 (level 1 front) 1..6, row 2 (level 1 back) 7..11, row 3 (level 2 front) 12..16, row 4 (level 2 back) 17..22
        const rowOf = (from, to) => alt.slots.filter(s => s.position >= from && s.position <= to);
        expect(new Set(rowOf(1, 6).map(s => s.cy)).size).toBe(1);
        expect(rowOf(7, 11).every(s => s.isBack)).toBe(true);
        expect(rowOf(12, 16).every(s => !s.isBack && s.isTop)).toBe(true);
        expect(rowOf(17, 22).every(s => s.isBack)).toBe(true);
        expect(at(7).cy).toBeLessThan(at(1).cy);
        expect(at(12).cy).toBeLessThan(at(7).cy);
        expect(at(17).cy).toBeLessThan(at(12).cy);
      });

      it('the narrow rows sit half a bottle over, in the gaps of the wide rows; the wide rows line up', () => {
        const half = (at(2).cx - at(1).cx) / 2;
        expect(at(7).cx).toBeCloseTo(at(1).cx + half, 6);   // level 1 back (5) between the 6 in front
        expect(at(12).cx).toBeCloseTo(at(1).cx + half, 6);  // level 2 front (5) in the grooves of level 1
        expect(at(17).cx).toBeCloseTo(at(1).cx, 6);         // level 2 back (6) full width again
        expect(at(11).cx).toBeCloseTo(at(5).cx + half, 6);
        expect(at(22).cx).toBeCloseTo(at(6).cx, 6);
      });

      it('the shelf is exactly cols wide — no half-bottle overhang — and nothing escapes it', () => {
        const plain = computeLayout('cabinet', 1, 6, { shelfRows: [4], twoDeep: false, stagger: false });
        expect(alt.viewBox.width).toBe(plain.viewBox.width);
        alt.slots.forEach((slot) => {
          expect(slot.cx + SLOT_RADIUS).toBeLessThanOrEqual(alt.viewBox.width);
          expect(slot.cx - SLOT_RADIUS).toBeGreaterThanOrEqual(0);
        });
      });

      it('alternating rows always nest: stagger is implied, and the levels sit at the nested pitch', () => {
        const forced = computeLayout('cabinet', 1, 6, { shelfRows: [4], twoDeep: true, alternate: true, stagger: false });
        expect(forced.cabinet.stagger).toBe(true);
        expect(forced.cabinet.alternate).toBe(true);
        expect(forced.slots.map(s => [s.cx, s.cy])).toEqual(alt.slots.map(s => [s.cx, s.cy]));
        const nested = computeLayout('cabinet', 1, 6, { shelfRows: [4], twoDeep: true, stagger: true });
        expect(alt.viewBox.height).toBe(nested.viewBox.height);
      });

      it('single deep: levels alternate 4, 3, 4 with the 3 centred in the grooves', () => {
        const single = computeLayout('cabinet', 1, 4, { shelfRows: [3], twoDeep: false, alternate: true });
        expect(single.totalSlots).toBe(11);
        const p = (n) => single.slots.find(s => s.position === n);
        const half = (p(2).cx - p(1).cx) / 2;
        expect(p(5).cx).toBeCloseTo(p(1).cx + half, 6);
        expect(p(7).cx).toBeCloseTo(p(3).cx + half, 6);
        expect(p(8).cx).toBeCloseTo(p(1).cx, 6);
        expect(single.slots.some(s => s.isBack)).toBe(false);
      });

      it('per-shelf width and pattern: a narrower bay is centred, and the 5001 loading diagram is 196', () => {
        const tc = { shelfRows: [8, 8, 8, 8, 8], shelfCols: [4, 6, 6, 6, 4], shelfAlternate: [false, true, true, true, false], twoDeep: true };
        const l = computeLayout('cabinet', 5, 6, tc);
        expect(l.totalSlots).toBe(196);
        expect(getTotalSlots('cabinet', 5, 6, tc)).toBe(196);
        expect(l.cabinet.bays.map(b => [b.cols, b.alternate])).toEqual([[4, false], [6, true], [6, true], [6, true], [4, false]]);
        expect(l.cabinet.alternate).toBe(false); // not EVERY bay
        const p = (n) => l.slots.find(s => s.position === n);
        // Top bay: 8 rows of 4 (positions 1..32), staggered — the second
        // level nudged half a cell; the honeycomb bay below starts at 33.
        expect(l.slots.filter(s => s.position <= 32).map(s => s.isBack).filter(Boolean)).toHaveLength(16);
        expect(p(9).cx).toBeCloseTo(p(1).cx + (p(2).cx - p(1).cx) / 2, 6);
        expect(p(33).cy).toBeGreaterThan(p(1).cy);
        // The 4-wide bay (4.5 units with its stagger + back row: 4 + 0.5 + 0.5
        // = 5) sits centred inside the 6-wide cabinet (6.5 units: 6 + 0.5 for
        // the back row… an alternating bay is exactly 6), so its first bottle
        // starts to the right of the honeycomb bay's first bottle.
        expect(p(1).cx).toBeGreaterThan(p(33).cx);
        // A layout without per-shelf lists is unchanged by the new fields.
        const plain = computeLayout('cabinet', 2, 6, { shelfRows: [2, 3], twoDeep: true });
        const explicit = computeLayout('cabinet', 2, 6, { shelfRows: [2, 3], twoDeep: true, shelfCols: [6, 6], shelfAlternate: [false, false] });
        expect(explicit.slots).toEqual(plain.slots);
        expect(explicit.viewBox).toEqual(plain.viewBox);
        expect(cabinetBays(2, 6, { shelfRows: [1, 2], shelfCols: [3] })).toEqual([{ rows: 1, cols: 3, alternate: false, sideways: '', twoDeep: true }, { rows: 2, cols: 6, alternate: false, sideways: '', twoDeep: true }]);
        // Every slot stays inside the drawing.
        l.slots.forEach((slot) => {
          expect(slot.cx + SLOT_RADIUS).toBeLessThanOrEqual(l.viewBox.width);
          expect(slot.cx - SLOT_RADIUS).toBeGreaterThanOrEqual(0);
        });
      });

      it('the helpers mirror the backend: widths 6/5/5/6…, a bay of 8 holds 44, the 5001 preset 198', () => {
        const deep = { twoDeep: true, alternate: true };
        expect([1, 2, 3, 4, 5, 6, 7, 8].map((r) => cabinetRowWidth(r, 6, deep))).toEqual([6, 5, 5, 6, 6, 5, 5, 6]);
        expect([1, 2, 3].map((r) => cabinetRowWidth(r, 6, { twoDeep: false, alternate: true }))).toEqual([6, 5, 6]);
        expect([1, 2].map((r) => cabinetRowWidth(r, 1, deep))).toEqual([1, 1]);
        expect(cabinetBayCapacity(8, 6, deep)).toBe(44);
        expect(cabinetBayCapacity(8, 6, { twoDeep: true, alternate: false })).toBe(48);
        expect(getTotalSlots('cabinet', 5, 6, { shelfRows: [6, 8, 8, 8, 6], twoDeep: true, alternate: true })).toBe(198);
        // Off by default: an existing cabinet keeps cols × Σ shelfRows.
        expect(getTotalSlots('cabinet', 5, 6, { shelfRows: [6, 8, 8, 8, 6], twoDeep: true })).toBe(216);
      });
    });
  });

  describe('all types have valid coordinates', () => {
    const cases = [
      ['grid', 4, 8, undefined],
      ['grid', 4, 6, { doubleHeightRows: [1, 3] }],
      ['x-rack', 1, 1, { bottlesPerSection: 6 }],
      ['hex', 4, 5, undefined],
      ['triangle', 1, 5, undefined],
      ['stack', 8, 1, undefined],
      ['cube', 2, 3, { moduleRows: 2, moduleCols: 2 }],
      ['shelf', 3, 2, undefined],
      ['shelf', 2, 3, { bottlesPerCell: 4 }],
      ['cabinet', 3, 6, { shelfRows: [1, 3, 2], twoDeep: true }],
      ['cabinet', 2, 4, { shelfRows: [2, 5], twoDeep: false }],
      ['cabinet', 2, 4, undefined],
      ['cabinet', 2, 6, { shelfRows: [3, 4], twoDeep: true, alternate: true }],
      ['cabinet', 2, 5, { shelfRows: [3, 2], twoDeep: false, alternate: true }],
      ['cabinet', 3, 6, { shelfRows: [4, 4, 2], shelfCols: [4, 6, 3], shelfAlternate: [false, true, false] }],
    ];

    test.each(cases)('%s layout has positive coordinates within viewBox', (type, rows, cols, tc) => {
      const layout = computeLayout(type, rows, cols, tc);
      expect(layout.totalSlots).toBeGreaterThan(0);
      expect(layout.viewBox.width).toBeGreaterThan(0);
      expect(layout.viewBox.height).toBeGreaterThan(0);

      layout.slots.forEach(slot => {
        expect(slot.cx).toBeGreaterThanOrEqual(SLOT_RADIUS);
        expect(slot.cy).toBeGreaterThanOrEqual(SLOT_RADIUS);
        expect(slot.cx).toBeLessThanOrEqual(layout.viewBox.width);
        expect(slot.cy).toBeLessThanOrEqual(layout.viewBox.height);
      });
    });

    test.each(cases)('%s layout has contiguous positions 1..N', (type, rows, cols, tc) => {
      const layout = computeLayout(type, rows, cols, tc);
      const positions = layout.slots.map(s => s.position).sort((a, b) => a - b);
      const expected = Array.from({ length: layout.totalSlots }, (_, i) => i + 1);
      expect(positions).toEqual(expected);
    });
  });
});

describe('computeModularLayout', () => {
  it('returns empty layout for no modules', () => {
    const layout = computeModularLayout([]);
    expect(layout.totalSlots).toBe(0);
    expect(layout.slots).toHaveLength(0);
    expect(layout.moduleLayouts).toHaveLength(0);
  });

  it('returns empty layout for null', () => {
    const layout = computeModularLayout(null);
    expect(layout.totalSlots).toBe(0);
  });

  it('single grid module matches computeLayout', () => {
    const single = computeLayout('grid', 3, 4);
    const modular = computeModularLayout([{ type: 'grid', rows: 3, cols: 4 }]);
    expect(modular.totalSlots).toBe(single.totalSlots);
    expect(modular.slots).toHaveLength(single.slots.length);
    // Positions should match
    expect(modular.slots.map(s => s.position)).toEqual(single.slots.map(s => s.position));
    // Coordinates should match (no offset)
    modular.slots.forEach((s, i) => {
      expect(s.cx).toBe(single.slots[i].cx);
      expect(s.cy).toBe(single.slots[i].cy);
    });
  });

  it('two modules have contiguous global positions', () => {
    const layout = computeModularLayout([
      { type: 'grid', rows: 2, cols: 3 },    // 6 slots
      { type: 'stack', rows: 4, cols: 1, x: 5 },  // 4 slots
    ]);
    expect(layout.totalSlots).toBe(10);
    const positions = layout.slots.map(s => s.position);
    expect(positions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('offset modules have shifted coordinates', () => {
    const CELL = 48; // SLOT_R*2 + SLOT_GAP = 20*2+8
    const layout = computeModularLayout([
      { type: 'grid', rows: 1, cols: 1, x: 0, y: 0 },
      { type: 'grid', rows: 1, cols: 1, x: 3, y: 2 },
    ]);
    // Second module's slot should be offset by 3*CELL, 2*CELL
    const slot2 = layout.slots[1];
    const slot1 = layout.slots[0];
    expect(slot2.cx - slot1.cx).toBe(3 * CELL);
    expect(slot2.cy - slot1.cy).toBe(2 * CELL);
  });

  it('moduleLayouts has correct metadata', () => {
    const layout = computeModularLayout([
      { type: 'grid', rows: 2, cols: 3, x: 0, y: 0 },
      { type: 'hex', rows: 2, cols: 3, x: 5, y: 0 },
    ]);
    expect(layout.moduleLayouts).toHaveLength(2);
    expect(layout.moduleLayouts[0].moduleIndex).toBe(0);
    expect(layout.moduleLayouts[0].slotCount).toBe(6);
    expect(layout.moduleLayouts[1].moduleIndex).toBe(1);
    expect(layout.moduleLayouts[1].slotCount).toBe(5); // hex 2×3 = 2+2=5 (alternating)
  });

  it('slots include moduleIndex', () => {
    const layout = computeModularLayout([
      { type: 'grid', rows: 1, cols: 2 },
      { type: 'stack', rows: 3, cols: 1, x: 3 },
    ]);
    expect(layout.slots[0].moduleIndex).toBe(0);
    expect(layout.slots[1].moduleIndex).toBe(0);
    expect(layout.slots[2].moduleIndex).toBe(1);
    expect(layout.slots[3].moduleIndex).toBe(1);
    expect(layout.slots[4].moduleIndex).toBe(1);
  });

  it('mixed module types sum correctly', () => {
    const layout = computeModularLayout([
      { type: 'grid', rows: 3, cols: 4 },       // 12
      { type: 'hex', rows: 3, cols: 4 },         // 11
      { type: 'stack', rows: 6, cols: 1 },        // 6
    ]);
    expect(layout.totalSlots).toBe(29);
  });
});

describe('getModularTotalSlots', () => {
  it('returns 0 for empty/null', () => {
    expect(getModularTotalSlots([])).toBe(0);
    expect(getModularTotalSlots(null)).toBe(0);
  });

  it('matches computeModularLayout totalSlots', () => {
    const modules = [
      { type: 'grid', rows: 3, cols: 4 },
      { type: 'hex', rows: 3, cols: 4 },
      { type: 'stack', rows: 5, cols: 1 },
    ];
    const layout = computeModularLayout(modules);
    expect(getModularTotalSlots(modules)).toBe(layout.totalSlots);
  });

  it('sums mixed types correctly', () => {
    // grid 3×4 = 12, hex 3×4 = 11, stack 6 = 6 → 29
    expect(getModularTotalSlots([
      { type: 'grid', rows: 3, cols: 4 },
      { type: 'hex', rows: 3, cols: 4 },
      { type: 'stack', rows: 6, cols: 1 },
    ])).toBe(29);
  });
});

describe('getTotalSlots', () => {
  it('shelf with bpc=1', () => {
    expect(getTotalSlots('shelf', 3, 2)).toBe(6);
  });

  it('shelf with bpc=4', () => {
    expect(getTotalSlots('shelf', 2, 3, { bottlesPerCell: 4 })).toBe(24);
  });

  it('x-rack with bottlesPerSection=6', () => {
    expect(getTotalSlots('x-rack', 1, 1, { bottlesPerSection: 6 })).toBe(24);
  });

  it('matches computeLayout for all types', () => {
    const cases = [
      ['grid', 4, 8, undefined],
      ['grid', 4, 6, { doubleHeightRows: [2, 4] }],
      ['x-rack', 1, 1, { bottlesPerSection: 6 }],
      ['hex', 4, 5, undefined],
      ['triangle', 1, 5, undefined],
      ['stack', 8, 1, undefined],
      ['cube', 2, 3, { moduleRows: 2, moduleCols: 2 }],
      ['shelf', 3, 2, undefined],
      ['cabinet', 3, 6, { shelfRows: [1, 3, 2], twoDeep: true }],
      ['cabinet', 2, 4, { shelfRows: [2, 5], twoDeep: false }],
      ['cabinet', 2, 6, { shelfRows: [3, 4], twoDeep: true, alternate: true }],
    ];
    cases.forEach(([type, rows, cols, tc]) => {
      expect(getTotalSlots(type, rows, cols, tc)).toBe(computeLayout(type, rows, cols, tc).totalSlots);
    });
  });

  it('cabinet capacity is cols × Σ shelfRows, missing entries count as 1', () => {
    expect(getTotalSlots('cabinet', 5, 7, { shelfRows: [4, 4, 4, 4, 4] })).toBe(140);
    expect(getTotalSlots('cabinet', 3, 6, { shelfRows: [1, 3, 2] })).toBe(36);
    expect(getTotalSlots('cabinet', 2, 5)).toBe(10);
    expect(cabinetShelfRows(4, { shelfRows: [2, 30] })).toEqual([2, 12, 1, 1]);
  });
});

describe('cabinetBayUnits', () => {
  it("counts the two-deep back row's half bottle only where the back row is drawn offset", () => {
    const bay = { rows: 2, cols: 6, alternate: false, twoDeep: true };
    // The 2D map draws the back row at c + 0.5, so it needs the half.
    expect(cabinetBayUnits(bay, { stagger: false })).toBe(6.5);
    // A one-deep bay has no back row to poke out.
    expect(cabinetBayUnits({ ...bay, twoDeep: false }, { stagger: false })).toBe(6);
    // The shelf view and the 3D room stack the back row straight behind the
    // front: without backOffset the default cabinet gained a blank strip.
    expect(cabinetBayUnits(bay, { stagger: false, backOffset: false })).toBe(6);
    expect(cabinetBayUnits(bay, { stagger: true, backOffset: false })).toBe(6.5);
    expect(cabinetBayUnits({ ...bay, cols: 1, twoDeep: false }, { stagger: true })).toBe(1);
    // An alternating bay never pokes out: its offset rows are the narrow ones.
    expect(cabinetBayUnits({ ...bay, alternate: true }, { stagger: true })).toBe(6);
  });
});

// Release review: from 10 per cell the rack view's bottles cover the next
// bottle's centre; the print map and the zone editor fit them to the spacing.
test('multiBottleCells with fit: no bottle wider than the spacing; without it the rack view is unchanged', () => {
  const layout = computeLayout('shelf', 1, 1, { bottlesPerCell: 10 });
  const plain = multiBottleCells(layout)[0];
  const fitted = multiBottleCells(layout, { fit: true })[0];
  expect(plain.r).toBeGreaterThan(plain.pitch / 2);
  expect(fitted.r).toBeLessThanOrEqual(fitted.pitch / 2 + 1e-9);
  expect(fitted.bottles).toEqual(plain.bottles);
  const few = computeLayout('shelf', 1, 1, { bottlesPerCell: 2 });
  // Two per cell overlap a little in the rack view too: fitted, they just touch.
  expect(multiBottleCells(few, { fit: true })[0].r).toBeLessThanOrEqual(multiBottleCells(few)[0].r);
  expect(multiBottleCells(few, { fit: true })[0].r).toBeLessThanOrEqual(multiBottleCells(few)[0].pitch / 2 + 1e-9);
});
