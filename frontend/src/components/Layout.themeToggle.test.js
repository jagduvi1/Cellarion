import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Layout from './Layout';

// The top-bar toggle and the phone menu's toggle do the same thing: switch
// this device, and when the account has a synced theme, update it too.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) }),
}));

const updatePreferences = vi.fn();
let accountTheme;
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { username: 'ann', roles: [], plan: 'free', preferences: accountTheme ? { theme: accountTheme } : {} },
    logout: vi.fn(),
    updatePreferences,
  }),
}));
const toggleTheme = vi.fn();
vi.mock('../contexts/ThemeContext', () => ({ useTheme: () => ({ theme: 'light', toggleTheme }) }));
vi.mock('../hooks/useUnreadBlog', () => ({ default: () => 0 }));
vi.mock('../utils/featureFlags', () => ({ useFeature: () => false }));
vi.mock('../utils/offlineQueue', () => ({ getQueueStatus: () => ({ pending: 0, attention: 0 }) }));
vi.mock('../utils/useOfflineNow', () => ({
  useOfflineNow: () => ({ offline: false, modeOn: false }),
  isOfflineCapablePage: () => true,
}));
vi.mock('./NotificationBell', () => ({ default: () => null }));
vi.mock('./InstallPrompt', () => ({ default: () => null }));
vi.mock('./AnnouncementBanner', () => ({ default: () => null }));
vi.mock('./DemoBanner', () => ({ default: () => null }));
vi.mock('./OfflineBanner', () => ({ default: () => null }));
vi.mock('./OfflinePageNotice', () => ({ default: () => null }));
vi.mock('./OfflinePrompt', () => ({ default: () => null }));

const renderLayout = () => render(
  <MemoryRouter initialEntries={['/cellars']}>
    <Layout><p>page</p></Layout>
  </MemoryRouter>
);

const topBarToggle = (container) => container.querySelector('.navbar-right .theme-toggle');
const phoneMenuToggle = (container) => {
  fireEvent.click(screen.getByRole('button', { name: 'nav.more' }));
  return within(container.querySelector('.mobile-menu')).getByRole('button', { name: 'nav.switchToDark' });
};

beforeEach(() => {
  updatePreferences.mockClear();
  toggleTheme.mockClear();
});

test.each([
  ['the top bar', topBarToggle],
  ["the phone menu", phoneMenuToggle],
])('%s toggle updates a synced account theme as well as this device', (_where, find) => {
  accountTheme = 'light';
  const { container } = renderLayout();
  fireEvent.click(find(container));
  expect(toggleTheme).toHaveBeenCalledTimes(1);
  expect(updatePreferences).toHaveBeenCalledWith({ theme: 'dark' });
});

test.each([
  ['the top bar', topBarToggle],
  ["the phone menu", phoneMenuToggle],
])('%s toggle leaves the account alone when it has no synced theme', (_where, find) => {
  accountTheme = undefined;
  const { container } = renderLayout();
  fireEvent.click(find(container));
  expect(toggleTheme).toHaveBeenCalledTimes(1);
  expect(updatePreferences).not.toHaveBeenCalled();
});
