const ApiToken = require('../models/ApiToken');
const User = require('../models/User');
const { logAudit } = require('../services/audit');
const { DEPRECATED_RULES, SUNSET } = require('../config/apiDeprecations');
const { setDeprecationHeaders, recordDeprecatedUse } = require('../services/apiDeprecation');
const { markTokenDeprecatedUse } = require('../services/apiDeprecationNotices');
const { touchLastActive } = require('../services/lastActive');

const { TOKEN_PREFIX } = ApiToken;

// How often lastUsedAt is persisted per token. Keeps a polling integration
// from turning every authenticated request into a write.
const LAST_USED_THROTTLE_MS = 60 * 60 * 1000; // 1 hour

// token.used is audited once per token per UTC day — on the day's first use —
// not with every hourly lastUsedAt write: for an integration polling around
// the clock an hourly row would fill the audit log while saying nothing a
// daily one doesn't. lastUsedAt keeps its hour.
const utcDay = (d) => d.toISOString().slice(0, 10);

/**
 * Scope → route allowlist. DEFAULT-DENY: an API token is accepted ONLY on the
 * method+path combinations listed for one of its scopes; every other request
 * is rejected with 403 regardless of what middleware the route itself carries.
 *
 * This is deliberately centralized here instead of per-route requireScope()
 * calls: with scattered opt-in checks, any route that forgot the check would
 * silently accept a scoped token as full auth (e.g. a leaked "read-only" token
 * could hit DELETE /api/users/me or GET /api/users/me/export). With the
 * allowlist, new routes are unreachable by tokens until explicitly added.
 *
 * Paths are matched against the decoded path Express routes on
 * (req.baseUrl + req.path), not req.originalUrl, so query strings and
 * percent-encoding cannot influence matching.
 *
 * The public, stable contract for these routes is openapi/document.js
 * (GET /api/openapi.json, cellarion.app/developers); openapi/allowlist.test.js
 * fails when a rule here and the document disagree.
 *
 * Scopes (docs/ha-push-events.md §3; climate: docs/climate-monitoring.md;
 * lights: docs/cellar-lights.md):
 *   read    — the GETs the Home Assistant integration uses: stats, cellars,
 *             bottles, notifications, the rack list (summary form only),
 *             the SSE event stream, the inventory, and /auth/whoami
 *             (its own account id, for reauth same-account verification — id
 *             only, no PII, unlike /auth/me). Also POST /api/mcp: the Model
 *             Context Protocol endpoint, whose per-tool authorization is
 *             enforced inside the MCP registry (a read token sees read tools).
 *   consume — POST /api/bottles/:id/consume only.
 *   write   — adding bottles (POST /api/bottles and /api/bottles/bulk-add;
 *             services/apiBottleAdd) and moving one: to another cellar, into
 *             a rack slot, out of one.
 *             Every other write is an MCP write tool behind POST /api/mcp.
 *   climate — POST /api/climate/ingest only: the sensor-device credential.
 *             A leaked device token can post readings and nothing else.
 *   lights  — a light controller's credential (models/LightController):
 *             its stream, its frame and its status report
 *             (routes/lightsDevice.js), nothing else. The controller itself
 *             is managed from a signed-in session under /api/lights.
 */
const SCOPE_ALLOWLIST = {
  read: [
    // Exactly the documented reads. The other GETs under these prefixes are
    // deprecated (config/apiDeprecations: still answered, with Deprecation and
    // Sunset headers, until the sunset date).
    { method: 'GET', pattern: /^\/api\/stats\/overview$/ },
    { method: 'GET', pattern: /^\/api\/cellars$/ },
    { method: 'GET', pattern: /^\/api\/bottles$/ },
    { method: 'GET', pattern: /^\/api\/bottles\/[a-f0-9]{24}$/ },
    { method: 'GET', pattern: /^\/api\/notifications$/ },
    { method: 'GET', pattern: /^\/api\/notifications\/unread-count$/ },
    // The rack LIST only — exact-anchored, so no rack sub-route (edits,
    // arrange, the NFC lookup) is reachable with `read`; placing a bottle in a
    // slot is a `write` rule below. A token gets the light
    // summary form (layout + slot bottle ids); routes/racks.js refuses the
    // populated form to tokens, since an integration may poll it.
    { method: 'GET', pattern: /^\/api\/racks$/ },
    { method: 'GET', pattern: /^\/api\/events\/stream$/ },
    // The integrations' inventory (routes/inventory, docs/ha-push-events.md
    // §4) — exact-anchored. It returns the caller's own cellars plus the
    // cellars shared with them, exactly the offline snapshot's scope: no
    // collaborator emails, IPs or audit rows; of other people only the
    // username on a personal-data entry, as the bottle page shows it.
    // Database reads only — it can never spend AI money.
    { method: 'GET', pattern: /^\/api\/inventory$/ },
    // Exact match only — the caller's own account id (id, no PII). Anchored so
    // it can never widen to /api/auth/me or any other /api/auth/* route.
    { method: 'GET', pattern: /^\/api\/auth\/whoami$/ },
    // MCP endpoint (Model Context Protocol). A single POST envelope; which tools
    // the caller may actually invoke is enforced *inside* by the MCP registry's
    // scope filter (a read token only ever sees read/public tools), so reaching
    // this path is safe. Anchored exact — cannot widen to any other /api/mcp/*.
    // GET opens a session's standalone SSE stream (resources/subscribe pushes)
    // and DELETE terminates the session — both are no-ops without a live
    // session bound to this exact token (mcp/sessions.js identity check).
    { method: 'POST', pattern: /^\/api\/mcp$/ },
    { method: 'GET', pattern: /^\/api\/mcp$/ },
    { method: 'DELETE', pattern: /^\/api\/mcp$/ },
  ],
  consume: [
    { method: 'POST', pattern: /^\/api\/bottles\/[a-f0-9]{24}\/consume$/ },
    // MCP endpoint — a consume-scoped token may reach it; the registry's scope
    // filter decides which tools it sees (consume + public, not read/write).
    { method: 'POST', pattern: /^\/api\/mcp$/ },
    { method: 'GET', pattern: /^\/api\/mcp$/ },
    { method: 'DELETE', pattern: /^\/api\/mcp$/ },
  ],
  write: [
    // Moving a bottle: to another cellar the caller owns or edits, into a rack slot,
    // out of a rack slot. Exact-anchored, so the bulk move, the in-rack swap
    // (/slots/:position/move), disabling a slot and every other bottle or
    // rack edit stay unreachable. Each has an MCP twin a write token already
    // reaches (move_bottle, place_bottle, unplace_bottle), so these rules give
    // a token no power it lacked. Database writes only — never AI money.
    { method: 'POST', pattern: /^\/api\/bottles\/[a-f0-9]{24}\/move$/ },
    // Adding bottles, one or up to BULK_ADD_MAX in a call — exact-anchored,
    // so the bulk edits (/bulk), the import and every other POST under
    // /api/bottles stay unreachable. The MCP twins are add_bottle and
    // bulk_add. Both routes answer each bottle through services/apiBottleAdd:
    // a token's documented fields only, the wines it creates held for a
    // curator's check and capped per day, no AI money (services/apiNewWines).
    { method: 'POST', pattern: /^\/api\/bottles$/ },
    { method: 'POST', pattern: /^\/api\/bottles\/bulk-add$/ },
    { method: 'PUT', pattern: /^\/api\/racks\/[a-f0-9]{24}\/slots\/\d{1,9}$/ },
    { method: 'DELETE', pattern: /^\/api\/racks\/[a-f0-9]{24}\/slots\/\d{1,9}$/ },
    // MCP endpoint — every other write is an MCP write tool; per-tool authz
    // lives in the MCP registry.
    { method: 'POST', pattern: /^\/api\/mcp$/ },
    { method: 'GET', pattern: /^\/api\/mcp$/ },
    { method: 'DELETE', pattern: /^\/api\/mcp$/ },
  ],
  climate: [
    { method: 'POST', pattern: /^\/api\/climate\/ingest$/ },
  ],
  // Exact-anchored: a leaked controller token reads what that controller
  // shows and describes it, and can never reach a cellar.
  lights: [
    { method: 'GET', pattern: /^\/api\/lights\/stream$/ },
    { method: 'GET', pattern: /^\/api\/lights\/frame$/ },
    { method: 'POST', pattern: /^\/api\/lights\/status$/ },
  ],
};

/**
 * Endpoints under the allowed prefixes that tokens must NOT reach, checked
 * before the scope rules. The read prefixes cover the wine-data GETs the HA
 * integration uses, but four sub-paths under them carry a different class of
 * data than "the caller's wine data":
 *   - /api/cellars/:id/audit    — audit log incl. collaborator IPs and emails
 *   - /api/cellars/:id/members  — collaborator emails
 *   - /api/cellars/:id/lights   — the cellar's light controllers and what they
 *                                 show (routes/cellarLights.js): signed-in
 *                                 sessions only, while the deprecated read
 *                                 rule (config/apiDeprecations) still admits
 *                                 every GET under /api/cellars; a token
 *                                 reaches the same service through MCP
 *                                 (mcp/tools/lights.js) by its scopes
 *   - /api/bottles/import/*     — the import subsystem (a separate router
 *                                 mounted under the /api/bottles prefix)
 * When adding a new sub-route under /api/cellars or /api/bottles, ask whether
 * it returns anything beyond the caller's own wine data — if so, add it here.
 */
const TOKEN_EXCLUSIONS = [
  /^\/api\/cellars\/[^/]+\/audit(\/|$)/,
  /^\/api\/cellars\/[^/]+\/members(\/|$)/,
  /^\/api\/cellars\/[^/]+\/lights(\/|$)/,
  /^\/api\/bottles\/import(\/|$)/,
];

/** True when the bearer credential is a personal API token, not a JWT. */
function isApiTokenCredential(credential) {
  return typeof credential === 'string' && credential.startsWith(TOKEN_PREFIX);
}

/**
 * The one surface an OAuth-issued token may reach: the MCP endpoint it was
 * minted for. Exact-anchored, same shape as the allowlist patterns. All three
 * verbs of the MCP session lifecycle count as the audience (POST = requests,
 * GET = the session's standalone SSE stream, DELETE = session termination) —
 * confining to POST alone would let an OAuth connector initialize a session it
 * could then never stream from or terminate. Exported for direct unit testing.
 */
function isMcpEndpoint(method, path) {
  return (method === 'POST' || method === 'GET' || method === 'DELETE') && /^\/api\/mcp$/.test(normalizePath(path));
}

/**
 * The path as Express routes it: case-insensitively (the app keeps Express's
 * default; "case sensitive routing" is off), and with a trailing slash the
 * same route. Every rule here is written in lower case, so a path must be
 * compared in lower case too — otherwise /api/cellars/:id/Members reaches the
 * members route while the exclusion for /members never matches.
 */
function normalizePath(path) {
  const p = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  return p.toLowerCase();
}

/**
 * The one route EVERY personal token may reach regardless of scope: revoking
 * itself (DELETE /api/tokens/self — routes/tokens.js). An integration being
 * removed holds only its own bearer token; letting it end that token is
 * strictly narrowing, never widening. Exact-anchored; /api/tokens/:id and
 * the token list stay session-only.
 */
const SELF_REVOKE = { method: 'DELETE', pattern: /^\/api\/tokens\/self$/ };

/** Default-deny scope check. Exported for direct unit testing. */
function isRequestAllowed(scopes, method, path) {
  return classifyRequest(scopes, method, path) !== 'denied';
}

/**
 * 'allowed' (the allowlist), 'deprecated' (only a deprecated rule admits it:
 * answered with Deprecation and Sunset headers, config/apiDeprecations) or
 * 'denied'. Exported for direct unit testing.
 */
function classifyRequest(scopes, method, path, now = Date.now()) {
  // Express treats HEAD as GET; normalizePath matches its path rules.
  const m = method === 'HEAD' ? 'GET' : method;
  const p = normalizePath(path);
  if (m === SELF_REVOKE.method && SELF_REVOKE.pattern.test(p)) return 'allowed';
  if (TOKEN_EXCLUSIONS.some(rule => rule.test(p))) return 'denied';
  const matches = (rules) => (scopes || []).some((scope) =>
    (rules[scope] || []).some((rule) => rule.method === m && rule.pattern.test(p)));
  if (matches(SCOPE_ALLOWLIST)) return 'allowed';
  // From the sunset on, a deprecated route is just another route outside the
  // allowlist — what /developers and the Sunset header promised.
  if (now < SUNSET.getTime() && matches(DEPRECATED_RULES)) return 'deprecated';
  return 'denied';
}

/**
 * Authenticate a `cel_...` bearer credential. Called by requireAuth when the
 * credential carries the API-token prefix; sends the error response itself on
 * failure, calls next() with req.user + req.apiToken attached on success.
 */
async function authenticateApiToken(req, res, next, rawToken) {
  try {
    const tokenHash = ApiToken.hashToken(rawToken);
    const token = await ApiToken.findOne({ tokenHash, revokedAt: null });
    if (!token) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    // An OAuth access token expires (personal PATs have expiresAt === null and
    // never do). A dead access token is a 401 so the MCP client runs its
    // refresh grant — same status as a missing token; the WWW-Authenticate
    // challenge on /api/mcp tells it where to refresh.
    if (token.expiresAt && token.expiresAt.getTime() <= Date.now()) {
      return res.status(401).json({ error: 'Token expired' });
    }

    const user = await User.findById(token.user)
      .select('roles plan planExpiresAt deletionScheduledFor');
    // A token whose account is gone or pending deletion is dead — same policy
    // as refresh sessions, which are revoked when deletion is requested.
    if (!user || user.deletionScheduledFor) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    const path = (req.baseUrl || '') + (req.path || '');

    // RFC 8707 audience enforcement for OAuth connections. An `origin:'oauth'`
    // token was issued for ONE audience — the MCP endpoint (token.resource) —
    // via a consent screen that described exactly that. Its cel_ scopes would
    // otherwise also open the REST routes those scopes grant (read → GET
    // /api/stats, /api/cellars, …; consume → POST /api/bottles/:id/consume),
    // which is data the user consented to but NOT the surface they consented
    // to. Confine it to the MCP endpoint regardless of scope, so the audience
    // is real and a future entry in SCOPE_ALLOWLIST.read can never silently
    // widen what a connected AI can reach. Personal PATs are unaffected.
    if (token.origin === 'oauth' && !isMcpEndpoint(req.method, path)) {
      return res.status(403).json({ error: 'This token is only valid for the MCP endpoint' });
    }

    const verdict = classifyRequest(token.scopes, req.method, path);
    if (verdict === 'denied') {
      return res.status(403).json({ error: 'API token scope insufficient for this request' });
    }
    if (verdict === 'deprecated') {
      setDeprecationHeaders(res);
      // Counted once answered, under the route Express matched — never the
      // raw path, which the caller writes (a made-up path would be a new row).
      // And marked on the token itself, so its owner can be told
      // (services/apiDeprecationNotices). Both fire-and-forget.
      res.on('finish', () => {
        recordDeprecatedUse(req, res);
        markTokenDeprecatedUse(token, req, res);
      });
    }

    // Same effective-plan downgrade as the JWT path in requireAuth.
    const planExpired = user.planExpiresAt && Date.now() > user.planExpiresAt.getTime();
    req.user = {
      id: user._id.toString(),
      roles: user.roles && user.roles.length > 0 ? user.roles : ['user'],
      plan: planExpired ? 'free' : (user.plan || 'free'),
      planExpiresAt: user.planExpiresAt || null,
    };
    req.apiToken = { id: token._id.toString(), scopes: token.scopes };

    // Throttled usage bookkeeping — fire-and-forget, never blocks the request.
    // The daily audit is checked on its own, not only when the hour is up: a
    // token used at 23:50 and again at 00:20 must still get the new day's
    // entry when that is its only use that day.
    const now = new Date();
    const hourUp = !token.lastUsedAt || now.getTime() - token.lastUsedAt.getTime() > LAST_USED_THROTTLE_MS;
    const newDay = !token.lastUsedAt || utcDay(token.lastUsedAt) !== utcDay(now);
    if (hourUp || newDay) {
      ApiToken.updateOne({ _id: token._id }, { $set: { lastUsedAt: now } }).catch(() => {});
      // Audit the token id, never the token itself — once a day (see utcDay).
      // The same day counts as account activity: an integration at work is the
      // member using Cellarion (User.lastActiveAt).
      if (newDay) {
        logAudit(req, 'token.used', { type: 'apiToken', id: token._id }, {});
        touchLastActive(user._id, now);
      }
    }

    next();
  } catch (error) {
    console.error('API token auth error:', error);
    res.status(500).json({ error: 'Authentication failed' });
  }
}

module.exports = {
  isApiTokenCredential,
  authenticateApiToken,
  isRequestAllowed,
  classifyRequest,
  isMcpEndpoint,
  SCOPE_ALLOWLIST,
  TOKEN_EXCLUSIONS,
  LAST_USED_THROTTLE_MS,
};
