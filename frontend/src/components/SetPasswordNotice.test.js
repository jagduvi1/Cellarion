import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SetPasswordNotice from './SetPasswordNotice';
import en from '../locales/en/translation.json';

// A string with an inline default reads as that default; any other reads as
// the en locale has it, so a key the locale lacks shows as the bare key.
const enText = (key) => key.split('.').reduce((node, part) => node?.[part], en);
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback) => (typeof fallback === 'string' ? fallback : enText(key) ?? key),
  }),
}));
// A member who signs in with a provider only, as the server describes the account.
const MEMBER = { email: 'mia@cellarion.app', hasPassword: false, canSetPassword: true };
// A staff account that signs in with a provider only: the server sends it no link.
const STAFF = { email: 'somm@cellarion.app', hasPassword: false, canSetPassword: false };
let mockUser;
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: mockUser }),
}));

beforeEach(() => {
  mockUser = MEMBER;
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe('SetPasswordNotice', () => {
  test('explains the missing password and offers the email link', () => {
    render(<SetPasswordNotice />);
    expect(screen.getByText(/no password yet/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /set-password link/i })).toBeInTheDocument();
  });

  test('custom text overrides the default explanation', () => {
    render(<SetPasswordNotice text="Custom explanation" />);
    expect(screen.getByText('Custom explanation')).toBeInTheDocument();
    expect(screen.queryByText(/asks for one as extra confirmation/i)).not.toBeInTheDocument();
  });

  test('emails the reset link for the signed-in account and shows the sent state', async () => {
    fetch.mockResolvedValue({ ok: true });
    render(<SetPasswordNotice />);
    fireEvent.click(screen.getByRole('button', { name: /set-password link/i }));
    await waitFor(() => expect(screen.getByText(/check your inbox/i)).toBeInTheDocument());
    // Uses the SAME forgot-password flow as the login page — inbox control,
    // not this session, is what mints the first password.
    expect(fetch).toHaveBeenCalledWith('/api/auth/forgot-password', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email: 'mia@cellarion.app' }),
    }));
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  test('an account whose JSON does not say whether it can set a password is offered the link', () => {
    mockUser = { email: 'mia@cellarion.app', hasPassword: false };
    render(<SetPasswordNotice />);
    expect(screen.getByRole('button', { name: /set-password link/i })).toBeInTheDocument();
  });

  test('a staff account that signs in with a provider only is told no password can be added, and is offered no link', () => {
    mockUser = STAFF;
    render(<SetPasswordNotice text="Custom explanation" />);
    expect(screen.getByText(/no password can be added/i)).toBeInTheDocument();
    expect(screen.getByText(/not available to this account/i)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText('Custom explanation')).not.toBeInTheDocument();
    expect(screen.queryByText(/no password yet/i)).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  test('shows an error state when the request fails, button stays for retry', async () => {
    fetch.mockRejectedValue(new Error('network'));
    render(<SetPasswordNotice />);
    fireEvent.click(screen.getByRole('button', { name: /set-password link/i }));
    await waitFor(() => expect(screen.getByText(/could not send/i)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /set-password link/i })).toBeInTheDocument();
  });
});
