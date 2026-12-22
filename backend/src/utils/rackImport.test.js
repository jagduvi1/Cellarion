const { computeRackPosition, planRackCreations, suggestRackDimensions, findNextFreeSlot, placeBottles, placeBottlesInRack } = require('./rackImport');

describe('computeRackPosition', () => {
  describe('explicit position', () => {
    test('returns the position unchanged with default top-left anchor', () => {
      expect(computeRackPosition({ position: 7 })).toEqual({ position: 7 });
    });

    test('parses a numeric string', () => {
      expect(computeRackPosition({ position: '12' })).toEqual({ position: 12 });
    });

    test('rejects zero or negative', () => {
      expect(computeRackPosition({ position: 0 }).error).toBeDefined();
      expect(computeRackPosition({ position: -3 }).error).toBeDefined();
    });

    test('rejects non-numeric strings', () => {
      expect(computeRackPosition({ position: 'abc' }).error).toBeDefined();
    });
  });

  describe('row + col with default top-left anchor', () => {
    test('maps (row=1, col=1) to position 1 in a 6-wide grid', () => {
      expect(computeRackPosition({ row: 1, col: 1, rackCols: 6 })).toEqual({ position: 1 });
    });

    test('maps (row=2, col=1) to position 7 in a 6-wide grid', () => {
      expect(computeRackPosition({ row: 2, col: 1, rackCols: 6 })).toEqual({ position: 7 });
    });

    test('rejects when rackCols is missing', () => {
      expect(computeRackPosition({ row: 1, col: 1 }).error).toBeDefined();
    });

    test('rejects when col exceeds rackCols', () => {
      expect(computeRackPosition({ row: 1, col: 7, rackCols: 6 }).error).toMatch(/exceeds/);
    });
  });

  describe('anchor=bottom-left (row+col)', () => {
    test('flips row only in an 18×6 rack', () => {
      // Bottom row 1 → effective row 18 → position (18-1)*6 + 1 = 103
      expect(computeRackPosition({ row: 1, col: 1, rackRows: 18, rackCols: 6, anchor: 'bottom-left' }))
        .toEqual({ position: 103 });
    });

    test('rejects when rackRows missing', () => {
      expect(computeRackPosition({ row: 1, col: 1, rackCols: 6, anchor: 'bottom-left' }).error)
        .toMatch(/rackRows/);
    });

    test('rejects when row exceeds rackRows', () => {
      expect(computeRackPosition({ row: 19, col: 1, rackRows: 18, rackCols: 6, anchor: 'bottom-left' }).error)
        .toMatch(/exceeds/);
    });
  });

  describe('anchor=top-right (row+col)', () => {
    test('flips col only', () => {
      // (row=1, col=1) anchored top-right in a 6-wide rack → col 6 → position 6
      expect(computeRackPosition({ row: 1, col: 1, rackCols: 6, anchor: 'top-right' }))
        .toEqual({ position: 6 });
    });
  });

  describe('anchor=bottom-right (row+col)', () => {
    test('flips both row and col', () => {
      // (row=1, col=1) bottom-right in 18×6 → effective (18, 6) → position (18-1)*6 + 6 = 108
      expect(computeRackPosition({ row: 1, col: 1, rackRows: 18, rackCols: 6, anchor: 'bottom-right' }))
        .toEqual({ position: 108 });
    });
  });

  describe('explicit position with non-default anchor', () => {
    test('flips row when anchor is bottom-left in a 4×6 grid', () => {
      // Oeno position 11 in a 4-row × 6-col rack:
      // srcRow = ceil(11/6) = 2, srcCol = ((11-1) % 6) + 1 = 5
      // bottom-left flips row: effectiveRow = 4 - 2 + 1 = 3
      // cellarion position = (3-1)*6 + 5 = 17
      expect(computeRackPosition({ position: 11, rackRows: 4, rackCols: 6, anchor: 'bottom-left' }))
        .toEqual({ position: 17 });
    });

    test('flips col when anchor is top-right in a 4×6 grid', () => {
      // srcRow=2, srcCol=5, top-right flips col: effectiveCol = 6 - 5 + 1 = 2
      // cellarion = (2-1)*6 + 2 = 8
      expect(computeRackPosition({ position: 11, rackRows: 4, rackCols: 6, anchor: 'top-right' }))
        .toEqual({ position: 8 });
    });

    test('flips both with bottom-right', () => {
      // srcRow=2, srcCol=5, bottom-right: effectiveRow=3, effectiveCol=2
      // cellarion = (3-1)*6 + 2 = 14
      expect(computeRackPosition({ position: 11, rackRows: 4, rackCols: 6, anchor: 'bottom-right' }))
        .toEqual({ position: 14 });
    });

    test('rejects non-default anchor without rackCols', () => {
      expect(computeRackPosition({ position: 11, anchor: 'bottom-left' }).error)
        .toMatch(/rackCols/);
    });
  });

  // A Cellarion-native export carries the already-resolved internal slot index in
  // `position` for EVERY rack type, flagged with internalSlot. It must be treated
  // as identity — never re-interpreted as a shelf number — so placements survive
  // an export→import round-trip on shelf/x-rack/hex/… racks.
  describe('internalSlot (Cellarion-native export round-trip)', () => {
    test('shelf rack: internal slot is identity, NOT a shelf number', () => {
      // Without the flag a shelf treats position 11 as shelf 11 → slot 111…
      expect(computeRackPosition({
        position: 11, rackType: 'shelf', rackRows: 18, rackCols: 6, backCols: 5,
      })).toEqual({ position: 111 });
      // …with the flag it round-trips to the exact internal slot 11.
      expect(computeRackPosition({
        position: 11, internalSlot: true, rackType: 'shelf', rackRows: 18, rackCols: 6, backCols: 5,
      })).toEqual({ position: 11 });
    });

    test('grid rack: internal slot is identity too', () => {
      expect(computeRackPosition({ position: 7, internalSlot: true, rackType: 'grid', rackCols: 6 }))
        .toEqual({ position: 7 });
    });

    test('coerces a numeric string and rejects junk', () => {
      expect(computeRackPosition({ position: '11', internalSlot: true, rackType: 'shelf', rackCols: 6 }))
        .toEqual({ position: 11 });
      expect(computeRackPosition({ position: 0, internalSlot: true, rackType: 'shelf' }).error).toBeDefined();
    });

    test('ignored when no position is supplied (falls through to row/col)', () => {
      expect(computeRackPosition({ internalSlot: true, row: 2, col: 1, rackCols: 6 }))
        .toEqual({ position: 7 });
    });
  });

  test('rejects invalid anchor', () => {
    expect(computeRackPosition({ row: 1, col: 1, rackCols: 6, anchor: 'sideways' }).error)
      .toMatch(/anchor/);
  });
});

// A wall's rows and cols are its cells; its slots are numbered box after box.
// Read as a grid of rows × cols, slot 40 of a 2 × 2 wall of X boxes would be
// refused as beyond row 2, and row 2, col 2 would land in slot 4.
describe('computeRackPosition for a wall rack', () => {
  const wall = { rackType: 'wall', rackRows: 2, rackCols: 2 };

  test('a slot number is the slot, whatever corner the file counts from', () => {
    expect(computeRackPosition({ ...wall, position: 40 })).toEqual({ position: 40 });
    expect(computeRackPosition({ ...wall, position: '5', anchor: 'bottom-left' })).toEqual({ position: 5 });
    expect(computeRackPosition({ ...wall, position: 3, anchor: 'top-right' })).toEqual({ position: 3 });
  });

  test('a row and column is no slot of a wall', () => {
    expect(computeRackPosition({ ...wall, row: 2, col: 2 })).toEqual({ error: 'A wall rack takes a slot number, not a row and column' });
    expect(computeRackPosition({ ...wall, position: 0 }).error).toBe('Invalid position');
  });
});

describe('suggestRackDimensions', () => {
  test('single row for tiny racks (≤ 6)', () => {
    expect(suggestRackDimensions(5)).toEqual({ rows: 1, cols: 5 });
    expect(suggestRackDimensions(6)).toEqual({ rows: 1, cols: 6 });
  });

  test('2×6 for small wine racks (7–12)', () => {
    expect(suggestRackDimensions(11)).toEqual({ rows: 2, cols: 6 });
    expect(suggestRackDimensions(12)).toEqual({ rows: 2, cols: 6 });
  });

  test('4×6 for medium racks (13–24)', () => {
    expect(suggestRackDimensions(20)).toEqual({ rows: 4, cols: 6 });
    expect(suggestRackDimensions(24)).toEqual({ rows: 4, cols: 6 });
  });

  test('6×12 for larger racks (25–72)', () => {
    expect(suggestRackDimensions(48)).toEqual({ rows: 6, cols: 12 });
  });

  test('scales rows when max position exceeds 72, capped at 20', () => {
    expect(suggestRackDimensions(120)).toEqual({ rows: 10, cols: 12 });
    expect(suggestRackDimensions(500)).toEqual({ rows: 20, cols: 12 });
  });
});

describe('planRackCreations', () => {
  test('groups items by rackName', () => {
    const plan = planRackCreations([
      { rackName: 'A', row: 1, col: 1 },
      { rackName: 'A', row: 2, col: 3 },
      { rackName: 'B', row: 1, col: 1 },
    ]);
    expect(plan.size).toBe(2);
  });

  test('infers rows/cols from max observed row/col', () => {
    const plan = planRackCreations([
      { rackName: 'A', row: 1, col: 2 },
      { rackName: 'A', row: 5, col: 1 },
      { rackName: 'A', row: 3, col: 8 },
    ]);
    expect(plan.get('A')).toMatchObject({ type: 'grid', rows: 5, cols: 8 });
  });

  test('honours explicit rackRows/rackCols when larger than observed', () => {
    const plan = planRackCreations([
      { rackName: 'A', row: 1, col: 1, rackRows: 18, rackCols: 6 },
      { rackName: 'A', row: 2, col: 2 },
    ]);
    expect(plan.get('A')).toMatchObject({ rows: 18, cols: 6 });
  });

  test('uses suggestRackDimensions when only rackPosition is known', () => {
    // Realistic Oeno-style scenario: positions 4, 10, 11 → max 11 → 2×6
    const plan = planRackCreations([
      { rackName: 'M3', rackPosition: 11 },
      { rackName: 'M3', rackPosition: 4 },
      { rackName: 'M3', rackPosition: 10 },
    ]);
    expect(plan.get('M3')).toMatchObject({ cols: 6, rows: 2, type: 'grid' });
  });

  test('respects rackType override', () => {
    const plan = planRackCreations([
      { rackName: 'Honeycomb', row: 1, col: 1, rackType: 'hex' },
    ]);
    expect(plan.get('Honeycomb').type).toBe('hex');
  });

  test('clamps rows/cols to schema max of 20', () => {
    const plan = planRackCreations([
      { rackName: 'Huge', row: 25, col: 30 },
    ]);
    expect(plan.get('Huge').rows).toBe(20);
    expect(plan.get('Huge').cols).toBe(20);
  });

  test('skips empty/whitespace rackName', () => {
    const plan = planRackCreations([
      { rackName: '   ', row: 1, col: 1 },
    ]);
    expect(plan.size).toBe(0);
  });

  test('sizes rack by total bottle count when many bottles share a slot', () => {
    // Realistic Oeno-style scenario: 9 bottles spread across positions 4-11
    // of rack M3, with several wines doubling up on the same position.
    // Required capacity = max(11, 9) = 11. Suggestion for 11 is 2×6 = 12 slots. ✓
    const plan = planRackCreations([
      { rackName: 'M3', rackPosition: 11 }, // wine A bottle 1
      { rackName: 'M3', rackPosition: 11 }, // wine A bottle 2
      { rackName: 'M3', rackPosition: 11 }, // wine A bottle 3
      { rackName: 'M3', rackPosition: 10 }, // wine B bottle 1
      { rackName: 'M3', rackPosition: 10 }, // wine B bottle 2
      { rackName: 'M3', rackPosition: 10 }, // wine B bottle 3
      { rackName: 'M3', rackPosition: 4 },  // wine C bottle 1
      { rackName: 'M3', rackPosition: 4 },  // wine C bottle 2
    ]);
    const m3 = plan.get('M3');
    // 2×6 = 12 slots, ≥ max(11, 8) = 11. ✓
    expect(m3.rows * m3.cols).toBeGreaterThanOrEqual(11);
    expect(m3.rows * m3.cols).toBeGreaterThanOrEqual(8); // bottle count
  });

  test('grows capacity when total bottle count exceeds max position', () => {
    // Edge case: many bottles all claim slot 3 → capacity needs >= count
    const items = Array.from({ length: 15 }, () => ({ rackName: 'Big', rackPosition: 3 }));
    const plan = planRackCreations(items);
    const big = plan.get('Big');
    expect(big.rows * big.cols).toBeGreaterThanOrEqual(15);
  });
});

describe('findNextFreeSlot', () => {
  test('returns next forward slot when forward slot is free', () => {
    const occupied = new Set([5]);
    expect(findNextFreeSlot(occupied, 5, 24)).toBe(6);
  });

  test('skips occupied slots forward', () => {
    const occupied = new Set([5, 6, 7]);
    expect(findNextFreeSlot(occupied, 5, 24)).toBe(8);
  });

  test('falls back to backward search when forward is exhausted', () => {
    const occupied = new Set([5, 6, 7, 8, 9, 10, 11, 12]);
    expect(findNextFreeSlot(occupied, 7, 12)).toBe(4);
  });

  test('returns null when the rack is full', () => {
    const occupied = new Set([1, 2, 3, 4, 5]);
    expect(findNextFreeSlot(occupied, 3, 5)).toBeNull();
  });
});

describe('placeBottles', () => {
  test('places single bottles at their exact requested positions', () => {
    const result = placeBottles([], [
      { requestedPosition: 4, bottleId: 'a' },
      { requestedPosition: 10, bottleId: 'b' },
      { requestedPosition: 11, bottleId: 'c' },
    ], 24);
    expect(result.placements).toEqual([
      expect.objectContaining({ position: 4, bottle: 'a' }),
      expect.objectContaining({ position: 10, bottle: 'b' }),
      expect.objectContaining({ position: 11, bottle: 'c' }),
    ]);
    expect(result.unplaced).toHaveLength(0);
  });

  test('overflows multiple bottles claiming the same slot into adjacent slots', () => {
    // 3 bottles all want slot 11 in a 24-slot rack
    const result = placeBottles([], [
      { requestedPosition: 11, bottleId: 'a' },
      { requestedPosition: 11, bottleId: 'b' },
      { requestedPosition: 11, bottleId: 'c' },
    ], 24);
    const positions = result.placements.map(p => p.position).sort((a, b) => a - b);
    expect(positions).toEqual([11, 12, 13]);
    const overflowedFlags = result.placements.map(p => p.overflowed);
    expect(overflowedFlags.filter(Boolean)).toHaveLength(2);
    expect(result.unplaced).toHaveLength(0);
  });

  test('keeps exact slot for the first arrival even when others request the same', () => {
    // Bottle wanting slot 12 (which is free) should NOT be displaced
    // by overflow from slot-11 requests in pass 1.
    const result = placeBottles([], [
      { requestedPosition: 11, bottleId: 'a' },
      { requestedPosition: 11, bottleId: 'b' },
      { requestedPosition: 12, bottleId: 'c' },
    ], 24);
    const placementOf = (id) => result.placements.find(p => p.bottle === id).position;
    expect(placementOf('a')).toBe(11);   // exact
    expect(placementOf('c')).toBe(12);   // exact (not stolen by overflow)
    expect(placementOf('b')).toBe(13);   // overflowed past taken 12
  });

  test('respects existing occupied slots', () => {
    const existing = [{ position: 11, bottle: 'pre' }];
    const result = placeBottles(existing, [
      { requestedPosition: 11, bottleId: 'a' },
    ], 24);
    expect(result.placements[0].position).toBe(12);
    expect(result.placements[0].overflowed).toBe(true);
  });

  test('reports unplaced bottles when the rack is full', () => {
    // 5-slot rack, all pre-occupied
    const existing = [1, 2, 3, 4, 5].map(p => ({ position: p, bottle: `pre-${p}` }));
    const result = placeBottles(existing, [
      { requestedPosition: 3, bottleId: 'overflow' },
    ], 5);
    expect(result.placements).toHaveLength(0);
    expect(result.unplaced).toHaveLength(1);
    expect(result.unplaced[0].bottleId).toBe('overflow');
  });

  test('falls back to backward search when forward space is exhausted', () => {
    // 5-slot rack, slot 5 taken, requests at slot 5
    const existing = [{ position: 5, bottle: 'pre' }];
    const result = placeBottles(existing, [
      { requestedPosition: 5, bottleId: 'a' },
    ], 5);
    expect(result.placements[0].position).toBe(4);
  });

  test('treats disabled positions as occupied — exact request overflows past them', () => {
    const result = placeBottles([], [
      { requestedPosition: 3, bottleId: 'a' },
    ], 24, [3, 4]);
    expect(result.placements[0].position).toBe(5);
    expect(result.placements[0].overflowed).toBe(true);
  });

  test('overflow scan skips disabled positions', () => {
    const result = placeBottles([], [
      { requestedPosition: 1, bottleId: 'a' },
      { requestedPosition: 1, bottleId: 'b' },
    ], 24, [2]);
    const placementOf = (id) => result.placements.find(p => p.bottle === id).position;
    expect(placementOf('a')).toBe(1);
    expect(placementOf('b')).toBe(3); // 2 is disabled, not usable for overflow
  });

  test('disabled positions do not count as bottles placed', () => {
    const result = placeBottles([], [
      { requestedPosition: 1, bottleId: 'a' },
    ], 24, [10, 11, 12]);
    expect(result.placements).toHaveLength(1);
    expect(result.placements[0]).toEqual(expect.objectContaining({ position: 1, bottle: 'a' }));
  });

  test('reports unplaced when only disabled positions remain', () => {
    const existing = [{ position: 1, bottle: 'pre' }];
    const result = placeBottles(existing, [
      { requestedPosition: 2, bottleId: 'a' },
    ], 3, [2, 3]);
    expect(result.placements).toHaveLength(0);
    expect(result.unplaced).toHaveLength(1);
  });
});

describe('placeBottlesInRack (orchestration)', () => {
  const buildRack = (overrides = {}) => ({
    type: 'grid', rows: 4, cols: 6, typeConfig: undefined,
    slots: [], maxPosition: 24, ...overrides
  });

  test('end-to-end: Oeno-style M3 with Quantity=3 at slot 11 spreads into 11,12,13', () => {
    // Three bottles of one wine all targeting slot 11 of the same rack
    const rack = buildRack({ rows: 4, cols: 6, maxPosition: 24 });
    const items = [
      { item: { rackPosition: 11 }, bottleId: 'chenin-1', sourceIndex: 0 },
      { item: { rackPosition: 11 }, bottleId: 'chenin-2', sourceIndex: 1 },
      { item: { rackPosition: 11 }, bottleId: 'chenin-3', sourceIndex: 2 },
    ];
    const { placements, unplaced } = placeBottlesInRack(rack, items, 'top-left');
    expect(unplaced).toHaveLength(0);
    const placementOf = (id) => placements.find(p => p.bottle === id).position;
    expect(placementOf('chenin-1')).toBe(11);
    expect(placementOf('chenin-2')).toBe(12);
    expect(placementOf('chenin-3')).toBe(13);
  });

  test('end-to-end: anchor=bottom-left flips row before placement', () => {
    // Slot 11 in a 4×6 anchored bottom-left → Cellarion position 17
    const rack = buildRack();
    const { placements } = placeBottlesInRack(rack, [
      { item: { rackPosition: 11 }, bottleId: 'a', sourceIndex: 0 },
    ], 'bottom-left');
    expect(placements[0].position).toBe(17);
  });

  test('end-to-end: existing slots block placement, force overflow', () => {
    const rack = buildRack({
      slots: [{ position: 11, bottle: 'pre' }]
    });
    const { placements } = placeBottlesInRack(rack, [
      { item: { rackPosition: 11 }, bottleId: 'a', sourceIndex: 0 },
    ], 'top-left');
    expect(placements[0].position).toBe(12);
    expect(placements[0].overflowed).toBe(true);
  });

  test('end-to-end: rack disabledPositions are never assigned', () => {
    const rack = buildRack({ disabledPositions: [11, 12] });
    const { placements, unplaced } = placeBottlesInRack(rack, [
      { item: { rackPosition: 11 }, bottleId: 'a', sourceIndex: 0 },
    ], 'top-left');
    expect(unplaced).toHaveLength(0);
    expect(placements[0].position).toBe(13);
    expect(placements[0].overflowed).toBe(true);
  });

  test('end-to-end: reports unplaced when slot exceeds capacity', () => {
    const rack = buildRack({ rows: 2, cols: 6, maxPosition: 12 });
    const { placements, unplaced } = placeBottlesInRack(rack, [
      { item: { rackPosition: 25 }, bottleId: 'a', sourceIndex: 4 },
    ], 'top-left');
    expect(placements).toHaveLength(0);
    expect(unplaced).toHaveLength(1);
    expect(unplaced[0]).toMatchObject({ sourceIndex: 4, requestedPosition: 25 });
    expect(unplaced[0].reason).toMatch(/capacity/);
  });

  test('Oeno shelf rack: 3 bottles at M3-11 land on shelf 11 (front cells 1-3)', () => {
    // Transtherm Espace 1000: 18 shelves per module, 6 front + 5 back per shelf.
    // Oeno "M3-11" = shelf 11; the source app doesn't track which specific
    // cell within the shelf, so 3 bottles all land at the front of shelf 11.
    // Slots per shelf = 6 + 5 = 11. First slot of shelf 11 = (11-1)*11 + 1 = 111.
    const rack = {
      type: 'shelf', rows: 18, cols: 6, typeConfig: { bottlesPerCell: 1, backCols: 5 },
      slots: [], maxPosition: 198
    };
    const items = [
      { item: { rackPosition: 11 }, bottleId: 'chenin-1', sourceIndex: 0 },
      { item: { rackPosition: 11 }, bottleId: 'chenin-2', sourceIndex: 1 },
      { item: { rackPosition: 11 }, bottleId: 'chenin-3', sourceIndex: 2 },
    ];
    const { placements, unplaced } = placeBottlesInRack(rack, items, 'top-left');
    expect(unplaced).toHaveLength(0);
    const positions = placements.map(p => p.position).sort((a, b) => a - b);
    expect(positions).toEqual([111, 112, 113]);
  });

  test('Oeno shelf rack: bottom-left anchor flips shelf 11 to shelf 8', () => {
    // 18-shelf rack, bottom-left anchor. Oeno shelf 11 from bottom =
    // effective shelf 18 - 11 + 1 = 8 from top. First slot = (8-1)*11 + 1 = 78.
    const rack = {
      type: 'shelf', rows: 18, cols: 6, typeConfig: { bottlesPerCell: 1, backCols: 5 },
      slots: [], maxPosition: 198
    };
    const { placements } = placeBottlesInRack(rack, [
      { item: { rackPosition: 11 }, bottleId: 'a', sourceIndex: 0 },
    ], 'bottom-left');
    expect(placements[0].position).toBe(78);
  });

  test('Oeno shelf rack: 11 bottles on the same shelf fill front then back', () => {
    // A shelf full case: 11 bottles all at shelf 5. Slots 45-55 (front 6 + back 5).
    const rack = {
      type: 'shelf', rows: 18, cols: 6, typeConfig: { bottlesPerCell: 1, backCols: 5 },
      slots: [], maxPosition: 198
    };
    const items = Array.from({ length: 11 }, (_, i) => ({
      item: { rackPosition: 5 }, bottleId: `b${i}`, sourceIndex: i
    }));
    const { placements, unplaced } = placeBottlesInRack(rack, items, 'top-left');
    expect(unplaced).toHaveLength(0);
    const positions = placements.map(p => p.position).sort((a, b) => a - b);
    expect(positions).toEqual([45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55]);
  });

  test('Cellarion shelf rack: internalSlot items round-trip to their exact slots', () => {
    // The regression for the export→import bug: a Cellarion export stores the
    // internal slot index (e.g. 111, 112, 113) and flags it internalSlot. These
    // must land back on the SAME slots, not be re-read as shelf numbers.
    const rack = {
      type: 'shelf', rows: 18, cols: 6, typeConfig: { bottlesPerCell: 1, backCols: 5 },
      slots: [], maxPosition: 198
    };
    const items = [
      { item: { rackPosition: 111, internalSlot: true }, bottleId: 'a', sourceIndex: 0 },
      { item: { rackPosition: 112, internalSlot: true }, bottleId: 'b', sourceIndex: 1 },
      { item: { rackPosition: 113, internalSlot: true }, bottleId: 'c', sourceIndex: 2 },
    ];
    const { placements, unplaced } = placeBottlesInRack(rack, items, 'top-left');
    expect(unplaced).toHaveLength(0);
    const placementOf = (id) => placements.find(p => p.bottle === id).position;
    expect(placementOf('a')).toBe(111);
    expect(placementOf('b')).toBe(112);
    expect(placementOf('c')).toBe(113);
  });

  test('Oeno shelf rack: 12th bottle on a full shelf spills into the next shelf', () => {
    const rack = {
      type: 'shelf', rows: 18, cols: 6, typeConfig: { bottlesPerCell: 1, backCols: 5 },
      slots: [], maxPosition: 198
    };
    const items = Array.from({ length: 12 }, (_, i) => ({
      item: { rackPosition: 5 }, bottleId: `b${i}`, sourceIndex: i
    }));
    const { placements, unplaced } = placeBottlesInRack(rack, items, 'top-left');
    expect(unplaced).toHaveLength(0);
    const positions = placements.map(p => p.position).sort((a, b) => a - b);
    // Shelf 5 holds 11 (positions 45-55); 12th bottle overflows to shelf 6 slot 56
    expect(positions).toEqual([45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56]);
  });

  test('Oeno-export bottle with explicit layer + slotInLayer (front cell)', () => {
    // 18-shelf rack (6 front + 5 back). Bottle on shelf 18, front layer,
    // slot 5. With bottom-left anchor → effective shelf 1.
    // First slot of shelf 1 = 1; front layer slot 5 = position 5.
    const rack = {
      type: 'shelf', rows: 18, cols: 6, typeConfig: { bottlesPerCell: 1, backCols: 5 },
      slots: [], maxPosition: 198
    };
    const { placements } = placeBottlesInRack(rack, [
      { item: { rackPosition: 18, layer: 1, slotInLayer: 5 }, bottleId: 'syrah', sourceIndex: 0 },
    ], 'bottom-left');
    expect(placements[0].position).toBe(5);
  });

  test('Oeno-export bottle with layer=2 (back) maps to slot cols + slotInLayer', () => {
    // Shelf 18, layer 2 (back), slot 3 → back slots start at cols+1 (=7).
    // With bottom-left: effective shelf 1, base slot 0, back slot 3 = position 9.
    const rack = {
      type: 'shelf', rows: 18, cols: 6, typeConfig: { bottlesPerCell: 1, backCols: 5 },
      slots: [], maxPosition: 198
    };
    const { placements } = placeBottlesInRack(rack, [
      { item: { rackPosition: 18, layer: 2, slotInLayer: 3 }, bottleId: 'b', sourceIndex: 0 },
    ], 'bottom-left');
    expect(placements[0].position).toBe(9); // 0 + 6 + 3
  });

  test('Oeno-export bottle: top-left anchor maps shelf 1 layer 1 slot 1 → position 1', () => {
    const rack = {
      type: 'shelf', rows: 18, cols: 6, typeConfig: { bottlesPerCell: 1, backCols: 5 },
      slots: [], maxPosition: 198
    };
    const { placements } = placeBottlesInRack(rack, [
      { item: { rackPosition: 1, layer: 1, slotInLayer: 1 }, bottleId: 'a', sourceIndex: 0 },
    ], 'top-left');
    expect(placements[0].position).toBe(1);
  });

  test('Oeno shelf rack with bpc=2 (stacked): slot count = (cols+back)*bpc per shelf', () => {
    // Hypothetical cabinet: 18 shelves, 6 front + 5 back, but each cell
    // holds 2 bottles stacked. slotsPerShelf = (6+5)*2 = 22.
    // First slot of shelf 11 (top-left anchor) = (11-1)*22 + 1 = 221.
    const rack = {
      type: 'shelf', rows: 18, cols: 6, typeConfig: { bottlesPerCell: 2, backCols: 5 },
      slots: [], maxPosition: 396
    };
    const { placements, unplaced } = placeBottlesInRack(rack, [
      { item: { rackPosition: 11 }, bottleId: 'a', sourceIndex: 0 },
      { item: { rackPosition: 11 }, bottleId: 'b', sourceIndex: 1 },
      { item: { rackPosition: 11 }, bottleId: 'c', sourceIndex: 2 },
    ], 'top-left');
    expect(unplaced).toHaveLength(0);
    const positions = placements.map(p => p.position).sort((a, b) => a - b);
    expect(positions).toEqual([221, 222, 223]);
  });

  test('skip flag is honoured at the route level (helper level: pass an empty group)', () => {
    // placeBottlesInRack itself doesn't know about `skip` — that's the route's
    // responsibility. Verify the contract: when the route filters out skipped
    // racks, the helper sees an empty items array and returns empty arrays.
    const rack = buildRack();
    const { placements, unplaced } = placeBottlesInRack(rack, [], 'top-left');
    expect(placements).toEqual([]);
    expect(unplaced).toEqual([]);
  });

  test('end-to-end: row+col coordinates flatten using rack geometry', () => {
    const rack = buildRack();
    const { placements } = placeBottlesInRack(rack, [
      { item: { row: 2, col: 3 }, bottleId: 'a', sourceIndex: 0 },
    ], 'top-left');
    // row 2 col 3 in a 6-col grid → position (2-1)*6 + 3 = 9
    expect(placements[0].position).toBe(9);
  });
});

// ── Shelf stride with bottlesPerCell > 1 / back columns (audit MED #16) ─────
// Canonical numbering (ShelfView): each shelf spans (cols + backCols) * bpc
// positions; the front layer covers the first cols*bpc, the back layer starts
// at cols*bpc. These pin the importer to that contract.
describe('shelf racks with bottlesPerCell > 1', () => {
  const shelf = { rackType: 'shelf', rackRows: 10, rackCols: 6, backCols: 5, bottlesPerCell: 2 };
  const stride = (6 + 5) * 2; // 22 positions per shelf

  test('front layer slot lands within the front span of its shelf', () => {
    // shelf 1 (top-anchored), front slot 8 → base 0 + 8
    expect(computeRackPosition({ ...shelf, position: 1, layer: 1, slotInLayer: 8 }))
      .toEqual({ position: 8 });
    // front capacity is cols*bpc = 12, not cols = 6
    expect(computeRackPosition({ ...shelf, position: 1, layer: 1, slotInLayer: 12 }))
      .toEqual({ position: 12 });
    expect(computeRackPosition({ ...shelf, position: 1, layer: 1, slotInLayer: 13 }).error).toBeDefined();
  });

  test('back layer starts after cols*bpc, not after cols', () => {
    // shelf 1, back slot 1 → 0 + 6*2 + 1 = 13 (the old math returned 7 — a FRONT cell)
    expect(computeRackPosition({ ...shelf, position: 1, layer: 2, slotInLayer: 1 }))
      .toEqual({ position: 13 });
    // back capacity is backCols*bpc = 10
    expect(computeRackPosition({ ...shelf, position: 1, layer: 2, slotInLayer: 10 }))
      .toEqual({ position: 22 });
    expect(computeRackPosition({ ...shelf, position: 1, layer: 2, slotInLayer: 11 }).error).toBeDefined();
  });

  test('shelf 2 uses the full (cols+backCols)*bpc stride', () => {
    expect(computeRackPosition({ ...shelf, position: 2, layer: 1, slotInLayer: 1 }))
      .toEqual({ position: stride + 1 });
    expect(computeRackPosition({ ...shelf, position: 2, layer: 2, slotInLayer: 1 }))
      .toEqual({ position: stride + 12 + 1 });
  });

  test('row/col input on a shelf rack uses the shelf stride, front-layer width', () => {
    // row 2, col 3 → (2-1)*22 + 3 = 25 (the old math returned (2-1)*6 + 3 = 9 — shelf 1's back layer)
    expect(computeRackPosition({ ...shelf, row: 2, col: 3 }))
      .toEqual({ position: 25 });
    // col bounded by front width (12)
    expect(computeRackPosition({ ...shelf, row: 1, col: 12 })).toEqual({ position: 12 });
    expect(computeRackPosition({ ...shelf, row: 1, col: 13 }).error).toBeDefined();
  });

  test('bpc=1 shelves keep the historical numbering (regression guard)', () => {
    const oeno = { rackType: 'shelf', rackRows: 18, rackCols: 6, backCols: 5 };
    // shelf 11 top-anchored: base (11-1)*11 = 110; front 3 → 113; back 2 → 110+6+2 = 118
    expect(computeRackPosition({ ...oeno, position: 11, layer: 1, slotInLayer: 3 }))
      .toEqual({ position: 113 });
    expect(computeRackPosition({ ...oeno, position: 11, layer: 2, slotInLayer: 2 }))
      .toEqual({ position: 118 });
  });

  test('plain grids are untouched by the stride change', () => {
    expect(computeRackPosition({ row: 2, col: 3, rackCols: 6 })).toEqual({ position: 9 });
    expect(computeRackPosition({ position: 9, rackCols: 6, rackRows: 4, anchor: 'bottom-left' }))
      .toEqual({ position: (4 - 2) * 6 + 3 });
  });
});

// ── Stacked shelves: no back row, bottlesPerCell > 1 ────────────────────────
// Oeno's Vintec VWM storage shelves report every stacked row as its own
// "layer" (user export, 2026-09-15: up to 10 layers × 7 slots per shelf).
// The importer maps such a cabinet to cols = width, bottlesPerCell = layer
// count, backCols = 0, and the layer math here must follow: layer-major
// numbering inside the shelf, so layer 1 keeps the front-row formula.
describe('stacked shelf racks (backCols 0, bottlesPerCell > 1): layer N is the N-th stacked row', () => {
  const stacked = { rackType: 'shelf', rackRows: 6, rackCols: 7, backCols: 0, bottlesPerCell: 10 };
  const stride = 7 * 10; // positions per shelf

  test('layer-major numbering: shelfBase + (layer - 1) × cols + slot', () => {
    expect(computeRackPosition({ ...stacked, position: 1, layer: 1, slotInLayer: 3 })).toEqual({ position: 3 });
    expect(computeRackPosition({ ...stacked, position: 1, layer: 2, slotInLayer: 1 })).toEqual({ position: 8 });
    expect(computeRackPosition({ ...stacked, position: 1, layer: 10, slotInLayer: 7 })).toEqual({ position: 70 });
    expect(computeRackPosition({ ...stacked, position: 2, layer: 3, slotInLayer: 4 })).toEqual({ position: stride + 14 + 4 });
  });

  test('bottom-left anchor (Oeno): shelf 6 of 6 is the top row of positions', () => {
    expect(computeRackPosition({ ...stacked, position: 6, layer: 1, slotInLayer: 1, anchor: 'bottom-left' })).toEqual({ position: 1 });
    expect(computeRackPosition({ ...stacked, position: 1, layer: 1, slotInLayer: 1, anchor: 'bottom-left' })).toEqual({ position: 5 * stride + 1 });
  });

  test('a row beyond bottlesPerCell or a slot beyond the shelf width is an error, never a silent neighbour', () => {
    expect(computeRackPosition({ ...stacked, position: 1, layer: 11, slotInLayer: 1 }).error).toMatch(/layer 11/);
    expect(computeRackPosition({ ...stacked, position: 1, layer: 1, slotInLayer: 8 }).error).toMatch(/slot 8/);
  });

  test('a front/back rack (backCols > 0) still rejects layer 3: layers mean front and back there', () => {
    const frontBack = { rackType: 'shelf', rackRows: 6, rackCols: 6, backCols: 5, bottlesPerCell: 2 };
    expect(computeRackPosition({ ...frontBack, position: 1, layer: 3, slotInLayer: 1 }).error).toMatch(/invalid layer 3/);
  });

  test('bpc = 1 with no back row keeps the historical capacity-0 error for layer 2', () => {
    const single = { rackType: 'shelf', rackRows: 6, rackCols: 6, backCols: 0, bottlesPerCell: 1 };
    expect(computeRackPosition({ ...single, position: 1, layer: 2, slotInLayer: 1 }).error).toMatch(/back capacity 0/);
  });

  test('end-to-end: a Vintec VWM-shaped cabinet places every stacked row exactly, and a doubled cell overflows next door', () => {
    const rack = {
      type: 'shelf', rows: 6, cols: 7, typeConfig: { bottlesPerCell: 10, backCols: 0 },
      slots: [], maxPosition: 6 * 70
    };
    const { placements, unplaced } = placeBottlesInRack(rack, [
      // shelf 5 of 6 (bottom-left) → effective shelf 2 → base 70; layer 7 slot 3 → 70 + 42 + 3
      { item: { rackPosition: 5, layer: 7, slotInLayer: 3 }, bottleId: 'a', sourceIndex: 0 },
      // Oeno duplicates a layer definition now and then: same cell twice → nearest free
      { item: { rackPosition: 5, layer: 7, slotInLayer: 3 }, bottleId: 'b', sourceIndex: 1 },
      { item: { rackPosition: 5, layer: 11, slotInLayer: 1 }, bottleId: 'c', sourceIndex: 2 },
    ], 'bottom-left');
    expect(placements.map(p => [p.bottle, p.position, !!p.overflowed])).toEqual([['a', 115, false], ['b', 116, true]]);
    expect(unplaced).toEqual([{ sourceIndex: 2, requestedPosition: null, reason: 'layer 11 exceeds the 10 stacked rows per shelf' }]);
  });
});

// ── Cabinet (wine fridge): shelf number + row-in-bay + slot ─────────────────
describe('cabinet racks: shelf + layer + slotInLayer land in the exact cell', () => {
  // 3 shelves: top bay 1 row, middle bay 3 rows, bottom bay 2 rows; 6 across.
  const cab = { rackType: 'cabinet', rackRows: 3, rackCols: 6, shelfRows: [1, 3, 2] };

  test('top-left anchor: shelf 1 is the top bay', () => {
    expect(computeRackPosition({ ...cab, position: 1, layer: 1, slotInLayer: 2 })).toEqual({ position: 2 });
    expect(computeRackPosition({ ...cab, position: 2, layer: 1, slotInLayer: 1 })).toEqual({ position: 7 });
    expect(computeRackPosition({ ...cab, position: 2, layer: 3, slotInLayer: 6 })).toEqual({ position: 24 });
    expect(computeRackPosition({ ...cab, position: 3, layer: 2, slotInLayer: 1 })).toEqual({ position: 31 });
  });

  test('bottom-left anchor (Oeno): shelf 1 is the BOTTOM bay, layer = Oeno layer', () => {
    expect(computeRackPosition({ ...cab, position: 1, layer: 1, slotInLayer: 1, anchor: 'bottom-left' })).toEqual({ position: 25 });
    expect(computeRackPosition({ ...cab, position: 3, layer: 1, slotInLayer: 6, anchor: 'bottom-left' })).toEqual({ position: 6 });
    expect(computeRackPosition({ ...cab, position: 2, layer: 2, slotInLayer: 3, anchor: 'bottom-left' })).toEqual({ position: 6 + 6 + 3 });
  });

  test('a row beyond the bay, a slot beyond the width, or a shelf beyond rows is an error', () => {
    expect(computeRackPosition({ ...cab, position: 1, layer: 2, slotInLayer: 1 }).error).toMatch(/row 2 exceeds the 1 rows of shelf 1/);
    expect(computeRackPosition({ ...cab, position: 2, layer: 1, slotInLayer: 7 }).error).toMatch(/slot 7/);
    expect(computeRackPosition({ ...cab, position: 4, layer: 1, slotInLayer: 1 }).error).toMatch(/shelf 4 exceeds/);
  });

  test('row/col input on a cabinet: bottom anchor flips against the BOTTLE rows, not the shelf count', () => {
    // 3 shelves of 2 rows = 6 bottle rows, 4 across. Row 6 (bottom-anchored)
    // is the top bottle row → position 1..4; row 1 is the very bottom → 21..24.
    const cab2 = { rackType: 'cabinet', rackRows: 3, rackCols: 4, shelfRows: [2, 2, 2] };
    expect(computeRackPosition({ ...cab2, row: 6, col: 1, anchor: 'bottom-left' })).toEqual({ position: 1 });
    expect(computeRackPosition({ ...cab2, row: 1, col: 4, anchor: 'bottom-left' })).toEqual({ position: 24 });
    expect(computeRackPosition({ ...cab2, row: 4, col: 2, anchor: 'bottom-left' })).toEqual({ position: 10 });
    expect(computeRackPosition({ ...cab2, row: 7, col: 1, anchor: 'bottom-left' }).error).toMatch(/row 7 exceeds rackRows 6/);
    // top-left is plain row-major and unaffected
    expect(computeRackPosition({ ...cab2, row: 2, col: 3 })).toEqual({ position: 7 });
  });

  test('an alternating cabinet (6 in front of 5, then 5 in front of 6) maps every layer by its own width', () => {
    // 2 shelves, 6 across: top bay 2 rows (6 + 5), bottom bay 4 rows (6 + 5 + 5 + 6) = 33.
    const alt = { rackType: 'cabinet', rackRows: 2, rackCols: 6, shelfRows: [2, 4], twoDeep: true, alternate: true };
    expect(computeRackPosition({ ...alt, position: 1, layer: 2, slotInLayer: 5 })).toEqual({ position: 11 });
    expect(computeRackPosition({ ...alt, position: 1, layer: 2, slotInLayer: 6 }).error).toMatch(/slot 6 exceeds shelf width 5/);
    expect(computeRackPosition({ ...alt, position: 2, layer: 3, slotInLayer: 1 })).toEqual({ position: 11 + 6 + 5 + 1 });
    expect(computeRackPosition({ ...alt, position: 2, layer: 4, slotInLayer: 6 })).toEqual({ position: 33 });
    // Oeno's bottom anchor: shelf 1 is the bottom bay.
    expect(computeRackPosition({ ...alt, position: 1, layer: 4, slotInLayer: 6, anchor: 'bottom-left' })).toEqual({ position: 33 });
    // Row/col input walks the same rows: bottle row 2 is the narrow back row.
    expect(computeRackPosition({ ...alt, row: 2, col: 5 })).toEqual({ position: 11 });
    expect(computeRackPosition({ ...alt, row: 2, col: 6 }).error).toMatch(/col 6 exceeds row width 5/);
    expect(computeRackPosition({ ...alt, row: 3, col: 1 })).toEqual({ position: 12 });
    // Bottom anchor against the 6 bottle rows; right anchor mirrors within the row's own width.
    expect(computeRackPosition({ ...alt, row: 1, col: 1, anchor: 'bottom-left' })).toEqual({ position: 28 });
    expect(computeRackPosition({ ...alt, row: 5, col: 1, anchor: 'bottom-right' })).toEqual({ position: 11 });
    expect(computeRackPosition({ ...alt, row: 7, col: 1, anchor: 'bottom-left' }).error).toMatch(/row 7 exceeds rackRows 6/);
    // placeBottlesInRack threads the flags from the rack's typeConfig.
    const rack = { type: 'cabinet', rows: 2, cols: 6, typeConfig: { shelfRows: [2, 4], twoDeep: true, alternate: true }, slots: [], maxPosition: 33 };
    const { placements, unplaced } = placeBottlesInRack(rack, [
      { item: { rackPosition: 2, layer: 4, slotInLayer: 6 }, bottleId: 'a', sourceIndex: 0 },
    ], 'top-left');
    expect(unplaced).toEqual([]);
    expect(placements.map(p => [p.bottle, p.position])).toEqual([['a', 33]]);
  });

  test('per-shelf width and pattern: a 4-wide staggered top shelf above a 6-wide honeycomb one', () => {
    const cab5001 = {
      rackType: 'cabinet', rackRows: 2, rackCols: 6, shelfRows: [2, 2],
      shelfCols: [4, 6], shelfAlternate: [false, true], twoDeep: true,
    }; // top bay 4 + 4 = 8, bottom bay 6 + 5 = 11
    expect(computeRackPosition({ ...cab5001, position: 1, layer: 2, slotInLayer: 4 })).toEqual({ position: 8 });
    expect(computeRackPosition({ ...cab5001, position: 1, layer: 1, slotInLayer: 5 }).error).toMatch(/slot 5 exceeds shelf width 4/);
    expect(computeRackPosition({ ...cab5001, position: 2, layer: 1, slotInLayer: 6 })).toEqual({ position: 14 });
    expect(computeRackPosition({ ...cab5001, position: 2, layer: 2, slotInLayer: 5 })).toEqual({ position: 19 });
    expect(computeRackPosition({ ...cab5001, position: 2, layer: 2, slotInLayer: 6 }).error).toMatch(/slot 6 exceeds shelf width 5/);
    expect(computeRackPosition({ ...cab5001, row: 3, col: 6 })).toEqual({ position: 14 });
    // Bottom-right: row 1 is the bottom bay's back row (5 wide, from 14); col 4 mirrored is col 2.
    expect(computeRackPosition({ ...cab5001, row: 1, col: 4, anchor: 'bottom-right' })).toEqual({ position: 16 });
    const rack = { type: 'cabinet', rows: 2, cols: 6, typeConfig: { shelfRows: [2, 2], shelfCols: [4, 6], shelfAlternate: [false, true] }, slots: [], maxPosition: 19 };
    const { placements, unplaced } = placeBottlesInRack(rack, [
      { item: { rackPosition: 1, layer: 1, slotInLayer: 6, }, bottleId: 'a', sourceIndex: 0 },
      { item: { rackPosition: 2, layer: 2, slotInLayer: 5 }, bottleId: 'b', sourceIndex: 1 },
    ], 'top-left');
    expect(unplaced.map((u) => u.reason)).toEqual(['slot 6 exceeds shelf width 4']);
    expect(placements.map(p => [p.bottle, p.position])).toEqual([['b', 19]]);
  });

  test('a shelf with its own depth: a one-deep honeycomb shelf (5 / 4 / 5) under a two-deep one', () => {
    const mixed = {
      rackType: 'cabinet', rackRows: 2, rackCols: 5, shelfRows: [2, 3],
      shelfAlternate: [false, true], twoDeep: true, shelfTwoDeep: [true, false],
    }; // top bay 5 + 5 = 10, bottom bay 5 + 4 + 5 = 14
    expect(computeRackPosition({ ...mixed, position: 2, layer: 3, slotInLayer: 5 })).toEqual({ position: 24 });
    expect(computeRackPosition({ ...mixed, position: 2, layer: 2, slotInLayer: 5 }).error).toMatch(/slot 5 exceeds shelf width 4/);
    // Row/col input walks the same rows.
    expect(computeRackPosition({ ...mixed, row: 5, col: 5 })).toEqual({ position: 24 });
    // Without the list the bottom shelf is two deep as well: its third row holds 4.
    expect(computeRackPosition({ ...mixed, shelfTwoDeep: undefined, position: 2, layer: 3, slotInLayer: 5 }).error).toMatch(/slot 5 exceeds shelf width 4/);
    // placeBottlesInRack threads the list from the rack's typeConfig.
    const rack = {
      type: 'cabinet', rows: 2, cols: 5, slots: [], maxPosition: 24,
      typeConfig: { shelfRows: [2, 3], shelfAlternate: [false, true], twoDeep: true, shelfTwoDeep: [true, false] },
    };
    const { placements, unplaced } = placeBottlesInRack(rack, [
      { item: { rackPosition: 2, layer: 3, slotInLayer: 5 }, bottleId: 'a', sourceIndex: 0 },
    ], 'top-left');
    expect(unplaced).toEqual([]);
    expect(placements.map((p) => [p.bottle, p.position])).toEqual([['a', 24]]);
  });

  test('without layer/slot the bottle takes the bay\'s first cell and overflow fans the rest out', () => {
    expect(computeRackPosition({ ...cab, position: 2 })).toEqual({ position: 7 });
    const rack = { type: 'cabinet', rows: 3, cols: 6, typeConfig: { shelfRows: [1, 3, 2], twoDeep: true }, slots: [], maxPosition: 36 };
    const { placements, unplaced } = placeBottlesInRack(rack, [
      { item: { rackPosition: 2 }, bottleId: 'a', sourceIndex: 0 },
      { item: { rackPosition: 2 }, bottleId: 'b', sourceIndex: 1 },
      { item: { rackPosition: 2, layer: 3, slotInLayer: 6 }, bottleId: 'c', sourceIndex: 2 },
    ], 'top-left');
    expect(unplaced).toEqual([]);
    expect(placements.map(p => [p.bottle, p.position])).toEqual([['a', 7], ['c', 24], ['b', 8]]);
  });
});

// The per-rack configuration an import request carries. Malformed input is
// dropped, never refused: the import then falls back to the dimensions it
// infers from the file.
describe('sanitizeRackConfigs', () => {
  const { sanitizeRackConfigs } = require('./rackImport');
  const RACK_TYPES = ['grid', 'shelf', 'cabinet'];
  const clean = (raw, positionAnchor = 'top-left') => sanitizeRackConfigs(raw, { positionAnchor, rackTypes: RACK_TYPES });

  test('nothing usable in, nothing out', () => {
    expect(clean(undefined)).toEqual({});
    expect(clean('A1')).toEqual({});
    expect(clean({ A: null, B: 'x', C: { rows: 'many', cols: 4 }, D: { rows: 4 } })).toEqual({});
  });

  test('a skipped rack keeps only the flag, whatever else was sent', () => {
    expect(clean({ Cellar: { skip: true, rows: 99, type: 'cabinet' } })).toEqual({ Cellar: { skip: true } });
  });

  test('rows and columns are clamped to 1..20; the type is kept only when the model knows it', () => {
    expect(clean({ A: { rows: 50, cols: '0', type: 'shelf' }, B: { rows: 3, cols: 4, type: 'pyramid' } })).toEqual({
      A: { rows: 20, cols: 1, type: 'shelf' },
      B: { rows: 3, cols: 4 },
    });
  });

  test('shape settings are clamped to the model bounds, and an empty set is left out', () => {
    expect(clean({
      A: { rows: 2, cols: 2, typeConfig: { moduleRows: 99, moduleCols: 0, bottlesPerCell: 25, bottlesPerSection: 40, backCols: -3, junk: 1 } },
      B: { rows: 2, cols: 2, typeConfig: { junk: 1 } },
    })).toEqual({
      A: { rows: 2, cols: 2, typeConfig: { moduleRows: 10, moduleCols: 1, bottlesPerCell: 20, bottlesPerSection: 30, backCols: 0 } },
      B: { rows: 2, cols: 2 },
    });
  });

  test('a cabinet gets one shelf entry per row: extra shelves at the bottom, or at the top for a bottom-anchored file', () => {
    const raw = { Cab: { rows: 4, cols: 6, type: 'cabinet', typeConfig: { shelfRows: [2, 99, 'x'] } } };
    expect(clean(raw).Cab.typeConfig.shelfRows).toEqual([2, 12, 1, 1]);
    expect(clean(raw, 'bottom-left').Cab.typeConfig.shelfRows).toEqual([1, 2, 12, 1]);
    expect(clean(raw, 'bottom-right').Cab.typeConfig.shelfRows).toEqual([1, 2, 12, 1]);
    // More entries than shelves: the list is cut to the shelf count.
    expect(clean({ Cab: { rows: 2, cols: 6, type: 'cabinet', typeConfig: { shelfRows: [3, 3, 3] } } }).Cab.typeConfig.shelfRows).toEqual([3, 3]);
  });

  test('cabinet flags: two-deep and stagger default on, head-to-tail only on a single-depth cabinet, alternate only when asked', () => {
    const flags = (typeConfig) => {
      const { twoDeep, stagger, headToTail, alternate } = clean({ Cab: { rows: 1, cols: 6, type: 'cabinet', typeConfig } }).Cab.typeConfig;
      return { twoDeep, stagger, headToTail, alternate };
    };
    expect(flags({})).toEqual({ twoDeep: true, stagger: true, headToTail: false, alternate: false });
    expect(flags({ headToTail: true })).toEqual({ twoDeep: true, stagger: true, headToTail: false, alternate: false });
    expect(flags({ twoDeep: false, stagger: false, headToTail: true, alternate: true })).toEqual({ twoDeep: false, stagger: false, headToTail: true, alternate: true });
  });

  test('per-shelf lists are fitted to the shelf count when the file has them, and absent otherwise', () => {
    const none = clean({ Cab: { rows: 3, cols: 6, type: 'cabinet', typeConfig: {} } }).Cab.typeConfig;
    expect(none).not.toHaveProperty('shelfCols');
    expect(none).not.toHaveProperty('shelfAlternate');
    expect(none).not.toHaveProperty('shelfSideways');
    expect(none).not.toHaveProperty('shelfTwoDeep');
    const some = clean({ Cab: { rows: 3, cols: 6, type: 'cabinet', typeConfig: { shelfCols: [4], shelfAlternate: [true], shelfSideways: [true], shelfTwoDeep: [false] } } }).Cab.typeConfig;
    expect(some.shelfCols).toHaveLength(3);
    expect(some.shelfAlternate).toHaveLength(3);
    expect(some.shelfSideways).toHaveLength(3);
    expect(some.shelfTwoDeep).toEqual([false, true, true]);
  });

  test('a shelf\'s own depth: a short list grows at the end the shelves grow, and head to tail needs a one-deep shelf', () => {
    const cab = (typeConfig, anchor) => clean({ Cab: { rows: 3, cols: 6, type: 'cabinet', typeConfig } }, anchor).Cab.typeConfig;
    // Bottom-anchored: the file's entries are the bottom shelves.
    expect(cab({ shelfRows: [2, 2], shelfTwoDeep: [false, true] }, 'bottom-left').shelfTwoDeep).toEqual([true, false, true]);
    expect(cab({ shelfRows: [2, 2], twoDeep: false, shelfTwoDeep: [true] }).shelfTwoDeep).toEqual([true, false, false]);
    expect(cab({ shelfRows: [2, 2, 2], shelfTwoDeep: [true, true, false], headToTail: true }).headToTail).toBe(true);
    expect(cab({ shelfRows: [2, 2, 2], twoDeep: false, shelfTwoDeep: [true, true, true], headToTail: true }).headToTail).toBe(false);
  });

  test('disabled positions are whole numbers from 1, each once; none left means no list', () => {
    expect(clean({ A: { rows: 2, cols: 2, disabledPositions: ['3', 3, 0, -1, 'x', 7.9] } }).A.disabledPositions).toEqual([3, 7]);
    expect(clean({ A: { rows: 2, cols: 2, disabledPositions: [0, 'x'] } }).A).toEqual({ rows: 2, cols: 2 });
  });
});
