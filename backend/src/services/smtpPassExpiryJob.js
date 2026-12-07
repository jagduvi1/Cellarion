/**
 * Early warning before the SMTP password expires.
 *
 * Some mail providers hand out SMTP passwords that stop working on a set day
 * (an API key with an expiry date). When one lapses, every email stops, sign-up
 * confirmation included, and the only trace is a login error in the backend
 * log. With SMTP_PASS_EXPIRES set (services/mailTransport), this emails the
 * site contact address 30, 14, 7, 3 and 1 day before that day, and on the day,
 * once per step. A new key comes with a new date, which starts the steps over.
 *
 * The last step sent is stored in SiteConfig 'smtpPassExpiryAlert' and claimed
 * with one conditional update, so neither a restart nor a second process sends
 * the same step twice.
 */

const SiteConfig = require('../models/SiteConfig');
const { smtpPassExpiry, describeMail } = require('./mailTransport');
const mailgun = require('./mailgun');
const { logger } = require('./audit');

const STATE_KEY = 'smtpPassExpiryAlert';
const STEPS = [30, 14, 7, 3, 1, 0];
const SEND_TIMEOUT_MS = 10000; // like the AI cap alert (services/aiCapAlertJob)

/**
 * The step due with `daysLeft` days to go: the nearest step at or above it, so
 * days the job missed (a restart, a late deploy) still give one email. Null
 * while no step is due yet.
 */
function dueStep(daysLeft) {
  const due = STEPS.filter((step) => step >= daysLeft);
  return due.length ? Math.min(...due) : null;
}

/**
 * Daily from scheduler.js. Returns { sent: 1, step, daysLeft } or
 * { sent: 0, reason? }.
 */
async function runSmtpPassExpiryCheck(now = new Date()) {
  const expiry = smtpPassExpiry(now);
  if (!expiry) return { sent: 0, reason: 'no_expiry' };
  if (expiry.invalid) return { sent: 0, reason: 'invalid_date' };
  const { date, daysLeft } = expiry;
  const step = dueStep(daysLeft);
  if (step === null) return { sent: 0 };

  // In the log every day inside the window, also where no contact address is set.
  logger.warn({ expires: date, daysLeft }, 'The SMTP password expires soon: SMTP_PASS needs a new key');

  const prev = (await SiteConfig.findOne({ key: STATE_KEY }).lean())?.value || null;
  if (prev && prev.expires === date && typeof prev.step === 'number' && prev.step <= step) return { sent: 0 };

  const contact = await SiteConfig.findOne({ key: 'contactEmail' }).lean();
  if (!contact?.value) return { sent: 0, reason: 'no_contact_email' };

  // Claim the step before sending: only one run gets to send it. The row is
  // created the first time; a second process racing on that insert finds the
  // row already there (the key is unique) and its claim matches nothing.
  const claimed = prev
    ? await SiteConfig.updateOne(
      { key: STATE_KEY, $or: [{ 'value.expires': { $ne: date } }, { 'value.step': { $not: { $lte: step } } }] },
      { $set: { value: { expires: date, step }, updatedAt: now } },
    ).then((r) => r.modifiedCount === 1)
    : await SiteConfig.create({ key: STATE_KEY, value: { expires: date, step }, updatedAt: now })
      .then(() => true, (err) => {
        if (err?.code === 11000) return false;
        throw err;
      });
  if (!claimed) return { sent: 0 };

  let timer;
  try {
    // Bounded: a hung send must not hold the step for good.
    await Promise.race([
      mailgun.sendSmtpPassExpiryEmail(contact.value, { expires: date, daysLeft, server: describeMail().server }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), SEND_TIMEOUT_MS); }),
    ]);
    return { sent: 1, step, daysLeft };
  } catch (err) {
    // Give the step back so the next run tries again.
    try {
      await SiteConfig.updateOne(
        { key: STATE_KEY, 'value.expires': date, 'value.step': step },
        prev ? { $set: { value: prev } } : { $set: { value: { expires: null, step: null } } },
      );
    } catch (restoreErr) {
      logger.warn({ err: restoreErr.message, expires: date, step }, 'SMTP password expiry warning: the step could not be given back');
    }
    logger.warn({ err: err.message, expires: date, daysLeft }, 'SMTP password expiry warning: the email was not sent');
    return { sent: 0, reason: 'send_failed' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { runSmtpPassExpiryCheck, dueStep, STEPS };
