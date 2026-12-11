/**
 * services/mailgun sendSupportTicketNoticeEmail: the notice to the site's
 * contact address that a support ticket needs an answer.
 *
 * WHY THIS TEST EXISTS:
 * The email says that a ticket is waiting and links to the queue. It names the
 * ticket's subject only when it is given one (services/supportTicketNotice
 * gives it for staff tickets), and never the message text. The subject is
 * typed text that ends up in a mail header and in HTML, so it must stay on one
 * line and be escaped.
 */
process.env.MAILGUN_API_KEY = 'key-test';
process.env.MAILGUN_DOMAIN = 'mg.test';
process.env.FRONTEND_URL = 'https://cellarion.test/';

const mockCreate = jest.fn(async () => ({ id: 'msg-1' }));
jest.mock('mailgun.js', () => jest.fn().mockImplementation(() => ({
  client: () => ({ messages: { create: (...args) => mockCreate(...args) } }),
})));

const { sendSupportTicketNoticeEmail } = require('./mailgun');

beforeEach(() => mockCreate.mockClear());

const sent = () => mockCreate.mock.calls[0][1];

test('a new ticket without a subject is named by its category and links to the queue', async () => {
  await sendSupportTicketNoticeEmail('admin@example.com', { kind: 'created', category: 'bug' });

  const msg = sent();
  expect(msg.to).toEqual(['admin@example.com']);
  expect(msg.subject).toBe('Cellarion support: new ticket (bug)');
  expect(msg.text).toContain('A new support ticket arrived (bug).');
  expect(msg.text).toContain('Ticket queue: https://cellarion.test/admin/support');
  expect(msg.html).toContain('href="https://cellarion.test/admin/support"');
});

test("a reply without a subject says the ticket's author replied", async () => {
  await sendSupportTicketNoticeEmail('admin@example.com', { kind: 'replied', category: 'help' });

  const msg = sent();
  expect(msg.subject).toBe('Cellarion support: reply on a ticket (help)');
  expect(msg.text).toContain('The author of a support ticket (help) replied, and the ticket is open again.');
});

test('a subject it is given leads the mail subject, for a new ticket and for a reply', async () => {
  await sendSupportTicketNoticeEmail('admin@example.com', { kind: 'created', category: 'other', subject: 'Nightly check: 2 items need you' });
  expect(sent().subject).toBe('Cellarion support: Nightly check: 2 items need you');
  expect(sent().text).toContain('A new support ticket: "Nightly check: 2 items need you" (other).');

  mockCreate.mockClear();
  await sendSupportTicketNoticeEmail('admin@example.com', { kind: 'replied', category: 'other', subject: 'Nightly check: 2 items need you' });
  expect(sent().subject).toBe('Cellarion support: reply on "Nightly check: 2 items need you"');
});

test('the subject stays on one line in the header and is escaped in the HTML', async () => {
  await sendSupportTicketNoticeEmail('admin@example.com', {
    kind: 'created', category: 'other', subject: 'Check <b>this</b>\r\nBcc: someone@example.com',
  });

  const msg = sent();
  expect(msg.subject).toBe('Cellarion support: Check <b>this</b> Bcc: someone@example.com');
  expect(msg.subject).not.toMatch(/[\r\n]/);
  expect(msg.html).toContain('Check &lt;b&gt;this&lt;/b&gt;');
  expect(msg.html).not.toContain('<b>this</b>');
});

test('the message text is never part of the email, even when it is passed in', async () => {
  await sendSupportTicketNoticeEmail('admin@example.com', {
    kind: 'created', category: 'bug', subject: 'Subject line', message: 'the-private-message-text',
  });

  const msg = sent();
  expect(msg.text).not.toContain('the-private-message-text');
  expect(msg.html).not.toContain('the-private-message-text');
  expect(msg.subject).not.toContain('the-private-message-text');
});
