const jwt = require('jsonwebtoken');
const { isApiTokenCredential, authenticateApiToken } = require('./apiTokenAuth');

// Middleware to verify JWT and attach user to request
const requireAuth = async (req, res, next) => {
  try {
    // Get token from Authorization header (format: "Bearer <token>")
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token provided' });
    }

    const token = authHeader.substring(7); // Remove "Bearer " prefix

    // Personal API tokens (cel_...) take a separate, scope-checked path —
    // DB-backed and instantly revocable, unlike stateless JWTs. The prefix
    // can never collide with a JWT (JWTs start with a base64url JSON header).
    if (isApiTokenCredential(token)) {
      return authenticateApiToken(req, res, next, token);
    }

    // Verify token
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });

    // Demo access tokens are stateless 15-min JWTs, but the reaper HARD-DELETES
    // the demo User the moment demoExpiresAt passes — leaving a window where a
    // still-valid token outlives its account and could create orphan data on any
    // creation route not covered by requireNonDemo (e.g. POST /api/cellars). For
    // demo tokens ONLY (real users incur zero extra cost), confirm the account
    // still exists; a reaped session cleanly 401s → the client logs out.
    if (decoded.isDemo === true) {
      const User = require('../models/User');
      const stillLive = await User.exists({ _id: decoded.id, isDemo: true });
      if (!stillLive) {
        return res.status(401).json({ error: 'Demo session ended' });
      }
    }

    // Support old tokens that carry a single `role` string
    const roles = decoded.roles || (decoded.role ? [decoded.role] : ['user']);

    // Resolve effective plan: downgrade to free if the plan has expired
    const planExpired = decoded.planExpiresAt && Date.now() > new Date(decoded.planExpiresAt).getTime();
    const effectivePlan = planExpired ? 'free' : (decoded.plan || 'free');

    // Attach user info to request
    req.user = {
      id: decoded.id,
      roles,
      plan: effectivePlan,
      planExpiresAt: decoded.planExpiresAt || null,
      // Ephemeral public-demo accounts carry this claim so guard rails and the
      // AI kill-switch can branch with zero DB cost. Absent on all real users.
      isDemo: decoded.isDemo === true,
      // When the session token was made, in seconds: for the one step that has to know
      // whether it is older than a password change (routes/mcpOAuth /approve).
      issuedAt: decoded.iat,
    };

    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expired' });
    }
    // Any other verification failure (JsonWebTokenError, NotBeforeError,
    // malformed/garbage token, etc.) is an authentication failure — never a 500.
    // No token is ever accepted on this path; a 500 here only masks auth
    // failures as server errors in monitoring.
    return res.status(401).json({ error: 'Invalid token' });
  }
};

// Same JWT decode as requireAuth, but missing/invalid tokens leave req.user = null
// instead of returning 401. Use this on routes that are public-readable but
// need to know "who am I, if anyone" — e.g. forum list/detail with personalized
// flags like `liked`, or future "you have this in your cellar" hints.
// req.tokenRefused marks a session token that was sent and not accepted, most
// often one that has run out, for a route whose answer would mislead a member
// who is read as a visitor: the app gets a new token only after a 401.
const optionalAuth = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    req.user = null;
    return next();
  }

  try {
    const token = authHeader.substring(7);

    // API tokens are deliberately NOT honored on optionalAuth routes: those are
    // public-readable pages with personalization, none of which a machine token
    // needs — and keeping tokens off them keeps the scope allowlist the single
    // definition of what a token can reach.
    if (isApiTokenCredential(token)) {
      req.user = null;
      return next();
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });

    const roles = decoded.roles || (decoded.role ? [decoded.role] : ['user']);
    const planExpired = decoded.planExpiresAt && Date.now() > new Date(decoded.planExpiresAt).getTime();
    const effectivePlan = planExpired ? 'free' : (decoded.plan || 'free');

    req.user = {
      id: decoded.id,
      roles,
      plan: effectivePlan,
      planExpiresAt: decoded.planExpiresAt || null,
      // Same flag requireAuth sets: a public-demo session reads public pages
      // as a visitor where the content is for members (routes/wines /public).
      isDemo: decoded.isDemo === true,
    };
  } catch {
    req.user = null;
    req.tokenRefused = true;
  }
  next();
};

// Middleware to check user has a specific role
const requireRole = (role) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!req.user.roles.includes(role)) {
      return res.status(403).json({ error: `Access denied. ${role} role required.` });
    }
    next();
  };
};

/**
 * Middleware that blocks ephemeral public-demo accounts (isDemo) from a route.
 * Used to protect consequential/self-management actions a throwaway demo user
 * must never reach — changing the password, deleting the account, and minting
 * personal API tokens (a cel_ token would bypass the JWT and defeat the demo
 * AI/guard gates). Real users are unaffected.
 */
const requireNonDemo = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  if (req.user.isDemo) {
    return res.status(403).json({ error: 'This action is not available in the demo. Create a free account to use it.' });
  }
  next();
};

/**
 * True for a sommelier or an admin: the people who curate the registry. The one
 * definition behind requireSommOrAdmin and behind the lookups that tell a
 * curator more than a member (who set a drink window or a price —
 * routes/somm/maturity.js, routes/somm/prices.js).
 */
const isSommOrAdmin = (user) =>
  Boolean(user && Array.isArray(user.roles) && (user.roles.includes('somm') || user.roles.includes('admin')));

/**
 * Middleware that allows both somm and admin roles.
 * Used to protect sommelier queue routes.
 */
const requireSommOrAdmin = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  if (!isSommOrAdmin(req.user)) {
    return res.status(403).json({ error: 'Access denied. Sommelier or admin role required.' });
  }
  next();
};

/**
 * Middleware that allows moderator and admin roles.
 * Used to protect discussion moderation routes.
 */
const requireModeratorOrAdmin = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  if (!req.user.roles.includes('moderator') && !req.user.roles.includes('admin')) {
    return res.status(403).json({ error: 'Access denied. Moderator or admin role required.' });
  }
  next();
};

/**
 * Convenience predicate used by handlers to branch on "is the requester a
 * forum moderator OR admin?". Centralised here so every handler shares one
 * definition, admin included, instead of inline copies that drift.
 *
 * @param {{roles?: string[]}|null} user — typically req.user from optionalAuth
 * @returns {boolean}
 */
function isModerator(user) {
  if (!user || !Array.isArray(user.roles)) return false;
  return user.roles.includes('moderator') || user.roles.includes('admin');
}

module.exports = {
  requireAuth,
  optionalAuth,
  requireRole,
  requireNonDemo,
  requireSommOrAdmin,
  isSommOrAdmin,
  requireModeratorOrAdmin,
  isModerator,
};
