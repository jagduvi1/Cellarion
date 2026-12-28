/** When two names are one name, and which of a producer's names a label has (utils/producerNames). */
const { isSameProducerName, producerGroupKey, producerOnLabel } = require('./producerNames');
const { compare, isSure, judge, readLabel } = require('./labelRanking');
const { scoreWineMatch } = require('../services/wineMatching');

test.each([
  ['Philippe le Hardi', 'PHILIPPE LE HARDI', true],
  ['Philippe le Hardi', 'Château Philippe le Hardi', true],
  ['Château de Santenay', 'Chateau Santenay', true],
  // The comparison key is the same for these, and they are two estates, or a village.
  ['Château de Santenay', 'Domaine de Santenay', false],
  ['Château de Santenay', 'Santenay', false],
  ['Philippe le Hardi', 'Château de Santenay', false],
  ['', '', false],
])('%s and %s: %s', (a, b, same) => {
  expect([isSameProducerName(a, b), isSameProducerName(b, a)]).toEqual([same, same]);
});

test('wines of one producer are grouped whatever name they are stored under', () => {
  const now = { producer: 'Philippe le Hardi', otherProducers: [{ name: 'Château de Santenay', kind: 'former' }] };
  const before = { producer: 'Château de Santenay', otherProducers: [{ name: 'Philippe le Hardi', kind: 'current' }] };
  expect(producerGroupKey(now)).toBe(producerGroupKey(before));
  expect(producerGroupKey({ producer: 'Domaine Prudhon' })).toBe('prudhon');
  expect(producerGroupKey({})).toBe('');
});

test('the name in use in the year of the bottle', () => {
  const wine = { producer: 'Philippe le Hardi', otherProducers: [{ name: 'Château de Santenay', kind: 'former', lastVintage: 2018 }] };
  expect(['2018', '2019', 'NV'].map((year) => producerOnLabel(wine, year))).toEqual(['Château de Santenay', 'Philippe le Hardi', 'Philippe le Hardi']);
});

describe('a label and a producer with two names', () => {
  const wine = (over = {}) => ({
    id: '1', name: 'Saint-Aubin En Vesvau', producer: 'Philippe le Hardi', appellation: 'Saint-Aubin', type: 'white',
    regionName: 'Burgundy', countryName: 'France', grapeNames: 'Chardonnay', ...over,
  });
  const labelOf = (producer) => readLabel([producer, 'SAINT-AUBIN', 'EN VESVEAU', '2024', 'APPELLATION SAINT-AUBIN CONTRÔLÉE', 'GRAND VIN DE BOURGOGNE']);

  test('is sure by either name, and not when the label has the name of somebody else', () => {
    const both = wine({ otherProducers: ['Château de Santenay'] });
    for (const printed of ['PHILIPPE LE HARDI', 'CHÂTEAU DE SANTENAY']) expect([printed, isSure(compare(both, labelOf(printed)))]).toEqual([printed, true]);
    expect(isSure(compare(both, labelOf('DOMAINE PRUDHON')))).toBe(false);
    expect(isSure(compare(wine(), labelOf('CHÂTEAU DE SANTENAY')))).toBe(false);
  });

  test('a label that prints both is sure as well, and the wine comes back as it was given', () => {
    const both = wine({ otherProducers: ['Château de Santenay'] });
    const label = readLabel(['PHILIPPE LE HARDI', 'SAINT-AUBIN', 'EN VESVEAU', 'CHÂTEAU DE SANTENAY']);
    expect(isSure(compare(both, label))).toBe(true);
    expect(judge([both], label).ranked[0].wine).toBe(both);
  });
});

test('a wine typed with the older name scores like one typed with the name of today', () => {
  const stored = { name: 'Mercurey', producer: 'Philippe le Hardi', otherProducers: [{ name: 'Château de Santenay' }] };
  const typed = (producer) => scoreWineMatch(stored, { name: 'Mercurey', producer });
  expect(typed('Château de Santenay')).toBe(typed('Philippe le Hardi'));
  expect(typed('Domaine Prudhon')).toBeLessThan(0.8);
  expect(scoreWineMatch({ name: 'Mercurey' }, { name: 'Mercurey', producer: 'Anybody' })).toBeGreaterThanOrEqual(0);
});
