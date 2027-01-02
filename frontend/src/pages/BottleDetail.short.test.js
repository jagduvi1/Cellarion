import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// The bottle page is short: where it is, what it cost, its note,
// occasion and reservation, and the way to its vintage. What it shares with
// the other bottles of the vintage is not repeated here.

vi.mock('react-i18next', () => {
  const t = (key) => key;
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});
vi.mock('../components/AuthImage', () => ({ default: ({ src }) => <img src={src} alt="" /> }));
vi.mock('../components/bottle/HeroImage', () => ({ default: ({ isPending }) => <div data-testid="hero">{String(isPending)}</div> }));
vi.mock('../components/bottle/EditForm', () => ({
  default: ({ bottle, onSaved }) => <button type="button" onClick={() => onSaved({ ...bottle, notes: 'For the summer' })}>save-stub</button>,
}));
vi.mock('../components/BottleJourney', () => ({ default: () => null }));
vi.mock('../components/bottle/OwnerInquiryCard', () => ({ default: () => null }));
vi.mock('../components/bottle/PersonalDataCard', () => ({ default: () => <div data-testid="personal" /> }));
vi.mock('../components/bottle/ConsumedDetails', () => ({ default: () => <div data-testid="consumed" /> }));
vi.mock('../components/ShareButton', () => ({ default: () => null }));
vi.mock('../components/ImageUpload', () => ({ default: ({ bottleId, wineDefinitionId }) => <div data-testid="upload">{bottleId}:{wineDefinitionId}</div> }));
vi.mock('../components/CollapsibleBlock', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('../utils/collapsedBlocks', () => ({
  useCollapsedBlocks: () => ({ isCollapsed: () => false, toggle: () => {}, expand: () => {} }),
}));
vi.mock('../utils/currency', () => ({ fetchRates: async () => null, convertAmountHistorical: () => null }));
vi.mock('../utils/contributionReview', () => ({ useContributionReviewed: () => true }));

// The reader's names for a country and region (the display-name map); empty
// means every name shows as stored.
let taxonomyNames = { byId: {}, byName: {} };
vi.mock('../hooks/useTaxonomyNames', () => ({ default: () => taxonomyNames }));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const WINE = {
  _id: 'w1', name: 'Barolo Cannubi', producer: 'Borgogno', type: 'red',
  region: { name: 'Piedmont' }, country: { name: 'Italy' },
};
let answer;
const setup = (over = {}) => {
  answer = {
    bottle: { _id: 'b1', cellar: 'c1', status: 'active', vintage: '2016', wineDefinition: WINE },
    userRole: 'owner',
    rackInfo: { rackId: 'r1', rackName: 'Left wall', position: 3 },
    ...over,
  };
  auth = { apiFetch: vi.fn(async (url) => (url === '/api/bottles/b1' ? ok(answer) : ok({}))), user: { id: 'u1', preferences: { ratingScale: '5' } } };
};

const { default: BottleDetail } = await import('./BottleDetail');
const renderPage = () => render(
  <MemoryRouter initialEntries={['/cellars/c1/bottles/b1']}>
    <Routes>
      <Route path="/cellars/:id/bottles/:bottleId" element={<BottleDetail />} />
    </Routes>
  </MemoryRouter>,
);

const facts = () => [...document.querySelectorAll('.wp-row')].map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent.trim()]);
const FULL = {
  _id: 'b1', cellar: 'c1', status: 'active', vintage: '2016', wineDefinition: WINE, bottleSize: '750ml',
  price: 400, currency: 'EUR', purchaseLocation: 'Vinmonopolet', drinkFrom: 2020, drinkTo: 2099, notes: 'For the cheese', occasion: 'Anniversary',
};

test('only what belongs to this bottle, and the way to its vintage', async () => {
  setup({ bottle: FULL });
  renderPage();
  await screen.findByRole('heading', { name: 'winePages.thisBottle' });
  expect(facts()).toEqual([
    ['bottleDetail.size', expect.any(String)],
    ['bottleDetail.pricePaid', expect.stringMatching(/^400.* EUR/)],
    ['cellarVintage.table.shop', 'Vinmonopolet'],
    ['cellarVintage.yourWindow', '2020–2099'],
  ]);
  expect(screen.getByText('For the cheese')).toBeInTheDocument();
  expect(screen.getByText('Anniversary')).toBeInTheDocument();
  expect(screen.getByTestId('personal')).toBeInTheDocument();
  // No tasting profile, reviews, price or wine record: those are the vintage's.
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['winePages.servingToday', 'winePages.thisBottle']);
  expect(screen.getByRole('link', { name: /winePages\.toVintage/ })).toHaveAttribute('href', '/cellars/c1/vintages/w1/2016');
  // Its place, and where it is in its window, stand at the top.
  expect(screen.getByRole('link', { name: 'drinkOne.slot' })).toBeInTheDocument();
  expect(document.querySelector('.wine-header .maturity-badge--peak')).not.toBeNull();
});

test('a drunk bottle: how it was drunk and the way to its vintage; no serving, no phase', async () => {
  setup({ bottle: { ...FULL, status: 'drank', consumedAt: '2026-01-02' }, rackInfo: null });
  renderPage();
  expect(await screen.findByTestId('consumed')).toBeInTheDocument();
  expect(screen.queryByText('winePages.servingToday')).toBeNull();
  expect(document.querySelector('.wine-header .maturity-badge')).toBeNull();
  expect(document.querySelector('.wine-header .bd-place')).toBeNull();
  expect(screen.getAllByRole('link', { name: /allOfVintage|toVintage/ })).toHaveLength(2);
});

test('a bottle whose wine is still a request has no vintage page to link to', async () => {
  setup({ bottle: { ...FULL, wineDefinition: null, pendingWineRequest: { wineName: 'Barolo', producer: 'X' } } });
  renderPage();
  await screen.findByRole('heading', { name: 'winePages.thisBottle' });
  expect(screen.queryByRole('link', { name: /toVintage|allOfVintage/ })).toBeNull();
});

test('a fix of theirs answered with another wine still shows, read by the page itself', async () => {
  setup({ bottle: FULL });
  const answerAll = auth.apiFetch.getMockImplementation();
  auth.apiFetch.mockImplementation(async (url) => (url === '/api/wine-proposals/mine?wine=w1'
    ? ok({ proposals: [{ status: 'rejected', decidedAt: new Date().toISOString(), rejectReason: 'The label says Brunate', moveTo: { _id: 'w2', name: 'Barolo Brunate', producer: 'Borgogno' } }] })
    : answerAll(url)));
  renderPage();
  expect(await screen.findByText('The label says Brunate')).toBeInTheDocument();
});

test('a save in the edit form shows on the page at once', async () => {
  setup({ bottle: FULL });
  renderPage();
  fireEvent.click((await screen.findAllByRole('button', { name: 'bottleDetail.editDetails' }))[0]);
  fireEvent.click(screen.getByText('save-stub'));
  expect(await screen.findByText('For the summer')).toBeInTheDocument();
  expect(screen.queryByText('For the cheese')).toBeNull();
});
