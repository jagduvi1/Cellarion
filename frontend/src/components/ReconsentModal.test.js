/**
 * The privacy-policy box in front of the app. A member who accepted an older
 * version is told about the update; an account that never accepted one is new
 * (made through Google or another provider) and gets a welcome with the
 * consent sentence of the registration form.
 */
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ReconsentModal from './ReconsentModal';
import { policyChanges } from '../config/policyChanges';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) }),
  Trans: ({ i18nKey, children }) => <span data-testid={i18nKey}>{children}</span>,
}));
const acceptPolicy = vi.fn(async () => ({ success: true }));
let user;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user, acceptPolicy }) }));
vi.mock('../hooks/useSignOut', () => ({ default: () => vi.fn() }));

const show = () => render(<MemoryRouter><ReconsentModal /></MemoryRouter>);
beforeEach(() => acceptPolicy.mockClear());

test('a new account gets a welcome and the consent sentence, not news of an update', () => {
  user = { requiresPolicyReconsent: true, gdprConsent: { privacyPolicy: { accepted: false, version: null } } };
  show();
  expect(screen.getByText('Welcome to Cellarion')).toBeInTheDocument();
  expect(screen.getByTestId('auth.consent')).toHaveTextContent('consent to the processing of my personal data');
  expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy');
  expect(screen.queryByText('reconsent.title')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'I agree' }));
  expect(acceptPolicy).toHaveBeenCalledTimes(1);
});

test('a member who accepted an older version is told about the update', () => {
  user = { requiresPolicyReconsent: true, gdprConsent: { privacyPolicy: { accepted: true, version: '2026-01-01' } } };
  show();
  expect(screen.getByText('reconsent.title')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'reconsent.acknowledge' })).toBeInTheDocument();
  expect(screen.queryByText('Welcome to Cellarion')).not.toBeInTheDocument();
});

test('it says in a few lines what has changed since the version they accepted, and to a new account nothing of that', () => {
  const [latest, before] = policyChanges((key, fallback) => fallback);
  const accepted = (version) => ({ requiresPolicyReconsent: true, gdprConsent: { privacyPolicy: { accepted: true, version } } });
  const lines = () => screen.queryAllByRole('listitem').map((item) => item.textContent);
  user = accepted(before.version);
  let view = show();
  expect(lines()).toEqual(latest.items);
  expect(screen.queryByText(/You accepted an older version/)).toBeNull();
  view.unmount();

  user = accepted('2026-01-01');
  view = show();
  expect(lines()).toEqual(expect.arrayContaining([...latest.items, ...before.items]));
  expect(screen.getByText(/You accepted an older version/)).toBeInTheDocument();
  view.unmount();

  user = { requiresPolicyReconsent: true, gdprConsent: { privacyPolicy: { accepted: false, version: null } } };
  show();
  expect(lines()).toEqual([]);
});

test('nothing is shown to a member who is up to date', () => {
  user = { requiresPolicyReconsent: false };
  show();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
