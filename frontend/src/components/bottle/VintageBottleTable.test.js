import { render, screen, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import VintageBottleTable from './VintageBottleTable';

// The table shows of size, price, shop and purchase month only what differs
// between the bottles: a value every bottle shares is said once above the
// table, and a column no bottle fills is left out.

vi.mock('react-i18next', () => {
  const t = (key, a, b) => {
    const vars = b && typeof b === 'object' ? b : (a && typeof a === 'object' ? a : undefined);
    return vars ? `${key}:${JSON.stringify(vars)}` : key;
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});

const bottle = (id, extra = {}) => ({
  _id: id,
  status: 'active',
  bottleSize: '750ml',
  price: 25,
  currency: 'USD',
  purchaseLocation: 'Systembolaget',
  purchaseDate: '2024-03-10T00:00:00.000Z',
  notes: '',
  rackInfo: null,
  ...extra,
});

const renderTable = (bottles, props = {}) => render(
  <MemoryRouter>
    <VintageBottleTable bottles={bottles} cellarId="c1" fromPath="/cellars/c1/vintages/w1/2023" canEdit rowMenu={(b) => <span>menu {b._id}</span>} {...props} />
  </MemoryRouter>,
);

const headers = () => [...document.querySelectorAll('.cvt-table thead th')].map((th) => th.textContent).filter(Boolean);
const rows = () => [...document.querySelectorAll('.cvt-table tbody tr')];
const sharedLine = () => document.querySelector('.cvt-shared');

test('only the columns that differ show; a shared value is said once above the table', () => {
  renderTable([
    bottle('b1'),
    bottle('b2', { price: 29 }),
    bottle('b3', { price: 32 }),
  ]);
  expect(headers()).toEqual(['cellarVintage.table.place', 'cellarVintage.table.price']);
  const line = sharedLine().textContent;
  expect(line).toContain('Systembolaget');
  expect(line).toContain('cellarVintage.table.boughtIn');
  expect(line).not.toContain('USD');
  expect(within(rows()[1]).getByText('29 USD')).toBeInTheDocument();
  // The shop is not repeated on every row.
  expect(within(rows()[0]).queryByText('Systembolaget')).toBeNull();
});

test('a column no bottle fills is left out, and no shared line names it', () => {
  renderTable([
    bottle('b1', { purchaseLocation: '', purchaseDate: null, price: 25 }),
    bottle('b2', { purchaseLocation: '   ', purchaseDate: null, price: 30 }),
  ]);
  expect(headers()).toEqual(['cellarVintage.table.place', 'cellarVintage.table.price']);
  expect(sharedLine()).toBeNull();
});

test('a column some bottles fill stays, and the empty rows are marked unset', () => {
  renderTable([
    bottle('b1'),
    bottle('b2', { purchaseLocation: '' }),
  ]);
  expect(headers()).toContain('cellarVintage.table.shop');
  const cells = rows().map((r) => r.querySelectorAll('td')[1]);
  expect(cells[0].textContent).toBe('Systembolaget');
  expect(cells[1]).toHaveClass('cvt-unset');
});

test('the standard size never shows; another size does, and is said once when shared', () => {
  renderTable([bottle('b1', { bottleSize: '1500ml' }), bottle('b2', { bottleSize: '1500ml', price: 60 })]);
  expect(headers()).not.toContain('cellarVintage.table.size');
  expect(sharedLine()).not.toBeNull();
  expect(sharedLine().textContent).not.toContain('750');
});

test('one bottle: its own values in the row, no shared line', () => {
  renderTable([bottle('b1')]);
  expect(sharedLine()).toBeNull();
  expect(headers()).toEqual([
    'cellarVintage.table.place', 'cellarVintage.table.price', 'cellarVintage.table.shop', 'cellarVintage.table.bought',
  ]);
  expect(within(rows()[0]).getByText('25 USD')).toBeInTheDocument();
});

test('the spare width goes to the note, or else to an empty column', () => {
  const { unmount } = renderTable([bottle('b1', { notes: 'A' }), bottle('b2', { notes: 'B', price: 30 })], { showNote: true });
  expect(rows()[0].querySelector('.cvt-note')).toHaveClass('cvt-fill');
  expect(rows()[0].querySelectorAll('.cvt-fill')).toHaveLength(1);
  unmount();
  renderTable([bottle('b1'), bottle('b2', { price: 30 })], { showNote: false });
  const spacer = rows()[0].querySelector('.cvt-fill');
  expect(spacer).toHaveAttribute('aria-hidden', 'true');
  expect(spacer).toBeEmptyDOMElement();
});

test('every row ends with its menu, for a viewer too', () => {
  renderTable([bottle('b1'), bottle('b2')], { canEdit: false });
  expect(rows().map((r) => r.lastElementChild.textContent)).toEqual(['menu b1', 'menu b2']);
});

describe('the way to the purchase details of several bottles', () => {
  const link = () => document.querySelector('.cvb-inline-link');

  test('all filled in and shared: a quiet "Change" at the end of what they share', () => {
    renderTable([bottle('b1'), bottle('b2')]);
    expect(sharedLine()).toContainElement(link());
    expect(link()).toHaveTextContent('cellarVintage.table.purchaseChangeShort');
    expect(link()).toHaveAccessibleName('cellarVintage.table.purchaseChange');
    expect(document.querySelector('.cvt-toolbar')).toBeNull();
  });

  test('all filled in but nothing shared: under the bottles', () => {
    renderTable([bottle('b1'), bottle('b2', { price: 30, purchaseLocation: 'Other', purchaseDate: '2025-01-01T00:00:00.000Z' })]);
    expect(sharedLine()).toBeNull();
    expect(document.querySelector('.cvt-more')).toHaveTextContent('cellarVintage.table.purchaseChange');
  });

  test.each([
    ['addPriceAndShop', { price: null, purchaseLocation: '' }],
    ['addPrice', { price: null }],
    ['addShop', { purchaseLocation: null }],
    ['addDate', { purchaseDate: null }],
  ])('something missing on a bottle: %s, under the bottles', (key, over) => {
    renderTable([bottle('b1'), bottle('b2', over)]);
    expect(document.querySelector('.cvt-more')).toContainElement(link());
    expect(link()).toHaveTextContent(`cellarVintage.table.${key}`);
  });

  test('choosing starts at the top with every bottle ticked, and the keyboard follows there and back', () => {
    renderTable([bottle('b1'), bottle('b2', { price: 30 })]);
    fireEvent.click(link());
    expect(screen.getByText('cellarVintage.table.purchaseWhich')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'cellarVintage.table.purchaseContinue:{"count":2}' })).toHaveFocus();
    expect(link()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    expect(link()).toHaveFocus();
  });

  test('one bottle, or a viewer: no link', () => {
    const { unmount } = renderTable([bottle('b1', { price: null })]);
    expect(link()).toBeNull();
    unmount();
    renderTable([bottle('b1', { price: null }), bottle('b2')], { canEdit: false });
    expect(link()).toBeNull();
  });
});
