/** The front page's picture parts: every picture is there, and the fridge comes alive on a tap. */
import fs from 'node:fs';
import path from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { cabinetCapacity } from '../../utils/cabinetPresets';
import { exampleFridge } from './exampleFridge';
import FridgeRow from './FridgeRow';
import LiveFridge from './LiveFridge';
import { DrinkWindowSection, MapSection, StorageSections } from './ShowSections';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key), i18n: { language: 'en' } }),
}));
vi.mock('../../utils/track', () => ({ track: vi.fn() }));
// three.js has no canvas here: a stand-in with one full and one empty place.
vi.mock('../racks/ShelfView3D', () => ({
  default: ({ rack, hint, onSlotClick }) => (
    <div>
      <p>{hint}</p>
      <button type="button" onClick={() => onSlotClick(1, rack.slots[0])}>a bottle</button>
      <button type="button" onClick={() => onSlotClick(31, null)}>a gap</button>
    </div>
  ),
}));

test('every picture the sections show is in public/front', () => {
  const { container } = render(<><StorageSections /><DrinkWindowSection /><MapSection /></>);
  const pictures = [...container.querySelectorAll('img')];
  expect(pictures.length).toBeGreaterThan(8);
  for (const img of pictures) {
    expect(fs.existsSync(path.join(process.cwd(), 'public', img.getAttribute('src')))).toBe(true);
    expect(img.getAttribute('alt')).toBeTruthy();
  }
});

test('the example fridge fills its shape and leaves some places empty', () => {
  const rack = exampleFridge();
  const places = cabinetCapacity(rack.cols, rack.typeConfig.shelfRows, rack.typeConfig);
  expect(places).toBe(196);
  expect(rack.slots).toHaveLength(183);
  expect(Math.max(...rack.slots.map((slot) => slot.position))).toBeLessThanOrEqual(places);
});

test('the fridge is a picture until it is asked for, names a tapped bottle, and goes back', async () => {
  render(<LiveFridge />);
  expect(screen.queryByText('a bottle')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'landing.show.liveStart' }));
  fireEvent.click(await screen.findByText('a bottle'));
  expect(screen.getByRole('status')).toHaveTextContent(/NV$/);
  fireEvent.click(screen.getByText('a gap'));
  expect(screen.getByRole('status')).toHaveTextContent('An empty place');
  fireEvent.click(screen.getByRole('button', { name: 'landing.show.liveStop' }));
  expect(screen.getByRole('img')).toHaveAttribute('src', '/front/fridge-open.webp');
});

test('the arrows and the arrow keys move the row of fridges', () => {
  render(<FridgeRow />);
  const row = screen.getByRole('group');
  row.firstElementChild.getBoundingClientRect = () => ({ width: 300 });
  row.scrollBy = vi.fn();
  fireEvent.click(screen.getByRole('button', { name: 'common.next' }));
  expect(row.scrollBy).toHaveBeenLastCalledWith(expect.objectContaining({ left: 318 }));
  fireEvent.keyDown(row, { key: 'ArrowLeft' });
  expect(row.scrollBy).toHaveBeenLastCalledWith(expect.objectContaining({ left: -318 }));
});
