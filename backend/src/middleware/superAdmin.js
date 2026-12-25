const User = require('../models/User');
const { logAudit } = require('../services/audit');
const { getClientIp } = require('../utils/clientIp');
const { superAdminEmail } = require('../utils/staffAccount');
const { superAdminKeys } = require('../config/featureFlags');

/**
 * Middleware that restricts access to the configured Super Admin.
 * Must be used AFTER requireAuth.
 *
 * Security checks (all must pass):
 *  1. SUPER_ADMIN_EMAIL env var is set
 *  2. Request IP is in SUPER_ADMIN_IPS allowlist (if configured; empty = allow any)
 *  3. Authenticated user's email (from DB) matches SUPER_ADMIN_EMAIL
 *
 * All access attempts are written to the audit log.
 */
const requireSuperAdmin = async (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const superAdminEmail = (process.env.SUPER_ADMIN_EMAIL || '').toLowerCase().trim();
  if (!superAdminEmail) {
    // Feature not configured — treat as disabled
    return res.status(403).json({ error: 'Access denied' });
  }

  // IP allowlist check
  const rawIPs = process.env.SUPER_ADMIN_IPS || '';
  const allowedIPs = rawIPs.split(',').map(ip => ip.trim()).filter(Boolean);
  if (allowedIPs.length > 0) {
    const clientIP = getClientIp(req);
    if (!allowedIPs.includes(clientIP)) {
      // Generic error — do not reveal allowlist content
      logAudit(req, 'superadmin.access.blocked', {}, { reason: 'ip_not_allowed', ip: clientIP });
      return res.status(403).json({ error: 'Access denied' });
    }
  }

  // DB lookup to verify email (JWT does not carry the email field)
  let dbUser;
  try {
    dbUser = await User.findById(req.user.id).select('email').lean();
  } catch {
    return res.status(500).json({ error: 'Authentication error' });
  }

  if (!dbUser || dbUser.email !== superAdminEmail) {
    logAudit(req, 'superadmin.access.blocked', {}, { reason: 'email_mismatch' });
    return res.status(403).json({ error: 'Access denied' });
  }

  logAudit(req, 'superadmin.access', {}, { path: req.path, method: req.method });
  next();
};

/**
 * Whether all super-admin conditions are met from the request context. Never
 * throws. For superAdminStamp below and routes/admin/settings.
 *
 * @param {import('express').Request} req
 * @param {string} userEmail - The email already fetched from DB by the /me handler
 * @returns {boolean}
 */
const checkIsSuperAdmin = (req, userEmail) => {
  const superAdminEmail = (process.env.SUPER_ADMIN_EMAIL || '').toLowerCase().trim();
  if (!superAdminEmail) return false;
  if (userEmail !== superAdminEmail) return false;

  const rawIPs = process.env.SUPER_ADMIN_IPS || '';
  const allowedIPs = rawIPs.split(',').map(ip => ip.trim()).filter(Boolean);
  if (allowedIPs.length > 0 && !allowedIPs.includes(getClientIp(req))) return false;

  return true;
};

/**
 * What the signed-in user's own JSON says about the super admin (routes/auth:
 * login, verify-email and /me): { isSuperAdmin }, which decides whether the app
 * shows the panel, and for the super admin's account also `superAdminFeatures`,
 * the features that only it has (config/featureFlags). Nothing public names
 * those, so this is how that account's app learns of them. They depend on the
 * account and not on SUPER_ADMIN_IPS, as the server's own answers do
 * (services/featureAccess says why). Nobody else's JSON has the field.
 *
 * @param {import('express').Request} req
 * @param {string} userEmail - from the database
 */
const superAdminStamp = (req, userEmail) => {
  const address = superAdminEmail();
  return {
    isSuperAdmin: checkIsSuperAdmin(req, userEmail),
    ...(address && userEmail === address ? { superAdminFeatures: superAdminKeys() } : {}),
  };
};

// Log a warning at startup if SUPER_ADMIN_IPS is empty (any IP allowed)
if (process.env.SUPER_ADMIN_EMAIL && !(process.env.SUPER_ADMIN_IPS || '').trim()) {
  console.warn('[security] SUPER_ADMIN_IPS is empty — super admin access is allowed from any IP address. Set SUPER_ADMIN_IPS in production.');
}

module.exports = { requireSuperAdmin, checkIsSuperAdmin, superAdminStamp };
