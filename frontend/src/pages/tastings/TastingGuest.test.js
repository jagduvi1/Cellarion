import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { tastingView, answer, memoryStorage } from '../../components/tastings/__fixtures__/tasting';

// A guest's page: the key in the browser is the seat. A seat that is gone is
// forgotten whole, and a guest who signed in takes along everything they
// entered, also what the phone had not sent yet.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('../../components/tastings/__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { default: TastingGuest } = await import('./TastingGuest');
const { readGuestKey, readJoinedTasting, writeGuestKey, writeJoinedTasting, readDrafts } = await import('../../utils/tastingStore');

const CODE = 'JOINCODEJOINCODEJOINCO';
const KEY = `ctg_${'a'.repeat(64)}`;
const guestView = () => tastingView({ me: { ...tastingView().me, guest: true } });

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}</div>;
}
const renderPage = () => render(
  <HelmetProvider>
    <MemoryRouter initialEntries={['/tastings/guest/tasting1']}>
      <Routes>
        <Route path="/tastings/guest/:id" element={<TastingGuest />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  </HelmetProvider>,
);

let fetchMock;
let calls;
// The guest's side of the server: the tasting, and what it says to a score.
let onEntry;
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  writeGuestKey('tasting1', KEY);
  writeJoinedTasting(CODE, 'tasting1');
  calls = [];
  onEntry = () => answer({ entry: { letter: 'C', score: 85, scale: '100', note: '', guess: null }, version: 6 });
  auth = { user: null, apiFetch: vi.fn() };
  fetchMock = vi.fn(async (url, options = {}) => {
    if (options.method === 'PUT') { calls.push('entry'); return onEntry(); }
    return answer({ tasting: guestView() });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

test('a device that never joined is told so', () => {
  vi.stubGlobal('localStorage', memoryStorage());
  renderPage();
  expect(screen.getByText(/This device has not joined this tasting/)).toBeTruthy();
});

test('a guest can print the scoring sheets like everyone in the tasting', async () => {
  renderPage();
  await screen.findByText('Wine C');
  expect(screen.getByRole('button', { name: 'Print scoring sheets' })).toBeTruthy();
});

test('a guest whose seat is gone is told, and the browser forgets the seat whole: the same link offers to join again', async () => {
  fetchMock.mockImplementation(async () => answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404));
  renderPage();
  expect(await screen.findByText(/not here any more/)).toBeTruthy();
  await waitFor(() => expect(readGuestKey('tasting1')).toBeNull());
  // The note that sent this link straight to the seat is gone with the key.
  expect(readJoinedTasting(CODE)).toBeNull();
});

test('a server that has tastings switched off does not cost a guest their seat', async () => {
  fetchMock.mockImplementation(async () => answer({ error: 'Route not found' }, 404));
  renderPage();
  expect(await screen.findByText(/not here any more/)).toBeTruthy();
  expect(readGuestKey('tasting1')).toBe(KEY);
  expect(readJoinedTasting(CODE)).toBe('tasting1');
});

describe('a guest who signed in moves their scores to the account', () => {
  beforeEach(() => {
    auth = {
      user: { id: 'u1', username: 'anna' },
      apiFetch: vi.fn(async () => { calls.push('claim'); return answer({ tasting: { id: 'tasting1' } }); }),
    };
  });

  test('what is still kept on the phone is sent first, then the seat is taken along and the key forgotten', async () => {
    renderPage();
    await screen.findByText('Wine C');
    fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move them' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/tastings/tasting1'));
    expect(calls).toEqual(['entry', 'claim']);
    expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/tasting1/claim', expect.objectContaining({ method: 'POST', body: JSON.stringify({ guestKey: KEY }) }));
    expect(readGuestKey('tasting1')).toBeNull();
    expect(readJoinedTasting(CODE)).toBeNull();
    expect(readDrafts('tasting1', 't-me')).toEqual({});
  });

  test('a score that could not be sent stays on the phone for the member\'s page: the old key going dead does not drop it', async () => {
    // Too many requests until the seat has moved; after that the guest's key reaches nothing.
    onEntry = () => (calls.includes('claim')
      ? answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404)
      : answer({ error: 'slow down' }, 429));
    renderPage();
    await screen.findByText('Wine C');
    fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move them' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/tastings/tasting1'));
    await waitFor(() => expect(calls.filter((call) => call === 'entry').length).toBeGreaterThan(1));
    expect(readDrafts('tasting1', 't-me').C).toMatchObject({ score: 85 });
  });

  test('a refused move says why and keeps the seat', async () => {
    auth.apiFetch = vi.fn(async () => answer({ error: 'You are already in this tasting.', code: 'tasting_already_in' }, 409));
    renderPage();
    await screen.findByText('Wine C');
    fireEvent.click(screen.getByRole('button', { name: 'Move them' }));
    expect((await screen.findByRole('alert')).textContent).toContain('already in this tasting');
    expect(readGuestKey('tasting1')).toBe(KEY);
  });
});
