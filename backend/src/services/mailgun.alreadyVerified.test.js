/**
 * The email a member gets who asks for a new verification link although the
 * address is verified: it says so and how to log in.
 */
process.env.MAILGUN_API_KEY = 'key-test';
process.env.MAILGUN_DOMAIN = 'mg.example.org';

const mockCreate = jest.fn(async () => ({ id: 'msg-1' }));
jest.mock('mailgun.js', () => jest.fn().mockImplementation(() => ({
  client: () => ({ messages: { create: (...args) => mockCreate(...args) } }),
})));

const { sendAlreadyVerifiedEmail } = require('./mailgun');
const { siteBaseUrl } = require('../utils/siteUrl');

const sent = async (...args) => {
  mockCreate.mockClear();
  await sendAlreadyVerifiedEmail(...args);
  return mockCreate.mock.calls[0][1];
};

test('names the username, the email address as an alternative, and the login page', async () => {
  const msg = await sent('anna@example.com', 'anna_1');
  expect(msg.to).toEqual(['anna@example.com']);
  expect(msg.subject).toMatch(/already verified/);
  for (const body of [msg.text, msg.html]) {
    expect(body).toContain('anna_1');
    expect(body).toMatch(/or with this email address/);
    expect(body).toMatch(/forgotten your password/);
    expect(body).toContain(`${siteBaseUrl()}/login`);
    expect(body).not.toMatch(/token=/);
  }
});

test('an account without a password is sent to the provider, not to a password form', async () => {
  const msg = await sent('anna@example.com', 'anna_1', { hasPassword: false });
  for (const body of [msg.text, msg.html]) {
    expect(body).toMatch(/same way as when you signed up/);
    expect(body).not.toMatch(/forgotten your password/);
  }
});
