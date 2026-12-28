/** The ordinary rack picture writes the number of each row or shelf beside it. */
import { render } from '@testing-library/react';
import RackRenderer from './RackRenderer';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k, d) => (typeof d === 'string' ? d : k), i18n: { language: 'en' } }),
}));

const numbers = (over) => {
  const { container } = render(<RackRenderer rack={{ _id: 'r1', name: 'Rack', type: 'grid', rows: 3, cols: 4, slots: [], ...over }} onSlotClick={() => {}} />);
  return [...container.querySelectorAll('.rack-row-number')].map((n) => n.textContent);
};

test('a grid counts from the top, an open shelf from the end it says', () => {
  expect(numbers()).toEqual(['1', '2', '3']);
  expect(numbers({ type: 'shelf' })).toEqual(['3', '2', '1']);
  expect(numbers({ type: 'shelf', shelfOneAt: 'top' })).toEqual(['1', '2', '3']);
});

test('a stack and a modular rack have none', () => {
  expect(numbers({ type: 'stack', cols: 1 })).toEqual([]);
  expect(numbers({ isModular: true, modules: [{ type: 'grid', rows: 2, cols: 2, x: 0, y: 0 }] })).toEqual([]);
});
