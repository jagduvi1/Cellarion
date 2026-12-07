/**
 * services/mailgun sendSmtpPassExpiryEmail: the warning before the SMTP
 * password stops working (services/smtpPassExpiryJob).
 *
 * WHY THIS TEST EXISTS:
 * When the password lapses every email stops, sign-up confirmation included,
 * and nothing in the app says so. The email has to name the day, say what
 * stops, and list the steps to a new key, without anyone logging in first.
 */
process.env.MAILGUN_API_KEY = 'key-test';
process.env.MAILGUN_DOMAIN = 'mg.test';
process.env.FRONTEND_URL = 'https://cellarion.test/';

const mockCreate = jest.fn(async () => ({ id: 'msg-1' }));
jest.mock('mailgun.js', () => jest.fn().mockImplementation(() => ({
  client: () => ({ messages: { create: (...args) => mockCreate(...args) } }),
})));

const { sendSmtpPassExpiryEmail } = require('./mailgun');

beforeEach(() => mockCreate.mockClear());

const sent = () => mockCreate.mock.calls[0][1];
const ALERT = { expires: '2027-11-01', server: 'smtp.tem.scaleway.com:587' };

test('30 days ahead: the day, the server, what stops, the steps and the SuperAdmin link', async () => {
  await sendSmtpPassExpiryEmail('ops@example.com', { ...ALERT, daysLeft: 30 });

  const msg = sent();
  expect(msg.to).toEqual(['ops@example.com']);
  expect(msg.subject).toBe('Cellarion email: the SMTP password expires in 30 days (2027-11-01)');
  expect(msg.text).toContain('send email through smtp.tem.scaleway.com:587 stops working on 2027-11-01');
  expect(msg.text).toContain('no sign-up confirmations');
  expect(msg.text).toContain("2. In the server's .env, put it in SMTP_PASS and its expiry date in SMTP_PASS_EXPIRES.");
  expect(msg.text).toContain('docker compose up -d backend');
  expect(msg.text).toContain('SuperAdmin: https://cellarion.test/super-admin');
  expect(msg.html).toContain('<li>Create a new password (API key) at your mail provider.</li>');
  expect(msg.html).toContain('href="https://cellarion.test/super-admin"');
});

test.each([
  [1, 'Cellarion email: the SMTP password expires tomorrow (2027-11-01)'],
  [0, 'Cellarion email: the SMTP password expires today (2027-11-01)'],
  [-2, 'Cellarion email: the SMTP password expired on 2027-11-01'],
])('%i days left: the subject says so', async (daysLeft, subject) => {
  await sendSmtpPassExpiryEmail('ops@example.com', { ...ALERT, daysLeft });
  expect(sent().subject).toBe(subject);
});
