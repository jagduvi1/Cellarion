/**
 * The front page's demo button on a server that offers no demo
 * (GET /api/settings `demoOffered`; backend config/demo, DEMO_ENABLED).
 *
 * WHY THIS TEST EXISTS:
 * A private install that switched the demo off must not invite visitors to
 * try it. Every other server keeps the button: one that says it offers the
 * demo, one that predates the setting, and one that did not answer.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import en from '../locales/en/translation.json';
import LandingPage from './LandingPage';
import { getPublicSettings } from '../api/settings';

// t answers with the shipped English, so a coded error reads as it will.
vi.mock('react-i18next', async () => {
  const shipped = (await import('../locales/en/translation.json')).default;
  const t = (key, options) => {
    const found = key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), shipped);
    if (typeof found === 'string') return found;
    return options && typeof options === 'object' && 'defaultValue' in options ? options.defaultValue : key;
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en', changeLanguage: vi.fn() } }) };
});

const navigateMock = vi.fn();
vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }) => <a href={to} {...rest}>{children}</a>,
  useNavigate: () => navigateMock,
  useLocation: () => ({ pathname: '/', key: 'default' }),
}));

const demoLoginMock = vi.fn();
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: null, loading: false, demoLogin: demoLoginMock }),
}));
vi.mock('../contexts/ThemeContext', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('../i18n', () => ({ resolveLocaleCode: (language) => language }));
vi.mock('../components/SEOHead', () => ({ default: () => null }));
vi.mock('../components/DiscussionsFeedWidget', () => ({ default: () => null }));
vi.mock('../api/settings', () => ({ getPublicSettings: vi.fn() }));

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() };
}

const SETTINGS = { contactEmail: null, vapidPublicKey: null };
const neverAnswers = () => new Promise(() => {});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  navigateMock.mockReset();
  demoLoginMock.mockReset();
  getPublicSettings.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); });

const demoButton = () => screen.queryByRole('button', { name: en.demo.tryDemo });
const createAccountLinks = () => screen.getAllByRole('link', { name: en.landing.getStarted });

test('the demo button shows while the settings are on their way, and stays on a server that offers the demo', async () => {
  let answer;
  getPublicSettings.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  render(<LandingPage />);
  expect(demoButton()).toBeInTheDocument();

  answer({ ...SETTINGS, demoOffered: true });
  await waitFor(() => expect(getPublicSettings).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  expect(demoButton()).toBeInTheDocument();
});

test('a server that offers no demo: the button goes, creating an account stays', async () => {
  getPublicSettings.mockResolvedValue({ ...SETTINGS, demoOffered: false });
  render(<LandingPage />);

  await waitFor(() => expect(demoButton()).not.toBeInTheDocument());
  expect(createAccountLinks().length).toBeGreaterThan(0);
});

test('the next visit to a server without a demo opens without the button, before the settings arrive', async () => {
  getPublicSettings.mockResolvedValue({ ...SETTINGS, demoOffered: false });
  const first = render(<LandingPage />);
  await waitFor(() => expect(demoButton()).not.toBeInTheDocument());
  first.unmount();

  getPublicSettings.mockReturnValue(neverAnswers());
  render(<LandingPage />);
  expect(demoButton()).not.toBeInTheDocument();
});

test('a server that offers the demo again gets its button back, and keeps it on the visit after', async () => {
  getPublicSettings.mockResolvedValue({ ...SETTINGS, demoOffered: false });
  const closed = render(<LandingPage />);
  await waitFor(() => expect(demoButton()).not.toBeInTheDocument());
  closed.unmount();

  getPublicSettings.mockResolvedValue({ ...SETTINGS, demoOffered: true });
  const reopened = render(<LandingPage />);
  await waitFor(() => expect(demoButton()).toBeInTheDocument());
  reopened.unmount();

  getPublicSettings.mockReturnValue(neverAnswers());
  render(<LandingPage />);
  expect(demoButton()).toBeInTheDocument();
});

test('a server that predates the setting keeps the button', async () => {
  getPublicSettings.mockResolvedValue({ ...SETTINGS, contactEmail: 'hello@example.com' });
  render(<LandingPage />);

  // The contact address arriving shows the settings were read.
  await screen.findByText('hello@example.com');
  expect(demoButton()).toBeInTheDocument();
});

test('no answer keeps the button', async () => {
  getPublicSettings.mockRejectedValue(new TypeError('Failed to fetch'));
  render(<LandingPage />);

  await waitFor(() => expect(getPublicSettings).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  expect(demoButton()).toBeInTheDocument();
});

test('the demo switched off after the page opened: the button goes and the reason is shown', async () => {
  getPublicSettings.mockReturnValue(neverAnswers());
  demoLoginMock.mockResolvedValue({ success: false, error: 'The demo is switched off on this server.', code: 'demo_disabled', serverIssued: true });
  render(<LandingPage />);

  fireEvent.click(demoButton());

  expect(await screen.findByRole('alert')).toHaveTextContent(en.errors.codes.demo_disabled);
  expect(demoButton()).not.toBeInTheDocument();
  expect(navigateMock).not.toHaveBeenCalled();
});

test('another refusal keeps the button and shows what the server said', async () => {
  getPublicSettings.mockReturnValue(neverAnswers());
  demoLoginMock.mockResolvedValue({ success: false, error: 'The live demo is at capacity right now.', serverIssued: true });
  render(<LandingPage />);

  fireEvent.click(demoButton());

  expect(await screen.findByRole('alert')).toHaveTextContent('The live demo is at capacity right now.');
  expect(demoButton()).toBeInTheDocument();
});
