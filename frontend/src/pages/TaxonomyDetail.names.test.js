import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// The public country and region pages show the place names a reader sees in
// the reader's language: the heading, the country link, the region chips and
// each wine's region. The SEO title and the JSON-LD are not part of this.

vi.mock('react-i18next', async (orig) => ({ ...(await orig()), useTranslation: () => ({ t: (k) => k }) }));
vi.mock('../components/MarkdownText', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../components/SEOHead', () => ({ default: () => null }));
vi.mock('../hooks/useTaxonomyNames', () => ({
  default: () => ({ byId: {}, byName: { France: 'Frankrike', 'Rhône Valley': 'Rhônedalen', Burgundy: 'Burgund' } }),
}));

const { default: CountryDetail } = await import('./CountryDetail');
const { default: RegionDetail } = await import('./RegionDetail');

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
afterEach(() => { vi.unstubAllGlobals(); });

test('the country page: heading, region chips and each wine\'s region', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ok({
    country: { _id: 'c1', name: 'France', slug: 'france', code: 'FR' },
    regions: [{ _id: 'r1', name: 'Burgundy', slug: 'burgundy' }, { _id: 'r2', name: 'Alsace', slug: 'alsace' }],
    wines: [{ _id: 'w1', name: 'Hermitage', producer: 'Chave', region: { name: 'Rhône Valley' } }],
    total: 1,
  })));
  render(<MemoryRouter initialEntries={['/countries/france']}><Routes><Route path="/countries/:slug" element={<CountryDetail />} /></Routes></MemoryRouter>);
  expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Frankrike');
  expect(screen.getByRole('link', { name: 'Burgund' })).toHaveAttribute('href', '/regions/burgundy');
  expect(screen.getByRole('link', { name: 'Alsace' })).toBeInTheDocument();
  expect(screen.getByText('Rhônedalen')).toHaveClass('taxonomy-wine-meta');
});

test('the region page: heading and the link to its country', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ok({
    region: { _id: 'r1', name: 'Rhône Valley', slug: 'rhone-valley', country: { _id: 'c1', name: 'France', slug: 'france' } },
    wines: [],
    total: 0,
  })));
  render(<MemoryRouter initialEntries={['/regions/rhone-valley']}><Routes><Route path="/regions/:slug" element={<RegionDetail />} /></Routes></MemoryRouter>);
  expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Rhônedalen');
  expect(screen.getByRole('link', { name: 'Frankrike' })).toHaveAttribute('href', '/countries/france');
});
