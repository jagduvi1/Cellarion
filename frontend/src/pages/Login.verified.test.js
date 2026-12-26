/**
 * Coming from a verification link that did not sign in: the login page says
 * the address is verified and has the username filled in, so only the
 * password is left to type.
 */
import { render, screen } from '@testing-library/react';
import Login from './Login';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) }),
  Trans: ({ children }) => children,
}));
let state = null;
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: '/login', search: '', state }),
  useSearchParams: () => [new URLSearchParams()],
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ login: vi.fn(), register: vi.fn() }) }));
vi.mock('../hooks/useVersion', () => ({ default: () => null }));

beforeEach(() => {
  global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
});

test('the username is filled in and the password field has the focus', () => {
  state = { verified: true, username: 'anna_1' };
  render(<Login />);
  expect(screen.getByText(/Your email is verified/)).toBeInTheDocument();
  expect(screen.getByLabelText('auth.usernameOrEmail')).toHaveValue('anna_1');
  expect(screen.getByLabelText('auth.passwordLabel')).toHaveFocus();
});

test.each([
  ['a plain visit', null],
  ['a deep link that needs a sign-in', { from: '/cellars/1', username: 'someone' }],
  ['a verification that named nobody', { verified: true }],
])('%s starts with an empty username field', (_label, s) => {
  state = s;
  render(<Login />);
  expect(screen.getByLabelText('auth.usernameOrEmail')).toHaveValue('');
  expect(screen.getByLabelText('auth.usernameOrEmail')).toHaveFocus();
});
