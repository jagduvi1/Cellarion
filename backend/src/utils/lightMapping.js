/**
 * Cellar lights: which LEDs sit behind which place of a rack (a light map,
 * models/RackLightMap), and the sums that turn a place into LEDs.
 *
 * A light map is a list of RUNS. A run is a stretch of one output (strip)
 * that passes behind a line of places:
 *
 *   { output, ledFirst, ledLast, places: [[1], [2], …], shares? }
 *
 * ledFirst and ledLast are the outer LEDs of the row: the first LED of the
 * first entry of `places` and the last LED of the last. The span between them
 * is cut into one cell for each entry, evenly; a cell runs from one border
 * to the next, both LEDs included, and the LED on a border belongs to both
 * neighbours. A border halfway between two LEDs goes to the one further from
 * ledFirst, so a row looks the same whichever way it runs. A run that walks
 * down the strip (a snake's return row) has
 * ledFirst > ledLast; nothing else marks its direction.
 *
 * An entry of `places` is a list because places can share LEDs (the front
 * and the back bottle of a two-deep shelf). The second and later places of
 * an entry are "behind".
 *
 * How many LEDs light behind one place is the map's `ledsPerPlace`: 1 to 4,
 * centred in the place's cell; null lights the whole cell. A nudge moves one
 * place along the strip (`by`) and/or makes its window wider or narrower
 * (`size`, in LEDs): the window may then reach into a neighbour's LEDs, but
 * never past the run's own ledFirst and ledLast, nor past the strip.
 *
 * Pure functions, no I/O. These sums run on the server only: the set-up
 * screen sends its draft and asks the server to light a place
 * (services/lightMapOps), so there is no second copy in the browser to drift
 * apart.
 */
const { LIMITS } = require('./lightFrames');

const LEDS_PER_PLACE = Object.freeze([1, 2, 3, 4]);
const MAX_OUTPUTS = LIMITS.outputs;
const MAX_NUDGE = 20;
const MAX_SIZE_NUDGE = 3;

const isLedsPerPlace = (v) => v === null || v === undefined || LEDS_PER_PLACE.includes(v);

/** The number of places of a run, its signed span and the LEDs between two borders. */
function runGeometry(run) {
  const n = run.places.length;
  const span = run.ledLast - run.ledFirst;
  return { n, span, step: Math.abs(span) / n };
}

/** The cell of entry `i`: its lowest and highest LED, borders included. */
function cellOf(run, i) {
  const { n, span } = runGeometry(run);
  const dir = Math.sign(span);
  const reach = Math.abs(span);
  const a = run.ledFirst + dir * Math.round((reach * i) / n);
  const b = run.ledFirst + dir * Math.round((reach * (i + 1)) / n);
  return { low: Math.min(a, b), high: Math.max(a, b) };
}

/** The LEDs entry `i` of a run lights: { output, first, count }. */
function ledsForEntry(run, i, ledsPerPlace = null, nudge = 0, widen = 0) {
  const { low, high } = cellOf(run, i);
  const size = high - low + 1;
  const count = Math.max(1, (ledsPerPlace || size) + widen);
  return { output: run.output, first: low + Math.floor((size - count) / 2) + nudge, count };
}

/** place → { run, entry, depth } for every place a map names. */
function indexPlaces(map) {
  const index = new Map();
  map.runs.forEach((run, r) => {
    run.places.forEach((entry, e) => {
      entry.forEach((place, depth) => {
        if (!index.has(place)) index.set(place, { run: r, entry: e, depth });
      });
    });
  });
  return index;
}

/**
 * The LEDs behind one place, clipped to the strip:
 * { output, first, count, behind } or null when the map does not name the
 * place or nothing of it is on the strip. `ledCounts[output]` is the length
 * of each strip as the device reported it; without it the protocol's limit
 * (utils/lightFrames LIMITS.leds) is the end. So whatever a stored map says
 * (the automatic share on a long row, a nudge past the last LED), a place is
 * always a range a frame may carry.
 */
function ledsForPlace(map, place, ledCounts = null, index = null) {
  const at = (index || indexPlaces(map)).get(place);
  if (!at) return null;
  const run = map.runs[at.run];
  const nudge = (map.nudges || []).find((n) => n.place === place);
  let { output, first, count } = ledsForEntry(run, at.entry, map.ledsPerPlace ?? null, nudge ? nudge.by : 0, nudge ? nudge.size || 0 : 0);
  // Whatever the window, the nudge or the width say, a place stays within its
  // own row: the LEDs past ledFirst and ledLast belong to the next row.
  const row = runExtent(run);
  const last = Math.min(first + count - 1, row.high);
  first = Math.max(first, row.low);
  count = last - first + 1;
  if (first < 0) { count += first; first = 0; }
  const reported = ledCounts && Number.isInteger(ledCounts[output]) ? ledCounts[output] : null;
  const limit = reported === null ? LIMITS.leds : Math.min(reported, LIMITS.leds);
  if (first + count > limit) count = limit - first;
  if (count <= 0) return null;
  return { output, first, count, behind: at.depth > 0 };
}

/** The lowest and highest LED a run can light: its two outer LEDs. */
function runExtent(run) {
  return { low: Math.min(run.ledFirst, run.ledLast), high: Math.max(run.ledFirst, run.ledLast) };
}

const isIndex = (v) => Number.isInteger(v) && v >= 0;

/**
 * Check a map before it is saved or lit. Returns a list of problems, empty
 * when the map is sound. Each problem is { code, text, … }: `text` in English
 * for logs and developers, `code` and the fields (`run` and `other` are run
 * indexes, `leds` a strip length, `place` a place) for a caller that words it
 * for a person (services/lightMapOps). `ledCounts[output]` as in
 * ledsForPlace; `maxPlace` is the rack's highest place number when known.
 */
function validateMap(map, { ledCounts = null, maxPlace = null } = {}) {
  const problems = [];
  const add = (code, text, fields = {}) => problems.push({ code, text, ...fields });
  if (!map || !Array.isArray(map.runs) || map.runs.length === 0) return [{ code: 'no_runs', text: 'The map has no runs' }];
  const ledsPerPlace = map.ledsPerPlace ?? null;
  if (!isLedsPerPlace(ledsPerPlace)) add('leds_per_place', `ledsPerPlace must be ${LEDS_PER_PLACE.join(', ')} or null`);

  const seen = new Set();
  map.runs.forEach((run, r) => {
    const label = `Run ${r + 1}`;
    if (!isIndex(run.output) || run.output >= MAX_OUTPUTS) { add('output', `${label}: output must be 0 to ${MAX_OUTPUTS - 1}`, { run: r }); return; }
    if (!isIndex(run.ledFirst) || !isIndex(run.ledLast)) { add('led_numbers', `${label}: ledFirst and ledLast must be LED numbers`, { run: r }); return; }
    if (!Array.isArray(run.places) || run.places.length === 0) { add('no_places', `${label}: no places`, { run: r }); return; }
    for (const entry of run.places) {
      if (!Array.isArray(entry) || entry.length === 0) { add('empty_entry', `${label}: an entry of places is empty`, { run: r }); return; }
      for (const place of entry) {
        if (!Number.isInteger(place) || place < 1) { add('not_place', `${label}: ${place} is not a place number`, { run: r }); return; }
        if (maxPlace !== null && place > maxPlace) add('no_such_place', `${label}: the rack has no place ${place}`, { run: r, place });
        if (seen.has(place)) add('place_twice', `Place ${place} is in the map twice`, { run: r, place });
        seen.add(place);
      }
    }
    const limit = ledCounts && Number.isInteger(ledCounts[run.output]) ? ledCounts[run.output] : null;
    if (limit !== null && (run.ledFirst >= limit || run.ledLast >= limit)) {
      add('past_strip', `${label}: the strip on output ${run.output} has ${limit} LEDs`, { run: r, output: run.output, leds: limit });
    }
    const { n, step } = runGeometry(run);
    if (n > 1 && run.ledFirst === run.ledLast) add('same_led', `${label}: the first and the last place are on the same LED`, { run: r });
    else if (n > 1 && step < 1) add('too_dense', `${label}: ${n} places on ${Math.abs(run.ledLast - run.ledFirst) + 1} LEDs, fewer than one LED for each place`, { run: r });
  });

  // Two runs on one output may not light the same LEDs, unless one says it
  // shares (the upper layer of a double-height row lies in the valleys of
  // the row below).
  if (problems.length === 0) {
    const extents = map.runs.map((run) => ({ run, ...runExtent(run) }));
    for (let a = 0; a < extents.length; a++) {
      for (let b = a + 1; b < extents.length; b++) {
        const x = extents[a]; const y = extents[b];
        if (x.run.output !== y.run.output || x.run.shares || y.run.shares) continue;
        if (x.low <= y.high && y.low <= x.high) {
          add('overlap', `Run ${a + 1} and run ${b + 1} use the same LEDs (${Math.max(x.low, y.low)} to ${Math.min(x.high, y.high)})`, { run: a, other: b });
        }
      }
    }
  }

  for (const nudge of map.nudges || []) {
    if (!seen.has(nudge.place)) add('nudge_not_in_map', `Nudge for place ${nudge.place}, which is not in the map`, { place: nudge.place });
    if (!Number.isInteger(nudge.by) || Math.abs(nudge.by) > MAX_NUDGE) add('nudge_range', `Nudge for place ${nudge.place} must be a whole number within ±${MAX_NUDGE}`, { place: nudge.place });
    if (nudge.size !== undefined && (!Number.isInteger(nudge.size) || Math.abs(nudge.size) > MAX_SIZE_NUDGE)) add('nudge_size_range', `Nudge size for place ${nudge.place} must be a whole number within ±${MAX_SIZE_NUDGE}`, { place: nudge.place });
  }
  return problems;
}

/**
 * Fill in every row from a few marked ones.
 *
 * `marked` holds { row, ledFirst, ledLast } for row 1, row 2 and, better,
 * the last row. Rows 1 and 2 give the distance between two rows along the
 * strip and whether the direction turns at each row (a snake) or stays
 * (pieces with return wires). The last row, when marked, corrects the drift
 * that unequal bends add up: the difference is spread over the rows between
 * row 2 and the last.
 *
 * Returns { rows: [{ row, ledFirst, ledLast, marked }], alternates,
 * warnings: [{ code, text, row? }] }. Throws when row 1 or row 2 is not
 * marked.
 */
function suggestRows(marked, rowCount) {
  const by = new Map(marked.map((m) => [m.row, m]));
  const r1 = by.get(1); const r2 = by.get(2);
  if (!r1 || !r2) throw new Error('Rows 1 and 2 must be marked');
  const start = (m) => Math.min(m.ledFirst, m.ledLast);
  const length = (m) => Math.abs(m.ledLast - m.ledFirst);
  const forward = (m) => m.ledLast >= m.ledFirst;

  const pitch = start(r2) - start(r1);
  const alternates = forward(r1) !== forward(r2);
  const warnings = [];

  const last = rowCount > 2 ? by.get(rowCount) : null;
  const drift = last ? start(last) - (start(r1) + (rowCount - 1) * pitch) : 0;

  const rows = [];
  for (let row = 1; row <= rowCount; row++) {
    const own = by.get(row);
    if (own) { rows.push({ row, ledFirst: own.ledFirst, ledLast: own.ledLast, marked: true }); continue; }
    const like = alternates && row % 2 === 0 ? r2 : r1;
    const share = last ? (row - 2) / (rowCount - 2) : 0;
    const s = Math.round(start(r1) + (row - 1) * pitch + drift * share);
    const len = length(like);
    rows.push(forward(like)
      ? { row, ledFirst: s, ledLast: s + len, marked: false }
      : { row, ledFirst: s + len, ledLast: s, marked: false });
  }

  if (last) {
    const expected = alternates && rowCount % 2 === 0 ? forward(r2) : forward(r1);
    if (forward(last) !== expected) {
      warnings.push({ code: 'last_row_direction', row: rowCount, text: `Row ${rowCount} runs the other way than rows 1 and 2 predict` });
    }
  }
  if (rows.some((r) => r.ledFirst < 0 || r.ledLast < 0)) {
    warnings.push({ code: 'before_first_led', text: 'Some rows would start before the first LED' });
  }
  return { rows, alternates, warnings };
}

/** Places of a plain grid, row by row (Cellarion's numbering for a grid rack). */
function gridPlaces(row, cols) {
  return Array.from({ length: cols }, (_, c) => [(row - 1) * cols + c + 1]);
}

module.exports = {
  LEDS_PER_PLACE, MAX_OUTPUTS, MAX_NUDGE, MAX_SIZE_NUDGE,
  isLedsPerPlace, runGeometry, cellOf, ledsForEntry, indexPlaces, ledsForPlace, runExtent,
  validateMap, suggestRows, gridPlaces,
};
