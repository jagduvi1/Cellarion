/**
 * The security watch: an email to the install's contact address when something
 * happens that only an admin does, or that touches a staff account (one that
 * holds a role, or the super admin's).
 *
 * These are the first moves of someone who got hold of an admin's access:
 * giving an account a role, changing where alerts go, signing in to a staff
 * account from somewhere new, creating a token that outlives the session.
 * They are rare in ordinary use, so each one is worth a look, and an admin who
 * did it themselves reads one line and moves on.
 *
 * It reads the audit log, the one place every such event already lands, so a
 * route added later is covered without a hook of its own. Nothing a member
 * can do at will raises an event here: every rule is about an admin-only
 * action or about a staff account. Spikes of ordinary events
 * (lockouts, rate limits) are services/securityAlertJob.
 *
 * A tripwire account (services/tripwires) is the one exception to "rare, so
 * collected": whatever it does, and every try at its credentials, is emailed
 * at once, because nobody has a reason to touch it.
 *
 * The email names accounts and what happened. The address a request came from
 * stays in the audit log.
 */

const AuditLog = require('../models/AuditLog');
const ApiToken = require('../models/ApiToken');
const SiteConfig = require('../models/SiteConfig');
const User = require('../models/User');
const { updateSiteConfig } = require('../utils/siteConfig');
const { maskIpForRateLimit } = require('../utils/clientIp');
const { superAdminEmail } = require('../utils/staffAccount');
const { logger } = require('./audit');
const mailgun = require('./mailgun');
const { loadTripwires, hasTripwires, dropLostTripwires } = require('./tripwires');

// Where the watch keeps what it has read up to, the contact address it last
// saw, and when it last emailed (at all, and about a touched tripwire):
// { seenUntil, contactEmail, lastEmailAt, lastUrgentAt }.
const STATE_KEY = 'securityWatch';
// An audit row is written just after its event; rows younger than this wait
// for the next run, so none is skipped by landing behind the mark.
const SETTLE_MS = 10 * 1000;
// The first event is emailed within about a minute. What follows is collected
// for this long, so a busy quarter of an hour is two emails, not twenty.
const MIN_GAP_MS = 10 * 60 * 1000;
// After a long mail outage only the last day is still emailed; the list in
// the admin area shows everything.
const LOOKBACK_MS = 24 * 60 * 60 * 1000;
const SEND_TIMEOUT_MS = 15 * 1000;
const MAX_ROWS = 200;

// An account with any of these is staff: what happens to it is watched. So
// is the super admin's account, which is named by its address and may hold
// none of them (utils/staffAccount; loadStaff reads both).
const STAFF_ROLES = ['admin', 'somm', 'moderator'];
const ROLE_NAMES = { admin: 'admin', somm: 'sommelier', moderator: 'moderator' };
const SUPER_ADMIN_NAME = 'super admin';

const ROLES_CHANGED = 'admin.user.roles.change';
// Every install setting, by prefix, so a setting added later is watched too.
const SETTINGS_PREFIX = 'admin.settings.';
const SIGN_IN_ACTIONS = ['auth.login.success', 'auth.oauth.success'];
// A presented-again refresh token is audited about the token, not the account.
const TOKEN_REUSE = 'oauth.refresh_reuse_detected';
// Written by routes/auth.js only for staff that signs in with a provider
// only. Its detail.step tells the two events apart: 'request' (a link was
// asked for, which anyone who knows the address can do) and 'link' (a link
// that was still good was used, which takes an email sent to the account).
const RESET_REFUSED = 'auth.password_reset.refused';
const RESET_LINK_STEP = 'link';

// Audit actions that are an event only when the account they are about is staff.
const STAFF_EVENTS = {
  'auth.login.success': 'sign_in_new_address',
  'auth.oauth.success': 'sign_in_new_address',
  'auth.change_password': 'password_changed',
  'auth.password_reset': 'password_changed',
  'auth.password_reset_requested': 'password_reset_requested',
  [RESET_REFUSED]: 'password_reset_refused',
  'auth.account_locked': 'account_locked',
  'token.created': 'token_created',
  'oauth.consent_granted': 'assistant_connected',
  'auth.session.reuse_detected': 'token_reuse',
  [TOKEN_REUSE]: 'token_reuse',
  'superadmin.access.blocked': 'superadmin_refused',
};

const SETTING_NAMES = {
  contact_email: 'the contact address',
  ticket_emails: 'support ticket emails',
  new_member_emails: 'the email to new members',
  rate_limits: 'the rate limits',
  contribution_review: 'the review of contributions',
  import_policy: 'the import policy',
  inactive_accounts: 'the deletion of unused accounts',
  tripwires: 'the tripwire accounts',
};

// What touching a tripwire account reads as, by audit action. Anything else
// the account does is told with its action.
const TRIPWIRE_TEXT = {
  'auth.login.success': (name) => `Someone signed in to the tripwire account "${name}".`,
  'auth.oauth.success': (name) => `Someone signed in to the tripwire account "${name}".`,
  'auth.login.failed': (name) => `Someone tried to sign in to the tripwire account "${name}" with a wrong password.`,
  'auth.login.locked': (name) => `Someone tried to sign in to the tripwire account "${name}" while it was locked.`,
  'auth.account_locked': (name) => `The tripwire account "${name}" was locked after too many wrong passwords.`,
  'auth.password_reset_requested': (name) => `A password reset was requested for the tripwire account "${name}".`,
  'token.used': (name) => `An API token or a connected assistant of the tripwire account "${name}" was used.`,
  'token.created': (name) => `An API token was created on the tripwire account "${name}".`,
  'oauth.consent_granted': (name) => `An AI assistant or app was connected to the tripwire account "${name}".`,
};

// What each kind is called in an email subject, and what it says in a line.
// `who` is the staff account the event is about, as: the admin account "name".
const KINDS = {
  roles_changed: {
    title: 'account roles changed',
    text: ({ target, from, to, by }) => `The roles of "${target}" changed from ${from} to ${to}, by ${by}.`,
  },
  setting_changed: {
    title: 'an install setting changed',
    text: ({ setting, by }) => `An install setting was changed by ${by}: ${setting}.`,
  },
  sign_in_new_address: {
    title: 'staff sign-in from a new address',
    text: ({ who }) => `${who} signed in from an address it has not signed in from before, as far back as the audit log goes.`,
  },
  password_changed: {
    title: 'staff password changed',
    text: ({ who }) => `The password of ${lower(who)} was changed.`,
  },
  password_reset_requested: {
    title: 'password reset requested for a staff account',
    text: ({ who }) => `A password reset was requested for ${lower(who)}.`,
  },
  password_reset_refused: {
    title: 'password reset refused for a staff account',
    text: ({ who }) => `A password reset was asked for ${lower(who)} and refused: it signs in with a provider only, and a reset never gives such an account a password. No link was sent. Anyone who knows the address can ask.`,
  },
  password_reset_link_refused: {
    title: 'reset link refused on a staff account',
    text: ({ who }) => `A reset link that was still good was used on ${lower(who)} and refused: it signs in with a provider only, and a reset never gives such an account a password. The link is removed and no password was set. A reset link comes from an email to the account's address: if this was not the account's owner, check who can read that mailbox.`,
  },
  account_locked: {
    title: 'staff account locked',
    text: ({ who }) => `${who} was locked after too many wrong passwords.`,
  },
  token_created: {
    title: 'API token created on a staff account',
    text: ({ who }) => `An API token was created on ${lower(who)}.`,
  },
  assistant_connected: {
    title: 'assistant connected to a staff account',
    text: ({ who }) => `An AI assistant or app was connected to ${lower(who)}.`,
  },
  token_reuse: {
    title: 'a staff session token was presented twice',
    text: ({ who }) => `A session token of ${lower(who)} that had already been used was presented again. That happens when someone holds a copy of it.`,
  },
  superadmin_refused: {
    title: 'super-admin area refused',
    text: ({ who }) => `${who} tried to open the super-admin area and was refused.`,
  },
  // Emailed at once, also between two emails (see sweep).
  tripwire: {
    title: 'a tripwire account was touched',
    urgent: true,
    text: ({ account, action }) => (TRIPWIRE_TEXT[action]
      ? TRIPWIRE_TEXT[action](account)
      : `The tripwire account "${account}" was touched: ${action}.`),
  },
  tripwire_lost: {
    title: 'a tripwire account is gone',
    text: ({ count }) => `${count === 1 ? 'A tripwire account no longer exists' : `${count} tripwire accounts no longer exist`}: deleted, or the server's JWT secret changed. Nothing watches for it now. Set a new one.`,
  },
  contact_set: {
    title: 'contact address set',
    text: () => 'A contact address was set for this install. Security alerts now go to it.',
  },
  contact_removed: {
    title: 'contact address removed',
    text: () => 'The contact address of this install was removed. Security alerts are no longer emailed.',
  },
  contact_changed: {
    title: 'contact address changed',
    text: () => 'The contact address of this install was changed. This email goes to the old and the new address.',
  },
};

function lower(who) {
  return who.charAt(0).toLowerCase() + who.slice(1);
}

function event(kind, at, fields = {}) {
  const found = { kind, at: new Date(at), title: KINDS[kind].title, text: KINDS[kind].text(fields) };
  if (KINDS[kind].urgent) found.urgent = true;
  return found;
}

function staffLabel(account) {
  const role = STAFF_ROLES.find((r) => account.roles.includes(r));
  return `The ${role ? ROLE_NAMES[role] : SUPER_ADMIN_NAME} account "${account.username}"`;
}

function rolesText(roles) {
  return Array.isArray(roles) && roles.length ? roles.join(', ') : 'none';
}

function settingText(action) {
  const name = action.slice(SETTINGS_PREFIX.length).replace(/\.update$/, '');
  return SETTING_NAMES[name] || name.replace(/[._]/g, ' ');
}

/** The account an audit row is about: the one named as its resource, else the one that acted. */
function accountIdOf(row) {
  if (row.resource?.type === 'user' && row.resource.id) return String(row.resource.id);
  if (row.actor?.userId) return String(row.actor.userId);
  return null;
}

// A sign-in, a wrong password, a reset request: rows about an account that
// nobody is signed in to yet.
const CREDENTIALS_PREFIX = 'auth.';

/**
 * The tripwire account an audit row means was touched, if any: the account
 * did something (a session or a token of it was used), or someone tried its
 * credentials. A row that merely names it does not count (a member following
 * it, a job emailing it): a member must not be able to set it off. Neither
 * does a row from before it became a tripwire (the admin setting it up).
 */
function tripwireOf(row, wires) {
  const at = new Date(row.timestamp).getTime();
  const by = row.actor?.userId ? String(row.actor.userId) : null;
  const about = row.action.startsWith(CREDENTIALS_PREFIX) && row.resource?.type === 'user' && row.resource.id
    ? String(row.resource.id) : null;
  return [by, about].map((id) => (id ? wires.get(id) : null))
    .find((wire) => wire && at > new Date(wire.setAt).getTime()) || null;
}

/**
 * What one audit row means for the admin: an event, or null when there is
 * nothing to tell. `staff` is a Map of account id → { username, roles } for
 * the accounts that are staff now; `lookups` answers the two questions a
 * row cannot answer by itself (whose token, a known address or not); `wires`
 * is a Map of account id → { username, setAt } for the tripwire accounts.
 */
async function classify(row, staff, lookups, wires = new Map()) {
  const actor = row.actor?.userId ? staff.get(String(row.actor.userId)) : null;
  const by = actor ? `"${actor.username}"` : 'an account that holds no role now';

  if (row.action === ROLES_CHANGED) {
    return event('roles_changed', row.timestamp, {
      target: row.detail?.username || 'an account',
      from: rolesText(row.detail?.from),
      to: rolesText(row.detail?.to),
      by,
    });
  }
  if (row.action.startsWith(SETTINGS_PREFIX)) {
    return event('setting_changed', row.timestamp, { setting: settingText(row.action), by });
  }
  const wire = tripwireOf(row, wires);
  if (wire) return event('tripwire', row.timestamp, { account: wire.username, action: row.action });

  const kind = row.action === RESET_REFUSED && row.detail?.step === RESET_LINK_STEP
    ? 'password_reset_link_refused' : STAFF_EVENTS[row.action];
  if (!kind) return null;
  const accountId = row.action === TOKEN_REUSE ? await lookups.tokenOwner(row.resource?.id) : accountIdOf(row);
  const account = accountId ? staff.get(accountId) : null;
  if (!account) return null;
  if (kind === 'sign_in_new_address' && await lookups.knownAddress(accountId, row)) return null;
  return event(kind, row.timestamp, { who: staffLabel(account) });
}

async function loadStaff() {
  const address = superAdminEmail();
  const accounts = await User.find({
    $or: [{ roles: { $in: STAFF_ROLES } }, ...(address ? [{ email: address }] : [])],
  }).select('username roles').lean();
  return new Map(accounts.map((a) => [String(a._id), { username: a.username, roles: a.roles || [] }]));
}

// One network is one address: an IPv6 client is given a whole /64 and moves
// around inside it, which is not a sign-in from somewhere new.
const network = (ip) => maskIpForRateLimit(ip);

function makeLookups() {
  const signIns = new Map(); // account id → its sign-in rows, oldest first
  return {
    async tokenOwner(tokenId) {
      if (!tokenId) return null;
      const token = await ApiToken.findById(tokenId).select('user').lean();
      return token?.user ? String(token.user) : null;
    },
    // Whether the account signed in from this row's address before this row.
    // A row without an address cannot be judged and is not reported.
    async knownAddress(accountId, row) {
      const ip = row.actor?.ipAddress;
      if (!ip) return true;
      if (!signIns.has(accountId)) {
        signIns.set(accountId, await AuditLog.find({
          action: { $in: SIGN_IN_ACTIONS }, 'resource.type': 'user', 'resource.id': accountId,
        }).select('timestamp actor.ipAddress').sort({ timestamp: 1 }).lean());
      }
      const at = new Date(row.timestamp).getTime();
      return signIns.get(accountId).some((earlier) =>
        new Date(earlier.timestamp).getTime() < at && network(earlier.actor?.ipAddress) === network(ip));
    },
  };
}

/**
 * The events between two moments, oldest first, read from at most MAX_ROWS
 * audit rows: the oldest ones, or with `newest` the latest ones. `readUntil`
 * is how far the rows were read: `until`, or the last row's time when there
 * were more rows than that, so a run that stops early continues from there.
 * `lostTripwires` counts tripwire marks that match no account any more.
 */
async function eventsBetween(from, until, { newest = false } = {}) {
  const [staff, tripwires] = await Promise.all([loadStaff(), loadTripwires()]);
  const staffIds = [...staff.keys()];
  const wires = new Map(tripwires.accounts.map((a) => [a.id, a]));
  const wireIds = [...wires.keys()];
  // Whatever a tripwire account does, and every try at its credentials.
  const touched = wireIds.length
    ? [{ 'actor.userId': { $in: wireIds } }, { action: { $regex: /^auth\./ }, 'resource.type': 'user', 'resource.id': { $in: wireIds } }]
    : [];
  const rows = await AuditLog.find({
    timestamp: { $gt: from, $lte: until },
    $or: [
      { action: ROLES_CHANGED },
      { action: { $regex: /^admin\.settings\./ } },
      { action: TOKEN_REUSE },
      { action: { $in: Object.keys(STAFF_EVENTS) }, $or: [{ 'resource.type': 'user', 'resource.id': { $in: staffIds } }, { 'actor.userId': { $in: staffIds } }] },
      ...touched,
    ],
  }).select('timestamp action actor.userId actor.ipAddress resource detail.username detail.from detail.to detail.step')
    .sort({ timestamp: newest ? -1 : 1 }).limit(MAX_ROWS).lean();
  if (newest) rows.reverse();

  const lookups = makeLookups();
  const events = [];
  for (const row of rows) {
    const found = await classify(row, staff, lookups, wires);
    if (found) events.push(found);
  }
  const full = rows.length === MAX_ROWS && !newest;
  return { events, readUntil: full ? new Date(rows[rows.length - 1].timestamp) : until, lostTripwires: tripwires.lost };
}

/** The same thing happening several times in a row is one line with a count. */
function collapse(events) {
  const lines = [];
  for (const e of events) {
    const last = lines[lines.length - 1];
    if (last && last.kind === e.kind && last.text === e.text) last.count += 1;
    else lines.push({ ...e, count: 1 });
  }
  return lines;
}

function contactEvent(before, now, at) {
  if (!before) return event('contact_set', at);
  if (!now) return event('contact_removed', at);
  return event('contact_changed', at);
}

async function sendWithin(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function sweep(now) {
  const [stateDoc, contactDoc] = await Promise.all([
    SiteConfig.findOne({ key: STATE_KEY }).lean(),
    SiteConfig.findOne({ key: 'contactEmail' }).lean(),
  ]);
  const contact = contactDoc?.value || null;
  const state = stateDoc?.value;
  const save = (seenUntil, lastEmailAt, lastUrgentAt) =>
    updateSiteConfig(STATE_KEY, { seenUntil, contactEmail: contact, lastEmailAt, lastUrgentAt }, null);

  // The first run only notes where the log stands: history is not emailed.
  if (!state?.seenUntil) {
    await save(new Date(now - SETTLE_MS), null, null);
    return { sent: 0, reason: 'started' };
  }
  const lastEmailAt = state.lastEmailAt ? new Date(state.lastEmailAt) : null;
  const lastUrgentAt = state.lastUrgentAt ? new Date(state.lastUrgentAt) : null;
  const inGap = (at) => !!at && now - at.getTime() < MIN_GAP_MS;
  // Between two emails only a touched tripwire is worth another one, and one
  // such email per gap: someone hammering the bait is still a few emails.
  const collecting = inGap(lastEmailAt);
  if (collecting && (inGap(lastUrgentAt) || !(await hasTripwires()))) return { sent: 0, reason: 'collecting' };

  const from = new Date(Math.max(new Date(state.seenUntil).getTime(), now - LOOKBACK_MS));
  const { events, readUntil, lostTripwires } = await eventsBetween(from, new Date(now - SETTLE_MS));
  // Read from the stored value, not from the audit row of the change, so a
  // change made straight in the database is told as well. The address that is
  // being replaced hears of it: an alert must not be silenced by the change it
  // reports.
  const contactBefore = state.contactEmail || null;
  if (contactBefore !== contact) events.push(contactEvent(contactBefore, contact, now));
  if (lostTripwires) events.push(event('tripwire_lost', now, { count: lostTripwires }));
  const urgent = events.some((e) => e.urgent);
  // Nothing is saved: the mark stays, and the run after the gap reads it all.
  if (collecting && !urgent) return { sent: 0, reason: 'collecting' };
  if (!events.length) {
    await save(readUntil, lastEmailAt, lastUrgentAt);
    return { sent: 0, events: 0 };
  }

  const recipients = [...new Set([contact, contactBefore].filter(Boolean))];
  if (!mailgun.EMAIL_VERIFICATION_ENABLED || !recipients.length) {
    await save(readUntil, lastEmailAt, lastUrgentAt);
    return { sent: 0, events: events.length, reason: recipients.length ? 'email_disabled' : 'no_contact_email' };
  }

  const lines = collapse(events);
  const results = await Promise.allSettled(recipients.map((to) =>
    sendWithin(mailgun.sendSecurityEventsEmail(to, lines), SEND_TIMEOUT_MS)));
  const sent = results.filter((r) => r.status === 'fulfilled').length;
  for (const r of results) {
    if (r.status === 'rejected') logger.warn({ err: r.reason, events: events.length }, 'Security watch email failed');
  }
  // Not delivered to anyone: the mark stays, and the next run tries again.
  if (!sent) return { sent: 0, events: events.length, reason: 'send_failed' };
  // Told once: the marks that match no account are forgotten now.
  if (lostTripwires) await dropLostTripwires();
  await save(readUntil, new Date(now), urgent ? new Date(now) : lastUrgentAt);
  return { sent, events: events.length };
}

let running = false;

/**
 * One run of the watch, every minute from services/scheduler. Emails the
 * contact address about the events since the last run, at most once per
 * MIN_GAP_MS (a touched tripwire is emailed at once). Never rejects. Resolves
 * to { sent, events?, reason? }.
 */
async function runSecurityWatch(now = Date.now()) {
  if (running) return { sent: 0, reason: 'already_running' };
  running = true;
  try {
    return await sweep(now);
  } catch (err) {
    logger.warn({ err }, 'Security watch run failed');
    return { sent: 0, reason: 'failed' };
  } finally {
    running = false;
  }
}

/**
 * The events of the last `days` days, newest first, for the admin area
 * (GET /api/admin/security/events), with whether they are being emailed.
 * Returns { days, events: [{ kind, at, title, text }], emailed: { mailConfigured, contactEmailSet } }.
 */
async function listSecurityEvents({ days = 30, now = Date.now() } = {}) {
  const [{ events }, contactDoc] = await Promise.all([
    eventsBetween(new Date(now - days * 24 * 60 * 60 * 1000), new Date(now), { newest: true }),
    SiteConfig.findOne({ key: 'contactEmail' }).lean(),
  ]);
  return {
    days,
    events: events.reverse(),
    emailed: { mailConfigured: !!mailgun.EMAIL_VERIFICATION_ENABLED, contactEmailSet: !!contactDoc?.value },
  };
}

module.exports = {
  runSecurityWatch,
  listSecurityEvents,
  // exported for tests
  _internal: { classify, collapse, STATE_KEY, SETTLE_MS, MIN_GAP_MS, LOOKBACK_MS, STAFF_EVENTS, STAFF_ROLES, ROLE_NAMES },
};
