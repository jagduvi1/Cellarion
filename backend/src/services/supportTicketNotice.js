/**
 * The email the site's contact address gets when a support ticket needs an
 * answer: a new ticket, or a follow-up from its author (which reopens it).
 * Without it a ticket waits until an admin happens to open the queue.
 *
 * What the email holds depends on who wrote the ticket. A member's words stay
 * in the app: the email names the category and links to the queue. A ticket
 * from the install's own staff (an admin or sommelier account, and whatever
 * runs as one) also names its subject, so an urgent one stands out in the
 * inbox. The message text is never part of the email.
 */

const SiteConfig = require('../models/SiteConfig');
const User = require('../models/User');
const { updateSiteConfig } = require('../utils/siteConfig');
const { logger } = require('./audit');
const mailgun = require('./mailgun');

const CONFIG_KEY = 'supportTicketEmails';
const STAFF_ROLES = ['admin', 'somm'];
const SEND_TIMEOUT_MS = 10000;

// Anyone with an account can file a ticket, so the number of notices a member
// can cause is bounded: the inbox and the install's mail quota (which the
// sign-up confirmation needs too) must not be something a visitor can fill.
// Past the limit the ticket is still in the queue; only its email is skipped.
// Staff tickets are not counted and always go out. Counted per process.
const MEMBER_NOTICES_PER_HOUR = 20;
const HOUR_MS = 60 * 60 * 1000;
const memberNoticeTimes = [];

function underMemberLimit(now) {
  while (memberNoticeTimes.length && now - memberNoticeTimes[0] >= HOUR_MS) memberNoticeTimes.shift();
  if (memberNoticeTimes.length >= MEMBER_NOTICES_PER_HOUR) return false;
  memberNoticeTimes.push(now);
  return true;
}

/**
 * The admin switch (GET /api/admin/settings/ticket-emails): { enabled }.
 * On until someone turns it off, so an install that never opened the setting
 * hears of its tickets.
 */
async function getSettings() {
  const doc = await SiteConfig.findOne({ key: CONFIG_KEY }).lean();
  return { enabled: doc?.value?.enabled !== false };
}

/** Turn the notices on or off (PATCH /api/admin/settings/ticket-emails). Returns { enabled }. */
async function setEnabled(enabled, updatedBy) {
  await updateSiteConfig(CONFIG_KEY, { enabled }, updatedBy);
  return { enabled };
}

/**
 * Email the contact address that `ticket` needs an answer. kind is 'created'
 * or 'replied'; services/accountOps calls it for both, so the web app and the
 * MCP tools (create_support_ticket, reply_to_ticket) raise the same notice.
 * Never rejects: a mail outage must not fail or delay the ticket itself.
 * Resolves to { sent, reason? }.
 */
async function notifyContactOfTicket(ticket, kind, now = Date.now()) {
  if (!mailgun.EMAIL_VERIFICATION_ENABLED) return { sent: false, reason: 'email_disabled' };
  let timer;
  try {
    const [settings, contact, author] = await Promise.all([
      getSettings(),
      SiteConfig.findOne({ key: 'contactEmail' }).lean(),
      User.findById(ticket.user).select('roles').lean(),
    ]);
    if (!settings.enabled) return { sent: false, reason: 'turned_off' };
    const contactEmail = contact?.value || null;
    if (!contactEmail) return { sent: false, reason: 'no_contact_email' };

    const staff = (author?.roles || []).some((role) => STAFF_ROLES.includes(role));
    if (!staff && !underMemberLimit(now)) {
      logger.warn({ ticketId: String(ticket._id), kind }, 'Support ticket notice skipped: the hourly limit for member tickets is reached');
      return { sent: false, reason: 'hourly_limit' };
    }

    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timed out')), SEND_TIMEOUT_MS);
    });
    await Promise.race([
      mailgun.sendSupportTicketNoticeEmail(contactEmail, {
        kind,
        category: ticket.category,
        ...(staff ? { subject: ticket.subject } : {}),
      }),
      timeout,
    ]);
    return { sent: true };
  } catch (err) {
    logger.warn({ err, ticketId: String(ticket._id), kind }, 'Support ticket notice failed');
    return { sent: false, reason: 'send_failed' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  getSettings,
  setEnabled,
  notifyContactOfTicket,
  // exported for tests
  _internal: { memberNoticeTimes, MEMBER_NOTICES_PER_HOUR },
};
