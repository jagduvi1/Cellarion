const nodemailer = require('nodemailer');
const FormData = require('form-data');
const Mailgun = require('mailgun.js');

/*
 * How this install sends mail. The letters themselves are written in
 * services/mailgun.js; this module only delivers them.
 *
 * 1. SMTP, when SMTP_HOST and a sender address (MAIL_FROM, or MAILGUN_FROM)
 *    are set: any provider that speaks SMTP, or the install's own server.
 * 2. Otherwise Mailgun's HTTP API, when MAILGUN_API_KEY and MAILGUN_DOMAIN are set.
 * 3. Otherwise no mail at all, and sign-up skips email verification.
 *
 * SMTP_HOST without a sender address is a half-finished switch: it falls back
 * to Mailgun when that is set up, so verification never silently turns off.
 */

const env = (name) => (process.env[name] || '').trim();

const SMTP_HOST = env('SMTP_HOST');
const MAILGUN_DOMAIN = env('MAILGUN_DOMAIN');
const MAILGUN_READY = !!(env('MAILGUN_API_KEY') && MAILGUN_DOMAIN);
const CONFIGURED_FROM = env('MAIL_FROM') || env('MAILGUN_FROM');

function warn(msg, extra) {
  // Loaded only here: the audit module pulls in the database models.
  require('./audit').logger.warn(extra || {}, msg);
}

function chooseProvider() {
  if (SMTP_HOST && CONFIGURED_FROM) return 'smtp';
  if (SMTP_HOST) {
    warn('SMTP_HOST is set but MAIL_FROM is not: SMTP stays off', { fallback: MAILGUN_READY ? 'mailgun' : 'none' });
  }
  return MAILGUN_READY ? 'mailgun' : null;
}

const MAIL_PROVIDER = chooseProvider();
const MAIL_CONFIGURED = MAIL_PROVIDER !== null;
const DEFAULT_FROM = CONFIGURED_FROM || `Cellarion <no-reply@${MAILGUN_DOMAIN}>`;

/** SMTP connection settings from the environment; 587 with STARTTLS unless told otherwise. */
function smtpOptions() {
  const port = Number(env('SMTP_PORT')) || 587;
  const secure = env('SMTP_SECURE') ? env('SMTP_SECURE') === 'true' : port === 465;
  const user = env('SMTP_USER');
  return {
    host: SMTP_HOST,
    port,
    secure,
    // Never send the password over a plain connection, unless the install says
    // so for a relay on its own network.
    requireTLS: !secure && env('SMTP_REQUIRE_TLS') !== 'false',
    auth: user ? { user, pass: process.env.SMTP_PASS || '' } : undefined,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  };
}

let smtp;
let mg;
if (MAIL_PROVIDER === 'smtp') {
  smtp = nodemailer.createTransport(smtpOptions());
} else if (MAIL_PROVIDER === 'mailgun') {
  mg = new Mailgun(FormData).client({
    username: 'api',
    key: process.env.MAILGUN_API_KEY,
    url: process.env.MAILGUN_API_URL || 'https://api.mailgun.net',
  });
}

/**
 * Send one email through the configured provider. Called by every sender in
 * services/mailgun.js. Resolves with the provider's answer; rejects when the
 * provider refuses the mail or no provider is configured.
 */
async function deliver({ from = DEFAULT_FROM, to, subject, text, html, replyTo }) {
  if (MAIL_PROVIDER === 'smtp') {
    return smtp.sendMail({ from, to, subject, text, html, ...(replyTo ? { replyTo } : {}) });
  }
  if (MAIL_PROVIDER === 'mailgun') {
    return mg.messages.create(MAILGUN_DOMAIN, { from, to, subject, text, html, ...(replyTo ? { 'h:Reply-To': replyTo } : {}) });
  }
  throw new Error('No mail provider is configured');
}

/** The mail setup for the SuperAdmin services tab: provider, where it sends, and the sender. Never a secret. */
function describeMail() {
  return {
    configured: MAIL_CONFIGURED,
    provider: MAIL_PROVIDER,
    server: MAIL_PROVIDER === 'smtp' ? `${SMTP_HOST}:${smtpOptions().port}` : (MAIL_PROVIDER === 'mailgun' ? MAILGUN_DOMAIN : null),
    from: MAIL_CONFIGURED ? DEFAULT_FROM : null,
  };
}

module.exports = { MAIL_PROVIDER, MAIL_CONFIGURED, DEFAULT_FROM, deliver, describeMail };
