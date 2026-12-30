const express = require('express');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const rateLimit = require('express-rate-limit');
const User = require('../models/User');
const { requireAuth, requireNonDemo } = require('../middleware/auth');
const liveWindowLimiter = require('../middleware/liveWindowLimiter');
const { superAdminStamp } = require('../middleware/superAdmin');
const { logAudit, logger } = require('../services/audit');
const eventBus = require('../services/eventBus');
const { revokeOAuthConnectionsForUser } = require('../services/mcpOAuth');
const { CURRENT_PRIVACY_POLICY_VERSION } = require('../config/legal');
const { errorBody } = require('../config/errorCodes');
const { envSwitchOn } = require('../utils/envSwitch');
const rateLimitsConfig = require('../config/rateLimits');
const { sendVerificationEmail, sendAlreadyVerifiedEmail, sendPasswordResetEmail, sendAccountLockoutAlert, EMAIL_VERIFICATION_ENABLED } = require('../services/mailgun');
const { isAccountLocked, isAccountLockedNow, recordLoginFailure, resetLoginAttempts } = require('../utils/loginAttempts');
const { rateLimitKey } = require('../utils/clientIp');
const { sanitizeSignupSource } = require('../utils/signupSource');
const { isReservedUsername } = require('../utils/deletedUser');
const { isReservedEmail } = require('../utils/reservedEmail');
const { oncePerDay } = require('../utils/oncePerDay');
const { isProviderOnlyStaff, noPasswordError } = require('../utils/staffAccount');
// Token issuance + refresh-cookie handling and pending-share resolution are
// extracted to services so the password flow (here) and the SSO flow
// (routes/oauth.js) share one implementation.
const {
  issueTokens, clearRefreshCookie, clientHint, resolveRefreshSession,
  removeSession, revokeAllSessions, sessionForCookie, hashRefreshToken,
} = require('../services/authTokens');
const { resolvePendingShares } = require('../services/pendingShares');
const { setSignupBinding, hasSignupBinding, clearSignupBinding } = require('../services/signupBinding');
const { createDemoAccountWithinCeiling } = require('../services/demoAccount');
const { demoEnabled } = require('../config/demo');

const router = express.Router();

// Dummy hash compared on login when the identifier matches no account, so the
// response time is indistinguishable from a real wrong-password compare and
// cannot be used for account enumeration. It MUST be generated at
// User.BCRYPT_COST (12) — a cheaper hash compares ~4x faster and reopens the
// timing oracle. Regenerate if the cost ever changes:
//   node -e "console.log(require('bcrypt').hashSync(require('crypto').randomBytes(32).toString('hex'), 12))"
const DUMMY_HASH = '$2a$12$KHe5z0O8iNPzEuBLuI.qQOzUxRhCDEIAkNnrno5lWxvC4andqTkfm';
if (bcrypt.getRounds(DUMMY_HASH) !== User.BCRYPT_COST) {
  throw new Error(`DUMMY_HASH cost ${bcrypt.getRounds(DUMMY_HASH)} != BCRYPT_COST ${User.BCRYPT_COST} — regenerate DUMMY_HASH in routes/auth.js`);
}

// Enumeration-timing parity for /forgot-password + /resend-verification.
// The "account found" branch pays a token-generation +
// user.save() write that the early-return branch skips, making a real account
// measurably slower — a timing oracle the equalized login flow already closed.
// A no-op write against a fresh random _id matches nothing (writes no data) but
// pays the same index-lookup + Mongo round-trip. Best-effort: never fail the
// request over it.
async function equalizeLookupTiming() {
  try {
    await User.updateOne(
      { _id: crypto.randomBytes(12).toString('hex') },
      { $set: { updatedAt: new Date() } }
    );
  } catch { /* timing parity only — swallow */ }
}

// The audit row of a reset that was not carried out because the account is
// staff that signs in with a provider only (utils/staffAccount,
// isProviderOnlyStaff). `step` says where: 'request' when a link was asked
// for, 'link' when a link the account still held was used.
const RESET_REFUSED = 'auth.password_reset.refused';
const refusedResetDetail = (user, step) => ({ username: user.username, reason: 'staff_provider_only', step });
// All /forgot-password reads to decide what an address gets, as plain data:
// the read then takes nearly as long for an address with an account as for
// one without. The whole document is loaded only when a link is stored.
const RESET_DECISION_FIELDS = 'username email roles password authProviders';

// Rate limiter for auth endpoints — default 10 per 15 min (admin-configurable)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: () => rateLimitsConfig.get().auth.max,
  keyGenerator: (req) => rateLimitKey(req),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: 'auth', limit: rateLimitsConfig.get().auth.max });
    res.status(429).json({ error: 'Too many attempts, please try again later' });
  }
});

// Separate limiter for forgot-password — 5 per 15 min to prevent abuse
const forgotLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => rateLimitKey(req),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({ error: 'Too many attempts, please try again later' });
  }
});

// Separate limiter for resend — 5 per 15 min to prevent email-bombing
const resendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => rateLimitKey(req),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({ error: 'Too many resend attempts, please try again later' });
  }
});

// Ephemeral public-demo creation limiter — default 3/hour per IP (window and
// max admin-tunable, read live). Cloning a snapshot cellar per visitor is
// write-heavy, so this per-IP cap is tighter than authLimiter. The durable
// global ceiling in the handler is the real backstop, since this in-memory
// limiter resets on every backend restart (and when its window is changed).
const demoLimiter = liveWindowLimiter({
  windowMs: () => rateLimitsConfig.get().demo.createWindowMs,
  max: () => rateLimitsConfig.get().demo.createMax,
  keyGenerator: (req) => rateLimitKey(req),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: 'demo', limit: rateLimitsConfig.get().demo.createMax });
    res.status(429).json({ error: 'Too many demo sessions from this network. Please try again later, or create a free account.' });
  }
});

// POST /api/auth/register - Register new user
router.post('/register', authLimiter, async (req, res) => {
  // Private instance: PASSWORD_SIGNUP_ENABLED=false closes password sign-up
  // (SSO keeps creating accounts either way); only pre-existing accounts can
  // log in. Empty/unset means on, per utils/envSwitch.
  if (!envSwitchOn('PASSWORD_SIGNUP_ENABLED')) {
    return res.status(403).json(errorBody('password_signup_disabled'));
  }
  try {
    const { username, email, password, consentPrivacyPolicy, consentDataProcessing, signupSource } = req.body;

    // Validate input — require strings so a non-string email (number, object)
    // fails with a 400 instead of throwing on .toLowerCase() (same guard as login)
    if (typeof username !== 'string' || typeof email !== 'string' || typeof password !== 'string'
        || !username || !email || !password) {
      return res.status(400).json(errorBody('registration_fields_required'));
    }

    // Constrain the username: 3–30 chars, and only letters/numbers/._- . This
    // blocks an email-shaped username (login resolves username OR email, so a
    // username like "victim@example.com" could shadow that email's login) and
    // caps length. Enforced at registration only, so existing accounts that
    // predate the rule aren't broken on unrelated saves. A reserved system name
    // (utils/deletedUser.js) gets the same answer, so nothing says it is special.
    const uname = typeof username === 'string' ? username.trim() : '';
    if (uname.length < 3 || uname.length > 30 || !/^[a-z0-9_.-]+$/i.test(uname) || isReservedUsername(uname)) {
      return res.status(400).json(errorBody('username_invalid'));
    }

    if (!consentPrivacyPolicy || !consentDataProcessing) {
      return res.status(400).json(errorBody('consent_required'));
    }

    // Check if user already exists (use generic message to prevent account enumeration).
    // Trimmed like the schema stores them, or "anna " would miss "anna" here
    // and only collide at save (a 500 instead of this answer).
    const existingUser = await User.findOne({
      $or: [{ email: email.trim().toLowerCase() }, { username: uname.toLowerCase() }]
    });

    // An address of the server's own people gets the answer of a taken one.
    if (existingUser || isReservedEmail(email)) {
      // The code lets the app say what to try next in the user's language; it
      // is the same for a taken username and a taken email (no enumeration).
      return res.status(400).json(errorBody('REGISTRATION_REJECTED'));
    }

    // Create new user
    const user = new User({
      username,
      email,
      password,
      roles: ['user'],
      // The first sign-in saves the browser's language + currency (User.js).
      localeDefaultsPending: true,
      gdprConsent: {
        privacyPolicy: { accepted: true, acceptedAt: new Date(), version: CURRENT_PRIVACY_POLICY_VERSION },
        dataProcessing: { accepted: true, acceptedAt: new Date() }
      }
    });

    // Where the visitor came from (referrer domain / campaign tags / landing
    // page), for the admin stats. Optional and best-effort: a missing or
    // malformed payload never fails a registration.
    const source = sanitizeSignupSource(signupSource);
    if (source) user.signupSource = { ...source, method: 'password', recordedAt: new Date() };

    if (EMAIL_VERIFICATION_ENABLED) {
      // Generate verification token, save user, send email — no JWT issued yet
      const verificationToken = user.setEmailVerificationToken();
      await user.save();

      sendVerificationEmail(user.email, user.username, verificationToken).catch(err => {
        console.error('Failed to send verification email:', err.message);
      });

      logAudit(req, 'auth.register',
        { type: 'user', id: user._id },
        { username: user.username, email: user.email }
      );

      // This browser registered the account: its verification link may sign
      // the member in here, and only here (services/signupBinding).
      setSignupBinding(res, user._id);

      return res.status(202).json({
        message: 'Registration successful. Please check your email to verify your account.',
        email: user.email
      });
    }

    // Verification disabled — issue tokens immediately (current behaviour)
    user.emailVerified = true;
    const accessToken = await issueTokens(user, res, { client: clientHint(req) });

    logAudit(req, 'auth.register',
      { type: 'user', id: user._id },
      { username: user.username, email: user.email }
    );

    // Resolve any pending cellar shares for this email
    resolvePendingShares(user).catch(() => {});

    // persistent, as /login and /refresh answer it: without it the app reads
    // the new account's session as browser-only and discards the profile kept
    // for an offline start. Registration issues a "remember me" session
    // (issueTokens' default).
    res.status(201).json({
      token: accessToken,
      user: user.toJSON(),
      persistent: true,
    });
  } catch (error) {
    if (error.name === 'ValidationError') {
      const messages = Object.values(error.errors).map(e => e.message);
      return res.status(400).json({ error: messages.join(', ') });
    }
    // Two registrations racing for one username/email: the loser collides on
    // the unique index. Same answer as the pre-check, not a 500.
    if (error.code === 11000) {
      return res.status(400).json(errorBody('REGISTRATION_REJECTED'));
    }
    console.error('Registration error:', error);
    res.status(500).json({ error: 'Registration failed' });
  }
});

// POST /api/auth/demo-login - Create an ephemeral, auto-expiring demo account
// (no signup) and clone a populated sample cellar into it so an anonymous
// visitor can try Cellarion. The account is heavily guarded elsewhere: no AI
// spend, no password/account changes, no API-token minting (requireNonDemo +
// isDemo short-circuits), and it is fully erased by the demoSweepJob reaper once
// demoExpiresAt passes. Volume is bounded by demoLimiter (per-IP) plus a durable
// global ceiling (demo.globalMax; set to 0 to disable demos entirely).
//
// An install that switched the demo off (DEMO_ENABLED=false, config/demo) is
// refused first, ahead of the limiter: an attempt that can never start a demo
// is not one to count or to audit as a rate-limit hit.
const requireDemoEnabled = (req, res, next) => (
  demoEnabled() ? next() : res.status(403).json(errorBody('demo_disabled'))
);

router.post('/demo-login', requireDemoEnabled, demoLimiter, async (req, res) => {
  try {
    // Durable global ceiling — the real backstop against DB-bloat abuse, since
    // the in-memory per-IP limiter resets on restart. The count-check and the
    // insert are serialized into one atomic critical section (demoAccount) so a
    // concurrent burst can't overshoot the ceiling. null = at/over capacity
    // (demo.globalMax; 0 → always → demo kill-switch).
    const user = await createDemoAccountWithinCeiling();
    if (!user) {
      return res.status(429).json({ error: 'The live demo is at capacity right now. Please try again shortly, or create a free account.' });
    }

    // Bound the session to the demo TTL: the device session's deadline is the
    // account's expiry (no 30-day default), with a session cookie
    // (rememberMe:false). A page reload refreshes within the window; once the
    // account is reaped, /refresh 401s cleanly.
    const accessToken = await issueTokens(user, res, { expiresAt: user.demoExpiresAt, rememberMe: false, client: clientHint(req) });

    logAudit(req, 'auth.demo_login', { type: 'user', id: user._id }, { expiresAt: user.demoExpiresAt });

    // A session cookie (rememberMe: false above): never kept for an offline start.
    res.status(201).json({ token: accessToken, user: user.toJSON(), persistent: false });
  } catch (error) {
    console.error('Demo login error:', error);
    res.status(500).json({ error: 'Could not start a demo session. Please try again.' });
  }
});

// POST /api/auth/login - Login user
router.post('/login', authLimiter, async (req, res) => {
  try {
    const { username, password, rememberMe } = req.body;

    // Validate input — require strings. Without the type check, an object like
    // {"$ne":null} passes the truthiness test, then `.toLowerCase()` throws a
    // 500 (and a NoSQL operator would otherwise reach the query). Coercing to
    // string both fixes the crash and neutralises operator injection.
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      return res.status(400).json(errorBody('credentials_required'));
    }

    // Find user by username or email. Trimmed: a phone keyboard adds a space
    // after an autocompleted address, and both fields are stored trimmed.
    const identifier = username.trim().toLowerCase();
    const user = await User.findOne({
      $or: [{ username: identifier }, { email: identifier }]
    });

    // Always run bcrypt.compare to prevent timing-based user enumeration
    // (DUMMY_HASH is defined at module scope, pinned to User.BCRYPT_COST).
    // Fall back to the dummy hash both when there's no user AND when the user is
    // SSO-only (no local password) — comparing against `undefined` would throw,
    // and an SSO-only account must never authenticate via the password form.
    const isMatch = await bcrypt.compare(password, user && user.password ? user.password : DUMMY_HASH);

    // Per-account brute-force protection. A locked account behaves IDENTICALLY
    // to a wrong-password response — same 401, same generic message, same
    // latency (bcrypt already ran above). This deprives a credential-stuffing
    // attacker of any feedback signal about whether they've tripped the lock.
    // A correct password is checked against the lock as it stands NOW: guesses
    // sent at the same moment all loaded the account before any of them locked
    // it, and one finishing after the lock took effect must not get in.
    if (user && (isAccountLocked(user) || (isMatch && await isAccountLockedNow(user._id)))) {
      logAudit(req, 'auth.login.locked',
        { type: 'user', id: user._id },
        { username: user.username }
      );
      return res.status(401).json(errorBody('invalid_credentials'));
    }

    if (!user) {
      // The typed identifier is attacker-chosen text and
      // often a real e-mail from a breach list; every admin can read the audit
      // log. Keep what forensics needs — shape + a short hash to correlate
      // repeats — never the raw string.
      const typed = String(username || '').trim().toLowerCase().slice(0, 254);
      logAudit(req, 'auth.login.failed', {}, {
        identifierType: typed.includes('@') ? 'email' : 'username',
        identifierHash: crypto.createHash('sha256').update(typed).digest('hex').slice(0, 16),
      });
      return res.status(401).json(errorBody('invalid_credentials'));
    }

    if (!isMatch) {
      // Record failure (one atomic update, so simultaneous guesses each
      // count), check if it crossed the lockout threshold, fire alert email
      // (deduped) if this is a new lockout event. Non-blocking: any failure in
      // the counter or email path is logged but doesn't affect the response.
      let lockedNow = false;
      let shouldSendEmail = false;
      try {
        ({ lockedNow, shouldSendEmail } = await recordLoginFailure(user._id));
      } catch (err) { console.warn('Failed to persist login-failure counter:', err.message); }
      if (lockedNow) {
        logAudit(req, 'auth.account_locked',
          { type: 'user', id: user._id },
          { username: user.username, threshold: rateLimitsConfig.get().accountLockout.threshold }
        );
      }
      if (shouldSendEmail) {
        sendAccountLockoutAlert(user.email, user.username).catch(err =>
          console.warn('Failed to send account-lockout alert:', err.message)
        );
      }
      logAudit(req, 'auth.login.failed',
        { type: 'user', id: user._id },
        { username: user.username }
      );
      return res.status(401).json(errorBody('invalid_credentials'));
    }

    // Block login until email is verified (only when verification is enabled)
    if (EMAIL_VERIFICATION_ENABLED && !user.emailVerified) {
      logAudit(req, 'auth.login.unverified',
        { type: 'user', id: user._id },
        { username: user.username }
      );
      return res.status(403).json(errorBody('EMAIL_NOT_VERIFIED', { email: user.email }));
    }

    // Successful login: clear any failed-attempt counter the user had built up.
    // Save errors here are non-fatal — the login itself succeeded.
    if (resetLoginAttempts(user)) {
      try { await user.save(); } catch (err) { console.warn('Failed to reset login-attempt counter:', err.message); }
    }

    const accessToken = await issueTokens(user, res, { rememberMe: rememberMe !== false, client: clientHint(req) });
    // A signup binding has done its job once someone signs in on this browser.
    if (req.cookies?.signupBinding) clearSignupBinding(res);

    logAudit(req, 'auth.login.success',
      { type: 'user', id: user._id },
      { username: user.username }
    );

    res.json({
      token: accessToken,
      persistent: rememberMe !== false, // see POST /refresh
      user: { ...user.toJSON(), ...superAdminStamp(req, user.email) }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Login failed' });
  }
});

// POST /api/auth/verify-email - Verify email address
// POST, not GET. The email link points at the SPA page
// /verify-email?token=…, which POSTs the token here from same-origin JS:
//   - one-time-token burn by mail-security prefetchers: link scanners issue
//     GETs, not the SPA's POST, so they do not consume the token.
//   - login-CSRF / session-fixation: anyone can get a browser to open the SPA
//     page with THEIR token, so a session issued here for whoever opens the
//     link would silently sign a victim in to the attacker's account. A
//     session is therefore issued ONLY when the request carries the signup
//     binding of this very account — the httpOnly cookie its registration set
//     in that browser (services/signupBinding). An attacker cannot put that
//     cookie in someone else's browser. Everywhere else the link only
//     verifies, and the member signs in normally afterward.
// A link opened again after it worked answers verified + alreadyVerified and
// never signs in. Both answers without a session carry the username, which the
// email with the link shows too, so the login page can fill it in.
router.post('/verify-email', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { token } = req.body || {};

  // typeof, not truthiness: a JSON body value
  // like {"token":{"$ne":null}} is truthy, and crypto's update() then throws a
  // TypeError that the catch below turns into a 500 with a full stack trace.
  // Nothing is exploitable — it throws BEFORE the Mongo query, so no operator
  // ever reaches the database — but an unauthenticated endpoint should answer
  // 400 for a malformed token instead of logging noise on request.
  if (typeof token !== 'string' || !token) {
    return res.status(400).json({ error: 'Verification token is required' });
  }

  try {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const user = await User.findOne({ emailVerificationTokenHash: tokenHash });

    // A system account (the "[deleted]" sentinel) is never verified or signed
    // in through a link, whatever token its row may hold.
    if (!user || isReservedUsername(user.username)) {
      return res.status(400).json(errorBody('verification_token_invalid'));
    }
    if (user.emailVerificationTokenUsed()) {
      return res.json({
        verified: true,
        alreadyVerified: true,
        username: user.username,
        message: 'Email already verified. Please log in.',
      });
    }
    if (!user.validateEmailVerificationToken(token)) {
      return res.status(400).json(errorBody('verification_token_invalid'));
    }

    user.markEmailVerified();
    await user.save();

    logAudit(req, 'auth.email_verified',
      { type: 'user', id: user._id },
      { username: user.username, email: user.email }
    );

    // Resolve any pending cellar shares for this email
    resolvePendingShares(user).catch(() => {});

    // The browser that registered this account signs straight in (see the
    // route comment). Not a demo or a locked account, nor one being deleted.
    // A binding for another account (this browser registered one of its own)
    // is left in place for that account's link.
    const bound = hasSignupBinding(req, user._id);
    if (bound) clearSignupBinding(res);
    const signIn = bound && !user.isDemo && !user.deletionScheduledFor && !isAccountLocked(user);
    const verifiedOnly = { verified: true, username: user.username, message: 'Email verified successfully. Please log in.' };
    if (!signIn) return res.json(verifiedOnly);

    // The email IS verified at this point: a failed sign-in falls back to the
    // plain answer (log in normally) instead of reporting a failed verification.
    let accessToken;
    try {
      if (resetLoginAttempts(user)) {
        try { await user.save(); } catch (err) { console.warn('Failed to reset login-attempt counter:', err.message); }
      }
      accessToken = await issueTokens(user, res, { rememberMe: true, client: clientHint(req) });
    } catch (err) {
      console.error('Sign-in after email verification failed:', err.message);
      return res.json(verifiedOnly);
    }
    logAudit(req, 'auth.login.success',
      { type: 'user', id: user._id },
      { username: user.username, via: 'email_verification' }
    );
    res.json({ verified: true, token: accessToken, persistent: true, user: { ...user.toJSON(), ...superAdminStamp(req, user.email) } });
  } catch (error) {
    console.error('Email verification error:', error);
    res.status(500).json({ error: 'Email verification failed' });
  }
});

// POST /api/auth/resend-verification - Resend verification email. An address
// that is already verified gets an email saying so, with the username to log
// in with: the answer here may not tell the two apart, and an app that says
// "check your inbox" must not leave the member waiting for nothing. One such
// email a day for each member: the address in the request is anybody's to
// write, and the limiter in front counts the sender, not who receives.
const mayTellAlreadyVerified = oncePerDay();
router.post('/resend-verification', resendLimiter, async (req, res) => {
  const { email } = req.body;

  // String check for the same reason as login/register: .toLowerCase() on a
  // non-string body value must be a 400, not a 500.
  if (typeof email !== 'string' || !email) {
    return res.status(400).json({ error: 'Email is required' });
  }

  // Always respond with the same message to prevent email enumeration
  const genericResponse = { message: 'If that email belongs to an account, we have sent an email to it.' };

  try {
    const user = await User.findOne({ email: email.trim().toLowerCase() });

    // A system account answers like an unknown address: its links would only
    // land in an outgoing-mail log, where whoever reads it could sign in as it.
    if (!user || isReservedUsername(user.username) || user.emailVerified || !EMAIL_VERIFICATION_ENABLED) {
      await equalizeLookupTiming(); // match the found-branch write cost
      res.status(200).json(genericResponse);
      // Once the answer is out, so it adds nothing to the time that takes.
      if (EMAIL_VERIFICATION_ENABLED && user?.emailVerified && !isReservedUsername(user.username) && !user.isDemo && mayTellAlreadyVerified(String(user._id))) {
        setImmediate(() => {
          sendAlreadyVerifiedEmail(user.email, user.username, { hasPassword: Boolean(user.password) }).catch((err) => {
            logger.warn({ err: err.message, userId: String(user._id) }, 'already-verified email failed');
          });
          logAudit(req, 'auth.already_verified_notice', { type: 'user', id: user._id }, { username: user.username });
        });
      }
      return;
    }

    const verificationToken = user.setEmailVerificationToken();
    await user.save();

    sendVerificationEmail(user.email, user.username, verificationToken).catch(err => {
      console.error('Failed to resend verification email:', err.message);
    });

    logAudit(req, 'auth.verification_resent',
      { type: 'user', id: user._id },
      { email: user.email }
    );

    res.status(200).json(genericResponse);
  } catch (error) {
    console.error('Resend verification error:', error);
    res.status(500).json({ error: 'Failed to resend verification email' });
  }
});

// Rate limiters for refresh — 30 per 15 min for one refresh token.
//
// Keyed on the token, not the address: many people
// can share one address — a mobile carrier's NAT, an office — and a per-IP
// bucket made their refreshes compete, with a 429 for whoever came last.
// Every successful refresh rotates the token, so this bounds a client retrying
// the SAME token (a retry loop against a failing server), which is what needs
// bounding. A request without a cookie never reaches the limiters (see
// noCookieIsNotAnAttempt below); the address fallback stays for safety.
const refreshKey = (req) => {
  const raw = req.cookies?.refreshToken;
  return raw ? `rt:${hashRefreshToken(raw).slice(0, 32)}` : `ip:${rateLimitKey(req)}`;
};
const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyGenerator: refreshKey,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({ error: 'Too many refresh attempts, please try again later' });
  }
});
// …plus a per-address ceiling far above any household or shared network, so
// made-up cookies (each its own bucket above) can't hammer the session lookup.
const refreshIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  keyGenerator: (req) => rateLimitKey(req),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({ error: 'Too many refresh attempts, please try again later' });
  }
});

// A probe with no cookie is not an attempt at anything: the app sends one on
// every cold start to learn whether a session exists, so every signed-out
// visitor, and every crawler that executes the app, sends one per page view.
// Answered before the limiters so it is counted nowhere — counted, a crawler
// rendering public wine pages tripped the 30-per-address bucket within a
// minute and was answered 429 for the rest of its crawl.
const noCookieIsNotAnAttempt = (req, res, next) => {
  if (!req.cookies?.refreshToken) return res.status(401).json({ error: 'No refresh token' });
  next();
};

// POST /api/auth/refresh - Issue new access token using httpOnly refresh token cookie
router.post('/refresh', noCookieIsNotAnAttempt, refreshIpLimiter, refreshLimiter, async (req, res) => {
  const incomingToken = req.cookies?.refreshToken;
  if (!incomingToken) {
    return res.status(401).json({ error: 'No refresh token' });
  }

  try {
    // Refresh tokens are opaque random bytes — not JWTs — so the cookie is
    // resolved by hash to the user AND the device session it belongs to
    // (services/authTokens.resolveRefreshSession). Other devices' sessions on
    // the same account are never touched here.
    const found = await resolveRefreshSession(incomingToken);

    if (!found) {
      clearRefreshCookie(res);
      return res.status(401).json({ error: 'Invalid or expired refresh token' });
    }
    const { user, session, reused, race, migrated } = found;

    // A token that was already rotated away. Inside the grace window it is a
    // lost race between two tabs (the winner holds the live cookie) — a plain
    // 401, nothing revoked. Outside it, someone else holds a copy of a cookie
    // the real browser no longer has: sign the account out everywhere.
    if (reused) {
      if (!race) {
        revokeAllSessions(user);
        eventBus.dropUser(user._id);
        await user.save();
        logAudit(req, 'auth.session.reuse_detected', { type: 'user', id: user._id }, { client: session.client });
      }
      clearRefreshCookie(res);
      return res.status(401).json({ error: 'Invalid or expired refresh token' });
    }

    // Enforce the absolute session deadline. Rotation must NOT extend it, so an
    // attacker who keeps rotating a stolen token is still cut off after the cap.
    if (session.expiresAt && Date.now() > new Date(session.expiresAt).getTime()) {
      removeSession(user, session);
      // The hard cap is a credential event — close open SSE streams too, but
      // only once no device session is left (they are per-account streams).
      if (user.sessions.length === 0) eventBus.dropUser(user._id);
      await user.save();
      clearRefreshCookie(res);
      return res.status(401).json({ error: 'Session expired, please log in again' });
    }

    // A pre-sessions cookie adopted just now: label it with this device.
    if (migrated) session.client = clientHint(req);

    // Rotate THIS device's entry: new hash, old one kept as prevHash for reuse
    // detection, deadline preserved (legacy null backfilled to a fresh cap).
    const accessToken = await issueTokens(user, res, { session });

    // persistent: whether this device's session is a "remember me" one. The
    // cookie is httpOnly, so the app cannot see it — offline mode only
    // allows an offline start for a session that survives closing the browser.
    res.json({ token: accessToken, persistent: session.persistent !== false });
  } catch (error) {
    // A server-side failure — the database mid-restart during a deploy, a
    // save racing a login on another device — says nothing about the
    // session. Answer "try again" and KEEP the cookie: nothing was rotated,
    // so the token the client holds is still the live one. Clearing it here
    // would sign people out on any hiccup.
    console.error('Refresh error:', error);
    res.setHeader('Retry-After', '5');
    res.status(503).json({ error: 'Could not refresh the session right now, please try again' });
  }
});

// POST /api/auth/change-password - Change password while authenticated
router.post('/change-password', requireAuth, requireNonDemo, authLimiter, async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Current password and new password are required' });
  }

  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // SSO-only account: there is no current password to verify. The UI hides
    // this form for hasPassword:false and shows SetPasswordNotice instead —
    // this guard catches direct API calls with an honest answer.
    if (!user.password) {
      return res.status(403).json({
        error: noPasswordError(user, 'This account signs in with Google and has no password yet. Use "Set a password" to create one.'),
        code: 'no_password',
      });
    }

    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) {
      logAudit(req, 'auth.change_password.failed',
        { type: 'user', id: user._id },
        { reason: 'incorrect_current_password' }
      );
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    user.password = newPassword;
    // Invalidate every device session, then start a fresh one for THIS device
    // (keeping its remember-me choice) so the user changing the password
    // stays signed in here and nowhere else.
    const current = sessionForCookie(user, req);
    revokeAllSessions(user);
    // Also force-close any open SSE event streams — same trust boundary as
    // refresh sessions (docs/ha-push-events.md §1).
    eventBus.dropUser(user._id);

    const accessToken = await issueTokens(user, res, { // persists the new password
      rememberMe: current ? current.persistent !== false : true,
      client: clientHint(req),
    });
    // Revoke connected AI assistants and add-ons (OAuth consent grants) — a
    // third-party grant must not outlive the "secure my account" action.
    // Personal API tokens (HA, climate) keep PAT semantics.
    const revokedConnections = await revokeOAuthConnectionsForUser(user._id);

    logAudit(req, 'auth.change_password',
      { type: 'user', id: user._id },
      { username: user.username, oauthConnectionsRevoked: revokedConnections }
    );

    res.json({
      message: 'Password changed successfully.',
      token: accessToken
    });
  } catch (error) {
    if (error.name === 'ValidationError') {
      const messages = Object.values(error.errors).map(e => e.message);
      return res.status(400).json({ error: messages.join(', ') });
    }
    console.error('Change password error:', error);
    res.status(500).json({ error: 'Failed to change password' });
  }
});

// POST /api/auth/logout - Invalidate refresh token
router.post('/logout', async (req, res) => {
  try {
    // Who is signing out: the bearer token when there is a valid one, else the
    // httpOnly refresh cookie itself. An offline session has no access
    // token; requiring one would wipe the device but leave the server session
    // and cookie alive, and the next online start would sign the same account
    // straight back in. The cookie is SameSite=Lax, so another site cannot
    // post this with it.
    const raw = req.cookies?.refreshToken;
    const hash = raw ? hashRefreshToken(raw) : null;
    let user = null;
    const bearer = (req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (bearer) {
      try {
        const decoded = jwt.verify(bearer, process.env.JWT_SECRET, { algorithms: ['HS256'] });
        user = await User.findById(decoded.id);
      } catch { /* expired or invalid — fall back to the cookie */ }
    }
    if (!user && hash) {
      user = await User.findOne({ $or: [{ 'sessions.hash': hash }, { 'sessions.prevHash': hash }, { refreshTokenHash: hash }] });
    }
    if (user) {
      // Sign out THIS device only: drop the session its refresh cookie belongs
      // to (by current or just-rotated hash). Other devices keep their sessions.
      // A pre-sessions cookie still on the legacy field is cleared the same way.
      if (hash) {
        user.sessions = (user.sessions || []).filter((s) => s.hash !== hash && s.prevHash !== hash);
        if (user.refreshTokenHash === hash) {
          user.refreshTokenHash = null;
          user.refreshTokenExpiresAt = null;
          user.refreshTokenPersistent = null;
        }
      }
      await user.save();
      // Open SSE event streams are per account, so close them only when no
      // device session is left. An integration holding valid credentials
      // simply reconnects.
      if ((user.sessions || []).length === 0 && !user.refreshTokenHash) eventBus.dropUser(user._id);
    }
    // Clear the cookie only when one was presented. This route needs no token,
    // so another site can make a browser POST here top-level; SameSite=Lax
    // keeps the cookie out of that request — but the browser would still honour
    // a deletion header in the response, signing the user out at their next
    // refresh (and, read as a rejection, wiping their offline copy). With no
    // cookie there is nothing to clear.
    if (hash) clearRefreshCookie(res);
    // Signing out of a shared browser leaves no signup binding behind either.
    if (req.cookies?.signupBinding) clearSignupBinding(res);
    res.json({ message: 'Logged out' });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ error: 'Logout failed' });
  }
});

// GET /api/auth/whoami — minimal stable identity for scoped integrations
// (e.g. the Home Assistant integration verifying, on re-auth, that a new
// credential belongs to the SAME account). Returns ONLY the account id — never
// email/plan or any other PII — so a `read`-scoped API token can confirm which
// account it belongs to without the wider exposure that /me carries. The id is
// the stable, non-secret Mongo ObjectId (already sent to the frontend via
// user.toJSON()). req.user.id is set on both auth paths (JWT and API token).
router.get('/whoami', requireAuth, (req, res) => {
  res.json({ id: req.user.id });
});

// GET /api/auth/me - Get current user (protected)
router.get('/me', requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user.id);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({ user: { ...user.toJSON(), ...superAdminStamp(req, user.email) } });
  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({ error: 'Failed to get user' });
  }
});

// POST /api/auth/forgot-password - Request a password reset link
router.post('/forgot-password', forgotLimiter, async (req, res) => {
  const { email } = req.body;
  // Always return the same message to prevent email enumeration
  const genericResponse = { message: 'If that email exists, a password reset link has been sent.' };

  if (typeof email !== 'string' || !email) {
    return res.status(400).json({ error: 'Email is required' });
  }

  try {
    const found = await User.findOne({ email: email.trim().toLowerCase() }, RESET_DECISION_FIELDS, { lean: true });

    // A system account answers like an unknown address (see resend-verification).
    if (!found || isReservedUsername(found.username)) {
      await equalizeLookupTiming(); // match the found-branch write cost
      return res.status(200).json(genericResponse);
    }

    // No link for staff that signs in with a provider only: the answer and
    // the one write are those of an unknown address. The audit row is what
    // tells an admin, and it is written once the answer has been sent, so it
    // adds nothing to the time the answer takes.
    if (isProviderOnlyStaff(found)) {
      await equalizeLookupTiming();
      res.status(200).json(genericResponse);
      setImmediate(() => logAudit(req, RESET_REFUSED, { type: 'user', id: found._id }, refusedResetDetail(found, 'request')));
      return;
    }

    const user = await User.findById(found._id);
    if (!user) return res.status(200).json(genericResponse);

    const resetToken = user.setPasswordResetToken();
    await user.save();

    if (EMAIL_VERIFICATION_ENABLED) {
      sendPasswordResetEmail(user.email, user.username, resetToken).catch(err => {
        console.error('Failed to send password reset email:', err.message);
      });
    }

    logAudit(req, 'auth.password_reset_requested',
      { type: 'user', id: user._id },
      { email: user.email }
    );

    res.status(200).json(genericResponse);
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ error: 'Failed to process request' });
  }
});

// POST /api/auth/reset-password - Set a new password using a reset token
router.post('/reset-password', authLimiter, async (req, res) => {
  const { token, password } = req.body;

  // typeof on the token for the same reason as /verify-email. `password`
  // needs no guard here — Mongoose casts/validates it and answers 400.
  if (typeof token !== 'string' || !token || !password) {
    return res.status(400).json({ error: 'Token and new password are required' });
  }

  try {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const user = await User.findOne({ passwordResetTokenHash: tokenHash });

    if (!user || isReservedUsername(user.username) || !user.validatePasswordResetToken(token)) {
      return res.status(400).json(errorBody('reset_token_invalid'));
    }

    // A link held by staff that signs in with a provider only (the account
    // was given the link while the rule did not apply to it) sets no
    // password: it is answered like an invalid link, and removed.
    if (isProviderOnlyStaff(user)) {
      await User.updateOne(
        { _id: user._id },
        { $set: { passwordResetTokenHash: null, passwordResetExpiresAt: null } }
      );
      logAudit(req, RESET_REFUSED, { type: 'user', id: user._id }, refusedResetDetail(user, 'link'));
      return res.status(400).json(errorBody('reset_token_invalid'));
    }

    user.password = password;
    user.passwordResetTokenHash = null;
    user.passwordResetExpiresAt = null;
    revokeAllSessions(user); // Invalidate all existing device sessions
    eventBus.dropUser(user._id); // and force-close open SSE event streams
    // Successful password reset is the user's explicit recovery signal —
    // clear any brute-force lockout state too. Otherwise a locked user
    // would still be locked after resetting their password.
    resetLoginAttempts(user);

    await user.save();
    // Revoke connected AI assistants and add-ons (OAuth consent grants): a
    // password reset is the user's explicit account-recovery signal, so a
    // phished third-party grant must not survive it. Personal API tokens (HA,
    // climate) carry a null oauthClientId and keep PAT semantics.
    const revokedConnections = await revokeOAuthConnectionsForUser(user._id);

    logAudit(req, 'auth.password_reset',
      { type: 'user', id: user._id },
      { username: user.username, oauthConnectionsRevoked: revokedConnections }
    );

    clearRefreshCookie(res);
    res.status(200).json({ message: 'Password reset successfully. You can now log in with your new password.' });
  } catch (error) {
    if (error.name === 'ValidationError') {
      const messages = Object.values(error.errors).map(e => e.message);
      return res.status(400).json({ error: messages.join(', ') });
    }
    console.error('Reset password error:', error);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

module.exports = router;
