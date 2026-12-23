/**
 * Which accounts are staff, which sign in with a provider only, and what
 * follows for a staff account that does: the password-reset flow never gives
 * it a password.
 *
 * Staff is an account that holds any role beyond the plain member's
 * (sommelier, moderator, admin: a role added later counts without a change
 * here), or the super admin's account, which is named by its address alone
 * (SUPER_ADMIN_EMAIL, read the way middleware/superAdmin reads it).
 *
 * Readers: the reset routes (routes/auth.js), the account's own JSON
 * (models/User.js, `canSetPassword`), the routes that confirm with the
 * password (noPasswordError), and the security watch (superAdminEmail).
 */

const { offersSignIn } = require('../config/ssoProviders');

const MEMBER_ROLE = 'user';

/** The super admin's address as the install names it, trimmed and in lower case; '' when none is set. */
const superAdminEmail = () => (process.env.SUPER_ADMIN_EMAIL || '').toLowerCase().trim();

/** True for an account that holds a role beyond the member's, or has the super admin's address. */
function isStaffAccount(account) {
  if (!account) return false;
  if (Array.isArray(account.roles) && account.roles.some((role) => role !== MEMBER_ROLE)) return true;
  const address = superAdminEmail();
  return !!address && typeof account.email === 'string' && account.email.toLowerCase().trim() === address;
}

/**
 * True for an account with no password of its own and at least one linked
 * sign-in that this install offers now (config/ssoProviders). A sign-in the
 * install no longer offers does not count: an account left with only that has
 * no way in, and the reset email is how it gets one.
 */
function signsInWithProviderOnly(account) {
  return !!account && !account.password && Array.isArray(account.authProviders)
    && account.authProviders.some(offersSignIn);
}

/**
 * True for the account the reset flow never gives a password: staff that signs
 * in with a provider only. The flow gives a new password to an account that
 * has one, and a first password to a member who signs in with a provider only.
 * For this account POST /api/auth/forgot-password stores and sends no link,
 * POST /api/auth/reset-password honours no link it may still hold, and its own
 * JSON carries `canSetPassword: false`.
 */
const isProviderOnlyStaff = (account) => isStaffAccount(account) && signsInWithProviderOnly(account);

const NO_PASSWORD_FOR_STAFF = 'This is a staff account that signs in with a provider only. No password can be added to it, so this cannot be confirmed with one.';

/**
 * The English `error` of a `no_password` answer, for a request that is
 * confirmed with the account's password (an API token, a device, a key, a
 * password change). `setOneFirst` is the sentence for an account that can set
 * a password; an account that cannot (isProviderOnlyStaff) is told so.
 */
const noPasswordError = (account, setOneFirst) => (isProviderOnlyStaff(account) ? NO_PASSWORD_FOR_STAFF : setOneFirst);

module.exports = { superAdminEmail, isStaffAccount, signsInWithProviderOnly, isProviderOnlyStaff, noPasswordError };
