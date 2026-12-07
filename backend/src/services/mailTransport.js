const nodemailer = require('nodemailer');
const FormData = require('form-data');
const Mailgun = require('mailgun.js');
const { siteBaseUrl } = require('../utils/siteUrl');

/*
 * How this install sends mail. The letters themselves are written in
 * services/mailgun.js; this module only delivers them.
 *
 * 1. SMTP, when SMTP_HOST and MAIL_FROM are set: any provider that speaks
 *    SMTP, or the install's own server.
 * 2. Otherwise Mailgun's HTTP API, when MAILGUN_API_KEY and MAILGUN_DOMAIN are set.
 * 3. Otherwise no mail at all, and sign-up skips email verification.
 *
 * SMTP needs MAIL_FROM itself — MAILGUN_FROM never switches SMTP on. SMTP_HOST
 * without MAIL_FROM is a half-finished switch: it warns and stays on Mailgun
 * (or no mail), so a Mailgun install that adds only SMTP_HOST keeps working.
 */

const env = (name) => (process.env[name] || '').trim();

function warn(msg, extra) {
  // Loaded only here: the audit module pulls in the database models.
  require('./audit').logger.warn(extra || {}, msg);
}

/**
 * A yes/no setting: true/1/yes/on or false/0/no/off, any case. Empty gives
 * `fallback`; anything else (a typo, or a comment that a .env parser kept as
 * the value) warns and gives `fallback` too.
 */
function flag(name, fallback) {
  const raw = env(name).toLowerCase();
  if (!raw) return fallback;
  if (['true', '1', 'yes', 'on'].includes(raw)) return true;
  if (['false', '0', 'no', 'off'].includes(raw)) return false;
  warn(`${name} is not true or false; using the default`, { setting: name, usingDefault: fallback });
  return fallback;
}

const SMTP_HOST = env('SMTP_HOST');
const MAIL_FROM = env('MAIL_FROM');
const MAILGUN_DOMAIN = env('MAILGUN_DOMAIN');
const MAILGUN_READY = !!(env('MAILGUN_API_KEY') && MAILGUN_DOMAIN);

function chooseProvider() {
  if (SMTP_HOST && MAIL_FROM) return 'smtp';
  if (SMTP_HOST) {
    warn('SMTP_HOST is set but MAIL_FROM is not: SMTP stays off', { fallback: MAILGUN_READY ? 'mailgun' : 'none' });
  }
  return MAILGUN_READY ? 'mailgun' : null;
}

const MAIL_PROVIDER = chooseProvider();
const MAIL_CONFIGURED = MAIL_PROVIDER !== null;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * SMTP_PASS_EXPIRES: the day SMTP_PASS stops working (YYYY-MM-DD), for a
 * provider whose keys expire. { day, ms }, { invalid: true } when it is not a
 * real calendar day (warned once here, and shown in SuperAdmin), or null when
 * it is not set.
 */
function readPassExpiry() {
  const raw = env('SMTP_PASS_EXPIRES');
  if (!raw) return null;
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? Date.parse(`${raw}T00:00:00Z`) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== raw) {
    warn('SMTP_PASS_EXPIRES is not a date (YYYY-MM-DD): no warning before the SMTP password expires', { setting: 'SMTP_PASS_EXPIRES' });
    return { invalid: true };
  }
  return { day: raw, ms };
}

// Only SMTP has a password here; on Mailgun or no mail the setting means nothing.
const PASS_EXPIRY = MAIL_PROVIDER === 'smtp' ? readPassExpiry() : null;

/**
 * When the SMTP password expires: { date: 'YYYY-MM-DD', daysLeft } (0 = today,
 * negative = already past), { invalid: true }, or null when mail does not go
 * over SMTP or SMTP_PASS_EXPIRES is not set. Read by the expiry warning
 * (services/smtpPassExpiryJob) and the SuperAdmin services tab (describeMail).
 */
function smtpPassExpiry(now = new Date()) {
  if (!PASS_EXPIRY) return null;
  if (PASS_EXPIRY.invalid) return { invalid: true };
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return { date: PASS_EXPIRY.day, daysLeft: Math.round((PASS_EXPIRY.ms - today) / DAY_MS) };
}
const DEFAULT_FROM = MAIL_FROM || env('MAILGUN_FROM') || `Cellarion <no-reply@${MAILGUN_DOMAIN}>`;

// Ports that speak TLS from the first byte; every other port upgrades with STARTTLS.
const IMPLICIT_TLS_PORTS = [465, 2465];

/** The site's host name, which the SMTP greeting (EHLO) names instead of the container's address. */
function siteHostName() {
  try { return new URL(siteBaseUrl()).hostname || undefined; } catch { return undefined; }
}

/** SMTP connection settings from the environment; 587 with STARTTLS unless told otherwise. */
function smtpOptions() {
  const port = Number(env('SMTP_PORT')) || 587;
  const secure = flag('SMTP_SECURE', IMPLICIT_TLS_PORTS.includes(port));
  const user = env('SMTP_USER');
  // A relay on the install's own network with a self-signed certificate.
  const verifyCert = flag('SMTP_TLS_VERIFY', true);
  return {
    host: SMTP_HOST,
    port,
    secure,
    // Never send the password over a plain connection, unless the install says
    // so for a relay on its own network.
    requireTLS: !secure && flag('SMTP_REQUIRE_TLS', true),
    auth: user ? { user, pass: process.env.SMTP_PASS || '' } : undefined,
    name: siteHostName(),
    ...(verifyCert ? {} : { tls: { rejectUnauthorized: false } }),
    // Below the callers' own 10 s limits, so a send never completes after
    // the caller has already counted it as timed out.
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 8000,
  };
}

let smtp;
let smtpPort = null;
let mg;
if (MAIL_PROVIDER === 'smtp') {
  const options = smtpOptions();
  if (options.tls) warn('SMTP_TLS_VERIFY=false: the mail server certificate is not checked', { host: SMTP_HOST });
  smtpPort = options.port;
  smtp = nodemailer.createTransport(options);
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

/**
 * The mail setup for the SuperAdmin services tab: provider, where it sends,
 * the sender, and when the SMTP password expires (smtpPassExpiry). Never a secret.
 */
function describeMail() {
  return {
    configured: MAIL_CONFIGURED,
    provider: MAIL_PROVIDER,
    server: MAIL_PROVIDER === 'smtp' ? `${SMTP_HOST}:${smtpPort}` : (MAIL_PROVIDER === 'mailgun' ? MAILGUN_DOMAIN : null),
    from: MAIL_CONFIGURED ? DEFAULT_FROM : null,
    passExpiry: smtpPassExpiry(),
  };
}

const VERIFY_TIMEOUT_MS = 5000;

/**
 * Log in to the SMTP server without sending anything, for the SuperAdmin
 * services tab. Returns { ok: true }, { ok: false, error } or null when the
 * provider is not SMTP (Mailgun's API has no such check).
 */
async function verifyMail() {
  if (MAIL_PROVIDER !== 'smtp') return null;
  let timer;
  try {
    await Promise.race([
      smtp.verify(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), VERIFY_TIMEOUT_MS); }),
    ]);
    return { ok: true };
  } catch (err) {
    // nodemailer messages name the step and the server's reply, not the
    // password; it is scrubbed anyway in case a server echoes it.
    const pass = process.env.SMTP_PASS || '';
    let error = String((err && err.message) || 'failed');
    if (pass) error = error.split(pass).join('<secret>');
    return { ok: false, error: error.slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { MAIL_PROVIDER, MAIL_CONFIGURED, DEFAULT_FROM, deliver, describeMail, verifyMail, smtpPassExpiry };
