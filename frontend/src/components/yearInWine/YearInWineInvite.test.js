import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Link, useLocation } from 'react-router-dom';
import { fullYear, testT } from './__fixtures__/yearInWine';

// The invitation: the first opening of the app after New Year says the year
// is ready. Once per device and year, only when there is a year to show, and
// never before the year is over.

vi.mock('react-i18next', async () => {
  const { testT: t } = await import('./__fixtures__/yearInWine');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { default: YearInWineInvite } = await import('./YearInWineInvite');
const { __setFeatureFlagsForTest } = await import('../../utils/featureFlags');

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => { m.clear(); },
  };
}

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname}</div>;
}

// One opening of the app: the invitation where Layout puts it, beside a page.
const openApp = (at = '/cellars') => render(
  <MemoryRouter initialEntries={[at]}>
    <YearInWineInvite />
    <input aria-label="a field of the page" />
    <Link to="/statistics">another page</Link>
    <Where />
  </MemoryRouter>,
);
// The page has loaded, the server has answered.
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1600); });
const READY = testT('yearInWine.banner.ready', { year: 2026 });
const invitation = () => screen.queryByText(READY);

let answer;
let api;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2027, 0, 2, 9));
  vi.stubGlobal('localStorage', memoryStorage());
  answer = fullYear({ year: 2026 });
  api = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ yearInWine: answer }) }));
  auth = { apiFetch: api, user: { id: 'u1', preferences: {} } };
  __setFeatureFlagsForTest([{ key: 'yearInWine', state: 'everyone' }]);
});

afterEach(() => {
  __setFeatureFlagsForTest([]);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('the first opening after New Year invites to the year that just ended, on whatever page', async () => {
  openApp('/cellars');
  expect(invitation()).toBeNull();
  await settle();
  expect(screen.getByRole('dialog', { name: READY })).toBeInTheDocument();
  expect(api).toHaveBeenCalledTimes(1);
  expect(api.mock.calls[0][0]).toContain('year=2026&');
  expect(window.localStorage.getItem('yearInWine.invited.2026')).toBe('1');
});

test('"See it" leads to the run-through of that year', async () => {
  openApp();
  await settle();
  fireEvent.click(screen.getByText('yearInWine.banner.cta'));
  expect(screen.getByTestId('where')).toHaveTextContent('/year-in-wine/2026');
  expect(invitation()).toBeNull();
});

test('"Not now" closes it, and it is not offered again: not on the next page, not on the next opening', async () => {
  const first = openApp();
  await settle();
  fireEvent.click(screen.getByText('yearInWine.invite.later'));
  expect(invitation()).toBeNull();
  expect(screen.getByTestId('where')).toHaveTextContent('/cellars');
  fireEvent.click(screen.getByText('another page'));
  await settle();
  expect(invitation()).toBeNull();

  first.unmount();
  openApp();
  await settle();
  expect(invitation()).toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
});

test('a year with nothing in it is not invited to, and the server is asked once', async () => {
  answer = fullYear({ year: 2026, level: 'none' });
  const first = openApp();
  await settle();
  expect(invitation()).toBeNull();
  expect(window.localStorage.getItem('yearInWine.invited.2026')).toBe('0');

  first.unmount();
  openApp();
  await settle();
  expect(api).toHaveBeenCalledTimes(1);
});

test('where the run-through was already watched, nobody is invited to it', async () => {
  window.localStorage.setItem('yearInWine.seen.2026', '1');
  openApp();
  await settle();
  expect(invitation()).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

test.each([
  ['in December: the running year is locked', new Date(2026, 11, 31, 23, 59)],
  ['in April: the year is old news', new Date(2027, 3, 1, 9)],
])('nothing is asked %s', async (_when, now) => {
  vi.setSystemTime(now);
  openApp();
  await settle();
  expect(invitation()).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

test('the last day it invites is 31 March', async () => {
  vi.setSystemTime(new Date(2027, 2, 31, 22));
  openApp();
  await settle();
  expect(invitation()).not.toBeNull();
});

test('a tab left open over New Year is invited on the next page it opens', async () => {
  vi.setSystemTime(new Date(2026, 11, 31, 23, 50));
  openApp();
  await settle();
  expect(api).not.toHaveBeenCalled();

  vi.setSystemTime(new Date(2027, 0, 1, 0, 5));
  fireEvent.click(screen.getByText('another page'));
  await settle();
  expect(invitation()).not.toBeNull();
});

test('with the feature off nothing is asked', async () => {
  __setFeatureFlagsForTest([]);
  openApp();
  await settle();
  expect(invitation()).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

test.each([
  ['the demo account', { id: 'u1', isDemo: true }],
  ['a member who has the privacy policy to acknowledge first', { id: 'u1', requiresPolicyReconsent: true }],
])('%s is not invited', async (_who, user) => {
  auth = { apiFetch: api, user };
  openApp();
  await settle();
  expect(invitation()).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

test('a server that refuses or fails leaves nothing behind: the next opening asks again', async () => {
  api.mockImplementationOnce(async () => ({ ok: false, status: 400, json: async () => ({ error: '2026 is not over' }) }));
  const first = openApp();
  await settle();
  expect(invitation()).toBeNull();
  expect(window.localStorage.getItem('yearInWine.invited.2026')).toBeNull();

  first.unmount();
  openApp();
  await settle();
  expect(invitation()).not.toBeNull();
  expect(api).toHaveBeenCalledTimes(2);
});

test('it never opens over another dialog: the next page tries again', async () => {
  const other = document.createElement('div');
  other.setAttribute('role', 'dialog');
  document.body.appendChild(other);
  try {
    openApp();
    await settle();
    expect(invitation()).toBeNull();
    expect(window.localStorage.getItem('yearInWine.invited.2026')).toBeNull();
  } finally {
    other.remove();
  }
  fireEvent.click(screen.getByText('another page'));
  expect(invitation()).not.toBeNull();
  // The server was asked once: the answer waited for a free screen.
  expect(api).toHaveBeenCalledTimes(1);
});

test('a member already on the page of the year is not invited to it', async () => {
  openApp('/year-in-wine/2026');
  await settle();
  expect(invitation()).toBeNull();
  expect(window.localStorage.getItem('yearInWine.invited.2026')).toBeNull();
});

test('where storage is blocked it still shows once per opening, not again after "Not now"', async () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => {} });
  openApp();
  await settle();
  fireEvent.click(screen.getByText('yearInWine.invite.later'));
  fireEvent.click(screen.getByText('another page'));
  await settle();
  expect(invitation()).toBeNull();
});

test('it never opens while the member is typing: the next page tries again', async () => {
  openApp();
  const field = screen.getByLabelText('a field of the page');
  field.focus();
  await settle();
  // The dialog takes the focus when it opens: a key meant for the field would have answered it.
  expect(invitation()).toBeNull();
  expect(window.localStorage.getItem('yearInWine.invited.2026')).toBeNull();

  field.blur();
  fireEvent.click(screen.getByText('another page'));
  expect(invitation()).not.toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
});

test('"Not now" gives the focus back to where the member was', async () => {
  openApp();
  const link = screen.getByText('another page');
  link.focus();
  await settle();
  expect(invitation()).not.toBeNull();
  expect(document.activeElement).not.toBe(link);
  fireEvent.click(screen.getByText('yearInWine.invite.later'));
  expect(document.activeElement).toBe(link);
});

test('a year looked at on its own page is not invited to afterwards', async () => {
  openApp('/year-in-wine/2026');
  await settle();
  expect(api).toHaveBeenCalledTimes(1);
  // The year's page marks the year when it shows it (pages/YearInWine).
  window.localStorage.setItem('yearInWine.invited.2026', '1');
  fireEvent.click(screen.getByText('another page'));
  await settle();
  expect(invitation()).toBeNull();
});
