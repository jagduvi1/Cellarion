import { render, screen, fireEvent } from '@testing-library/react';

// The Racks page's "Color by" buttons are toggles: the picked one tapped again
// picks none. The rack then keeps its built-in colours without a legend (and
// the lights leave the rack view out: LightsLensSwitch.test.js), and the
// choice is remembered on the device like any other lens.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) }),
}));
vi.mock('./useLightsLens', () => ({ useLightsLens: () => ({ available: false }) }));

const { default: RackLensToolbar } = await import('./RackLensToolbar');
const { useRackLens } = await import('./useRackLens');

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

function RacksToolbar() {
  const lens = useRackLens([], 'c1');
  return <RackLensToolbar {...lens} toolsMenu={null} canEdit={false} />;
}

const pressed = () => screen.getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent);
const legend = () => document.querySelector('.rack-lens-legend');

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); });

test('the picked "Color by" tapped again picks none: no button pressed, no legend; another tap picks one', () => {
  render(<RacksToolbar />);
  const group = screen.getByRole('group', { name: 'Color by' });
  expect(group).toBeInTheDocument();
  expect(pressed()).toEqual(['Wine type']);
  expect(legend()).not.toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Wine type' }));
  expect(pressed()).toEqual([]);
  expect(legend()).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Drink window' }));
  expect(pressed()).toEqual(['Drink window']);
  expect(legend()).not.toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Bottle age' }));
  expect(pressed()).toEqual(['Bottle age']);
});

test('none picked is remembered on the device, like a lens', () => {
  const first = render(<RacksToolbar />);
  fireEvent.click(screen.getByRole('button', { name: 'Wine type' }));
  expect(localStorage.getItem('cellarion.rackLens')).toBe('none');
  first.unmount();

  render(<RacksToolbar />);
  expect(pressed()).toEqual([]);
  expect(legend()).toBeNull();
});

test('a stored value it does not know falls back to wine type', () => {
  localStorage.setItem('cellarion.rackLens', 'sparkle');
  render(<RacksToolbar />);
  expect(pressed()).toEqual(['Wine type']);
});
