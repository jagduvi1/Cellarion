const mongoose = require('mongoose');
const crypto = require('crypto');
const { API_AUDIENCE, ADDON_SCOPES } = require('../config/addOnRights');
const addOnConsentSchema = require('./addOnConsentSchema');

// Personal API tokens ("cel_..." bearer credentials) for machine clients such
// as the Home Assistant integration. Design notes (docs/ha-push-events.md §3):
//
// - The raw token is `cel_` + 32 random bytes hex (256 bits of entropy). Only
//   its SHA-256 is stored — unlike passwords, high-entropy random tokens don't
//   need a slow hash, and a fast hash keeps per-request auth at microseconds
//   instead of bcrypt's ~250 ms. The plaintext is shown exactly once, at
//   creation.
// - Tokens are SCOPED (default-deny): the auth middleware only accepts them on
//   routes explicitly allowlisted for one of the token's scopes — see
//   middleware/apiTokenAuth.js. A leaked read+consume token cannot touch
//   account settings, exports, or any other mutation.
// - Revocation is a soft flag (revokedAt): the row stays as a record in the
//   member's data export, while Settings lists only live tokens. All rows are
//   hard-deleted on account erasure via userDataRegistry.js.

const TOKEN_PREFIX = 'cel_';
// Every scope a token may carry. The add-on rights exist only on the key of an
// add-on, and such a key carries nothing else (the validator on `scopes`).
const TOKEN_SCOPES = ['read', 'consume', 'write', 'climate', 'lights', ...ADDON_SCOPES];
// Scopes of a token that IS a device: minted together with its device row
// (a ClimateDevice, a LightController) and ended with it, never created or
// revoked by itself. Each device kind has its own cap, so these tokens are
// not counted among a person's own tokens below.
const DEVICE_SCOPES = ['climate', 'lights'];
// How many tokens a person may hold that they created themselves.
const MAX_ACTIVE_TOKENS_PER_USER = 10;

const apiTokenSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  name: {
    type: String,
    required: [true, 'Token name is required'],
    trim: true,
    maxlength: [100, 'Token name too long'],
  },
  tokenHash: {
    type: String,
    required: true,
    unique: true,
  },
  scopes: {
    type: [String],
    enum: TOKEN_SCOPES,
    required: true,
    validate: [
      {
        validator: (arr) => Array.isArray(arr) && arr.length > 0,
        message: 'Token must have at least one scope',
      },
      {
        // Keeps the two sets of rights apart in the stored rows, whichever
        // route writes them. Update queries skip it, so middleware/apiTokenAuth
        // filters an add-on key's scopes as well.
        validator(arr) {
          return (arr || []).every((s) => ADDON_SCOPES.includes(s) === (this.audience === API_AUDIENCE));
        },
        message: 'Add-on rights belong to an add-on key, and an add-on key carries nothing else',
      },
    ],
  },
  // Throttled to at most one write per hour by the auth middleware, so a
  // 30-minute poller doesn't turn every request into a DB write.
  lastUsedAt: {
    type: Date,
    default: null,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  revokedAt: {
    type: Date,
    default: null,
  },

  // ─── OAuth 2.1 connection fields (keys granted on the consent screen) ─────
  // A token minted through the OAuth flow (routes/mcpOAuth.js) is a normal
  // scoped cel_ token PLUS the fields below. A user-minted PAT leaves them
  // all null/unset. OAuth is layered on the existing token store: the access
  // token IS a scoped cel_ token, so it inherits instant revoke — it just also
  // expires and can be refreshed. Settings lists an AI connection among the
  // tokens (routes/tokens.js), an add-on's keys as one connected add-on
  // (services/addOnConnections). What holds a key to one surface is its
  // `audience`, enforced by middleware/apiTokenAuth before the SCOPE_ALLOWLIST
  // is read, not by the allowlist.
  //
  // origin: 'oauth' = issued through consent, to an AI connection or an
  // add-on; 'personal' = a user-minted PAT or a device's token.
  origin: {
    type: String,
    enum: ['personal', 'oauth'],
    default: 'personal',
  },
  // Access-token expiry. NULL = never expires (personal PATs). apiTokenAuth
  // rejects a token past this instant.
  expiresAt: {
    type: Date,
    default: null,
  },
  // SHA-256 of the current refresh token (rotated on every refresh — OAuth 2.1
  // §4.3.1 requires rotation for public clients). Never the refresh token itself.
  refreshTokenHash: {
    type: String,
    default: null,
  },
  // SHA-256 of the PREVIOUS (rotated-away) refresh token. Presenting a token
  // that matches this is refresh-token REUSE (a replay of an already-spent
  // token) — the signal that a refresh token was stolen. The refresh grant
  // revokes the whole connection on a match (OAuth 2.1 security BCP §4.14.2).
  prevRefreshTokenHash: {
    type: String,
    default: null,
  },
  // When the refresh token was last rotated — the instant prevRefreshTokenHash
  // was set. For a short window after it the refresh grant still honours the
  // spent token (a lost rotation response, a second process of the same
  // client); see REFRESH_REUSE_GRACE_MS in routes/mcpOAuth.js.
  refreshRotatedAt: {
    type: Date,
    default: null,
  },
  // The client this connection belongs to (OAuthClient.clientId).
  oauthClientId: {
    type: String,
    default: null,
  },
  // The RFC 8707 resource URL the consent named. A record only: no request is
  // ever compared with it, because the string follows FRONTEND_URL, and a
  // connection made under another address must keep working. What a token may
  // reach is decided by `audience`.
  resource: {
    type: String,
    default: null,
  },
  // What the key is for (audienceRefusal in middleware/apiTokenAuth):
  //   'api'                                 — the REST API only: an add-on's key
  //   absent on an OAuth token              — the MCP endpoint only: an AI
  //                                           connection, whatever its scopes
  //   absent on a personal or device token  — no audience rule, scopes alone
  // No default, so absent is what every key but an add-on's stores. Immutable:
  // a key never changes from one kind into the other.
  audience: { type: String, enum: [API_AUDIENCE], immutable: true },
  // On an add-on's key only: what its member agreed to, and to whom. Kept as it
  // was given for as long as the row is, also after the key has ended. What the
  // key may do is `scopes`.
  consent: { type: addOnConsentSchema, immutable: true },

  // ─── Deprecated routes this token still calls (config/apiDeprecations) ────
  // Written when the token is answered on a deprecated route, so its owner —
  // the one person whose integration would break — can be told before the
  // sunset (services/apiDeprecationNotices). `routes` holds the declared
  // Express routes ('GET /api/cellars/:id'), as ApiDeprecatedUse counts them,
  // never a requested path. `sunset` is the SUNSET the record belongs to: a
  // record from an earlier deprecation, or from before the date moved, starts
  // over. Absent on a token that never called one; exported and deleted with
  // the token, and cleared once its sunset has passed.
  deprecatedUse: {
    sunset: { type: Date },
    firstAt: { type: Date },
    lastAt: { type: Date },
    routes: { type: [String], default: undefined },
    // When the first notice and each reminder (by days before the sunset)
    // went out. Each is stamped by an atomic conditional update BEFORE it is
    // sent, so no notice can go twice.
    notifiedAt: { type: Date },
    reminders: {
      type: [new mongoose.Schema({ daysBefore: Number, at: Date }, { _id: false })],
      default: undefined,
    },
  },
});

// Look up an OAuth connection by its (hashed) refresh token during a refresh
// grant. Sparse: only OAuth tokens carry a refreshTokenHash.
apiTokenSchema.index({ refreshTokenHash: 1 }, { sparse: true });
// The live keys of one add-on, whoever holds them (services/addOnOps ends them
// or takes a right off them). Partial: it holds add-on keys only, so a query has
// to name `audience: 'api'` to use it (connectionFilter in services/mcpOAuth).
apiTokenSchema.index({ oauthClientId: 1, revokedAt: 1 }, { partialFilterExpression: { audience: API_AUDIENCE } });
// The keys of one add-on that were issued or refreshed lately, ended ones too
// (services/addOnConnections counts the members). Ended keys are kept, so an
// add-on that is used as a login leaves far more of them than it has members.
apiTokenSchema.index({ oauthClientId: 1, expiresAt: 1 }, { partialFilterExpression: { audience: API_AUDIENCE } });

/** SHA-256 hex of a raw token — the only form ever stored or queried. */
apiTokenSchema.statics.hashToken = function (rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
};

/** Generate a new raw token. Returned to the caller ONCE; never stored. */
apiTokenSchema.statics.generateToken = function () {
  return TOKEN_PREFIX + crypto.randomBytes(32).toString('hex');
};

/**
 * Generate an opaque OAuth refresh token (no cel_ prefix — it never travels the
 * Bearer path; it is only presented at the /token refresh grant). 256 bits.
 */
apiTokenSchema.statics.generateRefreshToken = function () {
  return crypto.randomBytes(32).toString('hex');
};

module.exports = mongoose.model('ApiToken', apiTokenSchema);
module.exports.TOKEN_PREFIX = TOKEN_PREFIX;
module.exports.TOKEN_SCOPES = TOKEN_SCOPES;
module.exports.DEVICE_SCOPES = DEVICE_SCOPES;
module.exports.MAX_ACTIVE_TOKENS_PER_USER = MAX_ACTIVE_TOKENS_PER_USER;
