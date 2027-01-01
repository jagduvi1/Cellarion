/**
 * A browser that blocks cookies for the site: logging in works, but nothing of
 * it is kept, so every start leads back to the login page. The page says why.
 */
import { render, screen } from '@testing-library/react';
import Login from './Login';
import en from '../locales/en/translation.json';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) }),
  Trans: ({ children }) => children,
}));
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: '/login', search: '', state: null }),
  useSearchParams: () => [new URLSearchParams()],
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ login: vi.fn(), register: vi.fn() }) }));
vi.mock('../hooks/useVersion', () => ({ default: () => null }));

const AREAS = ['localStorage', 'sessionStorage'];
let saved;

beforeEach(() => {
  saved = AREAS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
});
afterEach(() => {
  for (const [name, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, name, desc);
    else delete globalThis[name];
  }
  vi.unstubAllGlobals();
});

test('with cookies blocked, the login page says that the login is not kept, and how to change it', () => {
  for (const name of AREAS) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get() { throw new DOMException('The request was denied.', 'SecurityError'); },
    });
  }
  render(<Login />);
  expect(screen.getByRole('status')).toHaveTextContent('auth.cookiesBlocked');
  expect(en.auth.cookiesBlocked).toMatch(/blocks cookies/);
});

test('an ordinary browser shows no such notice', () => {
  render(<Login />);
  expect(screen.queryByText('auth.cookiesBlocked')).not.toBeInTheDocument();
});
