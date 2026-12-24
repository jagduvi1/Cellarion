import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Saving the display preferences stores them, switches the app to the chosen
// language and says "Saved".

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, dv) => (typeof dv === 'string' ? dv : key), i18n: { language: 'en', resolvedLanguage: 'en' } }),
  Trans: ({ children }) => <span>{children}</span>,
}));

const chooseLanguage = vi.fn();
vi.mock('../i18n', () => ({ default: {}, chooseLanguage: (code) => chooseLanguage(code) }));

const apiFetch = vi.fn(() => Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve({}) }));
const updatePreferences = vi.fn(() => Promise.resolve({ success: true }));
const USER = { id: 'u1', username: 'anna', email: 'anna@example.com', plan: 'free', preferences: { language: 'de', currency: 'EUR' } };
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: USER, apiFetch, setUser: vi.fn(), updatePreferences }) }));
vi.mock('../hooks/useVersion', () => ({ default: () => null }));
const setTheme = vi.fn();
const themeState = vi.hoisted(() => ({ choice: 'light' }));
vi.mock('../contexts/ThemeContext', () => ({ useTheme: () => ({ theme: themeState.choice === 'dark' ? 'dark' : 'light', themeChoice: themeState.choice, setTheme }) }));
// The page's other sections load their own data; none of them is under test.
vi.mock('../components/ApiTokensSection', () => ({ default: () => null }));
vi.mock('../components/LanguagePicker', () => ({ default: () => null }));
vi.mock('../components/AiConnectSection', () => ({ default: () => null }));
vi.mock('../components/ConnectedAddOnsSection', () => ({ default: () => null }));
vi.mock('../components/SelfHostedBridgeSection', () => ({ default: () => null }));
vi.mock('../components/RegistryConnectionSection', () => ({ default: () => null }));
vi.mock('../components/BuildAddOnSection', () => ({ default: () => null }));
vi.mock('../components/SetPasswordNotice', () => ({ default: () => null }));
vi.mock('../components/McpActivitySection', () => ({ default: () => null }));
vi.mock('../components/ClimateDevicesSection', () => ({ default: () => null }));
vi.mock('../components/OfflineSettings', () => ({ default: () => null }));
vi.mock('../components/EarlyAccessSettings', () => ({ default: () => null }));

const { default: Settings } = await import('./Settings');

beforeEach(() => { vi.clearAllMocks(); });

test('a saved display preference switches the language and says Saved', async () => {
  const { container } = render(<MemoryRouter><Settings /></MemoryRouter>);
  const form = container.querySelector('#currency-select').closest('form');

  fireEvent.submit(form);

  await waitFor(() => expect(updatePreferences).toHaveBeenCalledWith(expect.objectContaining({ currency: 'EUR', language: 'de' })));
  expect(await screen.findByText('settings.savedMsg')).toBeInTheDocument();
  expect(chooseLanguage).toHaveBeenCalledWith('de');
});

test('picking System in the theme select saves it to the account and applies it locally', async () => {
  const { container } = render(<MemoryRouter><Settings /></MemoryRouter>);
  fireEvent.change(container.querySelector('#theme-select'), { target: { value: 'system' } });
  fireEvent.submit(container.querySelector('#theme-select').closest('form'));

  await waitFor(() => expect(updatePreferences).toHaveBeenCalledWith(expect.objectContaining({ theme: 'system' })));
  expect(setTheme).toHaveBeenCalledWith('system');
  expect(await screen.findByText('settings.savedMsg')).toBeInTheDocument();
});

test('the theme select follows themeChoice: an external toggle flip is what gets saved', async () => {
  const { container, rerender } = render(<MemoryRouter><Settings /></MemoryRouter>);
  // simulate the header toggle flipping the choice to dark while on Settings
  themeState.choice = 'dark';
  rerender(<MemoryRouter><Settings /></MemoryRouter>);
  await waitFor(() => expect(container.querySelector('#theme-select').value).toBe('dark'));

  fireEvent.submit(container.querySelector('#currency-select').closest('form'));
  await waitFor(() => expect(updatePreferences).toHaveBeenCalledWith(expect.objectContaining({ theme: 'dark' })));
  themeState.choice = 'light';
});

test('an unchanged theme with no account theme is not sent, so a currency-only save stays per-device', async () => {
  const { container } = render(<MemoryRouter><Settings /></MemoryRouter>);
  fireEvent.submit(container.querySelector('#currency-select').closest('form'));

  await waitFor(() => expect(updatePreferences).toHaveBeenCalled());
  expect(updatePreferences.mock.calls[0][0]).not.toHaveProperty('theme');
});

test('a save the server refuses keeps the language and says why', async () => {
  updatePreferences.mockResolvedValueOnce({ success: false, error: 'Could not save' });
  const { container } = render(<MemoryRouter><Settings /></MemoryRouter>);

  fireEvent.submit(container.querySelector('#currency-select').closest('form'));

  expect(await screen.findByText('Could not save')).toBeInTheDocument();
  expect(chooseLanguage).not.toHaveBeenCalled();
  expect(screen.queryByText('settings.savedMsg')).toBeNull();
});
