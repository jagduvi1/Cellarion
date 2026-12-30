/**
 * Signing in leads back to the page that asked for it, whichever comes first:
 * the session in the app, or the answer to the login form. The real App, the
 * real Login and the real router; only the session is made up.
 */
import { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import App from './App';

const session = vi.hoisted(() => ({ context: null, login: null }));
vi.mock('./contexts/AuthContext', async () => {
  const { createContext, useContext } = await import('react');
  session.context = createContext(null);
  return {
    AuthProvider: function AuthStandIn({ children }) {
      const [user, setUser] = useState(null);
      const Provider = session.context.Provider;
      return <Provider value={{ user, loading: false, login: () => session.login(setUser), register: vi.fn() }}>{children}</Provider>;
    },
    useAuth: () => useContext(session.context),
  };
});
vi.mock('./contexts/NotificationContext', () => ({
  NotificationProvider: ({ children }) => children,
  useNotifications: () => ({}),
}));
vi.mock('./components/OfflineSync', () => ({ default: () => null }));
vi.mock('./components/ReconsentModal', () => ({ default: () => null }));
vi.mock('./components/Analytics', () => ({ default: () => null }));
vi.mock('./components/Layout', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('./hooks/useVersion', () => ({ default: () => null }));
vi.mock('./pages/ConnectAddOn', () => ({ default: () => <p>the approve screen</p> }));
vi.mock('./pages/Cellars', () => ({ default: () => <p>the cellars</p> }));

const ADDRESS = '/add-ons/connect?client_id=addon_1&state=s1';
const anna = { id: 'u1', roles: ['user'] };

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
  window.history.pushState({}, '', ADDRESS);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.pushState({}, '', '/');
});

const later = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

test.each([
  ['the session is there before the form has its answer', async (setUser) => { setUser(anna); await later(20); return { success: true }; }],
  ['both come at once', async (setUser) => { setUser(anna); return { success: true }; }],
  ['the form has its answer before the session is there', async (setUser) => { setTimeout(() => setUser(anna), 20); return { success: true }; }],
])('%s', async (_, login) => {
  session.login = login;
  render(<App />);
  await waitFor(() => expect(document.querySelector('form input[type="password"]')).not.toBeNull());
  const [name, password] = [document.querySelector('form input[type="text"]'), document.querySelector('form input[type="password"]')];
  fireEvent.change(name, { target: { value: 'anna' } });
  fireEvent.change(password, { target: { value: 'hunter2' } });
  fireEvent.click(document.querySelector('form button[type="submit"]'));

  expect(await screen.findByText('the approve screen')).toBeInTheDocument();
  await later(60); // nothing that is still under way leads anywhere else
  expect(screen.getByText('the approve screen')).toBeInTheDocument();
  expect(window.location.pathname + window.location.search).toBe(ADDRESS);
});
