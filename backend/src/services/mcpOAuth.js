// OAuth 2.1 authorization-server helpers for the consent flow. Pure-ish
// logic — PKCE, scope handling, metadata documents, and token minting — kept
// out of the route so it is unit-testable and the route stays a thin HTTP
// shell.
//
// Keys are issued for one of two audiences: the MCP endpoint (an AI
// connection) or the REST API (an add-on). The client's own row decides which
// (clientTerms). The two metadata documents describe the MCP one only.
//
// Standards: OAuth 2.1 + RFC 8414 (AS metadata) + RFC 9728 (protected-resource
// metadata) + RFC 7591 (DCR) + RFC 7636 (PKCE) + RFC 8707 (resource indicator).
const crypto = require('crypto');
const ApiToken = require('../models/ApiToken');
const OAuthAuthCode = require('../models/OAuthAuthCode');
const User = require('../models/User');
const { API_AUDIENCE, ADDON_BASE_SCOPE, ADDON_SCOPES } = require('../config/addOnRights');
const { isOpen } = require('../config/featureFlags');
const { isAddOnOpenFor } = require('./featureAccess');

// Access tokens are short-lived; the client refreshes silently. The refresh
// token rotates on every use and the ApiToken row lives until revoked, so the
// connection persists across access-token expiries.
const ACCESS_TOKEN_TTL_SEC = 60 * 60; // 1 hour

// The cel_ scopes an AI connection may carry (an add-on's rights are a list of
// their own, config/addOnRights). offline_access is a meta-scope that only
// signals "issue a refresh token" (we always do) — it is advertised for client
// compatibility (claude.ai appends it) but never stored as a cel_ scope.
const { MCP_PERSONAL_SCOPES: GRANTABLE_SCOPES } = require('../config/constants');
const SUPPORTED_SCOPES = [...GRANTABLE_SCOPES, 'offline_access'];

/** Origin the AS + RS are served from (prod: https://cellarion.app). */
function issuer() {
  return (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

/** Canonical RFC 8707 resource identifier for the MCP endpoint (the audience). */
function resourceUrl() {
  return `${issuer()}/api/mcp`;
}

/**
 * RFC 8707 resource identifier for the REST API, the audience of an add-on's
 * keys. Read by clientTerms below.
 */
function apiResourceUrl() {
  return `${issuer()}/api`;
}

const OAUTH_BASE = () => `${issuer()}/api/mcp/oauth`;

// The page of the app where a member allows an add-on. /authorize in
// routes/mcpOAuth.js also sends the browser here when it cannot tell which
// add-on is asking.
const ADDON_CONSENT_PATH = '/add-ons/connect';

// The client authentication methods /token and /revoke implement
// (authenticateClient in routes/mcpOAuth.js): 'none' for a public client, and
// a client secret in the request body or in an HTTP Basic header for a
// confidential one (RFC 6749 §2.3.1). /register accepts exactly these, and the
// AS metadata advertises exactly these.
const CLIENT_AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'];

/**
 * RFC 8414 Authorization Server Metadata — served at
 * /.well-known/oauth-authorization-server. Only S256 PKCE, only the code +
 * refresh grants, public (none) and the two client-secret methods.
 */
function authServerMetadata() {
  const base = OAUTH_BASE();
  return {
    issuer: issuer(),
    authorization_endpoint: `${base}/authorize`,
    token_endpoint: `${base}/token`,
    registration_endpoint: `${base}/register`,
    revocation_endpoint: `${base}/revoke`,
    scopes_supported: SUPPORTED_SCOPES,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: [...CLIENT_AUTH_METHODS],
    // Stated, not left out: RFC 8414 §2 reads an absent list as
    // client_secret_basic only, and a public client revokes with 'none'.
    revocation_endpoint_auth_methods_supported: [...CLIENT_AUTH_METHODS],
    code_challenge_methods_supported: ['S256'],
    service_documentation: 'https://github.com/jagduvi1/Cellarion',
  };
}

/**
 * What a sign-in library reads to let members sign in with Cellarion (OpenID Connect
 * Discovery) — served at /.well-known/openid-configuration, while add-ons are open.
 * It holds all of the document above: some assistants read this one instead.
 */
function openIdMetadata() {
  const server = authServerMetadata();
  return {
    ...server,
    userinfo_endpoint: `${issuer()}/api/add-ons/me`,
    jwks_uri: `${OAUTH_BASE()}/keys`,
    scopes_supported: ['openid', ...server.scopes_supported, ADDON_BASE_SCOPE],
    // The same member has another `sub` in every add-on.
    subject_types_supported: ['pairwise'],
    id_token_signing_alg_values_supported: ['RS256'],
    claims_supported: ['iss', 'sub', 'aud', 'exp', 'iat', 'nonce', 'preferred_username', 'locale'],
    prompt_values_supported: ['consent'],
    request_parameter_supported: false,
    request_uri_parameter_supported: false,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${issuer()}/developers`,
  };
}

/**
 * RFC 9728 Protected Resource Metadata — served at
 * /.well-known/oauth-protected-resource/api/mcp. `resource` MUST equal the URL
 * the user typed into their client, and authorization_servers[0] is the AS.
 */
function protectedResourceMetadata() {
  return {
    resource: resourceUrl(),
    authorization_servers: [issuer()],
    scopes_supported: SUPPORTED_SCOPES,
    resource_name: 'Cellarion MCP',
    resource_documentation: 'https://github.com/jagduvi1/Cellarion',
    bearer_methods_supported: ['header'],
  };
}

/** base64url(SHA-256(input)) — the S256 PKCE transform (RFC 7636 §4.2). */
function s256(input) {
  return crypto.createHash('sha256').update(input).digest('base64url');
}

/**
 * Verify a PKCE code_verifier against the stored S256 challenge in constant
 * time. The verifier must be 43–128 unreserved chars (RFC 7636 §4.1).
 */
function verifyPkce(codeVerifier, storedChallenge) {
  if (typeof codeVerifier !== 'string' || !/^[A-Za-z0-9\-._~]{43,128}$/.test(codeVerifier)) return false;
  if (typeof storedChallenge !== 'string' || !storedChallenge) return false;
  const computed = s256(codeVerifier);
  const a = Buffer.from(computed);
  const b = Buffer.from(storedChallenge);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Parse+validate an OAuth `scope` string into the cel_ scopes we will actually
 * grant. Unknown scopes are dropped (not an error — RFC 6749 §3.3 allows the AS
 * to narrow). offline_access is accepted but not a cel_ scope. Returns the
 * granted cel_ scope array (deduped, at least 'read' if nothing valid was asked
 * — an MCP connection with zero scope is useless, and read is the floor).
 */
function grantedScopes(scopeStr) {
  const requested = String(scopeStr || '').split(/\s+/).filter(Boolean);
  const granted = GRANTABLE_SCOPES.filter((s) => requested.includes(s));
  return granted.length ? [...new Set(granted)] : ['read'];
}

/**
 * Whether a client id was given to an add-on (generateAddOnClientId in
 * models/OAuthClient). For an id that may have no row any more; what makes a row
 * an add-on's is its `audience`. Called by routes/mcpOAuth.js and
 * services/addOnConnections.
 */
const isAddOnId = (clientId) => clientId.startsWith('addon_');

/**
 * What a client's keys are for and what it may ask for, read from its own row:
 * the request and the browser never decide either. Called by /authorize,
 * /approve and /token in routes/mcpOAuth.js. Returns { audience, consentPath,
 * resource, resourceName, floor, offered(scopeStr), connectionName,
 * connectionsLabel }. `audience` is there only when the row is marked 'api',
 * `connectionsLabel` (what /token calls a member's connections when there are
 * too many) only when it is not.
 */
function clientTerms(client) {
  if (client.audience === API_AUDIENCE) {
    const ceiling = client.scopes || [];
    return {
      audience: API_AUDIENCE,
      consentPath: ADDON_CONSENT_PATH,
      resource: apiResourceUrl(),
      resourceName: 'the API URL',
      floor: ADDON_BASE_SCOPE,
      // `identity` always, and the requested rights inside the row's own list:
      // /approve takes the scope string from the browser, so the ceiling cannot
      // come from there.
      offered: (scopeStr) => {
        const requested = String(scopeStr || '').split(/\s+/);
        return ADDON_SCOPES.filter((s) => s === ADDON_BASE_SCOPE || (requested.includes(s) && ceiling.includes(s)));
      },
      connectionName: (client.clientName || 'Add-on').slice(0, 100),
    };
  }
  return {
    consentPath: '/connect-ai/authorize',
    resource: resourceUrl(),
    resourceName: 'the MCP endpoint URL',
    floor: 'read',
    offered: grantedScopes,
    // A client name may be 200 characters, a token's name 100: cut so that the
    // suffix still fits.
    connectionName: client.clientName ? `${client.clientName.slice(0, 95)} (AI)` : 'Connected AI',
    connectionsLabel: 'active AI connections',
  };
}

/**
 * Whether a client is an add-on that is closed to this member (services/
 * featureAccess isAddOnOpenFor). `whose` is their id, null where nobody is known,
 * or a function that finds it. That one is called in the state off as well, so
 * that the time /token takes does not tell off from the super admin's alone.
 * /authorize, /approve and /token in routes/mcpOAuth.js answer such a client as
 * they answer an id they do not know. /revoke does not ask: ending a key always
 * works.
 */
async function isAddOnClosedTo(client, whose) {
  if (client.audience !== API_AUDIENCE || isOpen('addOns')) return false;
  const member = typeof whose === 'function' ? await whose() : whose;
  return !(await isAddOnOpenFor(client.clientId, member));
}

/**
 * The member whose code or refresh token a request to /token brings (its body,
 * read by the grant it names), or null. Nothing is spent. One that was used,
 * replaced or ended says whose it is as long as its row is there: the app is then
 * told `invalid_grant`, the one answer on which it forgets its keys and asks to be
 * connected again. `invalid_client` it reads as add-ons being switched off.
 */
async function memberOfGrant(client, { grant_type: grant, code, refresh_token: refreshToken }) {
  if (grant === 'authorization_code' && typeof code === 'string') {
    const row = await OAuthAuthCode.findOne({ codeHash: OAuthAuthCode.hashCode(code), clientId: client.clientId }).select('user').lean();
    return row?.user || null;
  }
  if (grant === 'refresh_token' && typeof refreshToken === 'string') {
    const hash = ApiToken.hashToken(refreshToken);
    const row = await ApiToken.findOne({
      oauthClientId: client.clientId, ...connectionFilter(client.audience), $or: [{ refreshTokenHash: hash }, { prevRefreshTokenHash: hash }],
    }).select('user').lean();
    return row?.user || null;
  }
  return null;
}

/**
 * What is left of the scopes a member approved, for both grants of /token in
 * routes/mcpOAuth.js: for an add-on the rights its row still has, because a
 * builder can take one away; for an AI connection the list as it is.
 * middleware/apiTokenAuth judges an add-on's key by the same row on every
 * request.
 */
function scopesLeft(client, approved) {
  const terms = clientTerms(client);
  return terms.audience ? terms.offered(approved.join(' ')) : approved;
}

/**
 * ApiToken filter for one kind of consent-screen key: an add-on's for
 * API_AUDIENCE, AI connections for anything else. Called by the cap on AI
 * connections in routes/mcpOAuth.js (/token), by GET /api/chat/usage, and for
 * an add-on's live keys by services/addOnOps and services/addOnConnections.
 * `$ne` and not a value: an AI connection carries no `audience` at all, so a
 * value would match none of them.
 */
function connectionFilter(audience) {
  return { origin: 'oauth', audience: audience === API_AUDIENCE ? API_AUDIENCE : { $ne: API_AUDIENCE } };
}

// The longest Authorization header read as client credentials. A client id
// and secret this server issues are 160 characters in base64; the bound keeps
// a hostile header from being decoded at all.
const MAX_BASIC_AUTH_HEADER_LEN = 1024;
const MALFORMED_BASIC = Object.freeze({ malformed: true });

/** One credential part, application/x-www-form-urlencoded decoded (RFC 6749 §2.3.1, Appendix B); null when the encoding is broken. */
function formDecode(part) {
  try {
    return decodeURIComponent(part.replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

/**
 * Read client credentials from an `Authorization: Basic` header (RFC 6749
 * §2.3.1, RFC 7617). Called by authenticateClient in routes/mcpOAuth.js for
 * /token and /revoke; there is no MCP twin. Returns null when there is no
 * Basic header (absent, or another scheme), { malformed: true } when it
 * cannot be read (too long, not base64, no colon, broken encoding, empty id),
 * else { clientId, clientSecret }, where the secret may be '' (a public client).
 */
function parseClientBasicAuth(header) {
  if (typeof header !== 'string') return null;
  const value = header.trim();
  const gap = value.search(/[ \t]/);
  const scheme = gap === -1 ? value : value.slice(0, gap);
  // The scheme name is case-insensitive (RFC 7235 §2.1).
  if (scheme.toLowerCase() !== 'basic') return null;
  if (header.length > MAX_BASIC_AUTH_HEADER_LEN) return MALFORMED_BASIC;

  const encoded = gap === -1 ? '' : value.slice(gap).trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return MALFORMED_BASIC;
  const bytes = Buffer.from(encoded, 'base64');
  // Node's decoder skips what it cannot read; a value that does not encode
  // back to itself was not base64.
  if (bytes.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '')) return MALFORMED_BASIC;

  // Split on the FIRST colon: the id is encoded, so a colon in it is %3A,
  // while a secret may carry one as it is.
  const decoded = bytes.toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon === -1) return MALFORMED_BASIC;
  const clientId = formDecode(decoded.slice(0, colon));
  const clientSecret = formDecode(decoded.slice(colon + 1));
  if (!clientId || clientSecret === null) return MALFORMED_BASIC;
  return { clientId, clientSecret };
}

/**
 * Whether an address may be registered as a client's redirect_uri: https, or
 * http on this machine. Called by /register in routes/mcpOAuth.js and by the
 * add-on registration (services/addOnOps), which adds rules of its own.
 */
function isAllowedRedirectUri(uri) {
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (u.protocol === 'https:') return true;
  // Loopback for native clients (RFC 8252) — http only on localhost/127.0.0.1/::1.
  if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname)) return true;
  return false;
}

/**
 * Whether a redirect_uri exactly matches one registered for the client. Exact
 * string match (OAuth 2.1 §4.1.3 / security BCP) — no prefix/substring, no
 * normalization games. Loopback port-flexibility is intentionally NOT granted
 * here: DCR clients register their exact callback, including native loopback
 * ports, and match it verbatim.
 */
function redirectUriRegistered(client, redirectUri) {
  return Array.isArray(client?.redirectUris) && client.redirectUris.includes(redirectUri);
}

// A refresh token names the connection it was issued for, signed: `<row id>.<random>.<mac>`.
// So one that was spent long ago is still known for one of ours, whoever sends it.
const REFRESH_TOKEN = /^([a-f0-9]{24})\.([a-f0-9]{64})\.([\w-]{43})$/;
const refreshMac = (body) => crypto.createHmac('sha256', process.env.JWT_SECRET).update(`oauth-refresh|${body}`).digest();

function newRefreshToken(rowId) {
  const body = `${rowId}.${ApiToken.generateRefreshToken()}`;
  return `${body}.${refreshMac(body).toString('base64url')}`;
}

/** The id of the connection a refresh token was issued for, or null when it is not one of ours, or from before they named it. */
function connectionOfRefreshToken(raw) {
  const [, id, random, mac] = REFRESH_TOKEN.exec(raw) || [];
  return id && crypto.timingSafeEqual(Buffer.from(mac, 'base64url'), refreshMac(`${id}.${random}`)) ? id : null;
}

/**
 * Mint a fresh access+refresh token pair for the ApiToken row with this id and return the
 * raw values + expiry. The row is the durable OAuth CONNECTION; this rotates
 * its credentials (used both at first code-exchange and on every refresh).
 * Returns { raw: { access, refresh }, fields, expiresAt }.
 */
function rotateCredentials(rowId) {
  const access = ApiToken.generateToken();          // cel_… (the Bearer)
  const refresh = newRefreshToken(rowId);           // opaque to the client, refresh-grant only
  const expiresAt = new Date(Date.now() + ACCESS_TOKEN_TTL_SEC * 1000);
  return {
    raw: { access, refresh },
    fields: {
      tokenHash: ApiToken.hashToken(access),
      refreshTokenHash: ApiToken.hashToken(refresh),
      expiresAt,
    },
    expiresAt,
  };
}

/** The OAuth token-endpoint response body (RFC 6749 §5.1). */
function tokenResponse(rawAccess, rawRefresh, scopes) {
  return {
    access_token: rawAccess,
    token_type: 'bearer',
    expires_in: ACCESS_TOKEN_TTL_SEC,
    refresh_token: rawRefresh,
    scope: scopes.join(' '),
  };
}

/**
 * Revoke every OAuth-connection token a user holds — the AI connections and
 * the add-ons' keys minted through the consent flow (`oauthClientId` set), NOT
 * the user's own personal API tokens (HA integration, climate devices), which
 * carry a null `oauthClientId` and keep their deliberate PAT semantics
 * (they survive a password change).
 *
 * Called when a user changes or resets their password (routes/auth.js): a
 * phished OAuth connection is a third-party grant, and the natural "secure my
 * account" reflex must end it — the same trust boundary already applied to
 * login sessions and SSE streams right beside it in the auth handlers. Soft
 * revoke (`revokedAt`): the row stays for the data export, but Settings no
 * longer lists it (routes/tokens.js and services/addOnConnections find only
 * live keys), and middleware/apiTokenAuth reads only `revokedAt: null`, so
 * access dies on the next request.
 *
 * The codes go first: a consent whose code has not been exchanged shows nowhere
 * in Settings, and would become a new connection after the others had ended.
 *
 * Returns the number of connections revoked (0 when the user had none).
 */
async function revokeOAuthConnectionsForUser(userId) {
  // First of all: from now on a session from before it can approve no new one (/approve).
  await User.updateOne({ _id: userId }, { $set: { connectionsEndedAt: new Date() } });
  await OAuthAuthCode.deleteMany({ user: userId });
  const res = await ApiToken.updateMany(
    { user: userId, oauthClientId: { $ne: null }, revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
  return res.modifiedCount || 0;
}

module.exports = {
  ACCESS_TOKEN_TTL_SEC,
  CLIENT_AUTH_METHODS,
  MAX_BASIC_AUTH_HEADER_LEN,
  issuer,
  resourceUrl,
  apiResourceUrl,
  ADDON_CONSENT_PATH,
  authServerMetadata,
  openIdMetadata,
  protectedResourceMetadata,
  s256,
  verifyPkce,
  grantedScopes,
  isAddOnId,
  clientTerms,
  isAddOnClosedTo,
  memberOfGrant,
  scopesLeft,
  connectionFilter,
  parseClientBasicAuth,
  isAllowedRedirectUri,
  redirectUriRegistered,
  rotateCredentials,
  connectionOfRefreshToken,
  tokenResponse,
  revokeOAuthConnectionsForUser,
};
