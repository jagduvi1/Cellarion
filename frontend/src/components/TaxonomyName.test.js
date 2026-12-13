import { render } from '@testing-library/react';
import TaxonomyName from './TaxonomyName';

// The element form of taxonomyName: a populated entry or a bare stored name,
// in the reader's language, and as stored when the map has no name for it.

vi.mock('../hooks/useTaxonomyNames', () => ({ default: () => ({ byId: { r1: 'Rhônedalen' }, byName: { France: 'Frankrike' } }) }));

test('a populated entry, by id first', () => {
  const { container } = render(<TaxonomyName taxon={{ _id: 'r1', name: 'Rhône Valley' }} />);
  expect(container.textContent).toBe('Rhônedalen');
});

test('a bare stored name, and one with no translation', () => {
  const { container } = render(<p><TaxonomyName taxon="France" />, <TaxonomyName taxon={{ name: 'Langhe' }} /></p>);
  expect(container.textContent).toBe('Frankrike, Langhe');
});

test('nothing renders nothing', () => {
  const { container } = render(<TaxonomyName taxon={null} />);
  expect(container.textContent).toBe('');
});
