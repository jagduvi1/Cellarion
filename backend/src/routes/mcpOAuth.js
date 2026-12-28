const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const ApiToken = require('../models/ApiToken');
const OAuthClient = require('../models/OAuthClient');
const OAuthAuthCode = require('../models/OAuthAuthCode');
const User = require('../models/User');
const { requireAuth, requireNonDemo } = require('../middleware/auth');
const { rateLimitKey } = require('../utils/clientIp');
const { logAudit } = require('../services/audit');
const { whyBlocked, isFullFor, consentRecord, takeBack, makeRoom } = require('../services/addOnConnections');
const { errorBody } = require('../config/errorCodes');
const { readsAsOurApp } = require('../utils/addOnName');
const asyncHandler = require('../utils/asyncHandler');
const { coerceStringQuery } = require('../utils/validation');
const { isOpen } = require('../config/featureFlags');
const rateLimitsConfig = require('../config/rateLimits');

// Dedicated strict limiter for unauthenticated Dynamic Client Registration:
// /register persists an OAuthClient row per call and
// otherwise rode only the 200/15min global write limiter — an IP-rotating
// attacker could accumulate ~19k inert client rows/day, so it still needs a
// per-IP bound of its own.
//
// The original 10/hour was sized for "real MCP clients register once", which is
// true per CLIENT and wrong per IP: hosted platforms egress from a shared pool,
// so the bucket is really "new connections per hour across every user of that
// platform" — and Claude Desktop re-registers on each reconnect attempt, so a
// single user retrying can burn several. Launch day hit 6/10 in one hour with
// almost no users. Now admin-tunable (SuperAdmin → rate limits, mcp.registerMax)
// so a bad default can be corrected without a deploy.
const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: () => rateLimitsConfig.get().mcp.registerMax,
  keyGenerator: (req) => rateLimitKey(req),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'invalid_request', error_description: 'Too many client registrations from this address; try again later.' },
});

// Ceiling for the REST of the authorization server. /authorize, /approve,
// /token and /revoke are exempt from the global apiLimiter + writeLimiter
// (app.js `isMcp`) because a hosted platform's whole user base refreshes
// hourly from one egress IP — but without this they would have NO bound
// whatsoever, and frontend/nginx.conf carries no limit_req, so a self-hosted
// instance would have nothing in front of four unauthenticated DB-touching
// endpoints.
//
// This is a ceiling that EXISTS, not a tight one: the number is sized for
// shared egress and admin-tunable (SuperAdmin → rate limits, mcp.oauthMax) so a
// bad default is correctable without a deploy, like registerMax. One shared
// bucket across the four endpoints keeps the accounting simple; per-endpoint
// precision would buy nothing here because the point is bounding aggregate
// load, not shaping it.
//
// Note this is NOT a credential-guessing control: auth codes and refresh tokens
// are 256-bit random, so brute force is not the exposure. What it bounds is
// unauthenticated DB load and unbounded OAuthAuthCode row creation.
const oauthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: () => rateLimitsConfig.get().mcp?.oauthMax ?? rateLimitsConfig.defaults.mcp.oauthMax,
  keyGenerator: (req) => rateLimitKey(req),
  standardHeaders: true,
  legacyHeaders: false,
  // RFC 6749 §5.2-shaped body: an OAuth client that gets a bare {error:"..."}
  // string reports "broken server" rather than surfacing the real reason.
  handler: (req, res) => {
    logAudit(req, 'system.rate_limit_exceeded', {}, {
      limiter: 'mcp_oauth',
      limit: rateLimitsConfig.get().mcp?.oauthMax ?? rateLimitsConfig.defaults.mcp.oauthMax,
    });
    res.status(429).json({
      error: 'temporarily_unavailable',
      error_description: 'Too many OAuth requests from this address; try again in a few minutes.',
    });
  },
});
const { rememberKey } = require('../services/addOnTraffic');
const eventBus = require('../services/eventBus');
const { issueIdToken, publicKeys } = require('../services/idToken');
const {
  CLIENT_AUTH_METHODS, ADDON_CONSENT_PATH, issuer, isAddOnId, clientTerms, isAddOnClosedTo, memberOfGrant, scopesLeft, connectionFilter, verifyPkce,
  isAllowedRedirectUri, redirectUriRegistered, parseClientBasicAuth, rotateCredentials, connectionOfRefreshToken, tokenResponse,
} = require('../services/mcpOAuth');

// The OAuth 2.1 authorization server (docs/mcp-oauth.md): the MCP connector's,
// and an add-on's when the client's row says so.
// Mounted at /api/mcp/oauth. Endpoints:
//   POST /register   RFC 7591 Dynamic Client Registration (public, rate-limited)
//   GET  /authorize  validate the request, then bounce the browser to the
//                    frontend consent page (the interactive step): one for AI
//                    connections, another for add-ons
//   POST /approve    the logged-in user's consent → mints a single-use code
//   POST /token      code→token exchange + refresh-token rotation
//   POST /revoke     RFC 7009 token revocation
//
// The issued access token is a scoped, EXPIRING cel_ ApiToken (origin:'oauth'),
// so bearer auth and instant revoke treat it as any other token. What it is
// for, the MCP endpoint or the REST API, is decided by the client's own row
// (clientTerms in services/mcpOAuth), never by the request or the browser, and
// enforced by middleware/apiTokenAuth.js on every call. A member's add-ons are
// listed and removed at /api/add-ons/connected (services/addOnConnections), AI
// connections among the other tokens at /api/tokens.

// /token and /revoke are application/x-www-form-urlencoded (RFC 6749 §4.1.3 /
// RFC 7009). The global express.json() skips those content-types, so add a
// urlencoded parser here; /register (json) is already parsed globally.
router.use(express.urlencoded({ extended: false }));

// Registration is anonymous and a client is kept for 30 days, so what one
// registration may store is bounded three ways: the count, each URI's length
// (2048, the bound accountOps applies to URLs) and the sum of the lengths.
// The count leaves room for real clients: Gemini's custom connector registers
// six callbacks (production, sandbox and test hosts, each with /r/ and /a/).
// The sum keeps the stored worst case at five full-length URIs.
const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI_LEN = 2048;
const MAX_REDIRECT_URIS_TOTAL_LEN = 5 * MAX_REDIRECT_URI_LEN;
// AI connections (Claude + ChatGPT + Desktop + …), one key each. Generous, but
// bounded. Add-ons have limits of their own (services/addOnConnections), so
// neither kind can lock the other out.
const MAX_OAUTH_CONNECTIONS_PER_USER = 20;
// The longest address of the add-on page. It is answered in a header, and nginx
// gives all headers of an answer 4 KB together, of which the others take more
// than 1 KB: a longer one is a 502. The login
// brings a signed-out member back to any address of this length (MAX_LENGTH in
// frontend/src/utils/postLoginRedirect.js).
const MAX_ADDON_PAGE_ADDRESS = 2500;
// A refresh token that was just rotated away is honoured once more for this
// long after the rotation (OAUTH_REFRESH_GRACE_S seconds; 0 = never). A
// client whose rotation response was lost in transit, or a second process of
// the same client started from the same stored token, retries with the spent
// token. Outside the window that is still reuse and still revokes the
// connection (OAuth 2.1 security BCP §4.14.2). Inside it the connection
// rotates again from where it is: the retrying client gets a working pair,
// and the successor it never received becomes the spent one — so if that
// successor is ever presented later, outside the window, reuse detection
// still fires and the connection dies as it would have under strict
// rotation. What the window gives up: a thief who replays a spent token
// within a minute of the owner's rotation holds a live pair until the
// owner's next refresh trips detection.
// A connector that never re-authorizes on invalid_grant replays a revoked
// token indefinitely, so a lost rotation response must not end its connection.
// An empty value means "unset" (compose forwards knobs as ${X:-}), only an
// explicit 0 is strict.
const REFRESH_REUSE_GRACE_MS = (process.env.OAUTH_REFRESH_GRACE_S === undefined || process.env.OAUTH_REFRESH_GRACE_S === ''
  ? 60
  : Math.max(0, parseInt(process.env.OAUTH_REFRESH_GRACE_S, 10) || 0)) * 1000;

// ── error helpers (RFC 6749 §5.2) ────────────────────────────────────────────
function oauthError(res, status, error, description) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json({ error, error_description: description });
}
// A client that tried the Authorization header and failed is answered 401
// with a challenge for the scheme it used (RFC 6749 §5.2).
const BASIC_CHALLENGE = 'Basic realm="Cellarion"';
function invalidClient(res, viaHeader) {
  if (viaHeader) res.setHeader('WWW-Authenticate', BASIC_CHALLENGE);
  return oauthError(res, 401, 'invalid_client', 'client authentication failed');
}
// Errors that happen AFTER redirect_uri is validated go back to the client as
// query params on the redirect (RFC 6749 §4.1.2.1), preserving state.
function redirectError(res, redirectUri, error, description, { state, client }) {
  const u = new URL(redirectUri);
  u.searchParams.set('error', error);
  if (description) u.searchParams.set('error_description', description);
  if (state) u.searchParams.set('state', state);
  sayWhoAnswers(u, client);
  return res.redirect(302, u.toString());
}
// Which server answers (RFC 9207), for an app that members can point at a server of
// their own. Only to add-ons: some assistants do not expect it.
function sayWhoAnswers(address, client) {
  if (clientTerms(client).audience) address.searchParams.set('iss', issuer());
}
// A member who pressed Connect in an add-on is looking at the answer of
// /authorize, so it refuses an add-on on a page of the app and not with JSON.
// `reason` is one of our own words. Nothing from the request goes into the
// address, and the browser is never sent to the address in the request: it is
// not trusted here.
function addOnErrorPage(res, reason) {
  return res.redirect(302, `${issuer()}${ADDON_CONSENT_PATH}?error=${reason}`);
}
// What that page reads from its address (frontend pages/ConnectAddOn.js).
const ADDON_PAGE_PARAMETERS = ['client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'scope', 'state', 'nonce', 'resource'];
/**
 * Where a request with the id of an add-on goes while add-ons are not open to
 * everybody: to our own page, as it came. /authorize knows no member, and the
 * feature may be the super admin's alone, who is often not signed in yet in the
 * browser an app opens. The page signs its reader in and asks GET
 * /api/add-ons/consent, which knows them: everybody else is told there that the
 * link leads to no add-on. Nothing is looked up here, so neither this answer nor
 * the time it takes says whether the feature is off or only theirs, or whether
 * there is an add-on with that id.
 */
function sendUnread(res, query) {
  const page = new URL(`${issuer()}${ADDON_CONSENT_PATH}`);
  for (const name of ADDON_PAGE_PARAMETERS) {
    if (typeof query[name] === 'string') page.searchParams.set(name, query[name]);
  }
  const address = page.toString();
  return address.length > MAX_ADDON_PAGE_ADDRESS ? addOnErrorPage(res, 'request_too_long') : res.redirect(302, address);
}

// ── POST /register — Dynamic Client Registration (RFC 7591) ──────────────────
router.post('/register', registerLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const redirectUris = body.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {
      return oauthError(res, 400, 'invalid_redirect_uri', `redirect_uris must be a non-empty array of at most ${MAX_REDIRECT_URIS} URLs`);
    }
    if (!redirectUris.every((u) => typeof u === 'string' && u.length <= MAX_REDIRECT_URI_LEN)) {
      return oauthError(res, 400, 'invalid_redirect_uri', `each redirect_uri must be a string of at most ${MAX_REDIRECT_URI_LEN} characters`);
    }
    if (redirectUris.reduce((sum, u) => sum + u.length, 0) > MAX_REDIRECT_URIS_TOTAL_LEN) {
      return oauthError(res, 400, 'invalid_redirect_uri', `redirect_uris may hold at most ${MAX_REDIRECT_URIS_TOTAL_LEN} characters in all`);
    }
    if (!redirectUris.every(isAllowedRedirectUri)) {
      return oauthError(res, 400, 'invalid_redirect_uri', 'redirect_uris must all be https, or http on a loopback host');
    }
    // Only the methods the token endpoint implements and the AS metadata
    // advertises. Either secret method makes a confidential client, issued a
    // secret below. Absent stays 'none' (a public client) rather than RFC 7591
    // §2's default client_secret_basic: a client that names no method and then
    // sends no secret must still get its token.
    const authMethod = body.token_endpoint_auth_method || 'none';
    if (!CLIENT_AUTH_METHODS.includes(authMethod)) {
      return oauthError(res, 400, 'invalid_client_metadata',
        `token_endpoint_auth_method must be one of ${CLIENT_AUTH_METHODS.map((m) => `"${m}"`).join(', ')}`);
    }

    const clientId = OAuthClient.generateClientId();
    let rawSecret = null;
    let clientSecretHash = null;
    if (authMethod !== 'none') {
      rawSecret = OAuthClient.generateClientSecret();
      clientSecretHash = OAuthClient.hashSecret(rawSecret);
    }

    // Our own app is an add-on and never an AI client: one that calls itself that
    // is told to the member without a name. Any other name is the client's word,
    // also one with "Cellarion" in it: assistants add the name of the server.
    const name = typeof body.client_name === 'string' ? body.client_name.slice(0, 200) : null;
    // A fixed list of fields, never a spread of the body: this request is
    // anonymous, and `audience` and `scopes` would make the row an add-on's.
    const client = await OAuthClient.create({
      clientId,
      clientName: name && !readsAsOurApp(name) ? name : null,
      redirectUris,
      tokenEndpointAuthMethod: authMethod,
      clientSecretHash,
      grantTypes: ['authorization_code', 'refresh_token'],
      responseTypes: ['code'],
      softwareId: typeof body.software_id === 'string' ? body.software_id.slice(0, 200) : null,
      softwareVersion: typeof body.software_version === 'string' ? body.software_version.slice(0, 50) : null,
      // Auto-reap if it never completes a token exchange. Cleared on
      // first use below, so a real connector persists.
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });

    logAudit(req, 'oauth.client_registered', { type: 'oauthClient', id: client._id }, { clientName: client.clientName });

    res.setHeader('Cache-Control', 'no-store');
    return res.status(201).json({
      client_id: clientId,
      client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
      redirect_uris: redirectUris,
      token_endpoint_auth_method: authMethod,
      grant_types: client.grantTypes,
      response_types: client.responseTypes,
      client_name: client.clientName || undefined,
      ...(rawSecret ? { client_secret: rawSecret, client_secret_expires_at: 0 } : {}),
    });
  } catch (err) {
    console.error('DCR register error:', err);
    return oauthError(res, 500, 'server_error', 'registration failed');
  }
});

// ── GET /authorize — validate, then hand off to the frontend consent page ────
router.get('/authorize', oauthLimiter, async (req, res) => {
  try {
    const { client_id, redirect_uri, response_type, code_challenge, code_challenge_method, scope, state, nonce, resource, prompt } = req.query;

    // Client + redirect_uri are validated FIRST and pre-redirect: an unknown
    // client or unregistered redirect_uri must never be redirected to (open-
    // redirect / code-leak guard) — these fail with a plain 400, or on our own
    // page for an add-on.
    if (!client_id || typeof client_id !== 'string') return oauthError(res, 400, 'invalid_request', 'client_id is required');
    if (isAddOnId(client_id) && !isOpen('addOns')) return sendUnread(res, req.query);
    const client = await OAuthClient.findOne({ clientId: client_id });
    if (!client || await isAddOnClosedTo(client, null)) {
      if (isAddOnId(client_id)) return addOnErrorPage(res, 'invalid_client');
      return oauthError(res, 400, 'invalid_client', 'unknown client_id');
    }
    if (!redirect_uri || !redirectUriRegistered(client, redirect_uri)) {
      if (isAddOnId(client_id)) return addOnErrorPage(res, 'redirect_uri');
      return oauthError(res, 400, 'invalid_request', 'redirect_uri does not match a registered URI');
    }

    // From here the redirect_uri is trusted, so protocol errors go back to it.
    const goBack = (error, description) => redirectError(res, redirect_uri, error, description, { state, client });
    if (response_type !== 'code') return goBack('unsupported_response_type', 'only response_type=code is supported');
    if (!code_challenge || code_challenge_method !== 'S256') {
      return goBack('invalid_request', 'PKCE code_challenge with method S256 is required');
    }
    const terms = clientTerms(client);
    if (resource && resource !== terms.resource) return goBack('invalid_target', `resource must be ${terms.resourceName}`);
    // A library that asks for an answer without a page (OpenID Connect): the member has to press Allow.
    if (terms.audience && prompt === 'none') return goBack('interaction_required', 'the member has to allow it');

    // Hand off to the frontend consent screen, carrying the (validated) request.
    // The user authenticates there (they have their session) and approves; the
    // frontend POSTs back to /approve, which re-validates everything server-side.
    const consent = new URL(`${issuer()}${terms.consentPath}`);
    consent.searchParams.set('client_id', client_id);
    consent.searchParams.set('redirect_uri', redirect_uri);
    consent.searchParams.set('code_challenge', code_challenge);
    consent.searchParams.set('code_challenge_method', 'S256');
    consent.searchParams.set('scope', typeof scope === 'string' ? scope : '');
    if (state) consent.searchParams.set('state', state);
    if (terms.audience && typeof nonce === 'string' && nonce) consent.searchParams.set('nonce', nonce);
    if (resource) consent.searchParams.set('resource', resource);
    // No name: anybody can write an address. The page asks the server who is
    // asking (GET /consent below, for an add-on GET /api/add-ons/consent).
    const page = consent.toString();
    // Not back to the add-on: that address would carry the same long `state`.
    if (terms.audience && page.length > MAX_ADDON_PAGE_ADDRESS) return addOnErrorPage(res, 'request_too_long');
    return res.redirect(302, page);
  } catch (err) {
    console.error('OAuth authorize error:', err);
    return oauthError(res, 500, 'server_error', 'authorization failed');
  }
});

/**
 * The user's scope CHOICE, for /approve: { scopes } or { error }. The consent
 * page may NARROW the client's requested scopes ("connect read-only" is a
 * promise the launch post makes, and the consent moment is where it belongs).
 * Rules: the choice must be a subset of what the client requested (offered =
 * requested ∩ grantable), and the floor must be in it: 'read' for an assistant —
 * every flow starts with lookups, so a read-less grant would just be a broken
 * connector — and 'identity' for an add-on. No choice (older consent pages,
 * direct API callers) → the full intersection, for an assistant only. An
 * add-on's consent is always an explicit list: a page that does not show its
 * rights must not be able to grant them.
 */
function chosenScopes(terms, offered, chosen) {
  if (chosen === undefined && !terms.audience) return { scopes: offered };
  if (!Array.isArray(chosen) || chosen.length === 0 || chosen.some((s) => typeof s !== 'string')) {
    return { error: 'scopes must be a non-empty array of scope strings' };
  }
  const invalid = chosen.filter((s) => !offered.includes(s));
  if (invalid.length) return { error: `scopes not requested by the client: ${invalid.join(', ')}` };
  if (!chosen.includes(terms.floor)) return { error: `the ${terms.floor} scope is required` };
  return { scopes: offered.filter((s) => chosen.includes(s)) }; // canonical order, deduped
}

/** For the code of an add-on: whether its library asks for an ID token (OpenID Connect), and the word that has to stand in it. */
function idTokenWish({ scope, nonce }) {
  if (!String(scope || '').split(/\s+/).includes('openid')) return {};
  return { openId: true, ...(typeof nonce === 'string' && nonce ? { nonce: nonce.slice(0, MAX_ADDON_PAGE_ADDRESS) } : {}) };
}

/**
 * What an Allow takes for an add-on, before its code is made: { consent,
 * declined }, the receipt for the code row and the rights the member left out,
 * or { refusal: { status, body } }. `version` is the one the page got with the
 * add-on's description (GET /api/add-ons/consent), so the receipt is what the
 * member read.
 */
async function allowAddOn(userId, client, { offered, choice, version }) {
  const refused = (status, body) => ({ refusal: { status, body } });
  // Before the choice is judged: a right the builder took off while the page was
  // open makes the choice invalid, and only `addon_changed` tells the page to
  // show the add-on again.
  const record = await consentRecord(client, choice.scopes || [], version);
  if (record.error === 'unknown') return refused(400, errorBody('addon_link_invalid'));
  if (record.error) return refused(409, errorBody('addon_changed'));
  if (choice.error) return refused(400, { error: choice.error });
  // The page shows these without a box to tick, so an answer that lacks one is not the page's.
  if (offered.some((right) => record.needs.includes(right) && !choice.scopes.includes(right))) return refused(400, errorBody('addon_rights_required'));

  const blocked = await whyBlocked(userId, client);
  if (blocked) return refused(409, blocked);

  // A right that was offered and left out is a right taken back, also from what
  // the member allowed on their other devices.
  const declined = offered.filter((right) => !choice.scopes.includes(right));
  if (declined.length) await takeBack(userId, client, declined);
  return { consent: record.consent, declined };
}

// ── GET /keys — the public keys of the ID tokens (OpenID Connect) ────────────
// Never from a cache: a library that meets a new key asks here at once.
router.get('/keys', oauthLimiter, asyncHandler(async (req, res, next) => {
  if (!isOpen('addOns')) return next();
  res.set({ 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' }).json(await publicKeys());
}));

// ── GET /consent?client_id= → { name } — who is asking ──────────────────────
// What the connect page (pages/ConnectAiAuthorize) shows of an AI client: the
// name it registered with, or null when it gave none that can be shown. An add-on
// is described by GET /api/add-ons/consent, so here it is as unknown as any other id.
router.get('/consent', oauthLimiter, requireAuth, requireNonDemo, asyncHandler(async (req, res) => {
  const client = await OAuthClient.findOne({ clientId: coerceStringQuery(req.query.client_id) }).lean();
  if (!client || clientTerms(client).audience) return res.status(404).json({ error: 'unknown client' });
  res.set('Cache-Control', 'no-store').json({ name: client.clientName || null });
}));

/**
 * Whether a session was issued before a password change that ended every connection. It
 * lives on for some minutes and must not make a new one. The page renews its token and
 * asks again; whoever only has the old token cannot. A token says the second it was
 * issued in, so one of the same second counts as before.
 */
async function isFromBeforeTheEnd({ id, issuedAt }) {
  const account = await User.findById(id).select('connectionsEndedAt').lean();
  return !!account?.connectionsEndedAt && !(issuedAt * 1000 >= account.connectionsEndedAt.getTime());
}

// ── POST /approve — the logged-in user's consent decision ────────────────────
// JWT-only (requireAuth + requireNonDemo): the consenting party is a real
// logged-in user, never a cel_ token or a demo account. Re-validates the whole
// request against the DB — the browser round-trip through the consent page is
// UX, not trust.
router.post('/approve', oauthLimiter, requireAuth, requireNonDemo, async (req, res) => {
  try {
    const { client_id, redirect_uri, code_challenge, code_challenge_method, scope, state, resource, approved } = req.body || {};

    if (await isFromBeforeTheEnd(req.user)) return res.status(401).json({ error: 'Token expired' });

    // typeof guard before the query: this body is JSON, so an object value
    // (`{"$ne":null}`) would otherwise reach Mongo as an operator. Same guard as
    // /authorize and /token.
    if (typeof client_id !== 'string') return res.status(400).json({ error: 'unknown client' });
    const client = await OAuthClient.findOne({ clientId: client_id });
    // An add-on can go, and its return addresses can change, while its page is
    // open: that page needs a reason it can show, for a No as well.
    const refuse = (error) => res.status(400).json(isAddOnId(client_id) ? errorBody('addon_link_invalid') : { error });
    if (!client || await isAddOnClosedTo(client, req.user.id)) return refuse('unknown client');
    if (typeof redirect_uri !== 'string') return res.status(400).json({ error: 'redirect_uri does not match a registered URI' });
    if (!redirect_uri || !redirectUriRegistered(client, redirect_uri)) {
      return refuse('redirect_uri does not match a registered URI');
    }

    // Denied → bounce back to the client with an error (no code minted).
    if (approved !== true) {
      const u = new URL(redirect_uri);
      u.searchParams.set('error', 'access_denied');
      if (state) u.searchParams.set('state', state);
      sayWhoAnswers(u, client);
      return res.json({ redirect: u.toString() });
    }

    if (!code_challenge || code_challenge_method !== 'S256') {
      return res.status(400).json({ error: 'PKCE S256 challenge required' });
    }
    const terms = clientTerms(client);
    if (resource && resource !== terms.resource) {
      return res.status(400).json({ error: 'invalid resource' });
    }

    const offered = terms.offered(scope);
    const choice = chosenScopes(terms, offered, req.body.scopes);
    const addOn = terms.audience ? await allowAddOn(req.user.id, client, { offered, choice, version: req.body.version }) : null;
    if (addOn?.refusal) return res.status(addOn.refusal.status).json(addOn.refusal.body);
    if (choice.error) return res.status(400).json({ error: choice.error });
    const { scopes } = choice;

    const rawCode = OAuthAuthCode.generateCode();
    const code = await OAuthAuthCode.create({
      codeHash: OAuthAuthCode.hashCode(rawCode),
      clientId: client_id,
      user: req.user.id,
      redirectUri: redirect_uri,
      codeChallenge: code_challenge,
      codeChallengeMethod: 'S256',
      scopes,
      resource: resource || terms.resource,
      ...(addOn ? { consent: addOn.consent, ...idTokenWish(req.body) } : {}),
      expiresAt: new Date(Date.now() + OAuthAuthCode.AUTH_CODE_TTL_MS),
    });
    // Once more: a password change that came while this ran has deleted the codes before this one.
    if (await isFromBeforeTheEnd(req.user)) {
      await OAuthAuthCode.deleteOne({ _id: code._id });
      return res.status(401).json({ error: 'Token expired' });
    }

    logAudit(req, 'oauth.consent_granted', { type: 'user', id: req.user.id }, {
      clientId: client_id, scopes, ...(addOn ? { name: addOn.consent.name, declined: addOn.declined } : {}),
    });

    const u = new URL(redirect_uri);
    u.searchParams.set('code', rawCode);
    if (state) u.searchParams.set('state', state);
    sayWhoAnswers(u, client);
    return res.json({ redirect: u.toString() });
  } catch (err) {
    console.error('OAuth approve error:', err);
    return res.status(500).json({ error: 'consent failed' });
  }
});

/**
 * Whether a client may keep the key /token has just stored for it. While that
 * request runs, after the keys were looked up, a password change can end every
 * connection (the code is gone), the builder can remove the add-on
 * (the client's row is gone, services/addOnOps), and the member can remove it or
 * untick a right (their code is gone, or has fewer scopes,
 * services/addOnConnections).
 */
async function stillConnecting(client, codeDoc) {
  const rows = await Promise.all([
    OAuthClient.exists({ _id: client._id }),
    OAuthAuthCode.exists({ _id: codeDoc._id, scopes: [...codeDoc.scopes] }),
  ]);
  return rows.every(Boolean);
}

/** The live connection with this id, when it is this client's. */
const liveConnection = (id, client) => (id ? ApiToken.findOne({ _id: id, oauthClientId: client.clientId, origin: 'oauth', revokedAt: null }) : null);

/**
 * Authenticate the client at the token/revoke endpoints (RFC 6749 §2.3.1).
 * The client id comes from an `Authorization: Basic` header or the body; when
 * both carry one they must agree. A public client ('none') presents only its
 * id. A confidential client also presents its secret, in the header or the
 * body, whichever secret method it registered: RFC 6749 lets the server accept
 * both, the secret is the same either way, and a client that registered one
 * method and sends the other is not left without a token. A header secret and
 * a body secret that differ are refused.
 *
 * Returns { client, viaHeader }: client is the OAuthClient doc, or null (the
 * caller answers invalid_client); viaHeader says the client tried the
 * Authorization header, which makes that refusal carry a challenge.
 */
async function authenticateClient(req) {
  const basic = parseClientBasicAuth(req.get('authorization'));
  const viaHeader = basic !== null;
  const refused = { client: null, viaHeader };
  if (basic?.malformed) return refused;

  // A JSON body can carry an object here (app.js parses JSON on this prefix).
  const { client_id: bodyId, client_secret: bodySecret } = req.body || {};
  if ((bodyId !== undefined && typeof bodyId !== 'string')
    || (bodySecret !== undefined && typeof bodySecret !== 'string')) return refused;

  if (basic && bodyId && bodyId !== basic.clientId) return refused;
  const clientId = basic ? basic.clientId : bodyId;
  // Only a non-empty string reaches the query, never an operator object.
  if (typeof clientId !== 'string' || !clientId) return refused;
  const headerSecret = basic ? basic.clientSecret : '';
  if (headerSecret && bodySecret && headerSecret !== bodySecret) return refused;
  const secret = headerSecret || bodySecret || '';

  const client = await OAuthClient.findOne({ clientId });
  if (!client) return refused;
  if (client.tokenEndpointAuthMethod === 'none') return { client, viaHeader }; // public — client_id is enough
  if (!secret || !client.clientSecretHash) return refused;
  // Constant-time compare, same as verifyPkce. (Both sides are SHA-256 hex, so
  // a timing leak would only be over the hash — but keep one habit for every
  // credential comparison rather than reasoning about which ones are safe.)
  const a = Buffer.from(OAuthClient.hashSecret(secret));
  const b = Buffer.from(client.clientSecretHash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return refused;
  return { client, viaHeader };
}

// ── POST /token — code exchange + refresh rotation ───────────────────────────
router.post('/token', oauthLimiter, async (req, res) => {
  // Every refusal is logged — client, grant and reason, never a token value —
  // so a connector looping on a dead refresh token is visible. Request strings
  // ride as log ARGUMENTS, never inside the format string.
  const grantType = typeof req.body?.grant_type === 'string' ? req.body.grant_type : undefined;
  // Whether the client sent its credentials in the Authorization header. The
  // log records that it did, never the header or the secret in it.
  let viaHeader = false;
  const logRefusal = (client, status, error) => {
    console.warn('[oauth] token request refused', {
      status,
      error,
      grant: grantType ? grantType.slice(0, 40) : null,
      client: client?.clientName || client?.clientId || null,
      basicAuth: viaHeader,
      userAgent: String(req.get('user-agent') || '').slice(0, 80),
    });
  };
  const refuse = (client, status, error, description) => {
    logRefusal(client, status, error);
    return oauthError(res, status, error, description);
  };
  try {
    const auth = await authenticateClient(req);
    viaHeader = auth.viaHeader;
    const { client } = auth;
    // Asked here and not in authenticateClient, which /revoke shares. An add-on that
    // Cellarion has stopped gets the answer of one that is closed: its app keeps its
    // keys, and works again when the add-on does.
    if (!client || client.stopped || await isAddOnClosedTo(client, () => memberOfGrant(client, req.body))) {
      logRefusal(client, 401, 'invalid_client');
      return invalidClient(res, viaHeader);
    }

    if (grantType === 'authorization_code') {
      const since = new Date();
      const { code, code_verifier, redirect_uri, resource } = req.body;
      // typeof, not truthiness. The urlencoded parser above only ever
      // yields strings, but app.js mounts express.json() on the /api/mcp
      // PREFIX — which matches /api/mcp/oauth/* — so a caller sending
      // Content-Type: application/json can put an object here. hashCode()
      // would then throw a TypeError and the catch would answer 500 instead of
      // the RFC-shaped invalid_request. (verifyPkce already guards its own.)
      if (typeof code !== 'string' || !code || !code_verifier) {
        return refuse(client, 400, 'invalid_request', 'code and code_verifier are required');
      }

      // Single-use: atomically claim the code (consumedAt null → now). A replay
      // or a lost-response retry finds it already consumed and is rejected.
      const codeDoc = await OAuthAuthCode.findOneAndUpdate(
        { codeHash: OAuthAuthCode.hashCode(code), consumedAt: null, expiresAt: { $gt: new Date() } },
        { $set: { consumedAt: new Date() } },
        { returnDocument: 'before' }
      );
      if (!codeDoc) return refuse(client, 400, 'invalid_grant', 'authorization code is invalid, expired, or already used');
      if (codeDoc.clientId !== client.clientId) return refuse(client, 400, 'invalid_grant', 'code was issued to a different client');
      if (redirect_uri && redirect_uri !== codeDoc.redirectUri) return refuse(client, 400, 'invalid_grant', 'redirect_uri mismatch');
      if (!verifyPkce(code_verifier, codeDoc.codeChallenge)) return refuse(client, 400, 'invalid_grant', 'PKCE verification failed');
      // The key's audience comes from the client just authenticated, not from
      // the code: the code is bound to that client and a client's audience
      // cannot change, so a second copy could only disagree.
      const terms = clientTerms(client);
      if (resource && resource !== (codeDoc.resource || terms.resource)) return refuse(client, 400, 'invalid_target', 'resource mismatch');
      // An add-on can be edited between the consent and this request; the
      // client of an AI connection cannot.
      if (terms.audience && !redirectUriRegistered(client, codeDoc.redirectUri)) {
        return refuse(client, 400, 'invalid_grant', 'redirect_uri is no longer registered');
      }
      const scopes = scopesLeft(client, codeDoc.scopes);

      // Bound how many live connections of this kind one account can accrue.
      let keysEnded = 0;
      if (terms.audience) {
        // /approve told the member already, but a code waits for up to five
        // minutes and others may have connected meanwhile.
        const blocked = await whyBlocked(codeDoc.user, client);
        if (blocked) return refuse(client, 400, 'invalid_grant', blocked.error);
        keysEnded = await makeRoom(codeDoc.user, client);
      } else {
        const activeConnections = await ApiToken.countDocuments({ user: codeDoc.user, ...connectionFilter(terms.audience), revokedAt: null });
        if (activeConnections >= MAX_OAUTH_CONNECTIONS_PER_USER) {
          return refuse(client, 400, 'invalid_grant', `too many ${terms.connectionsLabel} (max ${MAX_OAUTH_CONNECTIONS_PER_USER}); revoke one in Settings`);
        }
      }

      // Before the key: without this answer the library cannot use it.
      const idToken = codeDoc.openId ? await issueIdToken(codeDoc.user, client, codeDoc.nonce) : null;
      const connection = new mongoose.Types.ObjectId();
      const cred = rotateCredentials(connection);
      const token = await ApiToken.create({
        _id: connection,
        user: codeDoc.user,
        name: terms.connectionName,
        scopes,
        origin: 'oauth',
        oauthClientId: client.clientId,
        resource: codeDoc.resource || terms.resource,
        ...(terms.audience ? { audience: terms.audience, consent: codeDoc.consent } : {}),
        ...cred.fields,
      });
      if (!(await stillConnecting(client, codeDoc))) {
        await ApiToken.updateOne({ _id: token._id }, { $set: { revokedAt: new Date() } });
        return refuse(client, 400, 'invalid_grant', 'the approval was withdrawn');
      }
      // Codes that are exchanged together have all found room above. Asked once more now that
      // the key is there; it goes without a trace, or it would keep the place it did not get.
      const full = terms.audience && await isFullFor(codeDoc.user, client, { newKey: token._id, since });
      if (full) {
        await ApiToken.deleteOne({ _id: token._id });
        return refuse(client, 400, 'invalid_grant', full.error);
      }
      if (terms.audience) rememberKey(token, client);
      // Mark used → make the client permanent (drop the never-used TTL).
      OAuthClient.updateOne({ _id: client._id }, { $set: { lastUsedAt: new Date() }, $unset: { expiresAt: '' } }).catch(() => {});
      logAudit(req, 'oauth.token_issued', { type: 'apiToken', id: token._id }, { clientId: client.clientId, scopes, ...(keysEnded ? { keysEnded } : {}) });
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ...tokenResponse(cred.raw.access, cred.raw.refresh, scopes), ...(idToken ? { id_token: idToken } : {}) });
    }

    if (grantType === 'refresh_token') {
      const { refresh_token } = req.body;
      if (typeof refresh_token !== 'string' || !refresh_token) {
        return refuse(client, 400, 'invalid_request', 'refresh_token is required');
      }
      const presented = ApiToken.hashToken(refresh_token);
      const forAddOn = !!clientTerms(client).audience;
      // Look up the connection by the CURRENT refresh hash.
      let token = await ApiToken.findOne({ refreshTokenHash: presented, origin: 'oauth', revokedAt: null });
      // Set when the presented token is the connection's just-spent one,
      // inside REFRESH_REUSE_GRACE_MS of its rotation.
      let graced = false;

      if (!token) {
        // REUSE DETECTION (OAuth 2.1 security BCP §4.14.2). The token matched no
        // live connection — but if it matches one's PREVIOUS (already-rotated)
        // refresh token, then a spent token is being replayed, which means it
        // leaked: the legitimate client would be holding the rotated successor.
        // We cannot tell thief from victim, so kill the whole connection; both
        // must re-authorize. The one exception is the grace window right after
        // a rotation (REFRESH_REUSE_GRACE_MS above): there a replay is far more
        // likely a lost response or a second process of the same client than a
        // theft, and the connection rotates on instead of dying.
        const reused = await ApiToken.findOne({
          prevRefreshTokenHash: presented, origin: 'oauth', revokedAt: null, oauthClientId: client.clientId,
        });
        const rotatedAt = reused?.refreshRotatedAt ? new Date(reused.refreshRotatedAt).getTime() : NaN;
        // An add-on on a phone loses an answer in a shop, and tries again when it is opened
        // the next day. While nobody has used the pair it was sent, nobody has it: the spent
        // token is then worth what it was before.
        const neverArrived = forAddOn && reused && !(reused.lastUsedAt && reused.lastUsedAt.getTime() > rotatedAt);
        if (reused && REFRESH_REUSE_GRACE_MS > 0 && (neverArrived || Date.now() - rotatedAt <= REFRESH_REUSE_GRACE_MS)) {
          token = reused;
          graced = true;
        } else {
          // Spent more than one rotation ago, it matches no hash, but it still names its
          // connection. (A token from before they did is only refused.)
          const stolen = reused || await liveConnection(connectionOfRefreshToken(refresh_token), client);
          if (stolen) {
            stolen.revokedAt = new Date();
            await stolen.save();
            eventBus.dropToken(stolen._id);
            logAudit(req, 'oauth.refresh_reuse_detected', { type: 'apiToken', id: stolen._id }, { clientId: client.clientId });
          }
          return refuse(client, 400, 'invalid_grant', 'refresh token is invalid or revoked');
        }
      }
      if (token.oauthClientId !== client.clientId) {
        return refuse(client, 400, 'invalid_grant', 'refresh token is invalid or revoked');
      }
      // After weeks without the add-on, somebody else may have the member's place.
      const full = forAddOn && await isFullFor(token.user, client);
      if (full) return refuse(client, 400, 'invalid_grant', full.error);

      // Rotate BOTH tokens (OAuth 2.1 §4.3.1), remembering the spent refresh
      // hash so a later replay of it is caught above, and stamping the
      // rotation time the grace window is measured from. A concurrent double-
      // refresh is guarded by pinning the old hash in the update filter — only
      // one wins, and the loser gets invalid_grant WITHOUT tripping reuse
      // detection (it already matched the current hash on the read above).
      //
      // A graced retry pins the spent hash it presented instead, and the
      // current pair — which this client never received — becomes the spent
      // one: presented later, outside the window, it trips reuse detection
      // like any replay, so the window never hides a theft for good. Two
      // graced retries racing each other: the first moves the previous hash,
      // the second misses the filter and gets invalid_grant without revoking.
      // The rotation time is NOT moved: the window is measured from the last
      // real rotation, so a spent token is never kept alive by replaying it.
      const cred = rotateCredentials(token._id);
      const rotated = await ApiToken.findOneAndUpdate(
        graced
          ? { _id: token._id, prevRefreshTokenHash: presented, revokedAt: null }
          : { _id: token._id, refreshTokenHash: token.refreshTokenHash, revokedAt: null },
        graced
          // An add-on keeps the token it has until a pair arrives: the next answer can be lost too.
          ? { $set: { ...cred.fields, ...(forAddOn ? {} : { prevRefreshTokenHash: token.refreshTokenHash }) } }
          : { $set: { ...cred.fields, prevRefreshTokenHash: token.refreshTokenHash, refreshRotatedAt: new Date() } },
        { returnDocument: 'after' }
      );
      if (!rotated) return refuse(client, 400, 'invalid_grant', 'refresh token is invalid or revoked');
      if (clientTerms(client).audience) rememberKey(rotated, client);
      logAudit(req, 'oauth.token_refreshed', { type: 'apiToken', id: token._id }, { clientId: client.clientId, ...(graced ? { graced: true } : {}) });
      res.setHeader('Cache-Control', 'no-store');
      return res.json(tokenResponse(cred.raw.access, cred.raw.refresh, scopesLeft(client, rotated.scopes)));
    }

    return refuse(client, 400, 'unsupported_grant_type', 'only authorization_code and refresh_token are supported');
  } catch (err) {
    console.error('OAuth token error:', err);
    return oauthError(res, 500, 'server_error', 'token request failed');
  }
});

// ── POST /revoke — RFC 7009 ──────────────────────────────────────────────────
router.post('/revoke', oauthLimiter, async (req, res) => {
  try {
    const { client, viaHeader } = await authenticateClient(req);
    if (!client) return invalidClient(res, viaHeader);
    const { token } = req.body;
    // typeof for the same JSON-content-type reason as /token. RFC 7009
    // §2.2 says an unknown/invalid token is still a 200, so a malformed one
    // simply falls through to the success response — never a 500.
    if (typeof token === 'string' && token) {
      // Match either an access token (tokenHash) or a refresh token
      // (refreshTokenHash), but only this client's own OAuth connections.
      const hash = ApiToken.hashToken(token);
      const doc = await ApiToken.findOne({
        oauthClientId: client.clientId,
        origin: 'oauth',
        revokedAt: null,
        $or: [{ tokenHash: hash }, { refreshTokenHash: hash }],
      });
      if (doc) {
        doc.revokedAt = new Date();
        await doc.save();
        eventBus.dropToken(doc._id);
        logAudit(req, 'oauth.token_revoked', { type: 'apiToken', id: doc._id }, { clientId: client.clientId });
      }
    }
    // RFC 7009: always 200, even for an unknown token.
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({});
  } catch (err) {
    console.error('OAuth revoke error:', err);
    return oauthError(res, 500, 'server_error', 'revocation failed');
  }
});

module.exports = router;
