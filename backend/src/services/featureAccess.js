/**
 * For whom a flagged feature is open (config/featureFlags), where the caller is
 * known. In every state but `superadmin` the flag alone decides and nothing here
 * is asked of the database.
 *
 * In `superadmin` a feature is open to one account, the one with the address
 * SUPER_ADMIN_EMAIL, and for everybody else it is off: a route, a key or a list
 * has to answer them exactly as it does then. Whatever cannot be settled is a no:
 * no address set, no caller, a database that fails.
 *
 * The account decides and never the address a request comes from. SUPER_ADMIN_IPS
 * guards the panel (middleware/superAdmin), where a change is a change for every
 * member. Here the super admin is a member who tries a feature on their own
 * account, and has to come through from a phone on mobile data: with an
 * add-on's key, which is worth no more than that member's rights, and in the
 * browser of that phone, where the add-on is allowed.
 */
const User = require('../models/User');
const { isOpen, isOnlyForSuperAdmin, superAdminKeys } = require('../config/featureFlags');
const { superAdminEmail } = require('../utils/staffAccount');
const { logger } = require('./audit');

// Which account has the address is remembered, but only to say no: a member who
// is not it costs no query of their own, whatever they send. A yes is always
// asked anew, so an account whose address changed is out at once, and one that
// has just got the address waits this long at most.
const REMEMBER_MS = 60 * 1000;
let remembered = { address: '', id: null, until: 0 };

async function isSuperAdminId(id, address) {
  if (remembered.address !== address || remembered.until <= Date.now()) {
    const account = await User.findOne({ email: address }).select('_id').lean();
    remembered = { address, id: account ? String(account._id) : null, until: Date.now() + REMEMBER_MS };
  }
  if (String(id) !== remembered.id) return false;
  return !!(await User.exists({ _id: id, email: address }));
}

async function isSuperAdmin(whose) {
  try {
    const address = superAdminEmail();
    const id = address && (typeof whose === 'function' ? await whose() : whose);
    return !!id && await isSuperAdminId(id, address);
  } catch (err) {
    logger.warn({ err }, 'Could not tell whether a feature is open to the caller, so it is not');
    return false;
  }
}

/**
 * Whether a feature is open for one member. `whose` is their id, or a function
 * that finds it: it is called only while the answer depends on who asks.
 * Asked by middleware/featureOpen, middleware/apiTokenAuth (an add-on's key),
 * services/mcpOAuth, mcp/registry and services/tastingNotify.
 */
async function isOpenFor(key, whose) {
  if (isOpen(key)) return true;
  return isOnlyForSuperAdmin(key) && isSuperAdmin(whose);
}

/** The same for every feature at once, as a function of the key that needs no waiting. For the tools and texts of one MCP server (mcp/server). */
async function openFeaturesFor(whose) {
  const hasThemAll = superAdminKeys().length > 0 && await isSuperAdmin(whose);
  return (key) => isOpen(key) || (hasThemAll && isOnlyForSuperAdmin(key));
}

module.exports = { isOpenFor, openFeaturesFor, REMEMBER_MS };
