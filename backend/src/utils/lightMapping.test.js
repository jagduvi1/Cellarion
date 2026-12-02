/**
 * The light map sums (utils/lightMapping): where the LEDs of a place are.
 *
 * WHY THIS TEST EXISTS:
 * A map that puts a place on the wrong LEDs lights the wrong bottle, and the
 * map is stored, so a change in these sums would move the lights of every
 * rack already set up. Pinned here: the spread along a run, reversed runs,
 * that neighbours never share an LED at any density, LEDs for each place
 * (1, 2, 3 or the automatic share), clipping to the strip, the checks a map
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
  test('ten places from LED 3 to LED 53, automatic share: three LEDs each, two or three dark between', () => {
    const run = { output: 0, ledFirst: 3, ledLast: 53, places: row(10) };
    const { step, width } = runGeometry(run);
    expect(step.toFixed(2)).toBe('5.56');
    expect(width).toBe(3);
    const lit = run.places.map((_, i) => range(ledsForEntry(run, i)));
    expect(lit.slice(0, 5)).toEqual(['2-4', '8-10', '13-15', '19-21', '24-26']);
    expect(lit[9]).toBe('52-54');
  });

  test('a run that walks down the strip mirrors one that walks up', () => {
    const up = { output: 0, ledFirst: 67, ledLast: 117, places: row(10) };
    const down = { output: 0, ledFirst: 117, ledLast: 67, places: row(10) };
    const a = up.places.map((_, i) => range(ledsForEntry(up, i)));
    const b = down.places.map((_, i) => range(ledsForEntry(down, i)));
    expect(b[0]).toBe('116-118');
    expect(b[9]).toBe('66-68');
    // The same LEDs are used, at most one LED apart from rounding.
    a.reverse().forEach((r, i) => {
      expect(Math.abs(Number(r.split('-')[0]) - Number(b[i].split('-')[0]))).toBeLessThanOrEqual(1);
    });
  });

  test('neighbours never share an LED, at any density, with the automatic share', () => {
    for (let n = 2; n <= 20; n++) {
      for (let step = 1; step <= 12; step += 0.37) {
        for (const dir of [1, -1]) {
          const span = Math.round(step * (n - 1));
          const run = dir === 1
            ? { output: 0, ledFirst: 5, ledLast: 5 + span, places: row(n) }
            : { output: 0, ledFirst: 5 + span, ledLast: 5, places: row(n) };
          const lit = run.places.map((_, i) => ledsForEntry(run, i)).sort((x, y) => x.first - y.first);
          for (let i = 1; i < lit.length; i++) {
            expect([n, span, dir, lit[i].first > lit[i - 1].first + lit[i - 1].count - 1]).toEqual([n, span, dir, true]);
          }
        }
      }
    }
  });

  test('at least one LED for every place, however sparse the strip', () => {
    const run = { output: 0, ledFirst: 0, ledLast: 9, places: row(10) };
    expect(runGeometry(run).width).toBe(1);
  });

  test('a single place lights three LEDs unless the map says how many', () => {
    const run = { output: 1, ledFirst: 40, ledLast: 40, places: [[7]] };
    expect(ledsForEntry(run, 0)).toEqual({ output: 1, first: 39, count: 3 });
    expect(ledsForEntry(run, 0, 1)).toEqual({ output: 1, first: 40, count: 1 });
    expect(ledsForEntry(run, 0, 2)).toEqual({ output: 1, first: 40, count: 2 });
  });
});

describe('LEDs for each place', () => {
  // A row of seven places with three LEDs between neighbours, as on a strip
  // of 30 LEDs a metre behind 75 mm bottles.
  const run = { output: 0, ledFirst: 125, ledLast: 143, places: row(7) };

  test.each([
    [1, ['125-125', '128-128', '131-131', '134-134', '137-137', '140-140', '143-143']],
    [2, ['125-126', '128-129', '131-132', '134-135', '137-138', '140-141', '143-144']],
    [3, ['124-126', '127-129', '130-132', '133-135', '136-138', '139-141', '142-144']],
  ])('%i LED(s) for each place, centred on the place', (ledsPerPlace, expected) => {
    expect(run.places.map((_, i) => range(ledsForEntry(run, i, ledsPerPlace)))).toEqual(expected);
  });

  test('null is the automatic share: 60 % of the step, at least one', () => {
    expect(runGeometry(run, null).width).toBe(2);
    expect(runGeometry({ ...run, ledLast: 131 }, null).width).toBe(1);
  });

  test('the map\'s own ledsPerPlace decides in ledsForPlace', () => {
    expect(ledsForPlace({ runs: [run], ledsPerPlace: 1 }, 2)).toEqual({ output: 0, first: 128, count: 1, behind: false });
    expect(ledsForPlace({ runs: [run], ledsPerPlace: 3 }, 2)).toEqual({ output: 0, first: 127, count: 3, behind: false });
    expect(ledsForPlace({ runs: [run], ledsPerPlace: null }, 2)).toEqual({ output: 0, first: 128, count: 2, behind: false });
    expect(ledsForPlace({ runs: [run] }, 2)).toEqual({ output: 0, first: 128, count: 2, behind: false });
  });

  test('more LEDs for each place than lie between two places is refused: neighbours would share one', () => {
    const tight = { output: 0, ledFirst: 0, ledLast: 12, places: row(7) };
    expect(validateMap({ runs: [tight], ledsPerPlace: 1 })).toEqual([]);
    expect(validateMap({ runs: [tight], ledsPerPlace: 2 })).toEqual([]);
    expect(validateMap({ runs: [tight], ledsPerPlace: 3 })).toEqual([expect.objectContaining({ code: 'too_wide', run: 0, count: 3 })]);
    // Three for each place on a step of three: neighbours touch, never share.
    expect(validateMap({ runs: [run], ledsPerPlace: 3 })).toEqual([]);
    expect(validateMap({ runs: [tight], ledsPerPlace: 4 }).map((p) => p.code)).toContain('leds_per_place');
  });

  test.each([1, 2, 3])('with %i LED(s) for each place, neighbours never share an LED wherever the check lets it through', (ledsPerPlace) => {
    for (let n = 2; n <= 12; n++) {
      for (let span = n - 1; span <= 6 * (n - 1); span++) {
        const map = { runs: [{ output: 0, ledFirst: 10, ledLast: 10 + span, places: row(n) }], ledsPerPlace };
        if (validateMap(map).length) continue;
        const lit = map.runs[0].places.map((_, i) => ledsForEntry(map.runs[0], i, ledsPerPlace));
        for (let i = 1; i < lit.length; i++) {
          expect([n, span, lit[i].first > lit[i - 1].first + lit[i - 1].count - 1]).toEqual([n, span, true]);
        }
      }
    }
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
    expect(ledsForPlace(map, 1)).toEqual({ output: 0, first: 0, count: 3, behind: false });
    expect(ledsForPlace(map, 3).first).toBe(ledsForEntry(map.runs[0], 2).first - 1);
    expect(ledsForPlace(map, 21).behind).toBe(true);
    expect({ ...ledsForPlace(map, 21), behind: false }).toEqual(ledsForPlace(map, 11));
    expect(ledsForPlace(map, 99)).toBeNull();
    // The strip ends at LED 52: the last place loses the LEDs past the end.
    const clipped = ledsForPlace(map, 10, [52]);
    expect(clipped.first + clipped.count).toBe(52);
    // Nothing of the place is on the strip.
    expect(ledsForPlace(map, 11, [50])).toBeNull();
  });

  test('a place before LED 0 is cut, never negative', () => {
    const map = { runs: [{ output: 0, ledFirst: 0, ledLast: 50, places: row(10) }] };
    expect(ledsForPlace(map, 1)).toEqual({ output: 0, first: 0, count: 2, behind: false });
  });

  test('with no strip reported, the protocol\'s last LED is the end: every place a map saves is a range a frame may carry', () => {
    const asFrame = (leds) => validateFrame({ ttl: 60, layers: [{ color: 'FFFFFF', leds: [[leds.output, leds.first, leds.count]] }] });
    // "Automatic" on a row from LED 0 to the protocol's last: the share is
    // 1,228 LEDs, so the last place would run to LED 2,661.
    const auto = { runs: [{ output: 0, ledFirst: 0, ledLast: LIMITS.leds - 1, places: row(2) }], ledsPerPlace: null, nudges: [] };
    expect(validateMap(auto)).toEqual([]);
    const last = ledsForPlace(auto, 2);
    expect(last.first + last.count).toBe(LIMITS.leds);
    expect(asFrame(last)).toEqual([]);
    expect(asFrame(ledsForPlace(auto, 1))).toEqual([]);

    // A nudge that moves the last LED past the end: nothing of the place is left.
    const nudged = { runs: [{ output: 7, ledFirst: 0, ledLast: LIMITS.leds - 1, places: row(2) }], ledsPerPlace: 1, nudges: [{ place: 2, by: 20 }] };
    expect(validateMap(nudged)).toEqual([]);
    expect(ledsForPlace(nudged, 2)).toBeNull();
    // Three LEDs around the last one: the one past the end is cut.
    expect(ledsForPlace({ ...nudged, ledsPerPlace: 3, nudges: [] }, 2)).toEqual({ output: 7, first: LIMITS.leds - 2, count: 2, behind: false });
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
