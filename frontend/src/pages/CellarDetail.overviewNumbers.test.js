import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import i18n from 'i18next';
import CellarDetail from './CellarDetail';

// The value cards on the Overview tab follow the language chosen in the app,
// in whole units: Bokmål writes 3 006 NOK, never 3005.89 NOK.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k) => k, i18n: { language: 'nb' } }),
}));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const CELLAR = { _id: 'c1', name: 'Home', userRole: 'owner', bottleCount: 13 };

const api = vi.fn(async (url) => {
  if (url.startsWith('/api/cellars/c1/statistics')) {
    return ok({ statistics: { totalBottles: 13, uniqueWines: 12, convertedTotal: 3005.89, convertedAverage: 231.22 } });
  }
  if (url.startsWith('/api/cellars/c1?')) {
    return ok({ cellar: CELLAR, bottles: { items: [], total: 0 }, facets: {}, baseFacets: {}, facetMeta: {} });
  }
  if (url === '/api/cellars') return ok({ cellars: [CELLAR] });
  if (url.startsWith('/api/racks')) return ok({ racks: [] });
  if (url.startsWith('/api/climate/')) return ok({ devices: [] });
  return ok({});
});

const memoryStorage = () => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
  };
};

let language;
beforeEach(() => {
  language = i18n.language;
  i18n.language = 'nb';
  vi.stubGlobal('navigator', { ...navigator, language: 'en-US' });
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('localStorage', memoryStorage());
  auth = {
    apiFetch: api,
    user: { id: 'u1', preferences: { currency: 'NOK' } },
    updatePreferences: vi.fn(async () => ({ success: true })),
  };
});
afterEach(() => {
  i18n.language = language;
  vi.unstubAllGlobals();
});

test('the total value and the average price are whole units in the app language', async () => {
  render(
    <MemoryRouter initialEntries={['/cellars/c1?tab=overview']}>
      <Routes><Route path="/cellars/:id" element={<CellarDetail />} /></Routes>
    </MemoryRouter>,
  );
  // Intl separates groups with a no-break space.
  expect(await screen.findByText((_, el) => el.tagName === 'H2' && /^3\s006 NOK$/.test(el.textContent))).toBeInTheDocument();
  expect(screen.getByText((_, el) => el.tagName === 'H2' && el.textContent === '231 NOK')).toBeInTheDocument();
});
