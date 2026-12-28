import { createRequire } from 'node:module';
import { feature } from 'topojson-client';
import world from 'world-atlas/countries-10m.json';
import { NUM_TO_A2 } from './isoCountryCodes';

// The checked list of the server says where each region lies. A dot in the wrong country is
// worse than none, so every point has to be inside the shape of its country on the map.

const require = createRequire(import.meta.url);
const LIST = require('../../../backend/src/data/regionPlaces.json');
const { geoContains } = createRequire(import.meta.resolve('react-simple-maps'))('d3-geo');

// An island the map does not draw.
const NOT_DRAWN = ['FR Île de Ré'];

test('every place of the list lies in its own country', () => {
  const shapes = new Map();
  for (const shape of feature(world, world.objects.countries).features) {
    const code = shape.properties.name === 'Kosovo' ? 'XK' : NUM_TO_A2[String(shape.id)];
    if (code) shapes.set(code, [...(shapes.get(code) || []), shape]);
  }
  const outside = LIST.filter(({ code, lat, lng }) => !(shapes.get(code) || []).some((shape) => geoContains(shape, [lng, lat])));
  expect(outside.map(({ code, name }) => `${code} ${name}`)).toEqual(NOT_DRAWN);
});
