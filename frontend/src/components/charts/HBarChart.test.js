import { render, screen, fireEvent } from '@testing-library/react';
import HBarChart from './HBarChart';

// A row shows `label(item)` (the reader's name for a country, say), while the
// click still gets the item itself, so a filter keeps the stored name.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k) => k }) }));

const DATA = [{ name: 'Italy', count: 4 }, { name: 'Langhe', count: 1 }];

test('a row shows its name by default', () => {
  render(<HBarChart data={DATA} />);
  expect(screen.getByText('Italy')).toBeInTheDocument();
});

test('a row shows the label, and the click gets the item with its stored name', () => {
  const onItemClick = vi.fn();
  const label = (d) => ({ Italy: 'Italia' }[d.name] || d.name);
  render(<HBarChart data={DATA} label={label} onItemClick={onItemClick} />);
  expect(screen.getByText('Italia')).toHaveAttribute('title', 'Italia');
  expect(screen.getByText('Langhe')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Italia'));
  expect(onItemClick).toHaveBeenCalledWith(DATA[0]);
});
