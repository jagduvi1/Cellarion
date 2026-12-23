import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { memoryStorage } from './tastings/__fixtures__/tasting';
import Layout from './Layout';

// Signing out deletes what this device has not sent yet, so whoever has
// something waiting is asked first: changes to the cellar made offline, and
// what was entered in a tasting without a connection.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, options) => (options && options.count !== undefined ? `${key}:${options.count}` : key) }),
}));
const logout = vi.fn();
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { username: 'ann', roles: [], plan: 'free', preferences: {} }, logout, updatePreferences: vi.fn() }),
}));
vi.mock('../contexts/ThemeContext', () => ({ useTheme: () => ({ theme: 'light', toggleTheme: vi.fn() }) }));
vi.mock('../hooks/useUnreadBlog', () => ({ default: () => 0 }));
vi.mock('../utils/featureFlags', () => ({ useFeature: () => false }));
let queue;
vi.mock('../utils/offlineQueue', () => ({ getQueueStatus: () => queue }));
vi.mock('../utils/useOfflineNow', () => ({ useOfflineNow: () => ({ offline: false, modeOn: false }), isOfflineCapablePage: () => true }));
vi.mock('./NotificationBell', () => ({ default: () => null }));
vi.mock('./InstallPrompt', () => ({ default: () => null }));
vi.mock('./AnnouncementBanner', () => ({ default: () => null }));
vi.mock('./DemoBanner', () => ({ default: () => null }));
vi.mock('./OfflineBanner', () => ({ default: () => null }));
vi.mock('./OfflinePageNotice', () => ({ default: () => null }));
vi.mock('./OfflinePrompt', () => ({ default: () => null }));

const signOut = () => {
  render(<MemoryRouter initialEntries={['/cellars']}><Layout><p>page</p></Layout></MemoryRouter>);
  fireEvent.click(screen.getAllByRole('button', { name: 'nav.logout' })[0]);
};

beforeEach(() => {
  logout.mockClear();
  queue = { pending: 0, attention: 0 };
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('confirm', vi.fn(() => false));
});
afterEach(() => vi.unstubAllGlobals());

test('with nothing waiting nobody is asked', () => {
  signOut();
  expect(window.confirm).not.toHaveBeenCalled();
  expect(logout).toHaveBeenCalledTimes(1);
});

test('what a tasting has not sent counts with what the cellar has not, and a no keeps the person signed in', () => {
  queue = { pending: 1, attention: 0 };
  window.localStorage.setItem('cellarion.tasting.drafts.t1.me', JSON.stringify({ C: { note: 'tar', at: 1 }, D: { score: 90, at: 2 } }));
  signOut();
  expect(window.confirm).toHaveBeenCalledWith('offline.logoutConfirm:3');
  expect(logout).not.toHaveBeenCalled();
});
