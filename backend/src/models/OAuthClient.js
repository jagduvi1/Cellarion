const mongoose = require('mongoose');
const crypto = require('crypto');
const { API_AUDIENCE, ADDON_SCOPES } = require('../config/addOnRights');

/**
 * OAuthClient — an OAuth 2.1 client: an app a member can connect on the consent
 * screen. Two kinds of row, an assistant's and an add-on's.
 *
 * An assistant registers itself via Dynamic Client Registration (RFC 7591) at
 * POST /api/mcp/oauth/register. This is how claude.ai / ChatGPT / Claude
 * Desktop obtain a `client_id` for the one-click MCP connector, with no manual
 * setup (MCP Authorization spec). DCR is UNAUTHENTICATED and pre-account: the
 * client registers before any user has logged in, so there is no user ref here
 * (the user binding happens later, on the authorization code and the issued
 * token), and the row is NOT personal data: it holds a connector's redirect
 * URIs and name, not a person's.
 *
 * An add-on's row is written by services/addOnOps when a member registers it.
 * It holds no user reference either: models/AddOn, which names the row by its
 * `clientId`, says whose it is. The AddOn entry of the GDPR registry exports
 * and erases it with its owner's account, so this model stays in EXCLUDED. The
 * row of our own add-on has nobody behind it: services/builtInAddOn writes it at
 * every start.
 *
 * Open registration is bounded (it is spec-required for one-click connect):
 * rate-limited at the route, redirect URIs are validated to https/loopback, and
 * a client grants NOTHING on its own — every token still requires a logged-in
 * user to approve consent at /authorize. A spammed client row is inert.
 *
 * The row decides what the client's keys are for: `audience: 'api'` marks an
 * add-on, whose keys are for the REST API, and `scopes` is the most it may ask
 * for beside `identity`, which every add-on has whether listed or not
 * (clientTerms in services/mcpOAuth). Without the mark the keys are for the
 * MCP endpoint. POST /register sets neither field, so an add-on can only be
 * registered by a signed-in member.
 */
const oauthClientSchema = new mongoose.Schema({
  // Public identifier handed back to the client. Random for every client that is
  // registered; that of our own app is fixed (config/builtInAddOn).
  clientId: { type: String, required: true, unique: true },
  clientName: { type: String, default: null, maxlength: 200 },
  // Exact-match allowlist for the redirect after consent. Validated at
  // registration (https or loopback only) and exact-matched at /authorize.
  redirectUris: { type: [String], required: true },
  // 'none' = public client (PKCE-only, the claude.ai/ChatGPT default); the
  // secret methods are for confidential clients.
  tokenEndpointAuthMethod: {
    type: String,
    enum: ['none', 'client_secret_post', 'client_secret_basic'],
    default: 'none',
  },
  // SHA-256 of the client secret (confidential clients only; null for public).
  // Like every other credential here, the plaintext is shown once at register.
  clientSecretHash: { type: String, default: null },
  grantTypes: { type: [String], default: ['authorization_code', 'refresh_token'] },
  responseTypes: { type: [String], default: ['code'] },
  softwareId: { type: String, default: null },
  softwareVersion: { type: String, default: null },
  // These two are absent except on an add-on's row (see above).
  audience: { type: String, enum: [API_AUDIENCE], immutable: true },
  scopes: { type: [String], enum: ADDON_SCOPES, default: undefined },
  // Only on the row of an add-on that an admin stopped (services/addOnAdmin): when,
  // and the reason its builder and its members are told. While it is there the add-on
  // reaches nobody's account and nobody can connect it.
  stopped: {
    type: new mongoose.Schema({ at: { type: Date, required: true }, reason: { type: String, required: true, maxlength: 300 } }, { _id: false }),
    default: undefined,
  },
  // Only on an add-on's row: what the id it knows each member by is made with
  // (services/addOnMember). It never changes, also not with a new secret: every
  // member would be a stranger to the add-on. Nobody is shown it, its owner
  // included: with it an account's id could be tried against the add-on's ids.
  memberIdSalt: {
    type: String,
    select: false,
    immutable: true,
    required() { return this.audience === API_AUDIENCE; },
  },
  createdAt: { type: Date, default: Date.now },
  lastUsedAt: { type: Date, default: null },
  // Reap NEVER-USED clients only: set to now+30d at registration and UNSET the
  // first time the client completes a token exchange, so an actively-connected
  // client persists forever and is never orphaned while a live token references
  // it. TTL-at-date (expireAfterSeconds 0); a document with expiresAt
  // null/absent is never expired. An add-on's row never gets a date: it lives
  // until its owner removes the add-on, connected to or not, and our own always.
  expiresAt: { type: Date, default: null },
});

oauthClientSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/** Random public client id. Prefixed for readability in logs/DB. */
oauthClientSchema.statics.generateClientId = function () {
  return 'mcpc_' + crypto.randomBytes(24).toString('hex');
};
/** Random public client id of an add-on. What makes a row an add-on's is `audience`, never this prefix. */
oauthClientSchema.statics.generateAddOnClientId = function () {
  return 'addon_' + crypto.randomBytes(24).toString('hex');
};
/** Random client secret (confidential clients). Returned once, hashed at rest. */
oauthClientSchema.statics.generateClientSecret = function () {
  return crypto.randomBytes(32).toString('hex');
};
/** Random salt for the ids an add-on knows its members by (`memberIdSalt`). */
oauthClientSchema.statics.generateMemberIdSalt = function () {
  return crypto.randomBytes(32).toString('hex');
};
oauthClientSchema.statics.hashSecret = function (raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
};

module.exports = mongoose.model('OAuthClient', oauthClientSchema);
