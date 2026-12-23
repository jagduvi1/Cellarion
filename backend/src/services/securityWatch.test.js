/**
 * services/securityWatch: the email to the contact address when an admin-only
 * action happens or something happens to a staff account (one that holds a
 * role, or the super admin's).
 *
 * WHY THIS TEST EXISTS:
 * The watch is how an admin hears, within a minute, of the first things
 * someone with stolen admin access would do. It is only read while it stays
 * rare, so nothing a member can do at will may raise an event, and an admin
 * who was busy must get one email, not twenty. It must also not be silenced
 * by what it reports: a changed contact address is told to the old address,
 * and an email that could not be sent is tried again. A touched tripwire
 * account (services/tripwires) is the one thing that does not wait.
 */

const mockDb = { audit: [], users: [], tokens: [], config: new Map(), emailEnabled: true, tripwires: [], lostTripwires: 0 };

const mockGet = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
const mockSame = (a, b) => (a instanceof Date || b instanceof Date ? new Date(a).getTime() === new Date(b).getTime() : String(a) === String(b));
const mockMatches = (row, filter) => Object.entries(filter).every(([key, cond]) => {
  if (key === '$or') return cond.some((c) => mockMatches(row, c));
  const value = mockGet(row, key);
  if (cond && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond)) {
    return Object.entries(cond).every(([op, arg]) => {
      if (op === '$gt') return value > arg;
      if (op === '$lte') return value <= arg;
      if (op === '$in') return value != null && arg.some((a) => mockSame(a, value));
      if (op === '$regex') return arg.test(String(value));
      throw new Error(`unsupported operator ${op}`);
    });
  }
  return value != null && mockSame(value, cond);
});
const mockChain = (rows) => {
  let out = rows;
  const chain = {
    select: () => chain,
    sort: (by) => { const dir = by.timestamp; out = [...out].sort((a, b) => dir * (a.timestamp - b.timestamp)); return chain; },
    limit: (n) => { out = out.slice(0, n); return chain; },
    lean: async () => out.map((r) => ({ ...r })),
  };
  return chain;
};

jest.mock('../models/AuditLog', () => ({ find: jest.fn((filter) => mockChain(mockDb.audit.filter((r) => mockMatches(r, filter)))) }));
// Staff as the watch asks for it: any of the staff roles, or the super admin's address.
const mockIsStaff = (u, filter) => filter.$or.some((c) => (c.roles ? u.roles.some((r) => c.roles.$in.includes(r)) : !!c.email && u.email === c.email));
jest.mock('../models/User', () => ({ find: jest.fn((filter) => mockChain(mockDb.users.filter((u) => mockIsStaff(u, filter)))) }));
jest.mock('../models/ApiToken', () => ({ findById: jest.fn((id) => ({ select: () => ({ lean: async () => mockDb.tokens.find((t) => t._id === String(id)) || null }) })) }));
jest.mock('../models/SiteConfig', () => ({
  findOne: jest.fn(({ key }) => ({ lean: async () => (mockDb.config.has(key) ? { key, value: mockDb.config.get(key) } : null) })),
}));
jest.mock('../utils/siteConfig', () => ({ updateSiteConfig: jest.fn(async (key, value) => { mockDb.config.set(key, value); }) }));
jest.mock('./audit', () => ({ logger: { warn: jest.fn() } }));
jest.mock('./tripwires', () => ({
  loadTripwires: jest.fn(async () => ({ accounts: mockDb.tripwires, lost: mockDb.lostTripwires })),
  hasTripwires: jest.fn(async () => mockDb.tripwires.length + mockDb.lostTripwires > 0),
  dropLostTripwires: jest.fn(async () => { mockDb.lostTripwires = 0; }),
}));
jest.mock('./mailgun', () => ({
  get EMAIL_VERIFICATION_ENABLED() { return mockDb.emailEnabled; },
  sendSecurityEventsEmail: jest.fn(async () => {}),
}));

const AuditLog = require('../models/AuditLog');
const { logger } = require('./audit');
const mailgun = require('./mailgun');
const { dropLostTripwires } = require('./tripwires');
const { runSecurityWatch, listSecurityEvents, _internal } = require('./securityWatch');

const { STATE_KEY, SETTLE_MS, MIN_GAP_MS, LOOKBACK_MS, STAFF_ROLES, ROLE_NAMES } = _internal;
const MIN = 60 * 1000;
const T0 = Date.parse('2026-03-01T10:00:00Z');

const ADMIN = { _id: 'a00000000000000000000001', username: 'anna', roles: ['user', 'admin'] };
const SOMM = { _id: 'a00000000000000000000002', username: 'sam', roles: ['somm'] };
const MEMBER = { _id: 'a00000000000000000000003', username: 'mia', roles: ['user'] };
// The super admin's account is named by its address and holds no staff role here.
const BOSS = { _id: 'a00000000000000000000004', username: 'boss', roles: ['user'], email: 'boss@example.com' };
// A tripwire account as services/tripwires lists it, and as a row names it.
const BAIT = { id: 'a00000000000000000000009', username: 'ops-backup-7f3', setAt: new Date(T0 - 60 * 60 * 1000) };
const BAIT_ACCOUNT = { _id: BAIT.id };

const row = (action, at, { about, by, ip, detail, resource } = {}) => ({
  timestamp: new Date(at),
  action,
  actor: { userId: by ? by._id : null, ipAddress: ip },
  resource: resource || (about ? { type: 'user', id: about._id } : {}),
  detail: detail || {},
});
const audit = (...rows) => mockDb.audit.push(...rows);
const emails = () => mailgun.sendSecurityEventsEmail.mock.calls.map(([to, lines]) => ({ to, lines }));
const texts = () => emails().flatMap((e) => e.lines.map((l) => l.text));

// A watch that has run before: the mark is just behind T0, nothing was emailed yet.
const started = (contact = 'admin@example.com') => {
  if (contact) mockDb.config.set('contactEmail', contact);
  mockDb.config.set(STATE_KEY, { seenUntil: new Date(T0 - SETTLE_MS), contactEmail: contact, lastEmailAt: null });
};

const savedSuperAdmin = process.env.SUPER_ADMIN_EMAIL;
afterAll(() => {
  if (savedSuperAdmin === undefined) delete process.env.SUPER_ADMIN_EMAIL;
  else process.env.SUPER_ADMIN_EMAIL = savedSuperAdmin;
});

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.SUPER_ADMIN_EMAIL;
  mailgun.sendSecurityEventsEmail.mockImplementation(async () => {});
  mockDb.audit = [];
  mockDb.users = [ADMIN, SOMM, MEMBER, BOSS];
  mockDb.tokens = [];
  mockDb.config = new Map();
  mockDb.emailEnabled = true;
  mockDb.tripwires = [];
  mockDb.lostTripwires = 0;
});

test('the first run notes where the audit log stands and emails nothing of its history', async () => {
  mockDb.config.set('contactEmail', 'admin@example.com');
  audit(row('admin.user.roles.change', T0 - 5 * MIN, { by: ADMIN, about: MEMBER, detail: { username: 'mia', from: ['user'], to: ['user', 'admin'] } }));

  expect(await runSecurityWatch(T0)).toEqual({ sent: 0, reason: 'started' });
  expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 0, events: 0 });
  expect(emails()).toEqual([]);
  expect(mockDb.config.get(STATE_KEY).contactEmail).toBe('admin@example.com');
});

test('a role change is emailed on the next run and names the account, both role lists and who did it', async () => {
  started();
  audit(row('admin.user.roles.change', T0 + 20 * 1000, { by: ADMIN, about: MEMBER, detail: { username: 'mia', from: ['user'], to: ['user', 'admin'] } }));

  expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 1, events: 1 });
  const [{ to, lines }] = emails();
  expect(to).toBe('admin@example.com');
  expect(lines).toEqual([expect.objectContaining({
    kind: 'roles_changed',
    title: 'account roles changed',
    text: 'The roles of "mia" changed from user to user, admin, by "anna".',
    count: 1,
  })]);
});

test('an install setting change is emailed, and a setting this file does not know is named from its action', async () => {
  started();
  audit(
    row('admin.settings.rate_limits.update', T0 + 10 * 1000, { by: ADMIN }),
    row('admin.settings.label_scan_quota.update', T0 + 20 * 1000, { by: ADMIN }),
  );

  await runSecurityWatch(T0 + MIN);
  expect(texts()).toEqual([
    'An install setting was changed by "anna": the rate limits.',
    'An install setting was changed by "anna": label scan quota.',
  ]);
});

test('a staff sign-in is an event only from an address the account has not signed in from before', async () => {
  started();
  audit(
    row('auth.oauth.success', T0 - 3 * 24 * 60 * MIN, { about: ADMIN, ip: '203.0.113.7' }),
    row('auth.oauth.success', T0 + 10 * 1000, { about: ADMIN, ip: '203.0.113.7' }),
    row('auth.login.success', T0 + 20 * 1000, { about: SOMM, ip: '198.51.100.9' }),
  );

  await runSecurityWatch(T0 + MIN);
  expect(texts()).toEqual([
    'The sommelier account "sam" signed in from an address it has not signed in from before, as far back as the audit log goes.',
  ]);
});

test('another address inside the same IPv6 network is not a new address', async () => {
  started();
  audit(
    row('auth.login.success', T0 - 60 * MIN, { about: ADMIN, ip: '2001:db8:aaaa:bbbb:1111:2222:3333:4444' }),
    row('auth.login.success', T0 + 10 * 1000, { about: ADMIN, ip: '2001:db8:aaaa:bbbb:9999:8888:7777:6666' }),
    row('auth.login.success', T0 + 20 * 1000, { about: ADMIN, ip: '2001:db8:aaaa:cccc:9999:8888:7777:6666' }),
  );

  await runSecurityWatch(T0 + MIN);
  expect(emails()[0].lines).toEqual([expect.objectContaining({ kind: 'sign_in_new_address', count: 1 })]);
});

test('nothing a member does to their own account raises an event', async () => {
  started();
  audit(
    row('auth.login.success', T0 + 5 * 1000, { about: MEMBER, ip: '192.0.2.44' }),
    row('auth.password_reset_requested', T0 + 6 * 1000, { about: MEMBER }),
    row('auth.account_locked', T0 + 7 * 1000, { about: MEMBER }),
    row('token.created', T0 + 8 * 1000, { by: MEMBER, resource: { type: 'apiToken', id: 'b00000000000000000000001' } }),
    row('oauth.consent_granted', T0 + 9 * 1000, { by: MEMBER, about: MEMBER }),
    row('superadmin.access.blocked', T0 + 10 * 1000, { by: MEMBER }),
    row('bottle.add', T0 + 11 * 1000, { by: ADMIN }),
  );

  expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 0, events: 0 });
  expect(emails()).toEqual([]);
});

test('what happens to a staff account is told: password, reset request, lockout, token, assistant, refused super-admin area', async () => {
  started();
  audit(
    row('auth.change_password', T0 + 1000, { about: ADMIN }),
    row('auth.password_reset_requested', T0 + 2000, { about: ADMIN }),
    row('auth.account_locked', T0 + 3000, { about: SOMM }),
    row('token.created', T0 + 4000, { by: SOMM, resource: { type: 'apiToken', id: 'b00000000000000000000001' } }),
    row('oauth.consent_granted', T0 + 5000, { by: ADMIN, about: ADMIN }),
    row('superadmin.access.blocked', T0 + 6000, { by: SOMM }),
  );

  await runSecurityWatch(T0 + MIN);
  expect(texts()).toEqual([
    'The password of the admin account "anna" was changed.',
    'A password reset was requested for the admin account "anna".',
    'The sommelier account "sam" was locked after too many wrong passwords.',
    'An API token was created on the sommelier account "sam".',
    'An AI assistant or app was connected to the admin account "anna".',
    'The sommelier account "sam" tried to open the super-admin area and was refused.',
  ]);
});

// routes/auth.js writes this row when a reset is asked for (step 'request'), or
// a reset link is used on (step 'link'), a staff account that signs in with a
// provider only.
const refused = (at, about, step) => row('auth.password_reset.refused', at,
  { about, detail: { username: about.username, reason: 'staff_provider_only', step } });
const NO_PASSWORD_BY_RESET = 'it signs in with a provider only, and a reset never gives such an account a password.';

test('a password reset refused for a staff account is told, once per account while it repeats', async () => {
  started();
  audit(
    refused(T0 + 1000, ADMIN, 'request'),
    refused(T0 + 2000, ADMIN, 'request'),
    refused(T0 + 3000, SOMM, 'request'),
    refused(T0 + 4000, MEMBER, 'request'),
  );

  await runSecurityWatch(T0 + MIN);
  expect(emails()[0].lines.map((l) => [l.kind, l.title, l.count, l.text])).toEqual([
    ['password_reset_refused', 'password reset refused for a staff account', 2,
      `A password reset was asked for the admin account "anna" and refused: ${NO_PASSWORD_BY_RESET} No link was sent. Anyone who knows the address can ask.`],
    ['password_reset_refused', 'password reset refused for a staff account', 1,
      `A password reset was asked for the sommelier account "sam" and refused: ${NO_PASSWORD_BY_RESET} No link was sent. Anyone who knows the address can ask.`],
  ]);
});

test('a reset link used on such an account is an event of its own, never counted in with the requests', async () => {
  started();
  audit(
    refused(T0 + 1000, ADMIN, 'request'),
    refused(T0 + 2000, ADMIN, 'link'),
    refused(T0 + 3000, ADMIN, 'request'),
  );

  await runSecurityWatch(T0 + MIN);
  expect(emails()[0].lines.map((l) => [l.kind, l.title, l.count])).toEqual([
    ['password_reset_refused', 'password reset refused for a staff account', 1],
    ['password_reset_link_refused', 'reset link refused on a staff account', 1],
    ['password_reset_refused', 'password reset refused for a staff account', 1],
  ]);
  expect(texts()[1]).toBe(`A reset link that was still good was used on the admin account "anna" and refused: ${NO_PASSWORD_BY_RESET} The link is removed and no password was set. A reset link comes from an email to the account's address: if this was not the account's owner, check who can read that mailbox.`);
});

test('the super admin\'s account is watched by its address, also when it holds no role', async () => {
  started();
  audit(
    refused(T0 + 1000, BOSS, 'request'),
    row('auth.password_reset_requested', T0 + 2000, { about: BOSS }),
    row('token.created', T0 + 3000, { by: BOSS, resource: { type: 'apiToken', id: 'b00000000000000000000001' } }),
  );

  // No address is set: the account is a member like any other.
  expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 0, events: 0 });

  mockDb.config.set(STATE_KEY, { seenUntil: new Date(T0 - SETTLE_MS), contactEmail: 'admin@example.com', lastEmailAt: null });
  process.env.SUPER_ADMIN_EMAIL = ' Boss@Example.com ';
  await runSecurityWatch(T0 + MIN);
  expect(texts()).toEqual([
    `A password reset was asked for the super admin account "boss" and refused: ${NO_PASSWORD_BY_RESET} No link was sent. Anyone who knows the address can ask.`,
    'A password reset was requested for the super admin account "boss".',
    'An API token was created on the super admin account "boss".',
  ]);
});

test('every role the User model knows beyond the member\'s is watched and has a name', () => {
  const roles = jest.requireActual('../models/User').schema.path('roles').options.enum.filter((r) => r !== 'user');
  expect([...STAFF_ROLES].sort()).toEqual([...roles].sort());
  expect(Object.keys(ROLE_NAMES).sort()).toEqual([...roles].sort());
});

test('a token presented twice is told when the token belongs to a staff account, also when the row names only the token', async () => {
  started();
  mockDb.tokens = [
    { _id: 'b00000000000000000000001', user: ADMIN._id },
    { _id: 'b00000000000000000000002', user: MEMBER._id },
  ];
  audit(
    row('oauth.refresh_reuse_detected', T0 + 1000, { resource: { type: 'apiToken', id: 'b00000000000000000000001' } }),
    row('oauth.refresh_reuse_detected', T0 + 2000, { resource: { type: 'apiToken', id: 'b00000000000000000000002' } }),
    row('auth.session.reuse_detected', T0 + 3000, { about: SOMM }),
  );

  await runSecurityWatch(T0 + MIN);
  expect(texts()).toEqual([
    expect.stringContaining('A session token of the admin account "anna" that had already been used was presented again.'),
    expect.stringContaining('A session token of the sommelier account "sam"'),
  ]);
});

test('a changed contact address is told to the old and the new address, with or without an audit row', async () => {
  started('old@example.com');
  mockDb.config.set('contactEmail', 'new@example.com');

  expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 2, events: 1 });
  expect(emails().map((e) => e.to).sort()).toEqual(['new@example.com', 'old@example.com']);
  expect(texts()[0]).toBe('The contact address of this install was changed. This email goes to the old and the new address.');
  expect(mockDb.config.get(STATE_KEY).contactEmail).toBe('new@example.com');
});

test('a removed contact address is told to the address that was removed, and a first one to itself', async () => {
  started('old@example.com');
  mockDb.config.delete('contactEmail');
  await runSecurityWatch(T0 + MIN);
  expect(emails()).toEqual([{ to: 'old@example.com', lines: [expect.objectContaining({ kind: 'contact_removed' })] }]);

  mailgun.sendSecurityEventsEmail.mockClear();
  mockDb.config.set('contactEmail', 'first@example.com');
  await runSecurityWatch(T0 + MIN + MIN_GAP_MS);
  expect(emails()).toEqual([{ to: 'first@example.com', lines: [expect.objectContaining({ kind: 'contact_set' })] }]);
});

test('after an email, what happens in the next minutes is collected into one more email', async () => {
  started();
  audit(row('admin.settings.rate_limits.update', T0 + 1000, { by: ADMIN }));
  await runSecurityWatch(T0 + MIN);
  expect(emails()).toHaveLength(1);

  audit(
    row('admin.settings.import_policy.update', T0 + 2 * MIN, { by: ADMIN }),
    row('admin.settings.ticket_emails.update', T0 + 5 * MIN, { by: ADMIN }),
  );
  expect(await runSecurityWatch(T0 + 3 * MIN)).toEqual({ sent: 0, reason: 'collecting' });
  expect(await runSecurityWatch(T0 + 6 * MIN)).toEqual({ sent: 0, reason: 'collecting' });
  expect(emails()).toHaveLength(1);

  expect(await runSecurityWatch(T0 + MIN + MIN_GAP_MS)).toEqual({ sent: 1, events: 2 });
  expect(emails()[1].lines.map((l) => l.text)).toEqual([
    'An install setting was changed by "anna": the import policy.',
    'An install setting was changed by "anna": support ticket emails.',
  ]);
});

test('the same thing several times in a row is one line with a count', async () => {
  started();
  audit(
    row('auth.password_reset_requested', T0 + 1000, { about: ADMIN }),
    row('auth.password_reset_requested', T0 + 2000, { about: ADMIN }),
    row('auth.password_reset_requested', T0 + 3000, { about: ADMIN }),
    row('auth.account_locked', T0 + 4000, { about: ADMIN }),
  );

  await runSecurityWatch(T0 + MIN);
  expect(emails()[0].lines.map((l) => [l.kind, l.count])).toEqual([['password_reset_requested', 3], ['account_locked', 1]]);
});

test('an email that could not be sent is tried again on the next run', async () => {
  started();
  audit(row('admin.user.roles.change', T0 + 1000, { by: ADMIN, about: MEMBER, detail: { username: 'mia', from: ['user'], to: ['admin'] } }));
  mailgun.sendSecurityEventsEmail.mockRejectedValueOnce(new Error('connection refused'));

  expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 0, events: 1, reason: 'send_failed' });
  expect(logger.warn).toHaveBeenCalledTimes(1);
  expect(await runSecurityWatch(T0 + 2 * MIN)).toEqual({ sent: 1, events: 1 });
  expect(await runSecurityWatch(T0 + 2 * MIN + MIN_GAP_MS)).toEqual({ sent: 0, events: 0 });
});

test('after a long outage only the last day is still emailed', async () => {
  started();
  audit(
    row('admin.settings.rate_limits.update', T0 + MIN, { by: ADMIN }),
    row('admin.settings.import_policy.update', T0 + 2 * LOOKBACK_MS - MIN, { by: ADMIN }),
  );

  await runSecurityWatch(T0 + 2 * LOOKBACK_MS);
  expect(texts()).toEqual(['An install setting was changed by "anna": the import policy.']);
});

test('without a contact address or a mail server nothing is sent and the events are not kept for later', async () => {
  started(null);
  audit(row('admin.settings.rate_limits.update', T0 + 1000, { by: ADMIN }));
  expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 0, events: 1, reason: 'no_contact_email' });

  mockDb.config.set('contactEmail', 'admin@example.com');
  mockDb.config.set(STATE_KEY, { ...mockDb.config.get(STATE_KEY), contactEmail: 'admin@example.com' });
  mockDb.emailEnabled = false;
  audit(row('admin.settings.rate_limits.update', T0 + 2 * MIN, { by: ADMIN }));
  expect(await runSecurityWatch(T0 + 3 * MIN)).toEqual({ sent: 0, events: 1, reason: 'email_disabled' });

  mockDb.emailEnabled = true;
  expect(await runSecurityWatch(T0 + 4 * MIN)).toEqual({ sent: 0, events: 0 });
  expect(emails()).toEqual([]);
});

test('a run that reads its fill of rows continues from the last one it read', async () => {
  started();
  const many = Array.from({ length: 230 }, (_, i) => row('admin.settings.rate_limits.update', T0 + 1000 + i * 100, { by: ADMIN }));
  audit(...many);

  expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 1, events: 200 });
  expect(mockDb.config.get(STATE_KEY).seenUntil).toEqual(many[199].timestamp);
  expect(await runSecurityWatch(T0 + MIN + MIN_GAP_MS)).toEqual({ sent: 1, events: 30 });
});

test('a failing read never rejects: the run reports it and the next one starts clean', async () => {
  started();
  AuditLog.find.mockImplementationOnce(() => { throw new Error('buffering timed out'); });

  expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 0, reason: 'failed' });
  expect(logger.warn).toHaveBeenCalledTimes(1);
  expect(await runSecurityWatch(T0 + 2 * MIN)).toEqual({ sent: 0, events: 0 });
});

test('the list for the admin area is newest first and says whether the events are emailed', async () => {
  mockDb.config.set('contactEmail', 'admin@example.com');
  audit(
    row('admin.settings.rate_limits.update', T0 - 3 * 24 * 60 * MIN, { by: ADMIN }),
    row('auth.login.success', T0 - 60 * MIN, { about: ADMIN, ip: '203.0.113.7' }),
    row('admin.settings.rate_limits.update', T0 - 40 * 24 * 60 * MIN, { by: ADMIN }),
  );

  const out = await listSecurityEvents({ now: T0 });
  expect(out.days).toBe(30);
  expect(out.events.map((e) => e.kind)).toEqual(['sign_in_new_address', 'setting_changed']);
  expect(out.emailed).toEqual({ mailConfigured: true, contactEmailSet: true });

  mockDb.config.delete('contactEmail');
  mockDb.emailEnabled = false;
  expect((await listSecurityEvents({ now: T0 })).emailed).toEqual({ mailConfigured: false, contactEmailSet: false });
});

describe('tripwire accounts', () => {
  test('what a tripwire account does, and every try at its credentials, is told', async () => {
    started();
    mockDb.tripwires = [BAIT];
    audit(
      row('auth.login.failed', T0 + 1000, { about: BAIT_ACCOUNT }),
      row('auth.login.success', T0 + 2000, { about: BAIT_ACCOUNT, ip: '203.0.113.7' }),
      row('token.used', T0 + 3000, { by: BAIT_ACCOUNT, resource: { type: 'apiToken', id: 'b00000000000000000000001' } }),
      row('auth.password_reset_requested', T0 + 4000, { about: BAIT_ACCOUNT }),
      row('bottle.add', T0 + 5000, { by: BAIT_ACCOUNT }),
      row('bottle.add', T0 + 6000, { by: MEMBER }),
      row('token.created', T0 + 7000, { by: BAIT_ACCOUNT, resource: { type: 'apiToken', id: 'b00000000000000000000002' } }),
    );

    expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 1, events: 6 });
    expect(emails()[0].lines.every((l) => l.kind === 'tripwire' && l.urgent === true)).toBe(true);
    expect(texts()).toEqual([
      'Someone tried to sign in to the tripwire account "ops-backup-7f3" with a wrong password.',
      'Someone signed in to the tripwire account "ops-backup-7f3".',
      'An API token or a connected assistant of the tripwire account "ops-backup-7f3" was used.',
      'A password reset was requested for the tripwire account "ops-backup-7f3".',
      'The tripwire account "ops-backup-7f3" was touched: bottle.add.',
      'An API token was created on the tripwire account "ops-backup-7f3".',
    ]);
  });

  test('what was done with the account before it became a tripwire does not count', async () => {
    started();
    mockDb.tripwires = [{ ...BAIT, setAt: new Date(T0 + 30 * 1000) }];
    audit(
      row('auth.login.success', T0 + 10 * 1000, { about: BAIT_ACCOUNT, ip: '203.0.113.7' }),
      row('token.created', T0 + 20 * 1000, { by: BAIT_ACCOUNT, resource: { type: 'apiToken', id: 'b00000000000000000000001' } }),
      row('auth.login.success', T0 + 40 * 1000, { about: BAIT_ACCOUNT, ip: '203.0.113.7' }),
    );

    expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 1, events: 1 });
    expect(emails()[0].lines[0].at).toEqual(new Date(T0 + 40 * 1000));
  });

  test('a row that merely names the account is not a touch: a member cannot set it off', async () => {
    started();
    mockDb.tripwires = [BAIT];
    audit(
      row('user.follow', T0 + 1000, { by: MEMBER, about: BAIT_ACCOUNT }),
      row('user.new_member_email_sent', T0 + 2000, { about: BAIT_ACCOUNT }),
    );

    expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 0, events: 0 });
    expect(emails()).toEqual([]);
  });

  test('a touched tripwire is emailed at once, also between two emails, and once per gap', async () => {
    started();
    mockDb.tripwires = [BAIT];
    audit(row('admin.settings.rate_limits.update', T0 + 1000, { by: ADMIN }));
    expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 1, events: 1 });

    // An ordinary event still waits for the gap to end.
    audit(row('admin.settings.import_policy.update', T0 + 2 * MIN, { by: ADMIN }));
    expect(await runSecurityWatch(T0 + 3 * MIN)).toEqual({ sent: 0, reason: 'collecting' });

    // The tripwire does not, and takes what was waiting along.
    audit(row('auth.login.success', T0 + 3 * MIN + 5000, { about: BAIT_ACCOUNT, ip: '203.0.113.7' }));
    expect(await runSecurityWatch(T0 + 4 * MIN)).toEqual({ sent: 1, events: 2 });
    expect(emails()[1].lines.map((l) => l.kind)).toEqual(['setting_changed', 'tripwire']);

    // Someone hammering the bait: the next email waits for the gap.
    audit(row('auth.login.failed', T0 + 5 * MIN, { about: BAIT_ACCOUNT }));
    expect(await runSecurityWatch(T0 + 6 * MIN)).toEqual({ sent: 0, reason: 'collecting' });
    expect(await runSecurityWatch(T0 + 4 * MIN + MIN_GAP_MS)).toEqual({ sent: 1, events: 1 });
    expect(emails()).toHaveLength(3);
  });

  test('without a tripwire the wait between two emails reads nothing', async () => {
    started();
    audit(row('admin.settings.rate_limits.update', T0 + 1000, { by: ADMIN }));
    await runSecurityWatch(T0 + MIN);
    AuditLog.find.mockClear();

    expect(await runSecurityWatch(T0 + 2 * MIN)).toEqual({ sent: 0, reason: 'collecting' });
    expect(AuditLog.find).not.toHaveBeenCalled();
  });

  test('a change to the tripwire accounts is told like any other setting', async () => {
    started();
    audit(row('admin.settings.tripwires.update', T0 + 1000, { by: ADMIN, detail: { accounts: 1 } }));

    await runSecurityWatch(T0 + MIN);
    expect(texts()).toEqual(['An install setting was changed by "anna": the tripwire accounts.']);
  });

  test('a tripwire whose account is gone is told once, and forgotten only when the email went out', async () => {
    started();
    mockDb.lostTripwires = 1;
    mailgun.sendSecurityEventsEmail.mockRejectedValueOnce(new Error('connection refused'));

    expect(await runSecurityWatch(T0 + MIN)).toEqual({ sent: 0, events: 1, reason: 'send_failed' });
    expect(dropLostTripwires).not.toHaveBeenCalled();

    expect(await runSecurityWatch(T0 + 2 * MIN)).toEqual({ sent: 1, events: 1 });
    const [told] = emails().at(-1).lines;
    expect(told.text).toMatch(/^A tripwire account no longer exists: deleted, or the server's JWT secret changed\./);
    expect(told.urgent).toBeUndefined();
    expect(dropLostTripwires).toHaveBeenCalledTimes(1);

    expect(await runSecurityWatch(T0 + 2 * MIN + MIN_GAP_MS)).toEqual({ sent: 0, events: 0 });
  });

  test('the list for the admin area shows a touched tripwire too', async () => {
    mockDb.config.set('contactEmail', 'admin@example.com');
    mockDb.tripwires = [BAIT];
    audit(row('auth.login.failed', T0 - 60 * MIN + 5000, { about: BAIT_ACCOUNT }));

    const out = await listSecurityEvents({ now: T0 });
    expect(out.events).toEqual([expect.objectContaining({ kind: 'tripwire', urgent: true })]);
  });
});
