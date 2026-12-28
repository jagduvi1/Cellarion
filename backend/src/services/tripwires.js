/**
 * Tripwire accounts: an ordinary member account that nobody uses, kept as
 * bait. Nobody has a reason to sign in to it, ask for its password or use its
 * API token. The first time someone does, they got the name, the password or
 * the token from a place only an intruder reads: the database, a backup, a
 * file on the server. The security watch (services/securityWatch) emails the
 * contact address about whatever such an account does and about every try at
 * its credentials.
 *
 * Which account is a tripwire is not written down anywhere. The site config
 * holds a keyed fingerprint of the account id, and the key is the server's
 * JWT secret, which is not in the database: a copy of the database does not
 * show which account to stay away from. The audit row of a change holds a
 * count, never the account.
 */

const crypto = require('crypto');
const SiteConfig = require('../models/SiteConfig');
const User = require('../models/User');
const { updateSiteConfig } = require('../utils/siteConfig');

// SiteConfig value: { accounts: [{ mark, setAt }] }.
const CONFIG_KEY = 'securityTripwires';
const MAX_TRIPWIRES = 5;
// Bait must never have power: an account with one of these is refused.
const STAFF_ROLES = ['admin', 'somm', 'moderator'];

const markOf = (id) => crypto.createHmac('sha256', process.env.JWT_SECRET)
  .update(`tripwire-account:${id}`).digest('hex');

async function storedMarks() {
  const doc = await SiteConfig.findOne({ key: CONFIG_KEY }).lean();
  const marks = doc?.value?.accounts;
  return Array.isArray(marks) ? marks.filter((m) => m && typeof m.mark === 'string') : [];
}

const saveMarks = (marks, adminId) => updateSiteConfig(CONFIG_KEY, { accounts: marks }, adminId);

// The account ids the stored marks stand for. Finding them takes one pass over
// every account id, so the answer is kept until the marks change.
let resolved = null; // { key, ids: Map of account id → mark row }

async function resolve(marks) {
  const key = marks.map((m) => m.mark).join(',');
  if (resolved?.key === key) return resolved.ids;
  const wanted = new Map(marks.map((m) => [m.mark, m]));
  const ids = new Map();
  for await (const account of User.find({}).select('_id').lean().cursor({ batchSize: 1000 })) {
    const hit = wanted.get(markOf(account._id));
    if (!hit) continue;
    ids.set(String(account._id), hit);
    if (ids.size === wanted.size) break;
  }
  resolved = { key, ids };
  return ids;
}

async function read() {
  const marks = await storedMarks();
  if (!marks.length) return { marks, accounts: [] };
  const ids = await resolve(marks);
  const rows = ids.size ? await User.find({ _id: { $in: [...ids.keys()] } }).select('username').lean() : [];
  const accounts = rows.map((row) => {
    const hit = ids.get(String(row._id));
    return { id: String(row._id), username: row.username, setAt: new Date(hit.setAt), mark: hit.mark };
  });
  return { marks, accounts };
}

const shown = ({ id, username, setAt }) => ({ id, username, setAt });

/**
 * The tripwire accounts as they are now, for services/securityWatch (every
 * run) and the admin list (GET /api/admin/security/tripwires). Returns
 * { accounts: [{ id, username, setAt }], lost }: `lost` counts marks that
 * match no account any more (deleted, or the server's JWT secret changed).
 */
async function loadTripwires() {
  const { marks, accounts } = await read();
  return { accounts: accounts.map(shown), lost: marks.length - accounts.length };
}

/** Whether any tripwire is set: one small read, for the watch between two emails. */
async function hasTripwires() {
  return (await storedMarks()).length > 0;
}

/**
 * Whether this account is a tripwire. For services/inactiveAccounts: bait is
 * unused by design and must not be deleted for it.
 */
async function isTripwireAccount(id) {
  if (!id) return false;
  const marks = await storedMarks();
  if (!marks.length) return false;
  const mark = markOf(id);
  return marks.some((m) => m.mark === mark);
}

/**
 * Forget the marks that match no account, once services/securityWatch has
 * told the admin about them, so a lost tripwire is reported once.
 */
async function dropLostTripwires() {
  const { marks, accounts } = await read();
  const live = new Set(accounts.map((a) => a.mark));
  if (live.size !== marks.length) await saveMarks(marks.filter((m) => live.has(m.mark)), null);
}

const fail = (code, message) => ({ ok: false, code, message });

/**
 * Make the account with this username a tripwire (POST
 * /api/admin/security/tripwires). Only an ordinary member account, and never
 * the admin's own. Returns { ok: true, accounts, lost } or the service-result
 * failure { ok: false, code, message }.
 */
async function addTripwire(username, adminId, now = new Date()) {
  const name = typeof username === 'string' ? username.trim().toLowerCase() : '';
  if (!name) return fail('invalid', 'A username is required');
  const account = await User.findOne({ username: name }).select('username roles isDemo deletionScheduledFor').lean();
  if (!account) return fail('not_found', 'No account has that username');
  if (String(account._id) === String(adminId)) return fail('invalid', 'Your own account cannot be a tripwire');
  if ((account.roles || []).some((r) => STAFF_ROLES.includes(r))) {
    return fail('invalid', 'An account that holds a role cannot be a tripwire: bait must have no power');
  }
  if (account.isDemo) return fail('invalid', 'The demo account is used by everyone and cannot be a tripwire');
  if (account.deletionScheduledFor) return fail('invalid', 'That account is about to be deleted');

  const marks = await storedMarks();
  const mark = markOf(account._id);
  if (marks.some((m) => m.mark === mark)) return fail('conflict', 'That account is already a tripwire');
  if (marks.length >= MAX_TRIPWIRES) return fail('conflict', `At most ${MAX_TRIPWIRES} tripwire accounts`);

  await saveMarks([...marks, { mark, setAt: now }], adminId);
  return { ok: true, ...(await loadTripwires()) };
}

/**
 * Stop watching an account (DELETE /api/admin/security/tripwires/:id).
 * Returns { ok: true, accounts, lost } or { ok: false, code: 'not_found', message }.
 */
async function removeTripwire(accountId, adminId) {
  const marks = await storedMarks();
  const mark = markOf(accountId);
  if (!marks.some((m) => m.mark === mark)) return fail('not_found', 'That account is not a tripwire');
  await saveMarks(marks.filter((m) => m.mark !== mark), adminId);
  return { ok: true, ...(await loadTripwires()) };
}

module.exports = {
  loadTripwires,
  hasTripwires,
  isTripwireAccount,
  dropLostTripwires,
  addTripwire,
  removeTripwire,
  CONFIG_KEY,
  MAX_TRIPWIRES,
  // exported for tests
  _internal: { markOf, forget: () => { resolved = null; } },
};
