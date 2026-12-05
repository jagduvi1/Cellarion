const { producerOrderKey, compareProducerOrder } = require('./producerOrder');

const sorted = (rows, dir) => rows
  .map((r) => ({ r, k: producerOrderKey(r) }))
  .sort((a, b) => compareProducerOrder(a.k, b.k, dir))
  .map(({ r }) => r.id);

const ROWS = [
  { id: 'monte-bello-2016', producer: 'Ridge', wineName: 'Monte Bello', vintage: '2016' },
  { id: 'geyserville-2018', producer: 'Ridge', wineName: 'Geyserville', vintage: '2018' },
  { id: 'geyserville-2009', producer: 'Ridge', wineName: 'Geyserville', vintage: '2009' },
  { id: 'geyserville-nv', producer: 'Ridge', wineName: 'Geyserville', vintage: 'NV' },
  { id: 'musar', producer: 'Château Musar', wineName: 'Château Musar', vintage: '2001' },
  { id: 'no-producer', producer: '', wineName: 'Unknown red', vintage: '2015' },
];

test('producer, then the wine, then the vintage: years in order, non-vintage after them', () => {
  expect(sorted(ROWS, 1)).toEqual([
    'musar', 'geyserville-2009', 'geyserville-2018', 'geyserville-nv', 'monte-bello-2016', 'no-producer',
  ]);
});

test('Z–A turns only the producers around; a producer\'s own wines keep their order', () => {
  expect(sorted(ROWS, -1)).toEqual([
    'geyserville-2009', 'geyserville-2018', 'geyserville-nv', 'monte-bello-2016', 'musar', 'no-producer',
  ]);
});

test('case and accents do not split a producer', () => {
  const a = producerOrderKey({ producer: 'Château Musar', wineName: 'Hochar', vintage: '2018' });
  const b = producerOrderKey({ producer: '  chateau MUSAR', wineName: 'hochar', vintage: '2018' });
  expect(compareProducerOrder(a, b)).toBe(0);
});
