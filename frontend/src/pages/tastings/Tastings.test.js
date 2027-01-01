import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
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
let flags;
let offered;
vi.mock('../../utils/featureFlags', () => ({ useFeature: () => offered, useFeatureFlags: () => flags }));

const { default: Tastings } = await import('./Tastings');

const row = (n, over = {}) => ({
  id: `t${n}`, name: `Evening ${n}`, date: null, place: '', status: 'closed', mode: 'blind', host: { name: 'Hanna' },
  role: 'taster', state: 'joined', wines: 3, tasters: 4, ...over,
});
const rows = (count) => Array.from({ length: count }, (_, i) => row(i + 1));
const list = (tastings) => answer({ tastings, truncated: false });
const renderPage = () => render(<MemoryRouter><Tastings /></MemoryRouter>);
const field = () => screen.queryByRole('searchbox', { name: 'Search by name, place or wine' });
// What was asked of the tastings; the member's groups are asked for beside them.
const asked = () => auth.apiFetch.mock.calls.map(([url]) => url).filter((url) => url.startsWith('/api/tastings'));
const pause = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(400); }); };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  offered = true;
  flags = [{ key: 'tastings', state: 'everyone' }];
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

test('a tasting says its day and its time, without the seconds', async () => {
  const evening = new Date(2027, 0, 2, 20, 0, 0);
  auth.apiFetch = vi.fn(async () => list([row(1, { date: evening.toISOString() })]));
  renderPage();
  const link = (await screen.findByText('Evening 1')).closest('a');
  expect(link.textContent).toContain('2027');
  expect(link.textContent).not.toMatch(/00:00/);
});

test('a tasting whose write-up has a page is marked, the others are not', async () => {
  auth.apiFetch = vi.fn(async () => list([row(1, { published: true }), row(2)]));
  renderPage();
  expect((await screen.findByText('Evening 1')).textContent).toBe('Evening 1 Published');
  expect(screen.getByText('Evening 2').textContent).toBe('Evening 2');
});

test('the list leads to what Help says about tastings, for whoever has that section there', async () => {
  const { unmount } = renderPage();
  await screen.findByText('Evening 7');
  expect(screen.getByRole('link', { name: 'Help' }).getAttribute('href')).toBe('/help#tastings');
  unmount();
  // Invited by somebody who has them.
  offered = false;
  renderPage();
  await screen.findByText('Evening 7');
  expect(screen.queryByRole('link', { name: 'Help' })).toBeNull();
});

describe('while tastings are in early access', () => {
  const give = () => screen.queryByRole('button', { name: 'Give feedback' });
  beforeEach(() => { flags = [{ key: 'tastings', state: 'beta' }]; });

  test('a member can say what they think of them from the list, in the form that is sent with the feature\'s name', async () => {
    renderPage();
    await screen.findByText('Evening 7');
    fireEvent.click(give());
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Good fun' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send feedback' }));
    await waitFor(() => expect(auth.apiFetch).toHaveBeenCalledWith('/api/support', expect.objectContaining({ method: 'POST' })));
    const [, options] = auth.apiFetch.mock.calls.find(([url]) => url === '/api/support');
    expect(JSON.parse(options.body)).toEqual({ category: 'beta', feature: 'tastings', message: 'Good fun' });
  });

  test('a demo account is not asked: it cannot file a ticket', async () => {
    auth.user = { isDemo: true };
    renderPage();
    await screen.findByText('Evening 7');
    expect(give()).toBeNull();
  });

  test('the link goes when they are out for everyone', async () => {
    flags = [{ key: 'tastings', state: 'everyone' }];
    renderPage();
    await screen.findByText('Evening 7');
    expect(give()).toBeNull();
  });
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

test('an invitation that can no longer be accepted is said to be so, and leaves the list', async () => {
  let there = [row(1, { state: 'invited', status: 'running' })];
  auth.apiFetch = vi.fn(async (url, options) => {
    if (options?.method !== 'POST') return url === '/api/tasting-groups' ? answer({ groups: [], truncated: false }) : list(there);
    // The last wine was revealed while the page was open.
    there = [];
    return answer({ error: 'The tasting is not running.', code: 'tasting_not_running' }, 409);
  });
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Join' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  await waitFor(() => expect(screen.queryByText('Evening 1')).toBeNull());
  expect(screen.getByRole('alert')).toBeTruthy();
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

describe('the groups', () => {
  const group = (n, over = {}) => ({ id: `g${n}`, name: `Group ${n}`, owner: { name: 'Hanna' }, state: 'joined', members: 8, tastings: 12, last: '2026-03-14T18:00:00Z', ...over });
  const withGroups = (tastings, groups) => { auth.apiFetch = vi.fn(async (url) => (url === '/api/tasting-groups' ? groups() : list(tastings))); };
  const headings = () => screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);

  test('stand between what is coming up and the past, each a link to its page; an invitation says so and is answered there', async () => {
    withGroups([row(1), row(2, { status: 'planned' })], () => answer({ groups: [group(1, { state: 'invited', members: 4, tastings: 2, last: null }), group(2)], truncated: false }));
    renderPage();
    await screen.findByText('Group 2');
    expect(headings()).toEqual(['New tasting', 'Coming up', 'Groups', 'Past']);
    const asking = screen.getByText('Group 1').closest('li');
    expect(asking.textContent).toBe('Group 14 members · 2 tastingsInvited');
    expect(asking.querySelector('a').getAttribute('href')).toBe('/tastings/groups/g1');
    expect(asking.querySelector('button')).toBeNull();
    expect(screen.getByText('Group 2').closest('li').textContent).toMatch(/^Group 28 members · 12 tastings · .*2026/);
  });

  test('a member who has a group and no tasting is not told there is nothing here', async () => {
    withGroups([], () => answer({ groups: [group(1)], truncated: false }));
    renderPage();
    expect(await screen.findByText('Group 1')).toBeTruthy();
    expect(screen.queryByText('No tastings yet.')).toBeNull();
  });

  test('that could not be fetched are left out, and the tastings are there all the same', async () => {
    for (const failing of [() => Promise.reject(new TypeError('Failed to fetch')), () => answer({ error: 'x' }, 500)]) {
      withGroups([row(1)], failing);
      const { unmount } = renderPage();
      expect(await screen.findByText('Evening 1')).toBeTruthy();
      expect(screen.queryByText('Groups')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      unmount();
      withGroups([], failing);
      const empty = renderPage();
      expect(await screen.findByText('No tastings yet.')).toBeTruthy();
      empty.unmount();
    }
  });

  test('step aside for a search, and are back when it is cleared', async () => {
    auth.apiFetch = vi.fn(async (url) => (url === '/api/tasting-groups' ? answer({ groups: [group(1)] }) : list(url.includes('?q=') ? [row(3)] : rows(7))));
    renderPage();
    await screen.findByText('Group 1');
    fireEvent.change(field(), { target: { value: 'barolo' } });
    await pause();
    await waitFor(() => expect(screen.queryByText('Evening 7')).toBeNull());
    expect(screen.queryByText('Group 1')).toBeNull();
    fireEvent.change(field(), { target: { value: '' } });
    await pause();
    expect(await screen.findByText('Group 1')).toBeTruthy();
  });
});

describe('a new tasting is started here in the form a group\'s next evening has', () => {
  const form = async () => (await screen.findByRole('button', { name: 'New tasting' })).closest('form');
  const sent = () => auth.apiFetch.mock.calls.filter(([, options]) => options?.method === 'POST').map(([url, options]) => [url, JSON.parse(options.body)]);

  test('with its name, when and where, and it waits for a name', async () => {
    auth.apiFetch = vi.fn(async (url, options) => (options?.method === 'POST' ? answer({ tasting: { id: 't9' } }, 201) : list([])));
    renderPage();
    const fields = within(await form());
    expect(fields.getByRole('button', { name: 'New tasting' }).disabled).toBe(true);
    fireEvent.change(fields.getByLabelText('Name of a new tasting'), { target: { value: ' Barolo night ' } });
    fireEvent.change(fields.getByLabelText('When'), { target: { value: '2027-02-06T19:00' } });
    fireEvent.change(fields.getByLabelText('Where'), { target: { value: 'At mine' } });
    fireEvent.submit(await form());
    await waitFor(() => expect(sent()).toEqual([['/api/tastings', {
      name: 'Barolo night', date: new Date('2027-02-06T19:00').toISOString(), place: 'At mine', requestKey: expect.stringMatching(/^[0-9a-f]{32}$/),
    }]]));
  });

  test('a start that was never answered is sent again as the same one, so there is one tasting, and what was typed stays', async () => {
    auth.apiFetch = vi.fn(async (url, options) => { if (options?.method === 'POST') throw new TypeError('Failed to fetch'); return list([]); });
    renderPage();
    const name = within(await form()).getByLabelText('Name of a new tasting');
    fireEvent.change(name, { target: { value: 'Barolo night' } });
    fireEvent.submit(await form());
    await screen.findByRole('alert');
    expect(name.value).toBe('Barolo night');
    fireEvent.submit(await form());
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toEqual(sent()[0]);
  });
});
