import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { testT } from './__fixtures__/yearInWine';

// The way in from Statistics. A year opens when it is over: the second half of
// December says when, January leads to it, the rest of the year has a quiet link.

vi.mock('react-i18next', async () => {
  const { testT: t } = await import('./__fixtures__/yearInWine');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const { default: YearInWineEntry } = await import('./YearInWineEntry');

const at = (y, m, d) => new Date(y, m - 1, d, 12);
const renderAt = (now) => render(<MemoryRouter><YearInWineEntry now={now} /></MemoryRouter>);

test.each([15, 31])('on %i December the running year is announced, not opened: no way in before 1 January', (day) => {
  const { container } = renderAt(at(2026, 12, day));
  expect(screen.getByText(testT('yearInWine.banner.opens', { year: 2026 }))).toBeInTheDocument();
  expect(container.querySelector('a')).toBeNull();
});

test.each([1, 20])('on %i January the year that just ended is ready', (day) => {
  renderAt(at(2027, 1, day));
  expect(screen.getByText(testT('yearInWine.banner.ready', { year: 2026 }))).toBeInTheDocument();
  expect(screen.getByText('yearInWine.banner.cta').closest('a')).toHaveAttribute('href', '/year-in-wine/2026');
});

test.each([[5, 1], [12, 14]])('the rest of the year (month %i, day %i): a link only', (month, day) => {
  renderAt(at(2027, month, day));
  expect(screen.queryByText('yearInWine.banner.cta')).toBeNull();
  expect(screen.getByText('yearInWine.entry').closest('a')).toHaveAttribute('href', '/year-in-wine');
});
