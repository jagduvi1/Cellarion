/**
 * The light map sums (utils/lightMapping): where the LEDs of a place are.
 *
 * WHY THIS TEST EXISTS:
 * A map that puts a place on the wrong LEDs lights the wrong bottle, and the
 * map is stored, so a change in these sums would move the lights of every
 * rack already set up. Pinned here: the cells along a run (ends exact, border LEDs shared), reversed runs,
 * LEDs for each place (1 to 4, or the whole cell), clipping to the strip, the checks a map
 * must pass before it is saved, and the guess of the other rows from a few
 * marked ones.
 */
const {
  runGeometry, ledsForEntry, ledsForPlace, validateMap, suggestRows, gridPlaces, indexPlaces,
} = require('./lightMapping');
const { LIMITS, validateFrame } = require('./lightFrames');

const row = (n, from = 1) => Array.from({ length: n }, (_, i) => [from + i]);
const range = (l) => `${l.first}-${l.first + l.count - 1}`;

describe('the spread along a run', () => {
  test('ledFirst and ledLast are the outer LEDs: six places on 0 to 18 take 0-3, 3-6, 6-9 and so on, sharing the border LED', () => {
    const run = { output: 0, ledFirst: 0, ledLast: 18, places: row(6) };
    expect(runGeometry(run).step).toBe(3);
    expect(run.places.map((_, i) => range(ledsForEntry(run, i)))).toEqual(['0-3', '3-6', '6-9', '9-12', '12-15', '15-18']);
  });

  test('a row of 18 LEDs for six places, walking down: the borders are rounded, the ends are exact', () => {
    const run = { output: 0, ledFirst: 269, ledLast: 252, places: row(6) };
    expect(run.places.map((_, i) => range(ledsForEntry(run, i)))).toEqual(['266-269', '263-266', '260-263', '258-260', '255-258', '252-255']);
  });

  test('a border halfway between two LEDs goes the same way along the row, whichever way the row runs', () => {
    const up = { output: 0, ledFirst: 100, ledLast: 117, places: row(6) };
    const down = { output: 0, ledFirst: 117, ledLast: 100, places: row(6) };
    const offsets = (run) => run.places.map((_, i) => {
      const cell = ledsForEntry(run, i);
      return run.ledLast > run.ledFirst ? [cell.first - run.ledFirst, cell.first + cell.count - 1 - run.ledFirst]
        : [run.ledFirst - (cell.first + cell.count - 1), run.ledFirst - cell.first];
    });
    expect(offsets(up)).toEqual([[0, 3], [3, 6], [6, 9], [9, 11], [11, 14], [14, 17]]);
    expect(offsets(down)).toEqual(offsets(up));
  });

  test('a run that walks down the strip mirrors one that walks up', () => {
    const up = { output: 0, ledFirst: 67, ledLast: 117, places: row(10) };
    const down = { output: 0, ledFirst: 117, ledLast: 67, places: row(10) };
    const a = up.places.map((_, i) => range(ledsForEntry(up, i)));
    const b = down.places.map((_, i) => range(ledsForEntry(down, i)));
    expect(b[0]).toBe('112-117');
    expect(b[9]).toBe('67-72');
    expect(b).toEqual([...a].reverse());
  });

  test('the cells fill the row from its first LED to its last, neighbours sharing only the border LED', () => {
    for (let n = 1; n <= 20; n++) {
      for (let span = Math.max(1, n); span <= 8 * n; span += 3) {
        for (const dir of [1, -1]) {
          const run = dir === 1
            ? { output: 0, ledFirst: 5, ledLast: 5 + span, places: row(n) }
            : { output: 0, ledFirst: 5 + span, ledLast: 5, places: row(n) };
          const lit = run.places.map((_, i) => ledsForEntry(run, i)).sort((x, y) => x.first - y.first);
          const ends = (l) => l.first + l.count - 1;
          expect([n, span, dir, lit[0].first, ends(lit[n - 1])]).toEqual([n, span, dir, 5, 5 + span]);
          for (let i = 1; i < n; i++) expect([n, span, dir, lit[i].first]).toEqual([n, span, dir, ends(lit[i - 1])]);
        }
      }
    }
  });

  test('a single place takes the whole row', () => {
    const run = { output: 1, ledFirst: 40, ledLast: 42, places: [[7]] };
    expect(ledsForEntry(run, 0)).toEqual({ output: 1, first: 40, count: 3 });
    expect(ledsForEntry(run, 0, 1)).toEqual({ output: 1, first: 41, count: 1 });
    expect(ledsForEntry(run, 0, 2)).toEqual({ output: 1, first: 40, count: 2 });
    expect(ledsForEntry({ ...run, ledLast: 40 }, 0)).toEqual({ output: 1, first: 40, count: 1 });
  });
});

describe('LEDs for each place', () => {
  // Six places on 125 to 143: cells of four LEDs, 125-128, 128-131 and so on.
  const run = { output: 0, ledFirst: 125, ledLast: 143, places: row(6) };

  test.each([
    [1, ['126-126', '129-129', '132-132', '135-135', '138-138', '141-141']],
    [2, ['126-127', '129-130', '132-133', '135-136', '138-139', '141-142']],
    [3, ['125-127', '128-130', '131-133', '134-136', '137-139', '140-142']],
    [4, ['125-128', '128-131', '131-134', '134-137', '137-140', '140-143']],
    [null, ['125-128', '128-131', '131-134', '134-137', '137-140', '140-143']],
  ])('%s LED(s) for each place, centred in its cell', (ledsPerPlace, expected) => {
    expect(run.places.map((_, i) => range(ledsForEntry(run, i, ledsPerPlace)))).toEqual(expected);
  });

  test('more LEDs than the cell holds reach into the neighbours, centred on the cell', () => {
    const tight = { output: 0, ledFirst: 0, ledLast: 3, places: row(3) };
    expect(tight.places.map((_, i) => ledsForEntry(tight, i, 4))).toEqual([
      { output: 0, first: -1, count: 4 }, { output: 0, first: 0, count: 4 }, { output: 0, first: 1, count: 4 },
    ]);
  });

  test('a nudge moves a place (by) and widens or narrows its window (size), on top of the map\'s ledsPerPlace', () => {
    const base = { runs: [run], ledsPerPlace: 2, nudges: [] };
    expect(ledsForPlace(base, 2)).toEqual({ output: 0, first: 129, count: 2, behind: false });
    const at = (nudge) => ledsForPlace({ ...base, nudges: [{ place: 2, ...nudge }] }, 2);
    expect(at({ by: 0, size: 1 })).toEqual({ output: 0, first: 128, count: 3, behind: false });
    expect(at({ by: 1, size: 1 })).toEqual({ output: 0, first: 129, count: 3, behind: false });
    expect(at({ by: 0, size: -1 })).toEqual({ output: 0, first: 129, count: 1, behind: false });
    // Never fewer than one LED.
    expect(at({ by: 0, size: -3 }).count).toBe(1);
    // Automatic: the size is added to the whole cell (128-131).
    expect(ledsForPlace({ runs: [run], ledsPerPlace: null, nudges: [{ place: 2, by: 0, size: -2 }] }, 2))
      .toEqual({ output: 0, first: 129, count: 2, behind: false });
    // Other places are left alone.
    expect(ledsForPlace({ ...base, nudges: [{ place: 2, by: 3, size: 2 }] }, 3)).toEqual(ledsForPlace(base, 3));
  });

  test('a place never lights past the first or last LED of its row, however wide or nudged', () => {
    const at = (map, place) => ledsForPlace({ runs: [run], ...map }, place);
    // Place 1 is 125-128: five LEDs centred there would start at 124.
    expect(at({ ledsPerPlace: 4, nudges: [{ place: 1, by: 0, size: 1 }] }, 1)).toEqual({ output: 0, first: 125, count: 4, behind: false });
    // Nudged off the row's end: cut at LED 143, and nothing left once wholly past it.
    expect(at({ ledsPerPlace: 3, nudges: [{ place: 6, by: 3 }] }, 6)).toEqual({ output: 0, first: 143, count: 1, behind: false });
    expect(at({ ledsPerPlace: 3, nudges: [{ place: 6, by: 10 }] }, 6)).toBeNull();
    // The other way: the row's first LED, walking down.
    const down = { runs: [{ output: 0, ledFirst: 143, ledLast: 125, places: row(6) }], ledsPerPlace: 4, nudges: [{ place: 1, by: 2 }] };
    expect(ledsForPlace(down, 1)).toEqual({ output: 0, first: 142, count: 2, behind: false });
  });

  test('the map\'s own ledsPerPlace decides in ledsForPlace', () => {
    expect(ledsForPlace({ runs: [run], ledsPerPlace: 1 }, 2)).toEqual({ output: 0, first: 129, count: 1, behind: false });
    expect(ledsForPlace({ runs: [run], ledsPerPlace: 3 }, 2)).toEqual({ output: 0, first: 128, count: 3, behind: false });
    expect(ledsForPlace({ runs: [run], ledsPerPlace: null }, 2)).toEqual({ output: 0, first: 128, count: 4, behind: false });
    expect(ledsForPlace({ runs: [run] }, 2)).toEqual({ output: 0, first: 128, count: 4, behind: false });
  });

  test('any number of LEDs is fine as long as each place has one: a row with fewer LEDs than places is refused', () => {
    const tight = { output: 0, ledFirst: 0, ledLast: 6, places: row(6) };
    for (const ledsPerPlace of [1, 2, 3, 4, null]) expect(validateMap({ runs: [tight], ledsPerPlace })).toEqual([]);
    expect(validateMap({ runs: [tight], ledsPerPlace: 5 }).map((p) => p.code)).toContain('leds_per_place');
    expect(validateMap({ runs: [{ ...tight, ledLast: 3 }] }).map((p) => p.code)).toEqual(['too_dense']);
  });

  test('a snake whose turns are one LED apart is fine: rows meet at the bend without sharing an LED', () => {
    const rows = [
      { output: 0, ledFirst: 269, ledLast: 252, places: row(6) },
      { output: 0, ledFirst: 234, ledLast: 251, places: row(6, 7) },
      { output: 0, ledFirst: 233, ledLast: 216, places: row(6, 13) },
    ];
    for (const ledsPerPlace of [1, 2, 3, 4, null]) expect(validateMap({ runs: rows, ledsPerPlace })).toEqual([]);
  });
});

describe('ledsForPlace', () => {
  test('nudges, clipping, places behind, unknown places', () => {
    const map = {
      runs: [
        { output: 0, ledFirst: 1, ledLast: 51, places: row(10) },
        { output: 0, ledFirst: 100, ledLast: 60, places: [[11, 21], [12, 22], [13, 23]] },
      ],
      nudges: [{ place: 3, by: -1 }],
    };
    expect(ledsForPlace(map, 1)).toEqual({ output: 0, first: 1, count: 6, behind: false });
    expect(ledsForPlace(map, 3).first).toBe(ledsForEntry(map.runs[0], 2).first - 1);
    expect(ledsForPlace(map, 21).behind).toBe(true);
    expect({ ...ledsForPlace(map, 21), behind: false }).toEqual(ledsForPlace(map, 11));
    expect(ledsForPlace(map, 99)).toBeNull();
    // The strip ends at LED 49: the last place loses the LEDs past the end.
    const clipped = ledsForPlace(map, 10, [49]);
    expect(clipped.first + clipped.count).toBe(49);
    // Nothing of the place is on the strip.
    expect(ledsForPlace(map, 11, [50])).toBeNull();
  });

  test('a place before LED 0 is cut, never negative', () => {
    const map = { runs: [{ output: 0, ledFirst: 0, ledLast: 50, places: row(10) }], nudges: [{ place: 1, by: -3 }] };
    expect(ledsForPlace(map, 1)).toEqual({ output: 0, first: 0, count: 3, behind: false });
  });

  test('with no strip reported, the protocol\'s last LED is the end: every place a map saves is a range a frame may carry', () => {
    const asFrame = (leds) => validateFrame({ ttl: 60, layers: [{ color: 'FFFFFF', leds: [[leds.output, leds.first, leds.count]] }] });
    // The whole cell of a long row: the last place runs to the protocol's last LED.
    const auto = { runs: [{ output: 0, ledFirst: 0, ledLast: LIMITS.leds - 1, places: row(2) }], ledsPerPlace: null, nudges: [] };
    expect(validateMap(auto)).toEqual([]);
    const last = ledsForPlace(auto, 2);
    expect(last.first + last.count).toBe(LIMITS.leds);
    expect(asFrame(last)).toEqual([]);
    expect(asFrame(ledsForPlace(auto, 1))).toEqual([]);

    // A nudge that moves the last LED past the end: nothing of the place is left.
    const nudged = { runs: [{ output: 7, ledFirst: LIMITS.leds - 1, ledLast: LIMITS.leds - 1, places: row(1) }], ledsPerPlace: 1, nudges: [{ place: 1, by: 20 }] };
    expect(validateMap(nudged)).toEqual([]);
    expect(ledsForPlace(nudged, 1)).toBeNull();
    // Three LEDs for a cell of one: the row has only the one.
    expect(ledsForPlace({ ...nudged, ledsPerPlace: 3, nudges: [] }, 1)).toEqual({ output: 7, first: LIMITS.leds - 1, count: 1, behind: false });
    // A reported strip still ends where it ends.
    expect(ledsForPlace(auto, 2, [300])).toBeNull();
  });

  test('indexPlaces keeps the first mention of a place', () => {
    const index = indexPlaces({ runs: [{ output: 0, ledFirst: 0, ledLast: 9, places: [[1], [2, 5]] }] });
    expect(index.get(5)).toEqual({ run: 0, entry: 1, depth: 1 });
  });
});

describe('validateMap', () => {
  test('accepts a sound snake', () => {
    const map = {
      runs: [
        { output: 0, ledFirst: 3, ledLast: 53, places: gridPlaces(1, 10) },
        { output: 0, ledFirst: 117, ledLast: 67, places: gridPlaces(2, 10) },
      ],
      ledsPerPlace: null,
      nudges: [{ place: 14, by: -1 }],
    };
    expect(validateMap(map, { ledCounts: [300], maxPlace: 20 })).toEqual([]);
  });

  test('names what is wrong, with a code and the run it is about', () => {
    const has = (map, opts, code, text, fields = {}) => {
      const problems = validateMap(map, opts);
      const found = problems.find((p) => p.code === code);
      expect([code, found && found.text.includes(text)]).toEqual([code, true]);
      expect(found).toMatchObject(fields);
    };
    has({ runs: [] }, {}, 'no_runs', 'no runs');
    has({ runs: [{ output: 9, ledFirst: 0, ledLast: 9, places: row(2) }] }, {}, 'output', 'output', { run: 0 });
    has({ runs: [{ output: 0, ledFirst: -1, ledLast: 9, places: row(2) }] }, {}, 'led_numbers', 'LED numbers');
    has({ runs: [{ output: 0, ledFirst: 0, ledLast: 9, places: [] }] }, {}, 'no_places', 'no places');
    has({ runs: [{ output: 0, ledFirst: 0, ledLast: 9, places: [[1], []] }] }, {}, 'empty_entry', 'empty');
    has({ runs: [{ output: 0, ledFirst: 0, ledLast: 9, places: [[1], [1]] }] }, {}, 'place_twice', 'twice', { place: 1 });
    has({ runs: [{ output: 0, ledFirst: 0, ledLast: 9, places: row(2) }] }, { maxPlace: 1 }, 'no_such_place', 'no place 2', { place: 2 });
    has({ runs: [{ output: 0, ledFirst: 0, ledLast: 300, places: row(2) }] }, { ledCounts: [300] }, 'past_strip', '300 LEDs', { run: 0, leds: 300 });
    has({ runs: [{ output: 0, ledFirst: 0, ledLast: 4, places: row(10) }] }, {}, 'too_dense', 'fewer than one LED');
    has({ runs: [{ output: 0, ledFirst: 5, ledLast: 5, places: row(2) }] }, {}, 'same_led', 'same LED');
    has({ runs: [{ output: 0, ledFirst: 0, ledLast: 50, places: row(10) }], ledsPerPlace: 0.6 }, {}, 'leds_per_place', 'ledsPerPlace');
    has({ runs: [{ output: 0, ledFirst: 0, ledLast: 50, places: row(10) }], nudges: [{ place: 44, by: 1 }] }, {}, 'nudge_not_in_map', 'not in the map');
    has({ runs: [{ output: 0, ledFirst: 0, ledLast: 50, places: row(10) }], nudges: [{ place: 4, by: 99 }] }, {}, 'nudge_range', 'within');
    has({ runs: [{ output: 0, ledFirst: 0, ledLast: 50, places: row(10) }], nudges: [{ place: 4, by: 0, size: 4 }] }, {}, 'nudge_size_range', 'within');
  });

  test('a strip that has not reported its length is not checked against one', () => {
    expect(validateMap({ runs: [{ output: 0, ledFirst: 0, ledLast: 1900, places: row(10) }] })).toEqual([]);
  });

  test('two runs may not light the same LEDs, unless one shares', () => {
    const runs = [
      { output: 0, ledFirst: 0, ledLast: 50, places: row(10) },
      { output: 0, ledFirst: 45, ledLast: 95, places: row(10, 11) },
    ];
    expect(validateMap({ runs })).toEqual([expect.objectContaining({ code: 'overlap', run: 0, other: 1 })]);
    expect(validateMap({ runs: [runs[0], { ...runs[1], shares: true }] })).toEqual([]);
    expect(validateMap({ runs: [runs[0], { ...runs[1], output: 1 }] })).toEqual([]);
  });
});

describe('suggestRows', () => {
  test('fills a snake from rows 1 and 2', () => {
    const { rows, alternates, warnings } = suggestRows([
      { row: 1, ledFirst: 3, ledLast: 53 },
      { row: 2, ledFirst: 117, ledLast: 67 },
    ], 4);
    expect(alternates).toBe(true);
    expect(warnings).toEqual([]);
    expect(rows[2]).toEqual({ row: 3, ledFirst: 131, ledLast: 181, marked: false });
    expect(rows[3]).toEqual({ row: 4, ledFirst: 245, ledLast: 195, marked: false });
    expect(rows[0].marked).toBe(true);
  });

  test('keeps the direction for pieces with return wires', () => {
    const { rows, alternates } = suggestRows([
      { row: 1, ledFirst: 0, ledLast: 50 },
      { row: 2, ledFirst: 60, ledLast: 110 },
    ], 3);
    expect(alternates).toBe(false);
    expect(rows[2]).toEqual({ row: 3, ledFirst: 120, ledLast: 170, marked: false });
  });

  test('spreads the drift when the last row is marked', () => {
    // Rows are 64 LEDs apart by rows 1 and 2, but the last row (6) sits 8 LEDs
    // further along than that predicts: bends that are a little longer.
    const { rows, warnings } = suggestRows([
      { row: 1, ledFirst: 3, ledLast: 53 },
      { row: 2, ledFirst: 117, ledLast: 67 },
      { row: 6, ledFirst: 381, ledLast: 331 },
    ], 6);
    expect(warnings).toEqual([]);
    expect(rows[5]).toEqual({ row: 6, ledFirst: 381, ledLast: 331, marked: true });
    // Row 3 would be 131 without the correction; the drift is 8 over rows 2..6,
    // so row 3 takes a quarter of it, row 4 half, row 5 three quarters.
    expect(rows[2].ledFirst).toBe(133);
    expect(rows[3].ledLast).toBe(199);
    expect(rows[4].ledFirst).toBe(265);
  });

  test('a strip that snakes up from the bottom, with bends that are not alike', () => {
    // Seven rows of seven places, place 1 top left; the strip starts behind
    // the bottom row and turns at the end of each row, two LEDs round one
    // side and one round the other.
    const { rows, alternates, warnings } = suggestRows([
      { row: 1, ledFirst: 125, ledLast: 143 },
      { row: 2, ledFirst: 122, ledLast: 104 },
      { row: 7, ledFirst: 1, ledLast: 19 },
    ], 7);
    expect(alternates).toBe(true);
    expect(warnings).toEqual([]);
    expect(rows.map((r) => [r.row, r.ledFirst, r.ledLast])).toEqual([
      [1, 125, 143], [2, 122, 104], [3, 83, 101], [4, 81, 63], [5, 42, 60], [6, 40, 22], [7, 1, 19],
    ]);
  });

  test('warns, with a code, when the last row runs the unexpected way', () => {
    const { warnings } = suggestRows([
      { row: 1, ledFirst: 3, ledLast: 53 },
      { row: 2, ledFirst: 117, ledLast: 67 },
      { row: 4, ledFirst: 195, ledLast: 245 },
    ], 4);
    expect(warnings).toEqual([expect.objectContaining({ code: 'last_row_direction', row: 4 })]);
  });

  test('warns when a guessed row would start before the first LED', () => {
    const { warnings } = suggestRows([
      { row: 1, ledFirst: 40, ledLast: 58 },
      { row: 2, ledFirst: 37, ledLast: 19 },
    ], 4);
    expect(warnings.map((w) => w.code)).toEqual(['before_first_led']);
  });

  test('needs rows 1 and 2', () => {
    expect(() => suggestRows([{ row: 1, ledFirst: 0, ledLast: 9 }], 3)).toThrow(/Rows 1 and 2/);
  });
});

test('gridPlaces numbers a grid row by row', () => {
  expect(gridPlaces(2, 3)).toEqual([[4], [5], [6]]);
});
