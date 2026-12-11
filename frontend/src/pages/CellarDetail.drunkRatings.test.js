import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import CellarDetail from './CellarDetail';

// "Count the bottles I drank" in the cellar page's filter: drunk ratings come
// only from the cellars the member owns (backend services/drunkRatings), so a
// cellar shared with them does not offer the switch, and "Clear all" turns it
// off with the rest.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k, o) => (o && o.count !== undefined ? `${k}:${o.count}` : k), i18n: { language: 'en' } }),
}));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const bottle = (n) => ({ _id: `b${n}`, status: 'active', vintage: '2019', cellar: 'c1', wineDefinition: { _id: 'w1', name: 'Wine' } });

let cellar;
const api = vi.fn(async (url) => {
  if (url.startsWith('/api/cellars/c1?')) {
    return ok({
      cellar,
      bottles: { items: [{ key: 'w1::2019::750ml', count: 1, bottles: [bottle(1)] }], total: 1, bottleTotal: 1, grouped: true },
      facets: {}, baseFacets: {}, facetMeta: {},
    });
  }
  if (url === '/api/cellars/c1/maturity-counts') return ok({ maturity: {}, total: 1 });
  if (url === '/api/cellars') return ok({ cellars: [cellar] });
  if (url.startsWith('/api/racks')) return ok({ racks: [] });
  if (url.startsWith('/api/climate/')) return ok({ devices: [] });
  return ok({});
});

const cellarCalls = () => api.mock.calls.map(([u]) => u).filter((u) => u.startsWith('/api/cellars/c1?'))
  .map((u) => new URLSearchParams(u.split('?')[1]));
const lastCall = () => cellarCalls()[cellarCalls().length - 1];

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
  cellar = { _id: 'c1', name: 'Home', userRole: 'owner', bottleCount: 1 };
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('localStorage', memoryStorage());
  auth = { apiFetch: api, user: { id: 'u1', preferences: {} }, updatePreferences: vi.fn(async () => ({ success: true })) };
});
afterEach(() => vi.unstubAllGlobals());

const renderAt = (url) => render(
  <MemoryRouter initialEntries={[url]}>
    <Routes><Route path="/cellars/:id" element={<CellarDetail />} /></Routes>
  </MemoryRouter>,
);

const openFilters = async () => {
  await waitFor(() => expect(cellarCalls().length).toBeGreaterThan(0));
  fireEvent.click(await screen.findByLabelText('cellarDetail.toggleFilters'));
  await screen.findByText('cellarDetail.ratingLabel');
};

test('the member\'s own cellar offers the switch', async () => {
  renderAt('/cellars/c1');
  await openFilters();
  expect(await screen.findByRole('button', { name: 'cellarDetail.drunkRatings' })).toBeInTheDocument();
});

test('a cellar shared with the member does not', async () => {
  cellar = { ...cellar, userRole: 'viewer' };
  renderAt('/cellars/c1');
  await openFilters();
  expect(screen.queryByRole('button', { name: 'cellarDetail.drunkRatings' })).toBeNull();
});

test('"Clear all" turns the switch off with the filters', async () => {
  sessionStorage.setItem('cellarFilters:c1', JSON.stringify({
    search: '', type: [], country: [], region: [], appellation: [], grapes: [], vintage: [], sweetnessCategory: [],
    minRating: '50', maxRating: '', maturity: [], unplaced: '', reserved: '', storage: '', drunkRatings: '1',
    producer: '', bottleSize: '', purchaseYear: '', ratingBand: '', sort: '-rating',
  }));
  renderAt('/cellars/c1');
  await waitFor(() => expect(lastCall()?.get('drunkRatings')).toBe('1'));
  fireEvent.click(await waitFor(() => {
    const clear = document.querySelector('.active-filters-clear');
    expect(clear).not.toBeNull();
    return clear;
  }));
  await waitFor(() => expect(lastCall().get('drunkRatings')).toBeNull());
  expect(lastCall().get('minRating')).toBeNull();
});
