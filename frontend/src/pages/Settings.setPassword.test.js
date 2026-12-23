import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import en from '../locales/en/translation.json';

// The password card of an account without a password: "Set a password" with
// the emailed link when the account can be given one, and a plain "Password"
// card with no offer when it cannot (a staff account that signs in with a
// provider only: the server sends it no link and says so with canSetPassword).

const enText = (key) => key.split('.').reduce((node, part) => node?.[part], en);
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, dv) => (typeof dv === 'string' ? dv : enText(key) ?? key), i18n: { language: 'en', resolvedLanguage: 'en' } }),
  Trans: ({ children }) => <span>{children}</span>,
}));
vi.mock('../i18n', () => ({ default: {}, chooseLanguage: vi.fn() }));

const apiFetch = vi.fn(() => Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve({}) }));
const ACCOUNT = { id: 'u1', username: 'anna', email: 'anna@example.com', plan: 'free', preferences: { language: 'en', currency: 'EUR' } };
let mockUser;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: mockUser, apiFetch, setUser: vi.fn(), updatePreferences: vi.fn() }) }));
vi.mock('../hooks/useVersion', () => ({ default: () => null }));
vi.mock('../contexts/ThemeContext', () => ({ useTheme: () => ({ theme: 'light', themeChoice: 'light', setTheme: vi.fn() }) }));
// The page's other sections load their own data; none of them is under test.
vi.mock('../components/ApiTokensSection', () => ({ default: () => null }));
vi.mock('../components/LanguagePicker', () => ({ default: () => null }));
vi.mock('../components/AiConnectSection', () => ({ default: () => null }));
vi.mock('../components/ConnectedAddOnsSection', () => ({ default: () => null }));
vi.mock('../components/SelfHostedBridgeSection', () => ({ default: () => null }));
vi.mock('../components/RegistryAppKeysSection', () => ({ default: () => null }));
vi.mock('../components/RegistryConnectionSection', () => ({ default: () => null }));
vi.mock('../components/BuildAddOnSection', () => ({ default: () => null }));
vi.mock('../components/LightControllersSection', () => ({ default: () => null }));
vi.mock('../components/McpActivitySection', () => ({ default: () => null }));
vi.mock('../components/ClimateDevicesSection', () => ({ default: () => null }));
vi.mock('../components/OfflineSettings', () => ({ default: () => null }));
vi.mock('../components/EarlyAccessSettings', () => ({ default: () => null }));

const { default: Settings } = await import('./Settings');
const show = (user) => {
  mockUser = user;
  return render(<MemoryRouter><Settings /></MemoryRouter>);
};
const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

test('a member who signs in with a provider only is offered the set-password link', () => {
  show({ ...ACCOUNT, hasPassword: false, canSetPassword: true });
  expect(headings()).toContain('Set a password');
  expect(screen.getByRole('button', { name: /set-password link/i })).toBeInTheDocument();
  expect(headings()).not.toContain(en.settings.changePassword.title);
});

test('a staff account that signs in with a provider only gets a Password card that says none can be added, with no offer', () => {
  show({ ...ACCOUNT, roles: ['user', 'admin'], hasPassword: false, canSetPassword: false });
  expect(headings()).toContain('Password');
  expect(headings()).not.toContain('Set a password');
  expect(screen.getByText(/no password can be added/i)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /set-password link/i })).not.toBeInTheDocument();
  expect(headings()).not.toContain(en.settings.changePassword.title);
});

test('an account with a password keeps the change-password card', () => {
  show({ ...ACCOUNT, hasPassword: true, canSetPassword: true });
  expect(headings()).toContain(en.settings.changePassword.title);
  expect(headings()).not.toContain('Set a password');
  expect(headings()).not.toContain('Password');
});
