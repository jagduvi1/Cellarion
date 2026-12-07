import { render, screen, cleanup } from '@testing-library/react';

// SuperAdmin → Services, the Email card: when the SMTP password expires
// (SMTP_PASS_EXPIRES), and amber from 30 days before, when the backend starts
// emailing the contact address about it (services/smtpPassExpiryJob).

const services = { current: null };
vi.mock('./helpers', async (importOriginal) => ({
  ...(await importOriginal()),
  useApi: (url) => (url === '/api/superadmin/services'
    ? { data: services.current, loading: false, error: null, reload: () => {} }
    : { data: null, loading: false, error: null, reload: () => {} }),
}));

const { default: TabServices } = await import('./TabServices');

const SMTP = { configured: true, provider: 'smtp', server: 'smtp.tem.scaleway.com:587', from: 'Cellarion <no-reply@example.org>', check: { ok: true } };

function emailCard(passExpiry) {
  cleanup();
  services.current = { email: { ...SMTP, passExpiry } };
  render(<TabServices />);
  const card = screen.getByText('Email (SMTP)').closest('.sa-service');
  return { card, dot: card.querySelector('.sa-service-dot') };
}

test('a date far ahead shows the date and the days left, the dot stays green', () => {
  const { card, dot } = emailCard({ date: '2027-11-01', daysLeft: 329 });
  expect(card).toHaveTextContent('Password expires 2027-11-01 (in 329 days)');
  expect(dot).toHaveClass('ok');
});

test('from 30 days before, the dot turns amber', () => {
  const { card, dot } = emailCard({ date: '2027-11-01', daysLeft: 1 });
  expect(card).toHaveTextContent('Password expires 2027-11-01 (in 1 day)');
  expect(dot).toHaveClass('warn');
});

test('on the day, after it, and a value that is not a date', () => {
  expect(emailCard({ date: '2027-11-01', daysLeft: 0 }).card).toHaveTextContent('Password expires today (2027-11-01)');
  expect(emailCard({ date: '2027-11-01', daysLeft: -3 }).card).toHaveTextContent('Password expired on 2027-11-01');
  const { card, dot } = emailCard({ invalid: true });
  expect(card).toHaveTextContent('SMTP_PASS_EXPIRES is not a date (YYYY-MM-DD)');
  expect(dot).toHaveClass('warn');
});

test('no expiry set: no line, and a failed login stays red', () => {
  const { card, dot } = emailCard(null);
  expect(card).not.toHaveTextContent('Password expires');
  expect(dot).toHaveClass('ok');
  cleanup();
  services.current = { email: { ...SMTP, check: { ok: false, error: '535' }, passExpiry: { date: '2027-11-01', daysLeft: 3 } } };
  const { container } = render(<TabServices />);
  expect(container.querySelector('.sa-service-dot.error')).not.toBeNull();
});
