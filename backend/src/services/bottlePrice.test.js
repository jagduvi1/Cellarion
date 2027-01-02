/**
 * services/bottlePrice stopsFor — the amounts the price slider of the filter
 * window stops at. The conversion, the route and what the stops give as bounds
 * are tested on a real database in routes/bottlePrice.mongo.test.js.
 */
const { stopsFor } = require('./bottlePrice');

const rising = (n, from = 1, step = 1) => Array.from({ length: n }, (_, i) => from + i * step);

test('a few bottles: their own prices are stops, in whole units, the ends rounded outwards', () => {
  const stops = stopsFor([12.4, 18, 25.5, 40, 99.2]);
  expect(stops).toEqual(expect.arrayContaining([12, 18, 26, 40, 100]));
  expect([stops[0], stops[stops.length - 1]]).toEqual([12, 100]);
});

test('two prices: round amounts between them, so a handle can stand anywhere on the line', () => {
  expect(stopsFor([10, 50])).toEqual(rising(41, 10));
  const stops = stopsFor([9, 299]);
  expect(stops).toEqual([9, ...rising(58, 10, 5), 299]);
  expect(stops).toEqual(expect.arrayContaining([50, 100, 200]));
});

test('each gap between two prices has as much of the slider, however wide it is', () => {
  const stops = stopsFor([10, 60, 1060]);
  const parts = [stops.indexOf(60), stops.length - 1 - stops.indexOf(60)];
  expect(parts).toEqual([50, 50]);
});

test('a large cellar: rising stops, every part of the slider with about as many bottles', () => {
  const amounts = rising(1000, 5, 0.5);
  const stops = stopsFor(amounts);
  expect(stops).toEqual([...new Set(stops)].sort((a, b) => a - b));
  const quarters = [0, 1, 2, 3].map((q) => stops[Math.round((q * (stops.length - 1)) / 4)]).concat(Infinity);
  const shares = quarters.slice(1).map((end, i) => amounts.filter((a) => a >= quarters[i] && a < end).length);
  expect(Math.max(...shares) - Math.min(...shares)).toBeLessThan(40);
});

test('one dear bottle takes a small part of the slider, not most of it', () => {
  const stops = stopsFor([...rising(60, 8), 5000]);
  expect(stops.length).toBeGreaterThan(50);
  expect(stops.filter((stop) => stop > 67)).toEqual([2000, 4000, 5000]);
});

test('a price many bottles share is one stop, and hides none of the others', () => {
  const stops = stopsFor([...Array(60).fill(10), 25, 300]);
  expect(stops.slice(0, 17)).toEqual([...rising(16, 10), 30]);
  expect(stops[stops.length - 1]).toBe(300);
});

test('large amounts are rounded to three digits, the ends outwards, and none between lies outside the prices', () => {
  expect(stopsFor([48200, 123456, 1234567])).toEqual(expect.arrayContaining([48200, 50000, 123000, 1000000, 1240000]));
  // 1,231 to 1,238 are above the first stop, but below the cheapest bottle.
  expect(stopsFor([1239, 1300]).slice(0, 3)).toEqual([1230, 1239, 1240]);
});

test('very cheap bottles stop at every whole unit, from nothing', () => {
  expect(stopsFor([0.4, 0.9, 1.6, 2.2, 3.1])).toEqual([0, 1, 2, 3, 4]);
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
    expect(stops.length).toBeLessThanOrEqual(160);
    expect(stops.every((stop, i) => Number.isInteger(stop) && (i === 0 || stop > stops[i - 1]))).toBe(true);
  }
});
