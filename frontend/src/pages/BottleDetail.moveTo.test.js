import { useEffect } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// A curator's question, its reply and a fix that was not applied often come
// down to "your bottle is another wine than this record". When the curator
// names that wine, the bottle page offers the move with it chosen: one tap
// opens "Change wine", and the member confirms there. Nothing moves without
// the confirm.
//
// The real question card, the real card for a fix that was not applied and
// the real dialog; the wine record section is stood in for by what it tells
// the page it read. Harness from BottleDetail.anotherBottle.test.js.

vi.mock('react-i18next', () => {
  const t = (key, a, b) => {
    const vars = b && typeof b === 'object' ? b : (a && typeof a === 'object' ? a : undefined);
    return vars && vars.count !== undefined ? `${key}:${vars.count}` : key;
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});
vi.mock('../components/AuthImage', () => ({ default: () => null }));
// The wine record section reads the viewer's own suggested fixes for the wine
// on the page and tells the page; here it tells what the test says it read,
// once for each wine.
let myFixes;
vi.mock('../components/bottle/ViewDetails', () => ({
  default: ({ bottle, onProposalsLoaded }) => {
    const wineId = bottle?.wineDefinition?._id;
    useEffect(() => { onProposalsLoaded?.(myFixes); }, [wineId]);
    return null;
  },
}));
vi.mock('../components/bottle/PersonalDataCard', () => ({ default: () => null }));
vi.mock('../components/bottle/EditForm', () => ({ default: () => null }));
vi.mock('../components/BottleJourney', () => ({ default: () => null }));
vi.mock('../components/bottle/LotHistory', () => ({ default: () => null }));
vi.mock('../components/bottle/TastingProfileCard', () => ({ default: () => null }));
vi.mock('../components/bottle/WineReviewsCard', () => ({ default: () => null }));
vi.mock('../components/ShareButton', () => ({ default: () => null }));
vi.mock('../components/CollapsibleBlock', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('../utils/collapsedBlocks', () => ({
  useCollapsedBlocks: () => ({ isCollapsed: () => false, toggle: () => {}, expand: () => {} }),
}));
vi.mock('../utils/currency', () => ({ fetchRates: async () => null }));
vi.mock('../components/JournalPrompt', () => ({ default: () => null, journalPromptOptedOut: () => true }));
// The registry search is WineSearchPicker's own business: it shows what is
// chosen, and one click picks another wine.
vi.mock('../components/WineSearchPicker', () => ({
  default: ({ selected, onSelect }) => (selected
    ? <span>chosen: {selected.name}</span>
    : <button type="button" onClick={() => onSelect({ _id: 'w-other', name: 'Some other wine' })}>pick another</button>),
}));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const BAROLO = { _id: 'w1', name: 'Barolo', producer: 'Pira', type: 'red' };
const RISERVA = { _id: 'w9', name: 'Barolo Riserva', producer: 'Pira', type: 'red' };
const QUESTION = { _id: 'i1', status: 'open', question: 'Is your bottle the Riserva?', wine: BAROLO, bottle: 'b1', responded: false, moveTo: RISERVA, movedAt: null };
const NOT_APPLIED = { _id: 'p1', status: 'rejected', rejectReason: 'This record is the normale; your bottle is the Riserva.', moveTo: RISERVA, decidedAt: new Date().toISOString() };

let api; let stored; let questions; let role;
beforeEach(() => {
  stored = BAROLO;
  questions = [];
  myFixes = [];
  role = 'owner';
  api = vi.fn(async (url, opts = {}) => {
    if (url === '/api/bottles/b1') return ok({ bottle: { _id: 'b1', cellar: 'c1', status: 'active', vintage: '2016', wineDefinition: stored }, userRole: role });
    if (url === '/api/bottles/b1/change-wine' && opts.method === 'POST') {
      stored = RISERVA;
      return ok({ bottle: { _id: 'b1', wineDefinition: RISERVA }, alsoMoved: 0 });
    }
    // The question card asks for the questions about the wine on the page.
    if (url.startsWith('/api/owner-inquiries/mine')) return ok({ inquiries: url.endsWith('wine=w1') ? questions : [] });
    return ok({});
  });
  auth = { apiFetch: api, user: { id: 'u1', preferences: { ratingScale: '5', currency: 'EUR' } } };
});

const { default: BottleDetail } = await import('./BottleDetail');
const renderPage = () => render(
  <MemoryRouter initialEntries={['/cellars/c1/bottles/b1']}>
    <Routes><Route path="/cellars/:id/bottles/:bottleId" element={<BottleDetail />} /></Routes>
  </MemoryRouter>,
);
const moves = () => api.mock.calls.filter(([url, o]) => url === '/api/bottles/b1/change-wine' && o?.method === 'POST').map(([, o]) => JSON.parse(o.body));
const moveButton = () => screen.findByRole('button', { name: 'bottleDetail.ownerInquiry.moveTo' });
const dialog = () => screen.findByRole('dialog');

test('a question that names a wine: one tap opens "Change wine" with it chosen, and confirming moves the bottle there', async () => {
  questions = [QUESTION];
  renderPage();
  expect(await screen.findByText('Is your bottle the Riserva?')).toBeInTheDocument();
  expect(screen.getByText('Pira — Barolo Riserva')).toBeInTheDocument();

  fireEvent.click(await moveButton());

  const box = await dialog();
  expect(within(box).getByText('chosen: Barolo Riserva')).toBeInTheDocument();
  expect(within(box).getByRole('note')).toHaveTextContent('changeWine.suggested');
  // The tap chose the wine; nothing has moved yet.
  expect(moves()).toEqual([]);

  fireEvent.click(within(box).getByRole('button', { name: 'changeWine.confirm' }));

  await waitFor(() => expect(moves()).toEqual([{ wineDefinitionId: 'w9' }]));
  // The page reads the bottle again: it is the other wine now, and the
  // question about the wine before is no longer on it.
  expect(await screen.findByRole('heading', { name: /Barolo Riserva/ })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText('Is your bottle the Riserva?')).not.toBeInTheDocument());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('a fix of theirs that was not applied, with the wine the curator named: the reason, and the same one tap', async () => {
  myFixes = [NOT_APPLIED];
  renderPage();

  expect(await screen.findByRole('heading', { name: 'bottleDetail.declinedFix.title' })).toBeInTheDocument();
  expect(screen.getByText('This record is the normale; your bottle is the Riserva.')).toBeInTheDocument();
  fireEvent.click(await moveButton());

  const box = await dialog();
  expect(within(box).getByText('chosen: Barolo Riserva')).toBeInTheDocument();
  fireEvent.click(within(box).getByRole('button', { name: 'changeWine.confirm' }));
  await waitFor(() => expect(moves()).toEqual([{ wineDefinitionId: 'w9' }]));
});

test('closing the dialog forgets the suggestion: "Change wine" from the menu then starts with no wine chosen', async () => {
  questions = [QUESTION];
  renderPage();
  fireEvent.click(await moveButton());
  let box = await dialog();
  fireEvent.click(within(box).getByRole('button', { name: 'common.cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  fireEvent.click(screen.getAllByRole('button', { name: 'cellarDetail.moreActions' })[0]);
  fireEvent.click(screen.getAllByRole('menuitem', { name: /changeWine\.action/ })[0]);

  box = await dialog();
  expect(within(box).queryByText(/chosen:/)).not.toBeInTheDocument();
  expect(within(box).queryByRole('note')).not.toBeInTheDocument();
  expect(within(box).getByRole('button', { name: 'changeWine.confirm' })).toBeDisabled();
  expect(moves()).toEqual([]);
});

test('a member who may only look at the cellar is shown the suggested wine, without a move they cannot make', async () => {
  role = 'viewer';
  questions = [QUESTION];
  myFixes = [NOT_APPLIED];
  renderPage();

  expect(await screen.findByText('Is your bottle the Riserva?')).toBeInTheDocument();
  expect(screen.getByText('Pira — Barolo Riserva')).toBeInTheDocument();
  // This page IS the bottle, and it cannot be moved from here: they are not
  // sent to "the bottle" either.
  expect(screen.queryByText('bottleDetail.ownerInquiry.moveFromBottle')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'bottleDetail.ownerInquiry.moveTo' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'bottleDetail.declinedFix.title' })).not.toBeInTheDocument();
});

test('a fix not applied for another wine than the one on the page is not shown on it', async () => {
  // The wine record section reads per wine; what it read for the wine before
  // must not show once the bottle is another wine.
  myFixes = [NOT_APPLIED];
  renderPage();
  expect(await screen.findByRole('heading', { name: 'bottleDetail.declinedFix.title' })).toBeInTheDocument();

  fireEvent.click(await moveButton());
  const box = await dialog();
  myFixes = [];
  fireEvent.click(within(box).getByRole('button', { name: 'changeWine.confirm' }));

  expect(await screen.findByRole('heading', { name: /Barolo Riserva/ })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'bottleDetail.declinedFix.title' })).not.toBeInTheDocument());
});
