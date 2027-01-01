import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { answer, memoryStorage, blockedStorage } from '../../components/tastings/__fixtures__/tasting';

// Where a join link leads: a member joins with their account, anyone else as
// a guest with a name. The guest's key is kept on the device, and the page
// says what is stored before they join.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('../../components/tastings/__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { default: TastingJoin } = await import('./TastingJoin');
const { readGuestKey, readJoinedTasting, writeGuestKey, writeJoinedTasting, forgetGuestSeat } = await import('../../utils/tastingStore');

const CODE = 'JOINCODEJOINCODEJOINCO';
const KEY = `ctg_${'a'.repeat(64)}`;
const INVITE = { invite: { name: 'Friday flight', host: 'Hanna', date: null, place: 'At home', started: false } };

function Where() {
  const location = useLocation();
  return <div data-testid="where">{location.pathname}</div>;
}
const renderPage = () => render(
  <HelmetProvider>
    <MemoryRouter initialEntries={[`/tastings/join/${CODE}`]}>
      <Routes>
        <Route path="/tastings/join/:code" element={<TastingJoin />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  </HelmetProvider>,
);

let fetchMock;
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  auth = { user: null, loading: false, apiFetch: vi.fn() };
  fetchMock = vi.fn(async (url, options = {}) => {
    if (String(url).endsWith(`/invite/${CODE}`)) return answer(INVITE);
    if (String(url).endsWith('/join') && options.method === 'POST') return answer({ tastingId: 'tasting1', guestKey: KEY, tasting: {} }, 201);
    return answer({ error: 'not found' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

test('a visitor without an account sees what the tasting is, what is stored, and joins with a name', async () => {
  renderPage();
  expect(await screen.findByRole('heading', { name: 'Friday flight' })).toBeTruthy();
  expect(screen.getByText('Hosted by Hanna')).toBeTruthy();
  expect(screen.getByText(/deleted 30 days after it closes/)).toBeTruthy();
  // Told before they write: what they enter is shown to the whole table at the reveal, and kept with their name.
  // In words that hold whether the wines are scored or ranked, which the link does not say.
  const told = screen.getByText(/What you enter for a wine is shown to everyone in the tasting when the host reveals it\. Your name and what you entered are kept with this tasting/);
  expect(told.textContent).not.toMatch(/scores?\b/i);
  // Nor is it all deleted with them: a wine that was poured stays in the others' results.
  expect(told.textContent).toContain('If you bring a bottle, what you write about it stays with the tasting, without your name.');
  // The part about tastings, in a tab of its own: the name already typed is still there.
  const policy = screen.getByRole('link', { name: 'Privacy Policy' });
  expect(policy.getAttribute('href')).toBe('/privacy#tastings');
  expect(policy.getAttribute('target')).toBe('_blank');

  const join = screen.getByRole('button', { name: 'Join the tasting' });
  expect(join.disabled).toBe(true);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: ' Carla ' } });
  fireEvent.click(join);

  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/tastings/guest/tasting1'));
  const [, options] = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/join'));
  expect(JSON.parse(options.body)).toEqual({ code: CODE, name: 'Carla' });
  // No session is sent for a guest.
  expect(options.headers.Authorization).toBeUndefined();
  expect(readGuestKey('tasting1')).toBe(KEY);
  expect(readJoinedTasting(CODE)).toBe('tasting1');
  expect(auth.apiFetch).not.toHaveBeenCalled();
});

test('where each taster brings a bottle the link says so before anybody joins, and says nothing of it elsewhere', async () => {
  const first = renderPage();
  await screen.findByRole('heading', { name: 'Friday flight' });
  expect(screen.queryByText('Each taster brings a bottle')).toBeNull();
  first.unmount();
  fetchMock.mockImplementation(async () => answer({ invite: { ...INVITE.invite, bring: true } }));
  renderPage();
  expect(await screen.findByText('Each taster brings a bottle')).toBeTruthy();
});

test('where every seat is taken the link says that a yes is a place in the line, to a guest and to a member, and seats are not spoken of elsewhere', async () => {
  const first = renderPage();
  await screen.findByRole('heading', { name: 'Friday flight' });
  expect(screen.queryByText(/seat/)).toBeNull();
  first.unmount();
  const full = async (url, options = {}) => (options.method === 'POST'
    ? answer({ tastingId: 'tasting1', guestKey: KEY, tasting: {} }, 201)
    : answer({ invite: { ...INVITE.invite, offer: 'waiting' } }));
  fetchMock.mockImplementation(full);
  const asGuest = renderPage();
  expect(await screen.findByText('Every seat is taken. If you join, you wait in line for a seat.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Join the tasting' })).toBeNull();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Carla' } });
  fireEvent.click(screen.getByRole('button', { name: 'Join the waiting list' }));
  // Their place is told by the page a guest with a seat lands on too, and the key to it is kept.
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/tastings/guest/tasting1'));
  expect(readGuestKey('tasting1')).toBe(KEY);
  asGuest.unmount();

  auth = { user: { id: 'u1', username: 'anna', displayName: 'Anna' }, loading: false, apiFetch: vi.fn(async () => answer({ tasting: { id: 'tasting1' }, waiting: true })) };
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Join the waiting list' }));
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/tastings/tasting1'));
});

test('where a yes would get nothing, not even a place in the line, a visitor reads so and is not asked for their name', async () => {
  const none = async (url, options = {}) => (options.method === 'POST'
    ? answer({ error: 'This tasting is full.', code: 'tasting_full' }, 409)
    : answer({ invite: { ...INVITE.invite, offer: 'none' } }));
  fetchMock.mockImplementation(none);
  const asGuest = renderPage();
  expect(await screen.findByText('This tasting is full.')).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Join/ })).toBeNull();
  // They may hold an invitation with their account, which counts among the people already.
  expect(screen.getByRole('link', { name: 'Sign in to join with it' })).toBeTruthy();
  asGuest.unmount();

  auth = { user: { id: 'u1', username: 'anna', displayName: 'Anna' }, loading: false, apiFetch: vi.fn(none) };
  renderPage();
  expect(await screen.findByText('This tasting is full.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Join the tasting' }));
  // The refusal says the same: it is said once.
  expect((await screen.findByRole('alert')).textContent).toBe('This tasting is full.');
  expect(screen.getAllByText('This tasting is full.')).toHaveLength(1);
});

test('a signed-in member joins with their account, and no guest is made', async () => {
  auth = { user: { id: 'u1', username: 'anna', displayName: 'Anna' }, loading: false, apiFetch: vi.fn(async () => answer({ tasting: { id: 'tasting1' } })) };
  renderPage();
  expect(await screen.findByText('You are signed in as Anna.')).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
  // Told before they join, like a guest: a tasting that is running takes them straight to the table.
  expect(screen.getByText('What you enter for a wine is shown to everyone in the tasting when the host reveals it.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Join the tasting' }));
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/tastings/tasting1'));
  expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/join', expect.objectContaining({ method: 'POST', body: JSON.stringify({ code: CODE }) }));
  expect(readGuestKey('tasting1')).toBeNull();
});

test('a link that no longer lets people in says so, and offers nothing to fill in', async () => {
  fetchMock.mockImplementation(async () => answer({ error: 'This link no longer lets people join.', code: 'tasting_join_closed' }, 404));
  renderPage();
  expect(await screen.findByText(/no longer lets people join/)).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
});

test('a member who opens the link after the evening gets from there to their tastings, where theirs is; a visitor without an account does not', async () => {
  fetchMock.mockImplementation(async () => answer({ error: 'This link no longer lets people join.', code: 'tasting_join_closed' }, 404));
  const visitor = renderPage();
  await screen.findByText(/^This link no longer lets people join\./);
  expect(screen.queryByRole('link')).toBeNull();
  visitor.unmount();

  auth.user = { id: 'u1', username: 'cleo' };
  renderPage();
  expect((await screen.findByRole('link', { name: 'All tastings' })).getAttribute('href')).toBe('/tastings');
});

test('a refusal on joining (the tasting is full) is said on the page, and the visitor stays', async () => {
  fetchMock.mockImplementation(async (url, options = {}) => (options.method === 'POST'
    ? answer({ error: 'This tasting is full.', code: 'tasting_full' }, 409)
    : answer(INVITE)));
  renderPage();
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Carla' } });
  fireEvent.click(screen.getByRole('button', { name: 'Join the tasting' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('This tasting is full.');
  expect(readGuestKey('tasting1')).toBeNull();
});

test('a device that joined through this link before goes straight back to its seat', async () => {
  writeGuestKey('tasting1', KEY);
  writeJoinedTasting(CODE, 'tasting1');
  renderPage();
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/tastings/guest/tasting1'));
});

test('a seat that is gone is forgotten whole: the same link offers to join again', async () => {
  writeGuestKey('tasting1', KEY);
  writeJoinedTasting(CODE, 'tasting1');
  // What the guest's page does when the server says the seat is gone.
  forgetGuestSeat('tasting1');
  expect(readGuestKey('tasting1')).toBeNull();
  expect(readJoinedTasting(CODE)).toBeNull();
  renderPage();
  expect(await screen.findByRole('button', { name: 'Join the tasting' })).toBeTruthy();
  expect(screen.getByRole('textbox')).toBeTruthy();
  expect(screen.queryByTestId('where')).toBeNull();
});

test('a guest whose browser blocks site storage still gets a seat they can use, for as long as the page stays open', async () => {
  vi.stubGlobal('localStorage', blockedStorage());
  renderPage();
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Anna' } });
  fireEvent.click(screen.getByRole('button', { name: 'Join the tasting' }));
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/tastings/guest/tasting1'));
  // The guest's page reads the key from the same place.
  expect(readGuestKey('tasting1')).toBe(KEY);
  expect(readJoinedTasting(CODE)).toBe('tasting1');
  forgetGuestSeat('tasting1');
  expect(readGuestKey('tasting1')).toBeNull();
});
