import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// The wine page under the same top as the vintage and bottle pages (flag
// winePages): a member sees which vintages they have of it, a visitor gets the
// same page without that, and with the structure as the one line they are sent.

// t echoes the key and its options so a test can see what was interpolated.
const t = (k, o) => {
  if (!o || typeof o !== 'object') return k;
  const opts = Object.fromEntries(Object.entries(o).filter(([key]) => key !== 'defaultValue'));
  return Object.keys(opts).length ? `${k}|${JSON.stringify(opts)}` : k;
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t }) }));
vi.mock('../components/Layout', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('../components/SEOHead', () => ({ default: () => null }));
vi.mock('../components/WineImage', () => ({ default: () => null }));
vi.mock('../components/WineDiscussionsPanel', () => ({ default: () => null }));
vi.mock('../components/AddToCellarButton', () => ({ default: () => <button type="button">add-to-cellar</button> }));
// The reader's names for a country and region; empty means every name shows as stored.
let taxonomyNames = { byId: {}, byName: {} };
vi.mock('../hooks/useTaxonomyNames', () => ({ default: () => taxonomyNames }));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const WINE = {
  _id: 'a1b2c3d4e5f6a1b2c3d4e5f6', slug: 'caiarossa-pergolaia-bianco', name: 'Pergolaia Bianco', producer: 'Caiarossa', type: 'white',
  region: { name: 'Tuscany' }, country: { name: 'Italy' }, grapes: [{ name: 'Vermentino' }, { name: 'Viognier' }],
};
const CONTEXT = {
  region: { name: 'Tuscany', path: '/regions/tuscany', excerpt: 'Tuscany is one of Italy’s most iconic wine regions.' },
  country: { name: 'Italy', path: null, excerpt: null },
  grapes: [
    { name: 'Vermentino', path: '/grapes/vermentino', excerpt: 'Vermentino is a white grape of the Mediterranean coast.' },
    { name: 'Viognier', path: null, excerpt: null },
  ],
  sameProducer: [{ name: 'Aria di Caiarossa', producer: 'Caiarossa', type: 'red', place: 'Costa Toscana', path: '/wines/caiarossa-aria-di-caiarossa' }],
  similar: [{ name: 'Costa Toscana Bianco', producer: 'Podere La Regola', type: 'white', place: 'Costa Toscana', path: '/wines/podere-la-regola-costa-toscana-bianco' }],
  reviewedVintages: 1,
};
const WINDOW = { vintage: '2025', relative: false, earlyFrom: 2025, earlyUntil: 2027, peakFrom: 2027, peakUntil: 2029, lateFrom: 2029, lateUntil: 2031 };

let body;
const fetchWine = vi.fn(async () => ok(body));
globalThis.fetch = fetchWine;

const { default: WineDetail } = await import('./WineDetail');

const { __setFeatureFlagsForTest } = await import('../utils/featureFlags');
beforeEach(() => { __setFeatureFlagsForTest([{ key: 'winePages', state: 'everyone' }]); });
afterEach(() => { __setFeatureFlagsForTest([]); });

const renderPage = (state) => render(
  <MemoryRouter initialEntries={[{ pathname: `/wines/${WINE.slug}`, state }]}>
    <Routes>
      <Route path="/wines/:idOrSlug" element={<WineDetail />} />
    </Routes>
  </MemoryRouter>,
);

const PROFILE = { description: 'Citrus and white flowers.', source: 'curator' };

test('a member: the vintages they have, the facts, the structure on five steps, and back to where they came from', async () => {
  auth = {
    user: { id: 'u1', preferences: { ratingScale: '5' } },
    apiFetch: vi.fn(async (url) => (url.endsWith('/own-vintages')
      ? ok({ vintages: [{ vintage: '2024', bottles: 2, onOrder: 0, drunk: 0, status: 'peak', cellars: [{ id: 'c1', name: 'Home', bottles: 2 }] }] })
      : ok({ wine: { ...WINE, aiProfile: { ...PROFILE, body: 'medium', acidity: 'high' } }, context: { ...CONTEXT, drinkWindows: [WINDOW] } }))),
  };
  renderPage({ fromVintage: '/cellars/c1/vintages/w1/2024' });
  expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Pergolaia Bianco');
  const mine = (await screen.findByRole('heading', { name: 'winePages.inYourCellar' })).closest('section');
  expect(within(mine).getByRole('link')).toHaveAttribute('href', `/cellars/c1/vintages/${WINE._id}/2024`);
  expect(document.querySelectorAll('.wp-bar-row')).toHaveLength(2);
  expect(screen.getByRole('link', { name: /backToVintage/ })).toHaveAttribute('href', '/cellars/c1/vintages/w1/2024');
  const facts = screen.getByRole('heading', { name: 'winePages.facts' }).closest('section');
  expect(within(facts).getByRole('link', { name: 'Tuscany' })).toHaveAttribute('href', '/regions/tuscany');
  expect(screen.getByRole('button', { name: 'add-to-cellar' })).toBeInTheDocument();
});

test('a visitor: no cellar, no actions, no back link; their one line of structure and the sign-up offer', async () => {
  auth = { apiFetch: fetchWine, user: null };
  body = { wine: { ...WINE, aiProfile: { ...PROFILE, style: 'medium-bodied, high acidity, dry' } }, context: CONTEXT };
  renderPage();
  await screen.findByRole('heading', { level: 1 });
  expect(screen.queryByRole('heading', { name: 'winePages.inYourCellar' })).toBeNull();
  expect(document.querySelector('.wp-bars')).toBeNull();
  expect(document.querySelector('.bd-ai-chip--style')).not.toBeNull();
  expect(document.querySelector('.back-link')).toBeNull();
  expect(screen.queryByRole('button', { name: 'add-to-cellar' })).toBeNull();
  expect(screen.getByRole('link', { name: 'wineDetail.signUp' })).toHaveAttribute('href', '/login?mode=register');
});

test('an address from outside the app is never taken as the way back', async () => {
  auth = { user: { id: 'u1', preferences: {} }, apiFetch: vi.fn(async (url) => (url.endsWith('/own-vintages') ? ok({ vintages: [] }) : ok({ wine: WINE, context: null }))) };
  renderPage({ fromVintage: 'https://elsewhere.example/cellars/x' });
  await screen.findByRole('heading', { level: 1 });
  expect(document.querySelector('.back-link')).toHaveAttribute('href', '/cellars');
});
