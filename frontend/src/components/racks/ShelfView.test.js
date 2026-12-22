import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => {
  const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);
  return { useTranslation: () => ({ t }) };
});

const ShelfView = (await import('./ShelfView')).default;

const cabinet = (typeConfig, rows = 2, cols = 5) => ({ _id: 'r1', name: 'Fridge', type: 'cabinet', rows, cols, typeConfig, slots: [] });
// The positions drawn, in drawing order (an empty slot is named by its number).
const shown = () => screen.getAllByRole('button', { name: /^Empty slot \d+/ })
  .map((el) => Number(el.getAttribute('aria-label').match(/\d+/)[0]));
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

// Top: 2 rows two deep (1–5 in front of 6–10). Bottom: 3 rows one deep, 5 / 4 / 5 (11–24).
const MIXED = { shelfRows: [2, 3], shelfAlternate: [false, true], twoDeep: true, shelfTwoDeep: [true, false] };

test('front view: the front row of the two-deep shelf and every row of the one-deep shelf', () => {
  render(<ShelfView rack={cabinet(MIXED)} />);
  expect(shown()).toEqual([...range(1, 5), ...range(11, 24)]);
  expect(screen.queryByText('One deep: no back row')).toBeNull();
});

test('back view: only the two-deep shelf has a back row, and the one-deep shelf says so', () => {
  render(<ShelfView rack={cabinet(MIXED)} />);
  fireEvent.click(screen.getByRole('tab', { name: 'Back view' }));
  expect(shown()).toEqual(range(6, 10));
  expect(screen.getByText('One deep: no back row')).toBeInTheDocument();
});

test('a cabinet whose shelves all lie one deep has no back view, whichever way it is stored', () => {
  const { rerender } = render(<ShelfView rack={cabinet({ shelfRows: [2, 2], twoDeep: true, shelfTwoDeep: [false, false] }, 2, 4)} />);
  expect(screen.queryByRole('tab')).toBeNull();
  expect(shown()).toEqual(range(1, 16));
  rerender(<ShelfView rack={cabinet({ shelfRows: [2, 2], twoDeep: false }, 2, 4)} />);
  expect(screen.queryByRole('tab')).toBeNull();
  expect(shown()).toEqual(range(1, 16));
});

test('a back view left open does not hide a cabinet that turns one deep', () => {
  const { rerender } = render(<ShelfView rack={cabinet({ shelfRows: [2, 2], twoDeep: true }, 2, 4)} />);
  fireEvent.click(screen.getByRole('tab', { name: 'Back view' }));
  expect(shown()).toEqual([...range(5, 8), ...range(13, 16)]);
  rerender(<ShelfView rack={cabinet({ shelfRows: [2, 2], twoDeep: false }, 2, 4)} />);
  expect(shown()).toEqual(range(1, 16));
});
