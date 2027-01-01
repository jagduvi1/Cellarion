const mongoose = require('mongoose');
// Native bcrypt: hash/compare run on libuv's thread pool, so a login does not
// stall every other request for ~0.3 s as pure-JS bcryptjs would. Stored
// bcryptjs hashes ($2a$) verify unchanged, the 72-byte truncation is the same,
// and bcryptjs can read the $2b$ hashes this writes — see User.bcrypt.test.js.
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const { CURRENT_PRIVACY_POLICY_VERSION } = require('../config/legal');
const { PLAN_NAMES } = require('../config/plans');
const { isProviderOnlyStaff } = require('../utils/staffAccount');

// Single source of truth for the bcrypt work factor. The login route's dummy
// hash (routes/auth.js) MUST be generated at this same cost — a cheaper dummy
// compare responds measurably faster for unknown identifiers, reintroducing
// the timing-based account-enumeration oracle the dummy exists to close.
const BCRYPT_COST = 12;

const userSchema = new mongoose.Schema({
  username: {
    type: String,
    required: [true, 'Username is required'],
    unique: true,
    trim: true,
    lowercase: true,
    minlength: [3, 'Username must be at least 3 characters']
  },
  email: {
    type: String,
    required: [true, 'Email is required'],
    unique: true,
    trim: true,
    lowercase: true,
    match: [/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/, 'Please enter a valid email']
  },
  // Local password. Required for classic email+password accounts, but OPTIONAL
  // for accounts created via an external identity provider (SSO) — those carry
  // an entry in `authProviders` and have no password. `required` is a function
  // so it only fires when the account has no linked provider. A local user may
  // still ALSO link providers later (password stays set).
  password: {
    type: String,
    required: [
      function () { return !Array.isArray(this.authProviders) || this.authProviders.length === 0; },
      'Password is required'
    ],
    validate: {
      // Skip complexity when there is no password (SSO-only account); Mongoose
      // also skips custom validators for undefined, but guard explicitly so an
      // empty-string never slips through.
      validator: (v) => v == null || /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^a-zA-Z\d]).{12,}$/.test(v),
      message: 'Password must be at least 12 characters and include an uppercase letter, lowercase letter, number, and special character'
    }
  },
  // External identity providers linked to this account (SSO). Each entry ties a
  // provider's stable user id to this account so a returning user is matched
  // back to the same Cellarion account. Empty for classic email+password users.
  authProviders: {
    type: [
      new mongoose.Schema(
        {
          provider: { type: String, enum: ['google', 'oidc'], required: true },
          providerId: { type: String, required: true },
          // The issuer that minted providerId. OIDC guarantees `sub` is unique
          // only WITHIN an issuer, so the subject alone is not an identity:
          // repoint a deployment at a different provider or realm and a
          // different person holding the same subject value would inherit this
          // account. Set for 'oidc' entries, absent for 'google' — Google is a
          // single fixed issuer, so the provider name already carries it.
          issuer: { type: String },
          linkedAt: { type: Date, default: Date.now }
        },
        { _id: false }
      )
    ],
    default: []
  },
  roles: {
    type: [String],
    enum: ['user', 'somm', 'admin', 'moderator'],
    default: ['user'],
    index: true,
    validate: {
      validator: (arr) => arr.length > 0,
      message: 'User must have at least one role'
    }
  },
  plan: {
    type: String,
    // Derived from the plan config so adding a supporter tier there cannot
    // leave the schema rejecting the very plan Stripe just granted.
    enum: PLAN_NAMES,
    default: 'free'
  },
  planStartedAt: {
    type: Date,
    default: null
  },
  planExpiresAt: {
    type: Date,
    default: null   // null = no expiry (indefinite)
  },
  stripeCustomerId: {
    type: String,
    default: null
  },
  stripeSubscriptionId: {
    type: String,
    default: null
  },
  // When this account first paid for support: stamped the first time a Stripe
  // subscription puts it on a tier (routes/stripe.js applyStripePlan) and never
  // cleared. A tier set by an admin stamps planStartedAt but never this, so it
  // is what tells a supporter who paid from an account that was only given a
  // tier (Admin → Statistics → Former supporters).
  firstPaidAt: {
    type: Date,
    default: null
  },
  // Set the first time this account is thanked for supporting the project, and
  // never cleared. It is the ONLY thing that stops a second send: the plan
  // webhook fires on renewals, payment-method changes and tier switches, so
  // "have we already thanked them" cannot be inferred from the plan itself. A
  // supporter who upgrades to patron has already been thanked and must not be
  // thanked again.
  supporterThankYouSentAt: {
    type: Date,
    default: null
  },
  // The one email a new member may get two days after joining, when they have
  // not come back since their first day (services/newMemberEmails): 'cellar'
  // (what they added) or 'empty' (no bottles; offers to delete the account).
  // Claimed before the send and never cleared, so nobody gets it twice.
  newMemberEmailSentAt: {
    type: Date,
    default: null
  },
  newMemberEmailKind: {
    type: String,
    enum: ['cellar', 'empty'],
    default: null
  },
  preferences: {
    currency: {
      type: String,
      default: 'USD',
      uppercase: true,
      trim: true
    },
    language: {
      type: String,
      default: 'en',
      trim: true
    },
    // Display theme synced to the account ('light' | 'dark' | 'system'). No
    // default on purpose: unset means each device keeps its own locally chosen
    // theme until the member picks one while signed in.
    theme: {
      type: String,
      enum: ['light', 'dark', 'system']
    },
    ratingScale: {
      type: String,
      enum: ['5', '20', '100'],
      default: '5'
    },
    defaultCellarId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Cellar',
      default: null
    },
    // The member's own order of their cellars, shared ones included
    // (utils/cellarOrder). Empty: newest first.
    cellarOrder: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Cellar' }],
      default: undefined
    },
    rackNavigation: {
      type: String,
      enum: ['auto', 'room', 'rack'],
      default: 'auto'
    },
    // What a bottle card's picture shows: the whole bottle, or the label cut
    // from it where one was found (BottleImage.label). Display only.
    cardImage: {
      type: String,
      enum: ['bottle', 'label'],
      default: 'bottle'
    },
    // How temperatures are SHOWN (serving line, climate cards). Stored values
    // are always °C; this converts at display. Guessed once at first sign-in
    // from the device's region (utils/localeDefaults), changed in Settings.
    temperatureUnit: {
      type: String,
      enum: ['C', 'F'],
      default: 'C'
    },
    notifications: {
      // In-app notifications (the bell) are always on for every category —
      // they're a pull surface, not interruptive. The toggles below gate
      // outbound channels (email, push) per category.
      //
      // Defaults: drink-window alerts are about the member's own bottles, so
      // an account is created with them on by email (at most one a week) and
      // push. That default must not switch them on for an account with nothing
      // stored: the boot step drinkWindowNotifier.storeDrinkWindowDefaultsOff
      // stores off there, so the default never applies to it.
      // Community categories default ON for push (push is already
      // explicit-subscription gated, so it's safe to opt in once subscribed)
      // and OFF for email (email is the more intrusive channel — opt in if
      // you want it).
      drinkWindow: {
        // Master toggle: drives the in-app bell (a stored single boolean heals
        // into it, normalizeLegacyNotifications); email/push gate outbound.
        enabled: { type: Boolean, default: true },
        email:   { type: Boolean, default: true },
        push:    { type: Boolean, default: true }
      },
      communityReply: {
        // Reply to your discussion, or someone quoted your reply.
        email: { type: Boolean, default: false },
        push:  { type: Boolean, default: true }
      },
      communityMention: {
        // @mentioned you anywhere.
        email: { type: Boolean, default: false },
        push:  { type: Boolean, default: true }
      },
      communityFollow: {
        // New reply on a thread you're following (and didn't author).
        // Email skipped — would be too noisy.
        push:  { type: Boolean, default: true }
      },
      supportReply: {
        // Support answered your ticket. A service email about
        // something you asked us, not a notification you opt into, so it is
        // on by default: the in-app bell alone never reaches someone who
        // asked and left. Settings turns it off,
        // and so does the one-click unsubscribe (utils/notifications.js).
        // No push: the bell already carries it inside the app.
        email: { type: Boolean, default: true }
      },
      ownerInquiry: {
        // A curator's question about a wine you own a bottle of. The bell and
        // push alone can leave such questions unanswered, so it is emailed too.
        // Not marketing: one precise question about
        // the record of your own bottle, with every send rationed by the
        // curators' contact budget and at most one such email a day. On by
        // default; Settings turns it off, so do the "stop these" link in the
        // email and the one-click unsubscribe (utils/notifications.js).
        // Push already goes out with the in-app notification.
        email: { type: Boolean, default: true }
      }
    },
    restockScope: {
      type: String,
      enum: ['all', 'cellar'],
      default: 'all'
    },
    // The order the cellar page's bottle list opens in: the last sort the user
    // picked there. Absent means newest first.
    // Validated against CELLAR_SORTS in accountOps and deliberately not a
    // schema enum: every sign-in saves the user document, so retiring a sort
    // option later must never make an old stored value fail validation. The
    // frontend ignores a value it doesn't offer.
    cellarSort: {
      type: String
    },
    // The blocks of the wine and vintage page this member folded away
    // (config/constants COLLAPSIBLE_BLOCKS). Validated in accountOps and,
    // like cellarSort, deliberately not a schema enum: retiring a block later
    // must never make a stored value fail validation on sign-in. Absent until
    // the member folds something.
    collapsedBlocks: {
      type: [String],
      default: undefined
    },
    // "Try new features early" (Settings → Early access): this user sees the
    // features a super admin has put in beta (config/featureFlags) before
    // everyone does. One switch for all of them. It only changes which
    // screens the app shows; nothing is stored differently for a beta user.
    earlyAccess: {
      type: Boolean,
      default: false
    },
    // How the registry's texts about a wine open where they exist in this
    // member's language: the translation, or the English it was made from. The
    // other one is always a tap away (services/wineTexts).
    wineTexts: {
      type: String,
      enum: ['translated', 'original'],
      default: 'translated'
    }
  },
  // One entry per signed-in device/browser: `hash` is sha256 of the opaque
  // refresh token in that device's cookie,
  // `prevHash` the hash most recently rotated away (reuse detection),
  // `client` a short device label like "Android / Chrome" — never the raw UA.
  // Rotation touches only its own entry; password change/reset and account
  // deletion clear the whole list. See services/authTokens.js.
  sessions: {
    type: [new mongoose.Schema({
      hash: { type: String, required: true },
      prevHash: { type: String, default: null },
      rotatedAt: { type: Date, default: null },
      expiresAt: { type: Date, default: null },
      persistent: { type: Boolean, default: true },
      createdAt: { type: Date, default: Date.now },
      lastUsedAt: { type: Date, default: Date.now },
      client: { type: String, default: 'Unknown device', maxlength: 80 },
    })],
    default: []
  },
  // The last DAY this account was used: a sign-in, the app renewing its
  // session (every ~15 minutes of use), or an API token or AI connector at
  // work. It is what makes "kept for as long as your account is active"
  // (Privacy Policy, Data retention) checkable: sessions expire after 30 days
  // and the activity log after 90, so neither can tell a dormant account from
  // a quiet one. A day and nothing finer (data minimisation): UTC midnight of
  // that day. Only ever moves forward. Written by services/lastActive; never
  // sent to the client (toJSON below), included in the GDPR export, removed
  // with the account row. null = no use recorded; the backfill script
  // (scripts/backfill-last-active.js) fills it from the evidence that remains.
  lastActiveAt: {
    type: Date,
    default: null,
    index: true
  },
  // The inactive-account timeline (services/inactiveAccounts), present only
  // while one is running: when each of the two notices went out (written only
  // once the mail service accepted it, or at once for an account with no
  // confirmed address — emailed false), the deletion date they announced, the
  // lastActiveAt the timeline is based on (unusedSince), and the claims of a
  // run sending a notice (sendingAt, finalSendingAt) or erasing (erasingAt). Over as soon as the account is used again
  // (lastActiveAt moves past unusedSince), and cleared when an admin turns the
  // rule on (every timeline restarts with 30 days).
  // Never sent to the client (toJSON); part of the export; goes with the row.
  inactivityNotice: {
    type: new mongoose.Schema({
      firstSentAt: { type: Date, default: null },
      finalSentAt: { type: Date, default: null },
      deleteAfter: { type: Date, default: null },
      emailed: { type: Boolean, default: false },
      unusedSince: { type: Date, default: null },
      sendingAt: { type: Date, default: null },
      finalSendingAt: { type: Date, default: null },
      erasingAt: { type: Date, default: null },
    }, { _id: false }),
    default: undefined
  },
  // LEGACY single-session fields. Only /refresh reads them, once
  // (services/authTokens resolveRefreshSession), to adopt such a cookie into
  // `sessions` so nobody is signed out; then they are nulled. Drop the three
  // fields and their index once no row carries a refreshTokenHash.
  refreshTokenHash: {
    type: String,
    default: null
  },
  // The old session's absolute deadline, copied to the adopted session's
  // expiresAt (null = no cap).
  refreshTokenExpiresAt: {
    type: Date,
    default: null
  },
  // Whether the old session's cookie was persistent (remember-me), copied to
  // the adopted session (null counts as persistent).
  refreshTokenPersistent: {
    type: Boolean,
    default: null
  },
  // Per-account brute-force lockout state. Incremented on each failed login,
  // reset on success or successful password reset. Surfaced via the lockout
  // checks in utils/loginAttempts.js — the login handler treats a locked
  // account exactly like a wrong password (same generic 401, same latency)
  // so an attacker can't tell when they've tripped a lockout.
  failedLoginAttempts: {
    count:              { type: Number, default: 0 },
    firstFailedAt:      { type: Date,   default: null },
    lockedUntil:        { type: Date,   default: null },
    lockoutEmailSentAt: { type: Date,   default: null },  // dedupes the alert email
  },
  emailVerified: {
    type: Boolean,
    default: false
  },
  // When the user objected to ALL Cellarion email (the one-click unsubscribe
  // link in every mail — utils/notifications.js). Every sender honours it on
  // top of the per-category switches, so a category added after they clicked
  // (support replies, for one) is off for them too — the objection covers
  // email as such, not the categories that existed that day. Cleared when
  // they turn any email back on in Settings
  // (services/accountOps): from then on the per-category switches decide.
  // The exceptions are messages about the account itself, which the Privacy
  // Policy (section 8) names: email verification and password reset (the
  // person asked for them), the account-lockout alert (security), the one
  // supporter thank-you (services/supporterThankYou), and the two notices
  // before an unused account is deleted (services/inactiveAccounts).
  emailOptOutAt: {
    type: Date,
    default: null
  },
  // When the last drink-window email went out (services/drinkWindowNotifier).
  // At most one a week: changes in between wait in the bell and come together
  // in the next one.
  drinkWindowEmailedAt: {
    type: Date,
    default: null
  },
  // Hash of the emailed verification token. It stays after use, with the
  // expiry cleared, so a link opened a second time can be answered with
  // "already verified" instead of "invalid".
  emailVerificationTokenHash: {
    type: String,
    default: null
  },
  emailVerificationExpiresAt: {
    type: Date,
    default: null
  },
  passwordResetTokenHash: {
    type: String,
    default: null
  },
  passwordResetExpiresAt: {
    type: Date,
    default: null
  },
  displayName: {
    type: String,
    trim: true,
    maxlength: [50, 'Display name too long'],
    default: null
  },
  bio: {
    type: String,
    trim: true,
    maxlength: [500, 'Bio too long'],
    default: null
  },
  followersCount: {
    type: Number,
    default: 0
  },
  followingCount: {
    type: Number,
    default: 0
  },
  reviewCount: {
    type: Number,
    default: 0
  },
  // Cellar Cred — contribution score and badge system
  contribution: {
    totalScore:  { type: Number, default: 0 },
    categories: {
      curator:      { type: Number, default: 0 },
      photographer: { type: Number, default: 0 },
      critic:       { type: Number, default: 0 },
      community:    { type: Number, default: 0 },
    },
    tier: {
      type: String,
      enum: ['newcomer', 'contributor', 'enthusiast', 'connoisseur', 'ambassador'],
      default: 'newcomer',
    },
    specialty: {
      type: String,
      enum: [null, 'curator', 'photographer', 'critic', 'community', 'allrounder'],
      default: null,
    },
  },
  profileVisibility: {
    type: String,
    enum: ['public', 'private'],
    default: 'public'
  },
  // Discussion ban: blocks posting in discussions
  discussionBan: {
    active: { type: Boolean, default: false },
    reason: { type: String, default: null },
    bannedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null }, // null = permanent
    bannedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  // Temporary per-user override of the daily AI budget (services/aiBudget.js),
  // granted by an admin approving an AiBudgetRequest. No defaults are
  // persisted — the subdocument is absent on users without a grant. An
  // expired override (expiresAt <= now) is simply ignored by the budget
  // check; no cleanup job is needed.
  aiBudgetOverride: {
    max:       { type: Number },
    expiresAt: { type: Date },
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  // How the account found Cellarion (referrer domain, campaign tags, first
  // path segment of the landing page), recorded once at signup for the admin
  // stats "signups by source" table. Allow-listed and length-capped by
  // utils/signupSource.js; never sent to the client (toJSON below), included
  // in the GDPR export, and removed with the account row. Absent when signup
  // recorded none.
  signupSource: {
    type: new mongoose.Schema({
      referrerDomain: { type: String, maxlength: 100 },
      utmSource:      { type: String, maxlength: 100 },
      utmMedium:      { type: String, maxlength: 100 },
      utmCampaign:    { type: String, maxlength: 100 },
      landingPage:    { type: String, maxlength: 100 },
      method:         { type: String, enum: ['password', 'google', 'oidc'] },
      recordedAt:     { type: Date },
    }, { _id: false }),
    default: undefined
  },
  // true from account creation (password or SSO) until the first sign-in, when
  // the app saves the language it is showing and a currency guessed from the
  // device's region as the account's preferences (POST /api/users/me/locale-
  // defaults), then this is removed. Without it every new account would start
  // on English + USD whatever the visitor's browser said, switching a Swedish
  // visitor from Swedish to English the moment they sign up.
  // Deliberately NO default: an account without the field is never touched,
  // so its settings stay exactly as they are.
  localeDefaultsPending: {
    type: Boolean,
    default: undefined
  },
  // When a password change or reset last ended every connected assistant and add-on
  // (services/mcpOAuth revokeOAuthConnectionsForUser).
  connectionsEndedAt: { type: Date },
  // GDPR consent tracking
  gdprConsent: {
    privacyPolicy: {
      accepted: { type: Boolean, default: false },
      acceptedAt: { type: Date, default: null },
      version: { type: String, default: null }  // 'YYYY-MM-DD' (config/legal.js)
    },
    dataProcessing: {
      accepted: { type: Boolean, default: false },
      acceptedAt: { type: Date, default: null }
    }
  },
  // Registry Data Terms (registry lockdown / Registry Bridge): accepted once
  // per version before a bridge key is issued. Not a privacy
  // consent — it is the licence under which registry data reaches a
  // self-hosted install. Version = config/legal.js CURRENT_REGISTRY_TERMS_VERSION.
  registryTerms: {
    accepted: { type: Boolean, default: false },
    acceptedAt: { type: Date, default: null },
    version: { type: String, default: null }
  },
  // Scheduled deletion (GDPR right to erasure with cooling-off)
  deletionRequestedAt: {
    type: Date,
    default: null
  },
  deletionScheduledFor: {
    type: Date,
    default: null
  },
  // Last time the user pulled a full export with image files. Used to enforce a
  // once-per-week limit on that endpoint (the archive can be hundreds of MB).
  // Stored on the account so the limit survives restarts and is per-user, not
  // per-IP like the global rate limiters.
  lastImageExportAt: {
    type: Date,
    default: null
  },
  // Last time an MCP export-link for the full GDPR account export was minted.
  // That build spans dozens of collections and can be hundreds of MB, so the
  // MCP path (an automated caller that could loop) throttles it to once per day.
  // The web route GET /api/users/me/export stays unthrottled — a human clicking
  // download is not the threat model this bounds.
  lastAccountExportAt: {
    type: Date,
    default: null
  },
  // ─── Ephemeral public demo accounts ──────────────────────────────────────
  // A demo account is a throwaway, auto-expiring user created by
  // POST /api/auth/demo-login so anonymous visitors can try Cellarion with a
  // fully-populated (cloned) cellar without signing up. `isDemo` gates a set of
  // server-side guard rails (no password/account changes, no API tokens, no AI
  // spend) and `demoExpiresAt` drives the demoSweepJob reaper, which fully
  // erases the user + every cloned document via purgeUserData once the window
  // passes. Never granted the somm/admin role; never mailed (unroutable address).
  isDemo: {
    type: Boolean,
    default: false
  },
  demoExpiresAt: {
    type: Date,
    default: null
  }
});

// The verify-email lookup, for a fresh link and for one already used
userSchema.index({ emailVerificationTokenHash: 1 }, { sparse: true });
userSchema.index({ passwordResetTokenHash: 1 }, { sparse: true });
// Every /api/auth/refresh resolves the device session via these hashes —
// without the indexes it is a full collection scan per token refresh (one per
// session ~15min).
userSchema.index({ 'sessions.hash': 1 }, { sparse: true });
userSchema.index({ 'sessions.prevHash': 1 }, { sparse: true });
// Legacy — keeps the one-time migration lookup indexed. Drop with the field.
userSchema.index({ refreshTokenHash: 1 }, { sparse: true });
// SSO login resolves the account by (provider, provider's user id) on every
// federated sign-in — index it so that lookup isn't a full collection scan.
userSchema.index({ 'authProviders.provider': 1, 'authProviders.providerId': 1 });
// The demoSweepJob reaper queries { isDemo: true, demoExpiresAt: { $lte: now } }
// every ~15 min, and demo-login counts live demos ({ isDemo: true }) to enforce
// the global concurrency ceiling. A partial index keyed to demo rows keeps both
// cheap and stays empty (zero bytes) for the overwhelming majority of real users.
userSchema.index({ demoExpiresAt: 1 }, { partialFilterExpression: { isDemo: true } });
// The inactive-account job's "next step due" query reads accounts on a
// timeline by their deletion date; only those few rows carry the field.
userSchema.index({ 'inactivityNotice.deleteAfter': 1 }, { sparse: true });

// Heal legacy notification-pref shapes before save. A stored
// `drinkWindow: false` (single boolean) does not fit the schema's
// `{ enabled, email, push }`: without this, Mongoose generates dotted $set
// sub-paths and MongoDB throws "Cannot create field 'email' in element
// {drinkWindow: false}".
//
// Mutates `notif` in place. Returns the list of top-level keys that were
// rewritten so the caller can markModified() each parent path — this forces
// Mongoose to write a whole-object replacement instead of dotted sub-paths.
function normalizeLegacyNotifications(notif) {
  if (!notif) return [];
  const changed = [];
  if (typeof notif.drinkWindow === 'boolean') {
    notif.drinkWindow = { enabled: notif.drinkWindow, email: false, push: false };
    changed.push('drinkWindow');
  }
  for (const key of ['communityReply', 'communityMention', 'communityFollow']) {
    if (typeof notif[key] === 'boolean') {
      const truthy = notif[key];
      notif[key] = key === 'communityFollow'
        ? { push: truthy }
        : { email: false, push: truthy };
      changed.push(key);
    }
  }
  return changed;
}

userSchema.pre('save', function() {
  const notif = this.preferences && this.preferences.notifications;
  const changed = normalizeLegacyNotifications(notif);
  for (const key of changed) {
    this.markModified('preferences.notifications.' + key);
  }
});

// Hash password before saving
userSchema.pre('save', async function() {
  // Only hash if password is modified or new. A password cleared to nothing
  // (an account becoming sign-in-provider only) has nothing to hash.
  if (!this.isModified('password') || this.password == null) {
    return;
  }

  // Ephemeral demo accounts skip the expensive bcrypt hash entirely: they never
  // password-login (JWT only, on an unroutable address), and under a burst of
  // demo-logins N parallel cost-12 hashes would eat the CPU (and the thread pool
  // file and DNS work shares), degrading latency for everyone. The demo's random password is complexity-valid (so it
  // passes the schema validator, which re-runs on the later issueTokens save) but
  // is left UNHASHED — it is never used, and comparePassword returns false against
  // a non-bcrypt value, so it can never authenticate. (Do NOT substitute a fixed
  // sentinel here: full-document validation on the next save would reject it.)
  if (this.isDemo) {
    return;
  }

  const salt = await bcrypt.genSalt(BCRYPT_COST);
  this.password = await bcrypt.hash(this.password, salt);
});

// Method to compare password for login. Returns false for SSO-only accounts
// (no local password) instead of throwing on a bcrypt.compare against undefined.
userSchema.methods.comparePassword = async function(candidatePassword) {
  if (!this.password) return false;
  return await bcrypt.compare(candidatePassword, this.password);
};

// Generate a raw verification token, store its hash, set 24h expiry; returns raw token to email
userSchema.methods.setEmailVerificationToken = function() {
  const token = crypto.randomBytes(32).toString('hex');
  this.emailVerificationTokenHash = crypto.createHash('sha256').update(token).digest('hex');
  this.emailVerificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  return token;
};

// Validate a candidate token against the stored hash and expiry
userSchema.methods.validateEmailVerificationToken = function(candidateToken) {
  if (!this.emailVerificationTokenHash || !this.emailVerificationExpiresAt) return false;
  if (Date.now() > this.emailVerificationExpiresAt.getTime()) return false;
  const hash = crypto.createHash('sha256').update(candidateToken).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(this.emailVerificationTokenHash));
};

// Mark the address verified and the token used. Without an expiry
// validateEmailVerificationToken refuses it, so it can never verify again.
userSchema.methods.markEmailVerified = function() {
  this.emailVerified = true;
  this.emailVerificationExpiresAt = null;
};

// Whether the token this account was found by has already done its work
userSchema.methods.emailVerificationTokenUsed = function() {
  return this.emailVerified === true && !this.emailVerificationExpiresAt;
};

// Generate a raw password-reset token, store its hash, set 1h expiry; returns raw token to email
userSchema.methods.setPasswordResetToken = function() {
  const token = crypto.randomBytes(32).toString('hex');
  this.passwordResetTokenHash = crypto.createHash('sha256').update(token).digest('hex');
  this.passwordResetExpiresAt = new Date(Date.now() + 60 * 60 * 1000);
  return token;
};

// Validate a password-reset token against the stored hash and expiry
userSchema.methods.validatePasswordResetToken = function(candidateToken) {
  if (!this.passwordResetTokenHash || !this.passwordResetExpiresAt) return false;
  if (Date.now() > this.passwordResetExpiresAt.getTime()) return false;
  const hash = crypto.createHash('sha256').update(candidateToken).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(this.passwordResetTokenHash));
};

// Check if user is currently banned from discussions
userSchema.methods.isDiscussionBanned = function() {
  if (!this.discussionBan || !this.discussionBan.active) return false;
  // If expiresAt is set and in the past, ban has expired
  if (this.discussionBan.expiresAt && this.discussionBan.expiresAt < new Date()) return false;
  return true;
};

// Remove sensitive fields from JSON responses
userSchema.methods.toJSON = function() {
  const obj = this.toObject();
  // toObject() omits the `id` virtual, but the frontend's ownership checks
  // compare against `user.id` — expose it as a plain string alongside _id.
  if (obj._id) obj.id = obj._id.toString();
  // Whether the account can log in with a password. false = SSO-only, so the UI
  // can hide "change password" and show "set a password" instead. Compute before
  // password is stripped below.
  obj.hasPassword = !!obj.password;
  // Whether the emailed set-password link works for this account. false only
  // for staff that signs in with a provider only (utils/staffAccount): the
  // server sends that account no link, and the UI says so in place of the
  // offer. Computed here because the UI cannot work it out: the super admin
  // is named by an address the server alone knows.
  obj.canSetPassword = !isProviderOnlyStaff(obj);
  // Surface only the linked provider NAMES (e.g. ['google']) — never the raw
  // provider ids — so the UI can show "Connected: Google".
  obj.linkedProviders = Array.isArray(obj.authProviders) ? obj.authProviders.map(p => p.provider) : [];
  delete obj.authProviders;
  delete obj.password;
  delete obj.sessions;
  delete obj.refreshTokenHash;
  delete obj.refreshTokenExpiresAt;
  delete obj.refreshTokenPersistent;
  delete obj.emailVerificationTokenHash;
  delete obj.emailVerificationExpiresAt;
  delete obj.passwordResetTokenHash;
  delete obj.passwordResetExpiresAt;
  delete obj.stripeCustomerId;
  // Admin-stats bookkeeping; the app never needs it (data minimisation).
  delete obj.signupSource;
  delete obj.firstPaidAt;
  // Retention bookkeeping, same reasoning (the export carries it).
  delete obj.lastActiveAt;
  delete obj.inactivityNotice;
  // Data minimisation: internal lockout bookkeeping and the raw Stripe
  // subscription id are never needed client-side. The frontend only needs to
  // know WHETHER a subscription exists — expose that as a derived boolean.
  delete obj.failedLoginAttempts;
  delete obj.stripeSubscriptionId;
  obj.hasStripeSubscription = !!this.stripeSubscriptionId;
  // True when the user hasn't accepted the current privacy-policy version (older
  // version, never recorded, or not accepted at all) — the client prompts them to
  // review and acknowledge the update. Derived, never stored.
  //
  // Only the web app acts on it. An account used ONLY through an API token or
  // an MCP connector never sees the prompt: those surfaces keep working after a
  // policy bump, and the account's consent record stays on the old version
  // until they next open the app — on purpose: blocking integrations on a
  // re-acknowledgement is a product call.
  const pp = obj.gdprConsent?.privacyPolicy;
  obj.requiresPolicyReconsent = !pp?.accepted || (pp?.version || null) !== CURRENT_PRIVACY_POLICY_VERSION;
  // Surface the demo flag as a clean boolean so the frontend can show the
  // persistent "demo resets" banner and hide restricted actions. demoExpiresAt
  // rides along on obj (null for real users) so the banner can show a countdown.
  obj.isDemo = !!obj.isDemo;
  return obj;
};

module.exports = mongoose.model('User', userSchema);
module.exports.normalizeLegacyNotifications = normalizeLegacyNotifications;
module.exports.BCRYPT_COST = BCRYPT_COST;
