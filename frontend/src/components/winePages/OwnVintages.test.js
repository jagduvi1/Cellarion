import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { VintageButtons, InYourCellar } from './OwnVintages';

vi.mock('react-i18next', () => {
  const t = (key, a) => (a && typeof a === 'object' && a.count !== undefined ? `${key}:${a.count}` : key);
  return { useTranslation: () => ({ t }) };
});

const v = (vintage, over = {}) => ({ vintage, bottles: 2, onOrder: 0, drunk: 0, status: null, cellars: [{ id: 'c1', name: 'Home', bottles: 2 }], ...over });
const MINE = [
  v('2019', { status: 'early', cellars: [{ id: 'c2', name: 'Cabin', bottles: 2 }] }),
  v('2016', { bottles: 4, status: 'peak' }),
  v('2014', { bottles: 0, onOrder: 6, cellars: [{ id: 'c1', name: 'Home', bottles: 0 }] }),
  v('2012', { bottles: 0, drunk: 1, cellars: [{ id: 'c1', name: 'Home', bottles: 0 }] }),
];
const show = (node) => render(<MemoryRouter>{node}</MemoryRouter>);

test('the vintages as buttons: this one marked, the others lead to their page in the cellar that holds them', () => {
  show(<VintageButtons vintages={MINE} current="2016" wineId="w1" cellarId="c1" />);
  const nav = within(screen.getByRole('navigation'));
  expect(nav.getByText('2016').closest('[aria-current="page"]')).not.toBeNull();
  expect(nav.queryByRole('link', { name: /2016/ })).toBeNull();
  expect(nav.getByRole('link', { name: '2019 winePages.bottles:2' })).toHaveAttribute('href', '/cellars/c2/vintages/w1/2019');
  expect(nav.getByRole('link', { name: '2014 winePages.onOrder:6' })).toHaveAttribute('href', '/cellars/c1/vintages/w1/2014');
  expect(nav.getByRole('link', { name: '2012 winePages.drunk' })).toHaveAttribute('href', '/cellars/c1/vintages/w1/2012');
});

test('only this vintage: no buttons, the title says the year', () => {
  const { container } = show(<VintageButtons vintages={[MINE[1]]} current="2016" wineId="w1" cellarId="c1" />);
  expect(container).toBeEmptyDOMElement();
});

test('"In your cellar" lists every vintage with its phase and opens its page; a wine never owned shows nothing', () => {
  const { unmount } = show(<InYourCellar vintages={MINE} wineId="w1" />);
  const rows = screen.getAllByRole('link');
  expect(rows).toHaveLength(4);
  expect(rows[0]).toHaveAttribute('href', '/cellars/c2/vintages/w1/2019');
  expect(within(rows[0]).getByText('maturity.early')).toHaveClass('maturity-badge--early');
  expect(within(rows[3]).queryByText(/^maturity\./)).toBeNull();
  unmount();
  const { container } = show(<InYourCellar vintages={[]} wineId="w1" />);
  expect(container).toBeEmptyDOMElement();
});
