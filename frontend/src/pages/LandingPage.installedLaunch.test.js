/**
 * The installed app opens the member's cellar, not the front page.
 *
 * WHY THIS TEST EXISTS:
 * The app on a phone's home screen starts at "/", the front page, though the
 * member is signed in. At launch the app goes on to /cellars, which opens
 * their cellar. Only then: the browser keeps the front page, even on a device
 * that also has the app installed (isStandaloneApp() remembers that; the
 * live check here does not), and so does the logo inside the app.
 */
import { render } from '@testing-library/react';
import LandingPage from './LandingPage';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key) => key, i18n: { language: 'en', changeLanguage: vi.fn() } }),
}));

const navigateMock = vi.fn();
let location;
vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }) => <a href={to} {...rest}>{children}</a>,
  useNavigate: () => navigateMock,
  useLocation: () => location,
}));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../contexts/ThemeContext', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('../i18n', () => ({ resolveLocaleCode: (language) => language }));
vi.mock('../components/SEOHead', () => ({ default: () => null }));
vi.mock('../components/DiscussionsFeedWidget', () => ({ default: () => null }));
vi.mock('../api/settings', () => ({ getPublicSettings: () => new Promise(() => {}) }));

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() };
}

const MEMBER = { id: 'u1', username: 'vetle' };
const realMatchMedia = window.matchMedia;
const runInstalled = (yes) => {
  window.matchMedia = (q) => ({ matches: yes && q === '(display-mode: standalone)' });
};
const frontPage = () => document.querySelector('.landing');

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  navigateMock.mockReset();
  location = { pathname: '/', key: 'default' };
  auth = { user: MEMBER, loading: false, demoLogin: vi.fn() };
  runInstalled(true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.matchMedia = realMatchMedia;
});

test('the installed app, signed in, at launch: on to the cellar, replacing the front page', () => {
  const { container } = render(<LandingPage />);
  expect(navigateMock).toHaveBeenCalledWith('/cellars', { replace: true });
  expect(container).toBeEmptyDOMElement();
});

test('while the session is restored, the installed app shows nothing, then goes on', () => {
  auth = { user: null, loading: true, demoLogin: vi.fn() };
  const { container, rerender } = render(<LandingPage />);
  expect(container).toBeEmptyDOMElement();
  expect(navigateMock).not.toHaveBeenCalled();

  auth = { user: MEMBER, loading: false, demoLogin: vi.fn() };
  rerender(<LandingPage />);
  expect(navigateMock).toHaveBeenCalledWith('/cellars', { replace: true });
});

test('the installed app, signed out: the front page', () => {
  auth = { user: null, loading: false, demoLogin: vi.fn() };
  render(<LandingPage />);
  expect(navigateMock).not.toHaveBeenCalled();
  expect(frontPage()).toBeTruthy();
});

test('the logo inside the app (not the first page opened): the front page', () => {
  location = { pathname: '/', key: 'k3x9a' };
  render(<LandingPage />);
  expect(navigateMock).not.toHaveBeenCalled();
  expect(frontPage()).toBeTruthy();
});

test('the browser, signed in, on a device that once ran the app: the front page', () => {
  localStorage.setItem('cellarion-installed-app', '1');
  runInstalled(false);
  render(<LandingPage />);
  expect(navigateMock).not.toHaveBeenCalled();
  expect(frontPage()).toBeTruthy();
});
