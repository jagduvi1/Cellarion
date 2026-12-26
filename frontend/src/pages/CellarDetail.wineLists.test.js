import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import CellarDetail from './CellarDetail';

// The cellar page's two ways to its wine lists, the ⋮ menu and the Overview
// tab, are there for everyone the cellar is shared with.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k) => k, i18n: { language: 'en' } }),
}));
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });

const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
beforeEach(() => {
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('localStorage', memoryStorage());
});
afterEach(() => vi.unstubAllGlobals());

const show = async (userRole) => {
  const cellar = { _id: 'c1', name: 'Home', userRole, user: { username: 'edwin' }, bottleCount: 0 };
  const api = vi.fn(async (url) => {
    if (url.startsWith('/api/cellars/c1?')) {
      return ok({ cellar, bottles: { items: [], total: 0 }, facets: {}, baseFacets: {}, facetMeta: {} });
    }
    if (url === '/api/cellars') return ok({ cellars: [cellar] });
    if (url.startsWith('/api/racks')) return ok({ racks: [] });
    if (url.startsWith('/api/climate/')) return ok({ devices: [] });
    return ok({});
  });
  auth = { apiFetch: api, user: { id: 'u1', preferences: {} }, updatePreferences: vi.fn(async () => ({ success: true })) };
  render(
    <MemoryRouter initialEntries={['/cellars/c1']}>
      <Routes><Route path="/cellars/:id" element={<CellarDetail />} /></Routes>
    </MemoryRouter>,
  );
  await screen.findByText(userRole === 'viewer' ? 'cellarDetail.noBottles' : 'cellarDetail.addFirstBottle');
};
const toLists = () => screen.getAllByRole('link').filter((a) => a.getAttribute('href') === '/cellars/c1/wine-lists');

test.each(['owner', 'editor', 'viewer'])('the %s finds the wine lists in the menu and on the Overview tab', async (role) => {
  await show(role);
  expect(toLists()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'cellarDetail.moreActions' }));
  expect(toLists()).toHaveLength(1);
  // What is the owner's alone stays so.
  expect(Boolean(screen.queryByText('cellarDetail.share'))).toBe(role === 'owner');

  fireEvent.click(screen.getByRole('button', { name: 'cellarDetail.tabOverview' }));
  expect(toLists()).toHaveLength(2);
});
