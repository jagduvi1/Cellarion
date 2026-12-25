import { producerOnLabel, otherProducerWords } from './producerNames';

const t = (key, { name }) => `${key.split('.')[1]} ${name}`;
const former = (name, lastVintage = null) => ({ name, kind: 'former', lastVintage });
const wine = (...others) => ({ producer: 'Philippe le Hardi', otherProducers: others });

describe('the name on the label', () => {
  test.each([
    ['2015', 'Château de Santenay'], [2018, 'Château de Santenay'], ['2019', 'Philippe le Hardi'],
    ['NV', 'Philippe le Hardi'], [undefined, 'Philippe le Hardi'], ['', 'Philippe le Hardi'],
  ])('%s: %s', (vintage, name) => {
    expect(producerOnLabel(wine(former('Château de Santenay', 2018)), vintage)).toBe(name);
  });

  test('of two former names the one in use then; a year nobody knows changes nothing', () => {
    const twice = wine(former('Château de Santenay', 2018), former('Domaine Ancien', 1990));
    expect([1985, 2000, 2020].map((year) => producerOnLabel(twice, year))).toEqual(['Domaine Ancien', 'Château de Santenay', 'Philippe le Hardi']);
    expect(producerOnLabel(wine(former('Château de Santenay')), 2015)).toBe('Philippe le Hardi');
    expect([producerOnLabel({ producer: 'Alone' }, 2015), producerOnLabel(undefined, 2015)]).toEqual(['Alone', undefined]);
  });
});

describe('what is said beside it', () => {
  test('beside the name of today the older ones, beside an older one the name of today', () => {
    const row = wine(former('Château de Santenay', 2018), { name: 'Le Hardi', kind: 'also', lastVintage: null });
    expect(otherProducerWords(row, 'Philippe le Hardi', t)).toBe('formerly Château de Santenay · also Le Hardi');
    expect(otherProducerWords(row, 'Château de Santenay', t)).toBe('now Philippe le Hardi');
    expect(otherProducerWords({ producer: 'Alone' }, 'Alone', t)).toBe('');
  });

  test('a wine that is still stored under the older name says the one of today', () => {
    const row = { producer: 'Château de Santenay', otherProducers: [{ name: 'Philippe le Hardi', kind: 'current', lastVintage: null }] };
    expect(otherProducerWords(row, 'Château de Santenay', t)).toBe('now Philippe le Hardi');
  });
});
