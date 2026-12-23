import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { answer, deferred } from '../../components/tastings/__fixtures__/tasting';

// The list of a member's tastings, and finding one of many again: the text is
// sent to the server, which alone decides what this member may know is in a
// tasting, and an answer that arrives late never replaces a newer one.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('../../components/tastings/__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../utils/featureFlags', () => ({ useFeature: () => true }));

const { default: Tastings } = await import('./Tastings');

const row = (n, over = {}) => ({
  id: `t${n}`, name: `Evening ${n}`, date: null, place: '', status: 'closed', mode: 'blind', host: { name: 'Hanna' },
  role: 'taster', state: 'joined', wines: 3, tasters: 4, ...over,
});
const rows = (count) => Array.from({ length: count }, (_, i) => row(i + 1));
const list = (tastings) => answer({ tastings, truncated: false });
const renderPage = () => render(<MemoryRouter><Tastings /></MemoryRouter>);
const field = () => screen.queryByRole('searchbox', { name: 'Search by name, place or wine' });
const asked = () => auth.apiFetch.mock.calls.map(([url]) => url);
const pause = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(400); }); };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  auth = { apiFetch: vi.fn(async (url) => list(url.includes('?q=') ? [row(3)] : rows(7))) };
});
afterEach(() => vi.useRealTimers());

test('a member with six tastings is given no search field, one with seven is', async () => {
  auth.apiFetch = vi.fn(async () => list(rows(6)));
  const { unmount } = renderPage();
  expect(await screen.findByText('Evening 6')).toBeTruthy();
  expect(field()).toBeNull();
  unmount();

  auth.apiFetch = vi.fn(async () => list(rows(7)));
  renderPage();
  expect(await screen.findByText('Evening 7')).toBeTruthy();
  expect(field()).toBeTruthy();
});

test('what is typed is sent once, after a pause, and the field stays while fewer are listed', async () => {
  renderPage();
  await screen.findByText('Evening 7');
  for (const text of ['c', 'câ', 'câte rô']) fireEvent.change(field(), { target: { value: text } });
  expect(asked()).toEqual(['/api/tastings']);
  await pause();
  expect(asked()).toEqual(['/api/tastings', `/api/tastings?q=${encodeURIComponent('câte rô')}`]);
  await waitFor(() => expect(screen.queryByText('Evening 7')).toBeNull());
  expect(screen.getByText('Evening 3')).toBeTruthy();
  expect(field().value).toBe('câte rô');

  // Cleared, the whole list is back.
  fireEvent.change(field(), { target: { value: '' } });
  await pause();
  expect(await screen.findByText('Evening 7')).toBeTruthy();
});

test('an answer that arrives after a newer one changes nothing', async () => {
  const slow = deferred();
  auth.apiFetch = vi.fn((url) => {
    if (url.endsWith('q=bar')) return slow.promise;
    return Promise.resolve(list(url.includes('?q=') ? [row(5, { name: 'Barolo night' })] : rows(7)));
  });
  renderPage();
  await screen.findByText('Evening 7');
  fireEvent.change(field(), { target: { value: 'bar' } });
  await pause();
  fireEvent.change(field(), { target: { value: 'barolo' } });
  await pause();
  expect(await screen.findByText('Barolo night')).toBeTruthy();
  await act(async () => { slow.resolve(list([row(1), row(2)])); });
  expect(screen.getByText('Barolo night')).toBeTruthy();
  expect(screen.queryByText('Evening 1')).toBeNull();
});

test('nothing found is said as that, not as having no tastings', async () => {
  auth.apiFetch = vi.fn(async (url) => list(url.includes('?q=') ? [] : rows(7)));
  renderPage();
  await screen.findByText('Evening 7');
  fireEvent.change(field(), { target: { value: 'sauternes' } });
  await pause();
  expect(await screen.findByText('No tasting found.')).toBeTruthy();
  expect(screen.queryByText('No tastings yet.')).toBeNull();
  expect(field()).toBeTruthy();
});

test('a search that fails says why, and not that nothing was found', async () => {
  auth.apiFetch = vi.fn(async (url) => (url.includes('?q=') ? answer({ error: 'Too many requests' }, 429) : list(rows(7))));
  renderPage();
  await screen.findByText('Evening 7');
  fireEvent.change(field(), { target: { value: 'barolo' } });
  await pause();
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText('No tasting found.')).toBeNull();
  expect(field().value).toBe('barolo');
});

describe('a list that could not be fetched', () => {
  const offline = () => Promise.reject(new TypeError('Failed to fetch'));

  test('a search that fails leaves the tastings on the page, and is sent again without the text being changed', async () => {
    let connected = false;
    auth.apiFetch = vi.fn((url) => {
      if (!url.includes('?q=')) return Promise.resolve(list(rows(7)));
      return connected ? Promise.resolve(list([row(3)])) : offline();
    });
    renderPage();
    await screen.findByText('Evening 7');
    fireEvent.change(field(), { target: { value: 'barolo' } });
    await pause();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Evening 7')).toBeTruthy();

    connected = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('Evening 7')).toBeNull());
    expect(screen.getByText('Evening 3')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(asked().at(-1)).toBe('/api/tastings?q=barolo');
  });

  test('Enter sends the search too: at once, and once more where it failed', async () => {
    auth.apiFetch = vi.fn((url) => (url.includes('?q=') ? offline() : Promise.resolve(list(rows(7)))));
    renderPage();
    await screen.findByText('Evening 7');
    fireEvent.change(field(), { target: { value: 'barolo' } });
    fireEvent.submit(screen.getByRole('search'));
    // Not after the pause: now.
    expect(asked()).toEqual(['/api/tastings', '/api/tastings?q=barolo']);
    expect(await screen.findByRole('alert')).toBeTruthy();
    await pause();
    expect(asked()).toHaveLength(2);
    fireEvent.submit(screen.getByRole('search'));
    expect(asked()).toEqual(['/api/tastings', '/api/tastings?q=barolo', '/api/tastings?q=barolo']);
  });

  test('the first one can be fetched again, and does not read as having no tastings', async () => {
    let connected = false;
    auth.apiFetch = vi.fn(() => (connected ? Promise.resolve(list(rows(7))) : offline()));
    renderPage();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('No tastings yet.')).toBeNull();
    expect(screen.queryByText('Loading…')).toBeNull();
    connected = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Evening 7')).toBeTruthy();
    expect(field()).toBeTruthy();
  });
});

test('a member without a tasting is told so', async () => {
  auth.apiFetch = vi.fn(async () => list([]));
  renderPage();
  expect(await screen.findByText('No tastings yet.')).toBeTruthy();
  expect(field()).toBeNull();
});

test('an invitation to a full tasting offers the waiting list, and a tasting the member waits for says so in place of its stage', async () => {
  auth.apiFetch = vi.fn(async () => list([
    row(1, { status: 'planned', state: 'invited', offer: 'waiting' }), row(2, { status: 'planned', state: 'invited', offer: 'seat' }),
    row(3, { status: 'planned', state: 'waiting', waitingPlace: 2 }), row(4, { status: 'planned' }),
  ]));
  renderPage();
  const rowOf = async (name) => (await screen.findByText(name)).closest('li');
  expect((await rowOf('Evening 1')).textContent).toMatch(/Join the waiting list.*Decline/);
  expect([...(await rowOf('Evening 2')).querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Join', 'Decline']);
  // Among what is coming up, with nothing left to answer.
  const waiting = await rowOf('Evening 3');
  expect(waiting.closest('section').textContent).toMatch(/^Coming up/);
  expect(waiting.querySelector('.tasting-status').textContent).toBe('Waiting list');
  expect(waiting.querySelector('button')).toBeNull();
  expect((await rowOf('Evening 4')).querySelector('.tasting-status').textContent).toBe('Planned');
});
