/**
 * /register is the address the cellar invitation email gives someone who has
 * no account yet (backend services/mailgun sendCellarInviteEmail). It must
 * open the sign-up form, not the sign-in form the unknown-address fallback
 * leads to.
 */
import { render, screen } from '@testing-library/react';
import { useSearchParams } from 'react-router-dom';
import App from './App';

vi.mock('./contexts/AuthContext', () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => ({ user: null, loading: false }),
}));
vi.mock('./contexts/NotificationContext', () => ({
  NotificationProvider: ({ children }) => children,
  useNotifications: () => ({}),
}));
vi.mock('./components/OfflineSync', () => ({ default: () => null }));
vi.mock('./components/ReconsentModal', () => ({ default: () => null }));
vi.mock('./components/Analytics', () => ({ default: () => null }));

// Stands in for the sign-in page and says which of its two forms it was asked
// to open; the form itself is covered by the Login tests.
vi.mock('./pages/Login', () => ({
  default: function LoginStandIn() {
    const [searchParams] = useSearchParams();
    return <p data-testid="login-page">{searchParams.get('mode') === 'register' ? 'sign-up form' : 'sign-in form'}</p>;
  },
}));

beforeEach(() => {
  // The feature-flag request App makes as it starts; not under test here.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.pushState({}, '', '/');
});

test('/register opens the sign-up form', async () => {
  window.history.pushState({}, '', '/register');
  render(<App />);

  expect(await screen.findByTestId('login-page')).toHaveTextContent('sign-up form');
  expect(window.location.pathname).toBe('/login');
  expect(window.location.search).toBe('?mode=register');
});

test('an address the app does not know still opens the sign-in form', async () => {
  window.history.pushState({}, '', '/no-such-page');
  render(<App />);

  expect(await screen.findByTestId('login-page')).toHaveTextContent('sign-in form');
  expect(window.location.pathname).toBe('/login');
});
