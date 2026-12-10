import { render, screen, fireEvent } from '@testing-library/react';
import RackRenderer from './RackRenderer';

// A rack's zone chips. They only label the zones; while the cellar's lights
// follow the screen (cellar lights, useLightsLens zonesFor) each one is a
// button that shows its zone on the lights, pressed while it does.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k, d) => (typeof d === 'string' ? d : k), i18n: { language: 'en' } }),
}));

const rack = {
  _id: 'r1', name: 'Rack A', type: 'grid', rows: 2, cols: 3, slots: [],
  zones: [
    { name: 'Drink soon', color: '#2E7D32', positions: [1, 2] },
    { name: 'Sweet wines', color: '#C62828', positions: [6] },
  ],
};

test('without lights the chips are labels, not buttons', () => {
  render(<RackRenderer rack={rack} canEdit onSlotClick={() => {}} />);
  expect(screen.getByText('Drink soon')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Drink soon/ })).not.toBeInTheDocument();
});

test('while the lights follow, a chip is a button for its zone, pressed while it shows', () => {
  const toggle = vi.fn();
  render(<RackRenderer rack={rack} canEdit onSlotClick={() => {}} zoneLights={{ active: 'Sweet wines', toggle }} />);
  const drinkSoon = screen.getByRole('button', { name: /Drink soon/ });
  expect(drinkSoon).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('button', { name: /Sweet wines/ })).toHaveAttribute('aria-pressed', 'true');
  expect(drinkSoon).toHaveAttribute('title', 'Show this zone on the lights');
  fireEvent.click(drinkSoon);
  expect(toggle).toHaveBeenCalledWith('Drink soon');
});

test('a zone halo behind a bottle lying across follows its body and neck, not a disc', () => {
  const fridge = {
    _id: 'r2', name: 'Fridge', type: 'cabinet', rows: 2, cols: 5, slots: [],
    typeConfig: { twoDeep: false, shelfSideways: ['front', ''] },
    zones: [{ name: 'White', color: '#C9B037', positions: [1, 2] }],
  };
  const { container } = render(<RackRenderer rack={fridge} canEdit onSlotClick={() => {}} />);
  const halos = [...container.querySelectorAll('[fill="#C9B037"][opacity="0.3"]')];
  expect(halos.map((h) => h.tagName)).toEqual(['g', 'circle']);
  const [body, neck] = halos[0].querySelectorAll('rect');
  expect(Number(body.getAttribute('height'))).toBeLessThan(Number(body.getAttribute('width')));
  expect(Number(neck.getAttribute('height'))).toBeLessThan(Number(body.getAttribute('height')));
});
