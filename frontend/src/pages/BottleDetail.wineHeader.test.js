import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// The shared top of the vintage and bottle pages (early access, flag
// wineHeader): the bottle page shows the wine first, as the vintage page
// does — name and vintage, producer · region · country, the "Bottle" and
// type pills, and the slot with the link to the vintage — and a small photo
// that opens the gallery (HeroImage, with "Set as default", the credit and
// "Pending review") in a window. "Add a photo" moves to the ⋮ menu. With the
// flag off the page keeps its own header and wine card.

vi.mock('react-i18next', () => {
  const t = (key) => key;
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});
vi.mock('../components/AuthImage', () => ({ default: ({ src }) => <img src={src} alt="" /> }));
vi.mock('../components/bottle/HeroImage', () => ({ default: ({ isPending }) => <div data-testid="hero">{String(isPending)}</div> }));
vi.mock('../components/bottle/ViewDetails', () => ({ default: () => null }));
vi.mock('../components/bottle/EditForm', () => ({ default: () => null }));
vi.mock('../components/BottleJourney', () => ({ default: () => null }));
vi.mock('../components/bottle/OwnerInquiryCard', () => ({ default: () => null }));
vi.mock('../components/bottle/PersonalDataCard', () => ({ default: () => null }));
vi.mock('../components/bottle/LotHistory', () => ({ default: () => null }));
vi.mock('../components/bottle/TastingProfileCard', () => ({ default: () => null }));
vi.mock('../components/bottle/WineReviewsCard', () => ({ default: () => null }));
vi.mock('../components/ShareButton', () => ({ default: () => null }));
vi.mock('../components/BetaBadge', () => ({ default: ({ feature }) => <div data-testid="beta-badge">{feature}</div> }));
vi.mock('../components/ImageUpload', () => ({ default: ({ bottleId, wineDefinitionId }) => <div data-testid="upload">{bottleId}:{wineDefinitionId}</div> }));
vi.mock('../components/CollapsibleBlock', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('../utils/collapsedBlocks', () => ({
  useCollapsedBlocks: () => ({ isCollapsed: () => false, toggle: () => {}, expand: () => {} }),
}));
let flagOn = true;
vi.mock('../utils/featureFlags', () => ({ useFeature: (key) => key === 'wineHeader' && flagOn }));
vi.mock('../utils/currency', () => ({ fetchRates: async () => null }));
let reviewed = true;
vi.mock('../utils/contributionReview', () => ({ useContributionReviewed: () => reviewed }));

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

afterEach(() => { flagOn = true; reviewed = true; taxonomyNames = { byId: {}, byName: {} }; });

test('the wine first: name and vintage, producer · region · country, the two pills, the slot and the vintage link', async () => {
  setup();
  renderPage();
  const h1 = await screen.findByRole('heading', { level: 1 });
  expect(h1).toHaveTextContent('Barolo Cannubi 2016');
  const header = document.querySelector('.wine-header');
  expect(header.querySelector('.wine-header-origin').textContent).toBe('Borgogno · Piedmont · Italy');
  expect(within(header).getByText('bottleDetail.kind')).toHaveClass('page-kind');
  expect(header.querySelector('.wine-type-pill.red')).not.toBeNull();
  expect(within(header).getByRole('link', { name: /bottleDetail\.allOfVintage/ })).toHaveAttribute('href', '/cellars/c1/vintages/w1/2016');
  expect(screen.getByTestId('beta-badge')).toHaveTextContent('wineHeader');
  // The old wine card is gone, and no photo means the drawn bottle, not a button.
  expect(document.querySelector('.bd-wine-header')).toBeNull();
  expect(screen.queryByLabelText('wineHeader.openPhotos')).toBeNull();
  expect(header.querySelector('.bottle-placeholder')).not.toBeNull();
});

test('a photo opens the gallery in a window; "Add a photo" is in the ⋮ menu', async () => {
  setup({ defaultImageUrl: 'https://img.example/barolo.webp' });
  renderPage();
  const open = await screen.findByLabelText('wineHeader.openPhotos');
  expect(open.querySelector('img')).toHaveAttribute('src', 'https://img.example/barolo.webp');
  expect(screen.queryByTestId('hero')).toBeNull();
  fireEvent.click(open);
  expect(await screen.findByTestId('hero')).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('common.close'));

  fireEvent.click(screen.getAllByLabelText('cellarDetail.moreActions')[0]);
  fireEvent.click(screen.getAllByRole('menuitem', { name: /bottleDetail\.contributePhotoAction/ })[0]);
  expect(await screen.findByTestId('upload')).toHaveTextContent('b1:w1');
});

test('"Add a photo" says who will see the photo, as the other uploads do', async () => {
  const openAddPhoto = async () => {
    renderPage();
    await screen.findByRole('heading', { level: 1 });
    fireEvent.click(screen.getAllByLabelText('cellarDetail.moreActions')[0]);
    fireEvent.click(screen.getAllByRole('menuitem', { name: /bottleDetail\.contributePhotoAction/ })[0]);
    return within(await screen.findByRole('dialog'));
  };
  setup();
  expect((await openAddPhoto()).getByText('bottleDetail.imageNotice')).toBeInTheDocument();
  cleanup();

  // On a server whose admin turned review off, the photo is public at once.
  reviewed = false;
  setup();
  const dialog = await openAddPhoto();
  expect(dialog.getByText('bottleDetail.imageNoticeUnreviewed')).toBeInTheDocument();
  expect(dialog.queryByText('bottleDetail.imageNotice')).toBeNull();
});

test('a wine whose producer is not confirmed yet says so in the origin line', async () => {
  setup();
  answer.bottle.wineDefinition = { ...WINE, producer: '' };
  renderPage();
  await screen.findByRole('heading', { level: 1 });
  expect(document.querySelector('.wine-header-origin').textContent).toBe('bottleDetail.producerPending · Piedmont · Italy');
});

test('flag off: the page keeps its own header and wine card', async () => {
  flagOn = false;
  setup();
  renderPage();
  const h1 = await screen.findByRole('heading', { level: 1 });
  expect(h1).toHaveTextContent('Barolo Cannubi');
  expect(document.querySelector('.wine-header')).toBeNull();
  expect(document.querySelector('.bd-wine-header')).not.toBeNull();
  expect(screen.getByTestId('hero')).toBeInTheDocument();
});

test('the region and country show in the reader\'s language, with the flag on and off', async () => {
  taxonomyNames = { byId: {}, byName: { Piedmont: 'Piemonte', Italy: 'Italia' } };
  setup();
  renderPage();
  await screen.findByRole('heading', { level: 1 });
  expect(document.querySelector('.wine-header-origin').textContent).toBe('Borgogno\u00a0· Piemonte\u00a0· Italia');
  cleanup();

  flagOn = false;
  setup();
  renderPage();
  await screen.findByRole('heading', { level: 1 });
  expect(document.querySelector('.bd-country').textContent).toBe('\u00a0· Italia');
});
