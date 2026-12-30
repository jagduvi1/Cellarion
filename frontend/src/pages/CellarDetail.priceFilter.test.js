import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import CellarDetail from './CellarDetail';

// "Price paid" on the cellar page: a range chosen in the filter is sent to the
// server with its currency, shows as one chip, arrives by link, and comes off
// again by its chip. A cellar without a single price is not offered it.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k, d, o) => (o ? `${k}:${Object.values(o).join('|')}` : k), i18n: { language: 'en' } }),
}));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const CELLAR = { _id: 'c1', name: 'Home', userRole: 'owner', bottleCount: 2 };
const bottle = (n) => ({ _id: `b${n}`, status: 'active', vintage: '2019', cellar: 'c1', wineDefinition: { _id: 'w1', name: 'Wine' } });
let totalValue;

const api = vi.fn(async (url) => {
  if (url.startsWith('/api/cellars/c1?')) {
    return ok({
      cellar: CELLAR,
      bottles: { items: [{ key: 'w1::2019::750ml', count: 2, bottles: [bottle(1), bottle(2)] }], total: 1, bottleTotal: 2, grouped: true },
      facets: {}, baseFacets: {}, facetMeta: {},
    });
  }
  if (url === '/api/cellars/c1/maturity-counts') return ok({ maturity: {}, total: 2 });
  if (url.startsWith('/api/cellars/c1/statistics')) return ok({ statistics: { totalBottles: 2, uniqueWines: 1, totalValue, convertedTotal: totalValue, convertedAverage: totalValue / 2 } });
  if (url === '/api/cellars') return ok({ cellars: [CELLAR] });
  if (url.startsWith('/api/racks')) return ok({ racks: [] });
  if (url.startsWith('/api/climate/')) return ok({ devices: [] });
  return ok({});
});

const cellarCalls = () => api.mock.calls.map(([u]) => u).filter((u) => u.startsWith('/api/cellars/c1?'))
  .map((u) => new URLSearchParams(u.split('?')[1]));
const lastCall = () => cellarCalls()[cellarCalls().length - 1];
const chips = () => Array.from(document.querySelectorAll('.active-filter-chip')).map((c) => c.textContent.replace('×', ''));

const memoryStorage = () => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
  };
};

beforeEach(() => {
  api.mockClear();
  totalValue = 60;
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('localStorage', memoryStorage());
  auth = { apiFetch: api, user: { id: 'u1', preferences: { currency: 'CHF' } }, updatePreferences: vi.fn(async () => ({ success: true })) };
});
afterEach(() => vi.unstubAllGlobals());

const renderAt = (url) => render(
  <MemoryRouter initialEntries={[url]}>
    <Routes><Route path="/cellars/:id" element={<CellarDetail />} /></Routes>
  </MemoryRouter>,
);

const openFilter = async () => fireEvent.click(await screen.findByLabelText('cellarDetail.toggleFilters'));

test('a range chosen in the filter goes to the server in the member\'s currency, and is one chip', async () => {
  renderAt('/cellars/c1');
  await openFilter();
  await screen.findByText('bottleDetail.pricePaid');
  const [from, to] = ['#bfm-price-min', '#bfm-price-max'].map((id) => document.querySelector(id));
  fireEvent.change(from, { target: { value: '20' } });
  fireEvent.blur(from);
  await waitFor(() => expect(lastCall().get('minPrice')).toBe('20'));
  fireEvent.change(to, { target: { value: '50' } });
  fireEvent.blur(to);
  await waitFor(() => expect(Object.fromEntries(lastCall())).toMatchObject({ minPrice: '20', maxPrice: '50', priceCurrency: 'CHF' }));
  expect(chips()).toEqual(['cellarDetail.ratingChipRange:20 CHF|50 CHF']);

  fireEvent.click(document.querySelector('.active-filter-chip-remove'));
  await waitFor(() => expect(lastCall().get('minPrice')).toBeNull());
  expect(lastCall().get('maxPrice')).toBeNull();
  expect(lastCall().get('priceCurrency')).toBeNull();
  expect(chips()).toEqual([]);
});

test('a link carries a range', async () => {
  renderAt('/cellars/c1?maxPrice=30&priceCurrency=EUR');
  await waitFor(() => expect(cellarCalls().length).toBeGreaterThan(0));
  expect(Object.fromEntries(lastCall())).toMatchObject({ maxPrice: '30', priceCurrency: 'EUR' });
  await waitFor(() => expect(chips()).toEqual(['cellarDetail.ratingChipMax:30 EUR']));
});

test('a cellar without a single price is not offered the filter', async () => {
  totalValue = 0;
  renderAt('/cellars/c1');
  await waitFor(() => expect(api.mock.calls.some(([u]) => u.startsWith('/api/cellars/c1/statistics'))).toBe(true));
  await openFilter();
  await screen.findByText('cellarDetail.filterModalTitle');
  await waitFor(() => expect(screen.queryByText('bottleDetail.pricePaid')).not.toBeInTheDocument());
});
