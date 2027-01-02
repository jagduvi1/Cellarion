/**
 * services/bottlePrice stopsFor — the amounts the price slider of the filter
 * window stops at. The conversion, the route and what the stops give as bounds
 * are tested on a real database in routes/bottlePrice.mongo.test.js.
 */
const { stopsFor } = require('./bottlePrice');

const rising = (n, from = 1, step = 1) => Array.from({ length: n }, (_, i) => from + i * step);

test('a few bottles: their own prices, in whole units, the ends rounded outwards', () => {
  expect(stopsFor([12.4, 18, 25.5, 40, 99.2])).toEqual([12, 18, 26, 40, 100]);
  expect(stopsFor([10, 50])).toEqual([10, 50]);
});

test('a large cellar: at most 40 stops, rising, each with about as many bottles to the next', () => {
  const amounts = rising(1000, 5, 0.5);
  const stops = stopsFor(amounts);
  expect(stops).toHaveLength(40);
  expect(stops).toEqual([...new Set(stops)].sort((a, b) => a - b));
  const between = stops.slice(1).map((stop, i) => amounts.filter((a) => a >= stops[i] && a < stop).length);
  expect(Math.max(...between) - Math.min(...between)).toBeLessThan(6);
});

test('one dear bottle takes one stop, not most of the slider', () => {
  const stops = stopsFor([...rising(60, 8), 5000]);
  expect(stops.length).toBeGreaterThan(30);
  expect(stops.filter((stop) => stop > 67)).toEqual([5000]);
});

test('a price many bottles share is one stop, and hides none of the others', () => {
  expect(stopsFor([...Array(60).fill(10), 25, 300])).toEqual([10, 25, 300]);
});

test('large amounts are rounded to three digits, the ends outwards', () => {
  expect(stopsFor([48200, 123456, 1234567])).toEqual([48200, 123000, 1240000]);
  expect(stopsFor([1237, 1500, 2001])).toEqual([1230, 1500, 2010]);
});

test('very cheap bottles stop at every whole unit, from nothing', () => {
  expect(stopsFor([0.4, 0.9, 1.6, 2.2, 3.1])).toEqual([0, 1, 2, 4]);
});

test('no stops where there is nothing to choose between', () => {
  expect(stopsFor([])).toEqual([]);
  expect(stopsFor([25])).toEqual([]);
  expect(stopsFor([12.5, 12.5, 12.5])).toEqual([]);
});

test('two prices within one whole unit have a stop on either side of them', () => {
  expect(stopsFor([12.1, 12.9])).toEqual([12, 13]);
});

test('whatever the prices, the first and the last stop keep all of them, and every other stop has some on both sides', () => {
  // A fixed sequence, so a failure is the same one on the next run.
  let seed = 7;
  const next = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let run = 0; run < 300; run += 1) {
    const scale = 10 ** Math.floor(next() * 7);
    const amounts = rising(1 + Math.floor(next() * 120)).map(() => Math.round(next() ** 4 * scale * 100) / 100).sort((a, b) => a - b);
    const stops = stopsFor(amounts);
    if (stops.length === 0) continue;
    expect(stops[0]).toBeLessThanOrEqual(amounts[0]);
    expect(stops[stops.length - 1]).toBeGreaterThanOrEqual(amounts[amounts.length - 1]);
    expect(stops.slice(1, -1).every((stop) => stop >= amounts[0] && stop <= amounts[amounts.length - 1])).toBe(true);
    expect(stops.length).toBeLessThanOrEqual(40);
    expect(stops.every((stop, i) => Number.isInteger(stop) && (i === 0 || stop > stops[i - 1]))).toBe(true);
  }
});
