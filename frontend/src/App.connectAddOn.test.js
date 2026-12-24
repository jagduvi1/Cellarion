/**
 * /add-ons/connect is the page an add-on sends a member to
 * (backend routes/mcpOAuth.js, /authorize). It is only for a member who is
 * signed in, keeps its address while they sign in, and stands without the
 * app's menu.
 */
import { render, screen } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import App from './App';

let auth;
vi.mock('./contexts/AuthContext', () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => auth,
}));
vi.mock('./contexts/NotificationContext', () => ({
  NotificationProvider: ({ children }) => children,
  useNotifications: () => ({}),
}));
vi.mock('./components/OfflineSync', () => ({ default: () => null }));
vi.mock('./components/ReconsentModal', () => ({ default: () => null }));
vi.mock('./components/Analytics', () => ({ default: () => null }));
vi.mock('./components/Layout', () => ({ default: ({ children }) => <div data-testid="menu">{children}</div> }));
vi.mock('./pages/ConnectAddOn', () => ({ default: () => <p>the approve screen</p> }));
vi.mock('./pages/Login', () => ({
  default: function LoginStandIn() {
    return <p data-testid="from">{useLocation().state?.from}</p>;
  },
}));

const ADDRESS = '/add-ons/connect?client_id=addon_1&state=s1';
beforeEach(() => {
  // The feature-flag request App makes as it starts; not under test here.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
  window.history.pushState({}, '', ADDRESS);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.pushState({}, '', '/');
});

test('a member who is signed in gets the approve screen, without the menu', async () => {
  auth = { user: { id: 'u1' }, loading: false };
  render(<App />);
  expect(await screen.findByText('the approve screen')).toBeInTheDocument();
  expect(screen.queryByTestId('menu')).toBeNull();
});

test('anyone else signs in first, and the address goes with them', async () => {
  auth = { user: null, loading: false };
  render(<App />);
  expect((await screen.findByTestId('from')).textContent).toBe(ADDRESS);
});
