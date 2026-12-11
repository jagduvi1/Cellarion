/**
 * services/supportTicketNotice: the email the contact address gets when a
 * support ticket needs an answer.
 *
 * WHY THIS TEST EXISTS:
 * This module decides what leaves the app by email. A member's ticket may be
 * named by its category only; the subject goes out for staff tickets alone.
 * Anyone with an account can file tickets, so the notices a member can cause
 * are limited per hour. And the caller has just saved a ticket: a mail
 * outage must come back as a result, never as a rejection.
 */
jest.mock('../models/SiteConfig', () => ({ findOne: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../utils/siteConfig', () => ({ updateSiteConfig: jest.fn() }));
jest.mock('./audit', () => ({ logger: { warn: jest.fn() } }));
jest.mock('./mailgun', () => ({
  EMAIL_VERIFICATION_ENABLED: true,
  sendSupportTicketNoticeEmail: jest.fn(),
}));

const SiteConfig = require('../models/SiteConfig');
const User = require('../models/User');
const { updateSiteConfig } = require('../utils/siteConfig');
const { logger } = require('./audit');
const mailgun = require('./mailgun');
const { getSettings, setEnabled, notifyContactOfTicket, _internal } = require('./supportTicketNotice');

const TICKET = { _id: 't1', user: 'u1', category: 'bug', subject: 'The rack view is empty', message: 'Since this morning.' };
const HOUR = 60 * 60 * 1000;

let config, roles;
beforeEach(() => {
  jest.clearAllMocks();
  _internal.memberNoticeTimes.length = 0;
  mailgun.EMAIL_VERIFICATION_ENABLED = true;
  mailgun.sendSupportTicketNoticeEmail.mockResolvedValue(undefined);
  config = { contactEmail: 'admin@example.com' };
  roles = ['user'];
  SiteConfig.findOne.mockImplementation(({ key }) => ({
    lean: async () => (key in config ? { value: config[key] } : null),
  }));
  User.findById.mockImplementation(() => ({ select: () => ({ lean: async () => ({ roles }) }) }));
});

test("a member's ticket is named by its category only", async () => {
  expect(await notifyContactOfTicket(TICKET, 'created')).toEqual({ sent: true });

  expect(mailgun.sendSupportTicketNoticeEmail).toHaveBeenCalledTimes(1);
  expect(mailgun.sendSupportTicketNoticeEmail).toHaveBeenCalledWith('admin@example.com', { kind: 'created', category: 'bug' });
});

test.each([['admin'], ['somm']])('a ticket from a %s account also names its subject, never its message', async (role) => {
  roles = ['user', role];

  await notifyContactOfTicket(TICKET, 'replied');

  expect(mailgun.sendSupportTicketNoticeEmail).toHaveBeenCalledWith('admin@example.com', {
    kind: 'replied', category: 'bug', subject: 'The rack view is empty',
  });
});

test('a moderator is a member here: no subject', async () => {
  roles = ['user', 'moderator'];

  await notifyContactOfTicket(TICKET, 'created');

  expect(mailgun.sendSupportTicketNoticeEmail.mock.calls[0][1]).not.toHaveProperty('subject');
});

test('on until turned off: no setting sends, a turned-off setting does not', async () => {
  expect(await getSettings()).toEqual({ enabled: true });

  config.supportTicketEmails = { enabled: false };

  expect(await getSettings()).toEqual({ enabled: false });
  expect(await notifyContactOfTicket(TICKET, 'created')).toEqual({ sent: false, reason: 'turned_off' });
  expect(mailgun.sendSupportTicketNoticeEmail).not.toHaveBeenCalled();
});

test('setEnabled stores the switch with who changed it', async () => {
  expect(await setEnabled(false, 'admin1')).toEqual({ enabled: false });
  expect(updateSiteConfig).toHaveBeenCalledWith('supportTicketEmails', { enabled: false }, 'admin1');
});

test('without a contact address nothing is sent', async () => {
  delete config.contactEmail;

  expect(await notifyContactOfTicket(TICKET, 'created')).toEqual({ sent: false, reason: 'no_contact_email' });
  expect(mailgun.sendSupportTicketNoticeEmail).not.toHaveBeenCalled();
});

test('without a mail server nothing is read or sent', async () => {
  mailgun.EMAIL_VERIFICATION_ENABLED = false;

  expect(await notifyContactOfTicket(TICKET, 'created')).toEqual({ sent: false, reason: 'email_disabled' });
  expect(SiteConfig.findOne).not.toHaveBeenCalled();
  expect(mailgun.sendSupportTicketNoticeEmail).not.toHaveBeenCalled();
});

test('member tickets stop sending at the hourly limit, staff tickets still go out, and the hour passes', async () => {
  const start = Date.UTC(2030, 0, 1, 12);
  for (let i = 0; i < _internal.MEMBER_NOTICES_PER_HOUR; i++) {
    expect((await notifyContactOfTicket(TICKET, 'created', start + i)).sent).toBe(true);
  }

  expect(await notifyContactOfTicket(TICKET, 'created', start + 1000)).toEqual({ sent: false, reason: 'hourly_limit' });
  expect(mailgun.sendSupportTicketNoticeEmail).toHaveBeenCalledTimes(_internal.MEMBER_NOTICES_PER_HOUR);
  expect(logger.warn).toHaveBeenCalledWith({ ticketId: 't1', kind: 'created' }, expect.stringMatching(/hourly limit/));

  roles = ['somm'];
  expect((await notifyContactOfTicket(TICKET, 'created', start + 2000)).sent).toBe(true);

  roles = ['user'];
  expect((await notifyContactOfTicket(TICKET, 'created', start + HOUR)).sent).toBe(true);
});

test('a failed send is a result and a log line, not a rejection', async () => {
  const err = new Error('SMTP down');
  mailgun.sendSupportTicketNoticeEmail.mockRejectedValue(err);

  await expect(notifyContactOfTicket(TICKET, 'created')).resolves.toEqual({ sent: false, reason: 'send_failed' });
  expect(logger.warn).toHaveBeenCalledWith({ err, ticketId: 't1', kind: 'created' }, 'Support ticket notice failed');
});

test('a mail server that never answers is given up on after ten seconds', async () => {
  jest.useFakeTimers();
  try {
    mailgun.sendSupportTicketNoticeEmail.mockReturnValue(new Promise(() => {}));

    const result = notifyContactOfTicket(TICKET, 'created');
    await jest.advanceTimersByTimeAsync(10000);

    await expect(result).resolves.toEqual({ sent: false, reason: 'send_failed' });
  } finally {
    jest.useRealTimers();
  }
});
