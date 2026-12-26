import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { memoryStorage } from '../components/tastings/__fixtures__/tasting';
import { keepUnsent } from '../utils/tastingStore';
import ReconsentModal from '../components/ReconsentModal';
import SuperAdmin from '../pages/SuperAdmin';

// Every button that signs out asks first when something on this device has not
// been sent (the ones in Layout: components/Layout.logout.test.js), and goes
// where it always went.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, options) => (options && options.count !== undefined ? `${key}:${options.count}` : key) }),
}));
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('./useVersion', () => ({ default: () => '1.0.0' }));
vi.mock('../pages/SuperAdmin/TabOverview', () => ({ default: () => null }));

const open = (element) => render(
  <MemoryRouter initialEntries={['/here']}>
    <Routes>
      <Route path="/here" element={element} />
      <Route path="/login" element={<p>login page</p>} />
    </Routes>
  </MemoryRouter>,
);
const press = async (name) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };

let signedOut;
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('confirm', vi.fn(() => false));
  auth = {
    user: { id: 'u1', email: 'a@example.com', roles: [], isSuperAdmin: true, requiresPolicyReconsent: true, gdprConsent: { privacyPolicy: { accepted: true } } },
    logout: vi.fn(() => new Promise((resolve) => { signedOut = resolve; })),
    acceptPolicy: vi.fn(),
    apiFetch: vi.fn(async () => ({ ok: false, json: async () => null })),
  };
});
afterEach(() => vi.unstubAllGlobals());

describe.each([
  ['the question about a new Privacy Policy, which can lie over a running tasting', <ReconsentModal key="r" />, 'reconsent.logout', false],
  ['the system monitor', <SuperAdmin key="s" />, 'Logout', true],
])('%s', (name, element, button, toLogin) => {
  test('asks when an entry of a tasting waits, and a no keeps the person signed in', async () => {
    keepUnsent('u1', 't1', 'paper', 'olga/C', { note: 'her words', at: 1 });
    open(element);
    await press(button);
    expect(window.confirm).toHaveBeenCalledWith('offline.logoutConfirm:1');
    expect(auth.logout).not.toHaveBeenCalled();
    window.confirm.mockReturnValue(true);
    await press(button);
    expect(auth.logout).toHaveBeenCalledTimes(1);
  });

  test('signs out without a question when nothing waits', async () => {
    open(element);
    await press(button);
    expect(window.confirm).not.toHaveBeenCalled();
    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('login page')).toBeNull();
    // Not before the sign-out is done.
    await act(async () => { signedOut(); });
    expect(Boolean(screen.queryByText('login page'))).toBe(toLogin);
  });
});
