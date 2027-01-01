import { cleanup, render, screen, fireEvent, waitFor, act } from '@testing-library/react';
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
const { default: Tasting } = await import('./Tasting');
const {
  GUEST, forgetAccountsUnsent, keepUnsent, readGuestKey, readJoinedTasting, readMove, readUnsent, writeGuestKey, writeJoinedTasting, writeMove,
} = await import('../../utils/tastingStore');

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

  test('they read by which name the others then see them, and are not asked to make the account they have', async () => {
    renderPage();
    expect(await screen.findByText(/^You joined this tasting as a guest and are signed in now\..* The others will then see you as anna\.$/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('tab', { name: 'Results 1' }));
    // Their entries are deleted all the same until they are moved.
    expect(screen.getByText('You joined as a guest. Your name and what you entered are deleted 30 days after the tasting closes.')).toBeTruthy();
    expect(screen.queryByText(/Create a free account/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Create an account' })).toBeNull();
    cleanup();
    auth = { ...auth, user: { id: 'u1', username: 'anna', displayName: 'Anna B' } };
    renderPage();
    expect(await screen.findByText(/The others will then see you as Anna B\.$/)).toBeTruthy();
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
    for (const by of [GUEST, 'u1']) expect(readUnsent(by, 'tasting1', 't-me')).toEqual({});
  });

  test('a score that could not be sent is the account\'s now, for the member\'s page: the old key going dead does not drop it', async () => {
    // Too many requests until the seat has moved; after that the guest's key reaches nothing.
    onEntry = () => (calls.includes('claim')
      ? answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404)
      : answer({ error: 'slow down' }, 429));
    renderPage();
    await screen.findByText('Wine C');
    fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move them' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/tastings/tasting1'));
    // And nothing more is sent by the key that reaches nothing.
    expect(calls).toEqual(['entry', 'claim']);
    expect(readUnsent('u1', 'tasting1', 't-me').C).toMatchObject({ score: 85 });
    expect(readUnsent(GUEST, 'tasting1', 't-me')).toEqual({});
  });

  test('a refused move says why and keeps the seat', async () => {
    auth.apiFetch = vi.fn(async () => answer({ error: 'You are already in this tasting.', code: 'tasting_already_in' }, 409));
    renderPage();
    await screen.findByText('Wine C');
    fireEvent.click(screen.getByRole('button', { name: 'Move them' }));
    expect((await screen.findByRole('alert')).textContent).toContain('already in this tasting');
    expect(readGuestKey('tasting1')).toBe(KEY);
    // The seat is the guest's as before, and what they enter from it.
    expect(readMove('tasting1')).toBeNull();
  });
});

describe('a move whose answer the page never got', () => {
  // The seat as the server has it: the guest's until it has moved, then the account's, with the same id.
  let moved;
  let connected;
  let stored;
  const gone = () => answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404);
  const lost = () => { throw new TypeError('Failed to fetch'); };
  // In steps: from one page to the next each has to be drawn before its own timers and requests start.
  const tick = async (ms) => { for (let i = 0; i < 5; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(ms / 5); }); };
  const score = () => { fireEvent.click(screen.getByRole('button', { name: 'Higher' })); };
  const move = async () => { fireEvent.click(screen.getByRole('button', { name: 'Move them' })); await tick(0); };
  const openAt = (path) => render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/tastings/guest/:id" element={<TastingGuest />} />
          <Route path="/tastings/:id" element={<><Where /><Tasting /></>} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>,
  );
  /** An account's side of the server. `onClaim` is what becomes of a move. */
  const memberApi = (onClaim) => vi.fn(async (path, options = {}) => {
    if (path.endsWith('/claim')) return onClaim();
    if (path.endsWith('/vocabulary')) return answer({ countries: [], regions: [], grapes: [] });
    if (!moved) return gone();
    if (options.method === 'PUT') { stored.push(JSON.parse(options.body)); return answer({ entry: { letter: 'C', note: '', guess: null, scale: '100', ...JSON.parse(options.body) }, version: 6 }); }
    return answer({ tasting: tastingView() });
  });

  beforeEach(() => {
    vi.useFakeTimers();
    moved = false;
    connected = false;
    stored = [];
    auth = { user: { id: 'u1', username: 'anna', preferences: {} }, apiFetch: memberApi(() => { moved = true; return lost(); }) };
    fetchMock.mockImplementation(async (url, options = {}) => {
      if (moved) return gone();
      if (options.method === 'PUT') return connected ? onEntry() : lost();
      return answer({ tasting: guestView() });
    });
  });
  afterEach(() => { vi.useRealTimers(); });

  test('takes the guest to their account\'s page once the key is dead, and what waited is sent from there', async () => {
    openAt('/tastings/guest/tasting1');
    await tick(0);
    score();
    await move();
    expect(screen.getByRole('alert')).toBeTruthy();
    // Entered after the lost answer, on a page that does not know yet.
    score();
    await tick(6000);
    expect(screen.getByTestId('where').textContent).toBe('/tastings/tasting1');
    expect(readGuestKey('tasting1')).toBeNull();
    await tick(1000);
    expect(stored).toEqual([{ score: 86 }]);
    expect(localStorage.keys().filter((name) => name.includes('.drafts.'))).toEqual([]);
  });

  test('is no refusal either when a server in trouble answers in its stead', async () => {
    auth.apiFetch = memberApi(() => { moved = true; return answer(null, 502); });
    openAt('/tastings/guest/tasting1');
    await tick(0);
    score();
    await move();
    await tick(6000);
    expect(stored).toEqual([{ score: 85 }]);
  });

  test('is settled when the account\'s page is opened instead', async () => {
    keepUnsent(GUEST, 'tasting1', 't-me', 'C', { score: 77, at: 1 });
    writeMove('tasting1', 'u1');
    moved = true;
    openAt('/tastings/tasting1');
    await tick(1000);
    expect(screen.getByTestId('where').textContent).toBe('/tastings/tasting1');
    expect(stored).toEqual([{ score: 77 }]);
  });

  test('loses nothing when it never reached the server: the guest\'s page goes on, whichever page is opened', async () => {
    auth.apiFetch = memberApi(lost);
    const page = openAt('/tastings/guest/tasting1');
    await tick(0);
    score();
    await move();
    await tick(5000);
    page.unmount();
    openAt('/tastings/tasting1');
    await tick(1000);
    expect(screen.getByText('Move your entries to your account?')).toBeTruthy();
    expect(readUnsent(GUEST, 'tasting1', 't-me').C).toMatchObject({ score: 85 });
    connected = true;
    fetchMock.mockClear();
    await tick(7000);
    expect(fetchMock.mock.calls.filter(([, options]) => options && options.method === 'PUT').map(([, options]) => JSON.parse(options.body))).toEqual([{ score: 85 }]);
    expect(readUnsent(GUEST, 'tasting1', 't-me')).toEqual({});
  });

  test('asked for again and refused, it is still not taken for a seat that is gone', async () => {
    // The first try moved the seat; the second finds no guest there.
    let tries = 0;
    auth.apiFetch = memberApi(() => { tries += 1; if (tries > 1) return gone(); moved = true; return lost(); });
    openAt('/tastings/guest/tasting1');
    await tick(0);
    score();
    await move();
    await move();
    expect(tries).toBe(2);
    await tick(6000);
    expect(stored).toEqual([{ score: 85 }]);
  });

  test('asked for again and refused because the account has a seat of its own, it has not moved: the account\'s page opens as ever', async () => {
    let tries = 0;
    const claims = memberApi(() => { tries += 1; return tries > 1 ? answer({ error: 'You are already in this tasting.', code: 'tasting_already_in' }, 409) : lost(); });
    auth.apiFetch = vi.fn(async (path, options) => (/claim$|vocabulary$/.test(path) ? claims(path, options) : answer({ tasting: tastingView() })));
    const page = openAt('/tastings/guest/tasting1');
    await tick(0);
    await move();
    expect(readMove('tasting1')).toBe('u1');
    await move();
    expect(screen.getByRole('alert').textContent).toContain('already in this tasting');
    expect([readMove('tasting1'), readGuestKey('tasting1')]).toEqual([null, KEY]);
    page.unmount();
    openAt('/tastings/tasting1');
    await tick(1000);
    expect(screen.getByTestId('where').textContent).toBe('/tastings/tasting1');
    expect(screen.queryByText('Move your entries to your account?')).toBeNull();
  });

  test('a page left open on a seat that ended takes nothing of the seat this browser has got since', async () => {
    auth = { user: null, apiFetch: vi.fn() };
    openAt('/tastings/guest/tasting1');
    await tick(0);
    score();
    await tick(1000);
    expect(readUnsent(GUEST, 'tasting1', 't-me').C).toMatchObject({ score: 85 });
    // Taken out by mistake; in a new tab they scanned the code again, scored, and asked to move that seat to an account.
    const NEW_KEY = `ctg_${'b'.repeat(64)}`;
    const waits = { C: { score: 77, at: 1 } };
    writeGuestKey('tasting1', NEW_KEY);
    writeJoinedTasting(CODE, 'tasting1');
    keepUnsent(GUEST, 'tasting1', 't-new', 'C', waits.C);
    writeMove('tasting1', 'u1');
    moved = true; // the old key reaches nothing
    await tick(5000);
    expect(screen.getByText(/not here any more/)).toBeTruthy();
    expect([readGuestKey('tasting1'), readJoinedTasting(CODE), readMove('tasting1')]).toEqual([NEW_KEY, 'tasting1', 'u1']);
    expect(readUnsent(GUEST, 'tasting1', 't-new')).toEqual(waits);
    expect(readUnsent('u1', 'tasting1', 't-new')).toEqual({});
    // What this page held itself is gone with its seat.
    expect(readUnsent(GUEST, 'tasting1', 't-me')).toEqual({});
  });

  test('a second tab on the seat hands over what was entered there, also when nobody was signed in when it was opened', async () => {
    auth = { user: null, apiFetch: vi.fn() };
    openAt('/tastings/guest/tasting1');
    await tick(0);
    score();
    await tick(1000);
    // The first tab moves the seat.
    writeMove('tasting1', 'u1');
    moved = true;
    score();
    await tick(5000);
    expect(screen.getByText(/not here any more/)).toBeTruthy();
    expect(readUnsent('u1', 'tasting1', 't-me').C).toMatchObject({ score: 86 });
    expect(readUnsent(GUEST, 'tasting1', 't-me')).toEqual({});
  });

  test('and where that tab was closed first, the account\'s page picks up what it left', async () => {
    moved = true;
    writeMove('tasting1', 'u1');
    localStorage.removeItem('cellarion.tasting.guest.tasting1');
    keepUnsent(GUEST, 'tasting1', 't-me', 'C', { score: 77, at: 1 });
    openAt('/tastings/tasting1');
    await tick(1000);
    expect(stored).toEqual([{ score: 77 }]);
  });

  test('a guest who leaves instead leaves nothing for the account either, from no tab', async () => {
    auth.apiFetch = memberApi(lost);
    openAt('/tastings/guest/tasting1');
    await tick(0);
    await move();
    expect(readMove('tasting1')).toBe('u1');
    fetchMock.mockImplementation(async (url, options = {}) => (options.method === 'DELETE' ? answer({ left: true }) : answer({ tasting: guestView() })));
    fireEvent.click(screen.getByRole('button', { name: 'Leave this tasting' }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    await tick(0);
    expect(screen.getByTestId('where').textContent).toBe('/');
    expect(readMove('tasting1')).toBeNull();
  });

  test('a guest the host takes out leaves nothing, also when an account is signed in or was signed out since', async () => {
    writeMove('tasting1', 'u1');
    forgetAccountsUnsent();
    openAt('/tastings/guest/tasting1');
    await tick(0);
    score();
    await tick(1000);
    moved = true; // the key reaches nothing
    await tick(5000);
    expect(screen.getByText(/not here any more/)).toBeTruthy();
    for (const by of [GUEST, 'u1']) expect(readUnsent(by, 'tasting1', 't-me')).toEqual({});
  });
});

test('another account that opens the address does not clear what the host typed in before their session ran out', async () => {
  keepUnsent('u-host', 'tasting1', 'paper', 'olga/C', { note: 'her words', at: 1 });
  auth = { user: { id: 'u2', preferences: {} }, apiFetch: vi.fn(async () => answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404)) };
  render(
    <MemoryRouter initialEntries={['/tastings/tasting1']}><Routes><Route path="/tastings/:id" element={<Tasting />} /></Routes></MemoryRouter>,
  );
  expect(await screen.findByText(/not here any more/)).toBeTruthy();
  expect(readUnsent('u-host', 'tasting1', 'paper')).toEqual({ 'olga/C': { note: 'her words', at: 1 } });
});
