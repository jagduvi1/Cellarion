/**
 * Which accounts are staff, and which accounts sign in with a provider only.
 *
 * Staff is an account that holds any role beyond the plain member's
 * (sommelier, moderator, admin: a role added later counts without a change
 * here), or the super admin's account, which is named by its address alone
 * (SUPER_ADMIN_EMAIL, read the way middleware/superAdmin reads it).
 *
 * Used by the password-reset routes (routes/auth.js), which never add a
 * password to a staff account that signs in with a provider only.
 */

const MEMBER_ROLE = 'user';

const superAdminEmail = () => (process.env.SUPER_ADMIN_EMAIL || '').toLowerCase().trim();

/** True for an account that holds a role beyond the member's, or has the super admin's address. */
function isStaffAccount(account) {
  if (!account) return false;
  if (Array.isArray(account.roles) && account.roles.some((role) => role !== MEMBER_ROLE)) return true;
  const address = superAdminEmail();
  return !!address && typeof account.email === 'string' && account.email.toLowerCase().trim() === address;
}

/** True for an account with no password of its own and at least one linked sign-in provider. */
function signsInWithProviderOnly(account) {
  return !!account && !account.password && Array.isArray(account.authProviders) && account.authProviders.length > 0;
}

module.exports = { isStaffAccount, signsInWithProviderOnly };
