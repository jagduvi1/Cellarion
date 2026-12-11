/**
 * services/mailgun sendSecurityEventsEmail: the email the security watch
 * (services/securityWatch) sends to the contact address.
 *
 * WHY THIS TEST EXISTS:
 * The email is read on a phone by an admin who has to decide in one glance
 * whether it was them. So one event is named in the subject, several are
 * counted, each line carries its time, and a long list is cut with a pointer
 * to the audit log. An account name is typed text that ends up in a list and
 * in HTML. The address a request came from is never part of the email.
 */
process.env.MAILGUN_API_KEY = 'key-test';
process.env.MAILGUN_DOMAIN = 'mg.test';
process.env.FRONTEND_URL = 'https://cellarion.test/';

const mockCreate = jest.fn(async () => ({ id: 'msg-1' }));
jest.mock('mailgun.js', () => jest.fn().mockImplementation(() => ({
  client: () => ({ messages: { create: (...args) => mockCreate(...args) } }),
})));

const { sendSecurityEventsEmail } = require('./mailgun');
const { _internal } = require('./securityWatch');

beforeEach(() => mockCreate.mockClear());

const sent = () => mockCreate.mock.calls[0][1];
const at = (minute) => new Date(Date.UTC(2026, 2, 1, 10, minute));
const line = (minute, text, extra = {}) => ({ kind: 'setting_changed', at: at(minute), title: 'an install setting changed', text, count: 1, ...extra });

test('one event is named in the subject, with its time, what to do and the way to the audit log', async () => {
  await sendSecurityEventsEmail('admin@example.com', [
    { kind: 'roles_changed', at: at(4), title: 'account roles changed', text: 'The roles of "mia" changed from user to user, admin, by "anna".', count: 1 },
  ]);

  const msg = sent();
  expect(msg.to).toEqual(['admin@example.com']);
  expect(msg.subject).toBe('Cellarion security: account roles changed');
  expect(msg.text).toContain('This happened on your Cellarion install:');
  expect(msg.text).toContain('2026-03-01 10:04 UTC: The roles of "mia" changed from user to user, admin, by "anna".');
  expect(msg.text).toContain('If it was you, there is nothing to do.');
  expect(msg.text).toContain('Audit log: https://cellarion.test/superadmin (Audit Log tab)');
  expect(msg.html).toContain('href="https://cellarion.test/superadmin"');
  expect(msg.html).toContain('The roles of &quot;mia&quot; changed');
});

test('several events are counted in the subject and a repeated one says how often', async () => {
  await sendSecurityEventsEmail('admin@example.com', [
    line(1, 'An install setting was changed by "anna": the rate limits.'),
    line(2, 'A password reset was requested for the admin account "anna".', { count: 3 }),
  ]);

  const msg = sent();
  expect(msg.subject).toBe('Cellarion security: 2 events to check');
  expect(msg.text).toContain('These happened on your Cellarion install:');
  expect(msg.text).toContain('2026-03-01 10:01 UTC: An install setting was changed by "anna": the rate limits.\n');
  expect(msg.text).toContain('2026-03-01 10:02 UTC: A password reset was requested for the admin account "anna". (3 times in a row)');
});

test('a long list shows the first twenty and says how many more the audit log holds', async () => {
  await sendSecurityEventsEmail('admin@example.com', Array.from({ length: 25 }, (_, i) => line(i, `Event number ${i + 1}.`)));

  const msg = sent();
  expect(msg.subject).toBe('Cellarion security: 25 events to check');
  expect(msg.text).toContain('Event number 20.');
  expect(msg.text).not.toContain('Event number 21.');
  expect(msg.text).toContain('And 5 more: see the audit log.');
  expect(msg.html.match(/<li /g)).toHaveLength(21);
});

test('an account name stays on one line and is escaped in the HTML', async () => {
  await sendSecurityEventsEmail('admin@example.com', [
    line(1, 'The roles of "<img src=x>\r\nBcc: someone@example.com" changed from user to admin, by "anna".'),
  ]);

  const msg = sent();
  expect(msg.subject).toBe('Cellarion security: an install setting changed');
  expect(msg.text).toContain('2026-03-01 10:01 UTC: The roles of "<img src=x> Bcc: someone@example.com" changed');
  expect(msg.html).toContain('&lt;img src=x&gt; Bcc: someone@example.com');
  expect(msg.html).not.toContain('<img');
});

test('the address a request came from is never part of the email, even when it is passed in', async () => {
  await sendSecurityEventsEmail('admin@example.com', [
    line(1, 'The admin account "anna" signed in from an address it has not signed in from before.', { ipAddress: '203.0.113.7', actor: { ipAddress: '203.0.113.7' } }),
  ]);

  const msg = sent();
  expect(msg.text).not.toContain('203.0.113.7');
  expect(msg.html).not.toContain('203.0.113.7');
  expect(msg.subject).not.toContain('203.0.113.7');
});

test('the footer names the gap between two emails that the watch keeps', async () => {
  await sendSecurityEventsEmail('admin@example.com', [line(1, 'An install setting was changed by "anna": the rate limits.')]);

  const minutes = _internal.MIN_GAP_MS / 60000;
  expect(sent().text).toContain(`At most one email every ${minutes} minutes`);
  expect(sent().html).toContain(`At most one email every ${minutes} minutes`);
});

test('a touched tripwire leads the subject and comes with what it means', async () => {
  await sendSecurityEventsEmail('admin@example.com', [
    { kind: 'tripwire', at: at(4), title: 'a tripwire account was touched', text: 'Someone signed in to the tripwire account "ops-backup-7f3".', count: 1, urgent: true },
  ]);

  const msg = sent();
  expect(msg.subject).toBe('Cellarion security: a tripwire account was touched');
  expect(msg.text).toContain('2026-03-01 10:04 UTC: Someone signed in to the tripwire account "ops-backup-7f3".');
  expect(msg.text).toContain('Nobody has a reason to touch a tripwire account.');
  expect(msg.text).toContain('The audit log shows the address it came from.');
  expect(msg.text).not.toContain('If it was you, there is nothing to do.');
  expect(msg.html).toContain('Nobody has a reason to touch a tripwire account.');
});

test('a touched tripwire among other events still leads the subject, and both kinds of advice are given', async () => {
  await sendSecurityEventsEmail('admin@example.com', [
    line(1, 'An install setting was changed by "anna": the rate limits.'),
    { kind: 'tripwire', at: at(2), title: 'a tripwire account was touched', text: 'Someone signed in to the tripwire account "ops-backup-7f3".', count: 2, urgent: true },
  ]);

  const msg = sent();
  expect(msg.subject).toBe('Cellarion security: a tripwire account was touched (2 events)');
  expect(msg.text).toContain('Nobody has a reason to touch a tripwire account.');
  expect(msg.text).toContain('If it was you, there is nothing to do.');
  expect(msg.text).toContain('(2 times in a row)');
});
