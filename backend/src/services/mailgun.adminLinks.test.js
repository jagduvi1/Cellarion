/**
 * services/mailgun: the emails for the admin link to pages the frontend has.
 *
 * WHY THIS TEST EXISTS:
 * The link in an admin email is written here and the page's route is written
 * in the frontend's App.js. When the two differ, the link opens the app on
 * another page, and no test of either side sees it.
 */
const fs = require('fs');
const path = require('path');

process.env.MAILGUN_API_KEY = 'key-test';
process.env.MAILGUN_DOMAIN = 'mg.test';
process.env.FRONTEND_URL = 'https://cellarion.test';

const mockCreate = jest.fn(async () => ({ id: 'msg-1' }));
jest.mock('mailgun.js', () => jest.fn().mockImplementation(() => ({
  client: () => ({ messages: { create: (...args) => mockCreate(...args) } }),
})));

const mailgun = require('./mailgun');

const APP = fs.readFileSync(path.join(__dirname, '../../../frontend/src/App.js'), 'utf8');
const ROUTES = new Set([...APP.matchAll(/path="([^"]+)"/g)].map((m) => m[1]));

beforeEach(() => mockCreate.mockClear());

const EMAILS = [
  ['the security alert', () => mailgun.sendSecurityAlertEmail('admin@example.com', { kind: 'lockout_spike', count: 12, threshold: 10, windowMs: 600000 })],
  ['the AI cap warning', () => mailgun.sendAiCapAlertEmail('admin@example.com', { pct: 80, count: 16000, cap: 20000, resetsInSeconds: 3600, topAi: [], topChat: [] })],
  ['the SMTP password reminder', () => mailgun.sendSmtpPassExpiryEmail('admin@example.com', { expires: '2027-11-01', daysLeft: 14, server: 'smtp.test:587' })],
  ['the security watch email', () => mailgun.sendSecurityEventsEmail('admin@example.com', [{ kind: 'setting_changed', at: new Date('2026-03-01T10:00:00.000Z'), title: 'an install setting changed', text: 'An install setting was changed.', count: 1 }])],
  ['the support ticket notice', () => mailgun.sendSupportTicketNoticeEmail('admin@example.com', { kind: 'created', category: 'bug' })],
];

test('the frontend routes were read', () => {
  expect(ROUTES.has('/cellars')).toBe(true);
});

test.each(EMAILS)('%s links to a page the frontend routes', async (_name, send) => {
  await send();
  const msg = mockCreate.mock.calls[0][1];
  const linked = [...`${msg.text}\n${msg.html}`.matchAll(/https:\/\/cellarion\.test(\/[^\s"#?)]*)/g)].map((m) => m[1]);

  expect(linked.length).toBeGreaterThan(0);
  expect(linked.filter((page) => !ROUTES.has(page))).toEqual([]);
});
