import { render, screen, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from './AuthContext';

// The account's preferences.theme must be applied at sign-in even when a
// language preview (?lng=) is active — the theme sync runs before the
// language early returns in applySession.
const i18nMock = vi.hoisted(() => ({
  changeLanguage: vi.fn(), resolvedLanguage: 'en', language: 'en',
  t: (key, fallback) => (typeof fallback === 'string' ? fallback : fallback?.defaultValue ?? key),
}));
let preview = true;
vi.mock('../i18n', () => ({
  default: i18nMock,
  hasLanguagePreview: () => preview,
  chooseLanguage: (code) => i18nMock.changeLanguage(code),
}));

const USER = {
  _id: 'u1', id: 'u1', username: 'anna', email: 'anna@example.com', roles: ['user'], plan: 'free',
  preferences: { currency: 'USD', language: 'en', theme: 'dark' },
};

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function stubFetch() {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const path = new URL(String(url), 'http://localhost').pathname;
    if (path === '/api/auth/refresh') return Promise.resolve(json(200, { token: 'T1' }));
    if (path === '/api/auth/me') return Promise.resolve(json(200, { user: USER }));
    return Promise.resolve(json(404, {}));
  }));
}

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => { m.clear(); },
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  i18nMock.changeLanguage.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

function Probe() {
  const { loading, user } = useAuth();
  if (loading) return <p>loading</p>;
  return <p>{user ? 'signed in' : 'signed out'}</p>;
}

it('dispatches the theme sync event at sign-in even during a language preview', async () => {
  preview = true; // hasLanguagePreview() true → the language branch returns early
  stubFetch();
  const events = [];
  window.addEventListener('cellarion:theme-sync', (e) => events.push(e.detail));

  render(<AuthProvider><Probe /></AuthProvider>);
  expect(await screen.findByText('signed in')).toBeInTheDocument();
  await waitFor(() => expect(events).toEqual(['dark']));
});
