import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// The wishlist's search box and its type filter. The server does the
// matching (GET /api/wishlist, pinned by routes/wishlist.search.mongo.test.js);
// the page sends what the member picked and typed, and says so when nothing
// matches rather than calling the list empty.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k) => k }),
  Trans: ({ i18nKey }) => <span>{i18nKey}</span>,
}));
vi.mock('../components/WineImage', () => ({ default: () => null }));
vi.mock('../components/AddToCellarButton', () => ({ default: () => null }));
vi.mock('../hooks/useTaxonomyNames', () => ({ default: () => ({ byId: {}, byName: { Italy: 'Italia', Piedmont: 'Piemonte' } }) }));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
let items;
const api = vi.fn(async () => ok({ items, total: items.length }));

const { default: Wishlist } = await import('./Wishlist');
const renderPage = () => render(<MemoryRouter><Wishlist /></MemoryRouter>);
const lastQuery = () => new URLSearchParams(api.mock.calls.at(-1)[0].split('?')[1]);

beforeEach(() => {
  api.mockClear();
  auth = { apiFetch: api, user: { id: 'u1', preferences: {} } };
  items = [{
    _id: 'i1', status: 'wanted', priority: 'medium',
    wineDefinition: { _id: 'w1', name: 'Wine i1', producer: 'P', type: 'red' },
  }];
});

test('the type filter offers every wine type and Other, by their translated labels', async () => {
  renderPage();
  await screen.findByText('Wine i1');

  const filter = screen.getByRole('combobox', { name: 'wishlist.typeFilter' });
  const options = [...filter.querySelectorAll('option')].map((o) => [o.value, o.textContent]);
  expect(options).toEqual([
    ['', 'wishlist.typeAll'],
    ['red', 'statistics.typeLabels.red'],
    ['white', 'statistics.typeLabels.white'],
    ['rosé', 'statistics.typeLabels.rosé'],
    ['sparkling', 'statistics.typeLabels.sparkling'],
    ['dessert', 'statistics.typeLabels.dessert'],
    ['fortified', 'statistics.typeLabels.fortified'],
    ['other', 'statistics.typeLabels.other'],
  ]);
  expect(lastQuery().has('type')).toBe(false);
});

test('picking a type asks the server for that type, from the first page', async () => {
  renderPage();
  await screen.findByText('Wine i1');

  fireEvent.change(screen.getByRole('combobox', { name: 'wishlist.typeFilter' }), { target: { value: 'rosé' } });

  await waitFor(() => expect(lastQuery().get('type')).toBe('rosé'));
  expect(lastQuery().get('skip')).toBe('0');
  expect(lastQuery().get('status')).toBe('wanted');
});

test('the type filter and the search go together, and "All types" drops the type again', async () => {
  renderPage();
  await screen.findByText('Wine i1');

  fireEvent.change(screen.getByRole('combobox', { name: 'wishlist.typeFilter' }), { target: { value: 'sparkling' } });
  const box = screen.getByPlaceholderText('wishlist.searchPlaceholder');
  fireEvent.change(box, { target: { value: '  shop.example  ' } });
  fireEvent.submit(box.closest('form'));

  await waitFor(() => expect(lastQuery().get('search')).toBe('shop.example'));
  expect(lastQuery().get('type')).toBe('sparkling');

  fireEvent.change(screen.getByRole('combobox', { name: 'wishlist.typeFilter' }), { target: { value: '' } });
  await waitFor(() => expect(lastQuery().has('type')).toBe(false));
  expect(lastQuery().get('search')).toBe('shop.example');
});

test('a filter that matches nothing says so, and does not call the wishlist empty', async () => {
  renderPage();
  await screen.findByText('Wine i1');

  items = [];
  fireEvent.change(screen.getByRole('combobox', { name: 'wishlist.typeFilter' }), { target: { value: 'fortified' } });

  expect(await screen.findByText('wishlist.noMatches')).toBeInTheDocument();
  expect(screen.queryByText('wishlist.emptyWanted')).toBeNull();
  expect(screen.queryByText('wishlist.addFirstWine')).toBeNull();
});

test('with no filter and no search, an empty wishlist still invites the first wine', async () => {
  items = [];
  renderPage();

  expect(await screen.findByText('wishlist.emptyWanted')).toBeInTheDocument();
  expect(screen.getByText('wishlist.addFirstWine')).toBeInTheDocument();
  expect(screen.queryByText('wishlist.noMatches')).toBeNull();
});

test('the country and region show in the reader\'s language', async () => {
  items[0].wineDefinition = { ...items[0].wineDefinition, country: { name: 'Italy' }, region: { name: 'Piedmont' } };
  renderPage();
  await screen.findByText('Wine i1');
  expect(screen.getByText('Italia')).toHaveClass('wine-meta-place');
  expect(screen.getByText('Piemonte')).toHaveClass('wine-meta-place');
});
