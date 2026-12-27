import { createRequire } from 'node:module';
import { closerView, dotsOf, firstView, fit, labelsOf, pointIn, viewsOf } from './regionMap';

// The arithmetic of the map by region: which views a member is offered, that every place
// is inside its frame, and that no two dots lie where a finger could not tell them apart.

const place = (id, code, lat, lng, count) => ({ id, name: id, country: code, code, lat, lng, count });
const PIEDMONT = place('Piedmont', 'IT', 44.75, 8.05, 42);
const TUSCANY = place('Tuscany', 'IT', 43.4, 11.2, 36);
const BORDEAUX = place('Bordeaux', 'FR', 44.84, -0.58, 48);
const BURGUNDY = place('Burgundy', 'FR', 47.05, 4.7, 31);
const COTE_DE_NUITS = place('Côte de Nuits', 'FR', 47.2, 4.96, 2);
const RIOJA = place('Rioja', 'ES', 42.45, -2.55, 29);
const NAPA = place('Napa Valley', 'US', 38.5, -122.35, 19);
const SONOMA = place('Sonoma County', 'US', 38.53, -122.9, 6);
const BAROSSA = place('Barossa Valley', 'AU', -34.53, 138.95, 10);
const ALL = [PIEDMONT, TUSCANY, BORDEAUX, BURGUNDY, COTE_DE_NUITS, RIOJA, NAPA, SONOMA, BAROSSA];
const keys = (places) => viewsOf(places).map((view) => view.key);
const viewOf = (places, key) => viewsOf(places).find((view) => view.key === key);

test('the world, its parts and its countries, those with the most bottles first; none that shows the same twice', () => {
  // The two regions of the United States are all of North America, and Spain has one region.
  expect(keys(ALL)).toEqual(['world', 'area:europe', 'country:FR', 'country:IT', 'area:northAmerica', 'area:oceania']);
  expect(firstView(viewsOf(ALL)).key).toBe('area:europe');
  // One part of the world is the whole map, and so is one region.
  expect(keys([PIEDMONT, BORDEAUX])).toEqual(['area:europe']);
  expect(keys([PIEDMONT])).toEqual(['area:europe']);
  // A country no part of the world is known for is still in the world.
  expect(keys([PIEDMONT, place('X', null, 1, 1, 1)])).toEqual(['world', 'area:europe']);
  expect(firstView(viewsOf([place('X', null, 1, 1, 1)])).key).toBe('world');
});

test.each([[330, 330, 25], [780, 515, 34], [330, 165, 25]])('every place is inside a frame of %i by %i, and as d3 draws it', (width, height, pad) => {
  const { geoMercator } = createRequire(import.meta.resolve('react-simple-maps'))('d3-geo');
  for (const view of viewsOf(ALL)) {
    const at = fit(view, { width, height, pad });
    const d3 = geoMercator().translate([width / 2, height / 2]).center(at.center).scale(at.scale);
    for (const one of view.places) {
      const { x, y } = pointIn(at, { width, height }, one);
      expect([one.id, x >= pad - 0.5, x <= width - pad + 0.5, y >= pad - 0.5, y <= height - pad + 0.5]).toEqual([one.id, true, true, true, true]);
      const [dx, dy] = d3([one.lng, one.lat]);
      expect([x, y]).toEqual([expect.closeTo(dx, 3), expect.closeTo(dy, 3)]);
    }
  }
});

test('a country with two regions side by side is not a map of nothing but land', () => {
  const { scale } = fit(viewOf([NAPA, SONOMA], 'area:northAmerica'), { width: 330, height: 330, pad: 25 });
  expect(330 / (scale * Math.PI / 180)).toBeCloseTo(16);
});

const FRAME = { width: 330, height: 330, pad: 25 };
const SIZE = { min: 4, max: 15 };

test('dots that would cover each other are one, which knows them all', () => {
  const europe = dotsOf(viewOf(ALL, 'area:europe'), FRAME, SIZE);
  expect(europe.map((dot) => [dot.places.map((one) => one.id), dot.count])).toEqual([
    [['Bordeaux'], 48], [['Piedmont'], 42], [['Tuscany'], 36], [['Burgundy', 'Côte de Nuits'], 33], [['Rioja'], 29],
  ]);
  // The size says how many bottles: the most have the biggest, and none is bigger than that.
  expect(europe[0].r).toBe(SIZE.max);
  expect(europe.map((dot) => dot.r)).toEqual([...europe.map((dot) => dot.r)].sort((a, b) => b - a));

});

test.each([330, 1200])('in the world, %i wide, each part of it is one dot, with everything that lies in it', (width) => {
  const frame = { width, height: width / 2, pad: 25 };
  const lost = place('X', null, 10, 10, 1);
  const world = dotsOf(viewOf([...ALL, lost], 'world'), frame, SIZE);
  expect(world.map((dot) => [dot.id, dot.places.length, dot.count])).toEqual([['Bordeaux', 6, 188], ['Napa Valley', 2, 25], ['Barossa Valley', 1, 10], ['X', 1, 1]]);
  // In the middle of its bottles: between the regions, and not on one of them.
  const at = (one) => pointIn(fit(viewOf([...ALL, lost], 'world'), frame), frame, one).x;
  expect(world[0].x).toBeGreaterThan(at(RIOJA));
  expect(world[0].x).toBeLessThan(at(TUSCANY));
});

test('a step closer goes from the world to a part of it, from there to a country, and no further', () => {
  const views = viewsOf(ALL);
  const from = (key) => views.find((view) => view.key === key);
  const next = (key, places) => closerView(views, from(key), places)?.key ?? null;
  expect(next('world', [BORDEAUX, RIOJA])).toBe('area:europe');
  expect(next('world', [BORDEAUX, BURGUNDY])).toBe('area:europe');
  expect(next('area:europe', [BORDEAUX, BURGUNDY])).toBe('country:FR');
  expect(next('area:europe', [BORDEAUX, RIOJA])).toBeNull();
  expect(next('country:FR', [BURGUNDY, COTE_DE_NUITS])).toBeNull();
  expect(next('world', [BORDEAUX, NAPA])).toBeNull();
});

test('a name stands beside its dot where there is room, and never on another one', () => {
  const dots = dotsOf(viewOf(ALL, 'country:IT'), FRAME, SIZE);
  const labels = labelsOf(dots, FRAME, (one) => one.name);
  expect(labels.map((label) => label.name)).toEqual(['Piedmont', 'Tuscany']);
  const crowd = Array.from({ length: 40 }, (_, i) => ({ id: String(i), x: 20 + (i % 8) * 40, y: 20 + Math.floor(i / 8) * 40, r: 15, places: [{ name: 'A rather long name' }] }));
  const boxes = labelsOf(crowd, FRAME, (one) => one.name).map(({ x, y, name }) => [x, y - 12, x + name.length * 6.4, y]);
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) expect(a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]).toBe(false);
});
