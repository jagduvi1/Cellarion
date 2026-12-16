import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

// The pencil in the vintage page's bottle table opens a bottle straight in
// its edit form; saving or cancelling goes back to the vintage page, the
// edit being the errand. A copy to the other bottles that failed stays on
// the bottle page, where its banner says so.

vi.mock('react-i18next', () => {
  const t = (key, a, b) => {
    const vars = b && typeof b === 'object' ? b : (a && typeof a === 'object' ? a : undefined);
    return vars && vars.count !== undefined ? `${key}:${vars.count}` : key;
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});
// The page's cards are beside the point here.
vi.mock('../components/bottle/HeroImage', () => ({ default: () => null }));
vi.mock('../components/bottle/ViewDetails', () => ({ default: () => null }));
vi.mock('../components/bottle/EditForm', () => ({
  default: ({ bottle, onSaved, onCancel }) => (
    <div data-testid="edit-form">
      <button type="button" onClick={() => onSaved({ ...bottle, purchaseLocation: 'Vinmonopolet' })}>save-stub</button>
      <button type="button" onClick={() => onSaved(bottle, { error: 'nope' })}>save-lot-failed</button>
      <button type="button" onClick={onCancel}>cancel-stub</button>
    </div>
  ),
}));
vi.mock('../components/BottleJourney', () => ({ default: () => null }));
vi.mock('../components/bottle/OwnerInquiryCard', () => ({ default: () => null }));
vi.mock('../components/bottle/PersonalDataCard', () => ({ default: () => null }));
vi.mock('../components/bottle/LotHistory', () => ({ default: () => null }));
vi.mock('../components/bottle/TastingProfileCard', () => ({ default: () => null }));
vi.mock('../components/bottle/WineReviewsCard', () => ({ default: () => null }));
vi.mock('../components/ShareButton', () => ({ default: () => null }));
vi.mock('../components/CollapsibleBlock', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('../utils/collapsedBlocks', () => ({
  useCollapsedBlocks: () => ({ isCollapsed: () => false, toggle: () => {}, expand: () => {} }),
}));
vi.mock('../utils/featureFlags', () => ({ useFeature: () => false }));
vi.mock('../utils/currency', () => ({ fetchRates: async () => null }));
vi.mock('../components/ConsumeModal', () => ({
  ConsumeModal: ({ onConfirm }) => <button type="button" onClick={() => onConfirm('drank', '', null, '5')}>confirm-drink</button>,
}));
// No journal prompt in between: Drink leaves the page at once.
vi.mock('../components/JournalPrompt', () => ({ default: () => null, journalPromptOptedOut: () => true }));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const BOTTLE = {
  _id: 'b1', cellar: 'c1', status: 'active', vintage: '2016',
  wineDefinition: { _id: 'w1', name: 'Barolo', producer: 'Borgogno', type: 'red' },
};

let role;
beforeEach(() => {
  role = 'owner';
  const api = vi.fn(async (url) => {
    if (url === '/api/bottles/b1') return ok({ bottle: BOTTLE, userRole: role });
    if (url === '/api/bottles/b1/consume') return ok({ bottle: { ...BOTTLE, status: 'drank' } });
    if (url === '/api/bottles/b1/undo') return ok({ batchId: 'batch9' });
    return ok({});
  });
  auth = { apiFetch: api, user: { id: 'u1', preferences: { ratingScale: '5', currency: 'EUR' } } };
});

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname}{loc.search}|{JSON.stringify(loc.state)}</div>;
}

const { default: BottleDetail } = await import('./BottleDetail');
const renderBottle = (state) => render(
  <MemoryRouter initialEntries={[{ pathname: '/cellars/c1/bottles/b1', state }]}>
    <Routes>
      <Route path="/cellars/:id/bottles/:bottleId" element={<BottleDetail />} />
      <Route path="/cellars/:id" element={<Where />} />
      <Route path="/cellars/:id/vintages/:wineId/:vintage" element={<Where />} />
    </Routes>
  </MemoryRouter>,
);
const VINTAGE = '/cellars/c1/vintages/w1/2016';
const where = async () => {
  const [path, state] = (await screen.findByTestId('where')).textContent.split('|');
  return { path, state: JSON.parse(state) };
};

test('from the pencil: the edit form is open; saving goes back to the vintage page', async () => {
  renderBottle({ fromVintage: VINTAGE, edit: true });
  fireEvent.click(await screen.findByText('save-stub'));
  expect(await where()).toEqual({ path: VINTAGE, state: { returning: true } });
});

test('from the pencil: cancelling goes back too, keeping the cellar list the vintage page came from', async () => {
  renderBottle({ fromVintage: VINTAGE, cellarList: '/cellars/c2', edit: true });
  fireEvent.click(await screen.findByText('cancel-stub'));
  expect(await where()).toEqual({ path: VINTAGE, state: { returning: true, cellarList: '/cellars/c2' } });
});

test('a copy to the other bottles that failed stays on the bottle page', async () => {
  renderBottle({ fromVintage: VINTAGE, edit: true });
  fireEvent.click(await screen.findByText('save-lot-failed'));
  expect(screen.queryByTestId('where')).toBeNull();
  expect(screen.queryByTestId('edit-form')).toBeNull();
  expect(screen.getByText(/bottleDetail.lotFailed/)).toBeInTheDocument();
});

test('a viewer opened from the pencil gets the ordinary view', async () => {
  role = 'viewer';
  renderBottle({ fromVintage: VINTAGE, edit: true });
  await screen.findByText('bottleDetail.backToVintage');
  expect(screen.queryByTestId('edit-form')).toBeNull();
});

test('without the vintage page to go back to, "edit" is ignored', async () => {
  renderBottle({ edit: true });
  await screen.findByText('bottleDetail.backToCellar');
  expect(screen.queryByTestId('edit-form')).toBeNull();
});

test('opened from a vintage row without the pencil: the ordinary view', async () => {
  renderBottle({ fromVintage: VINTAGE });
  await screen.findByText('bottleDetail.backToVintage');
  expect(screen.queryByTestId('edit-form')).toBeNull();
});
