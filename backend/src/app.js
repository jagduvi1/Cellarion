const express = require('express');
const compression = require('compression');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const { requireAuth } = require('./middleware/auth');
const { uploadsGuard, uploadsCacheHeaders, convertedPhotoFallback, isPublicUploadRead, allowCrossOriginEmbedding } = require('./middleware/uploadsStatic');
const { thumbnailHandler } = require('./services/thumbnails');
const healthRoute = require('./routes/health');
const siteRoute = require('./routes/site');
const authRoute = require('./routes/auth');
const oauthRoute = require('./routes/oauth');
const usersRoute = require('./routes/users');
const winesRoute = require('./routes/wines');
const cellarsRoute = require('./routes/cellars');
const bottlesRoute = require('./routes/bottles');
const wineRequestsRoute = require('./routes/wineRequests');
const wineDraftsRoute = require('./routes/wineDrafts');
const adminTaxonomyRoute = require('./routes/admin/taxonomy');
const adminSearchRoute = require('./routes/admin/search');
const adminWinesRoute = require('./routes/admin/wines');
const adminWineRequestsRoute = require('./routes/admin/wineRequests');
const adminImagesRoute = require('./routes/admin/images');
const adminAuditRoute = require('./routes/admin/audit');
const adminSecurityRoute = require('./routes/admin/security');
const adminUsersRoute = require('./routes/admin/users');
const adminSettingsRoute = require('./routes/admin/settings');
const adminImportRoute = require('./routes/admin/import');
const adminCellarsRoute = require('./routes/admin/cellars');
const adminSupportTicketsRoute = require('./routes/admin/supportTickets');
const adminWineReportsRoute = require('./routes/admin/wineReports');
const adminWineProposalsRoute = require('./routes/admin/wineProposals');
const adminOwnerInquiriesRoute = require('./routes/admin/ownerInquiries');
const ownerInquiriesRoute = require('./routes/ownerInquiries');
const adminStatsRoute = require('./routes/admin/stats');
const adminMcpRoute = require('./routes/admin/mcp');
const adminBridgeRoute = require('./routes/admin/bridge');
const adminAddOnsRoute = require('./routes/admin/addOns');
const aiBudgetRoute = require('./routes/aiBudget');
const adminAiBudgetRequestsRoute = require('./routes/admin/aiBudgetRequests');
const supportRoute = require('./routes/support');
const wineReportsRoute = require('./routes/wineReports');
const importRoute = require('./routes/import');
const importReceiptRoute = require('./routes/importReceipt');
const cellarImportRoute = require('./routes/cellarImport');
const racksRoute = require('./routes/racks');
const rackLightMapRoute = require('./routes/rackLightMap');
const cellarLightsRoute = require('./routes/cellarLights');
const offlineRoute = require('./routes/offline');
const openapiRoute = require('./routes/openapi');
const inventoryRoute = require('./routes/inventory');
const cellarLayoutRoute = require('./routes/cellarLayout');
const imagesRoute = require('./routes/images');
const sommMaturityRoute = require('./routes/somm/maturity');
const sommPricesRoute  = require('./routes/somm/prices');
const sommWineProfileRoute = require('./routes/somm/wineProfile');
const sommPendingWinesRoute = require('./routes/somm/pendingWines');
const notificationsRoute = require('./routes/notifications');
const personalDataRoute = require('./routes/personalData');
const analyticsRoute = require('./routes/analytics');
const wineProposalsRoute = require('./routes/wineProposals');
const registryDataRoute = require('./routes/registryData');
const adminRegistryDataRoute = require('./routes/admin/registryData');
const statsRoute = require('./routes/stats');
const superAdminRoute = require('./routes/superadmin');
const chatRoute = require('./routes/chat');
const adminAiRoute = require('./routes/admin/ai');
const settingsRoute = require('./routes/settings');
const reviewsRoute = require('./routes/reviews');
const followsRoute = require('./routes/follows');
const discussionsRoute = require('./routes/discussions');
const forumLanguagesRoute = require('./routes/forumLanguages');
const pushSubscriptionsRoute = require('./routes/pushSubscriptions');
const blogRoute = require('./routes/blog');
const wishlistRoute = require('./routes/wishlist');
const recommendationsRoute = require('./routes/recommendations');
const journalRoute = require('./routes/journal');
const restockAlertsRoute = require('./routes/restockAlerts');
const helpRoute = require('./routes/help');
const wineListsRoute = require('./routes/wineLists');
const pickListsRoute = require('./routes/pickLists');
const wineListPublicRoute = require('./routes/wineListPublic');
const tastingsRoute = require('./routes/tastings');
const tastingGuestRoute = require('./routes/tastingGuest');
const tastingGroupsRoute = require('./routes/tastingGroups');
const tastingWriteupsRoute = require('./routes/tastingWriteups');
const sitemapRoute = require('./routes/sitemap');
const ogRoute = require('./routes/og');
const taxonomyRoute = require('./routes/taxonomy');
const exchangeRatesRoute = require('./routes/exchangeRates');
const stripeRoute = require('./routes/stripe');
const tokensRoute = require('./routes/tokens');
const addOnsRoute = require('./routes/addOns');
const bridgeKeysRoute = require('./routes/bridgeKeys');
const bridgeV1Route = require('./routes/bridgeV1');
const bridgeLocalRoute = require('./routes/bridge');
const eventsRoute = require('./routes/events');
const climateRoute = require('./routes/climate');
const lightsRoute = require('./routes/lights');
const lightsDeviceRoute = require('./routes/lightsDevice');
const mcpRoute = require('./routes/mcp');
const mcpOAuthRoute = require('./routes/mcpOAuth');
const wellKnownOAuthRoute = require('./routes/wellKnownOAuth');
const securityTxtRoute = require('./routes/securityTxt');
const rateLimitsConfig = require('./config/rateLimits');
const { logAudit, logger } = require('./services/audit');
const { errorBody } = require('./config/errorCodes');
const { trafficKey, totalPerAddOn } = require('./services/addOnTraffic');
const { drainingConnectionClose } = require('./services/shutdown');

const app = express();

// How many reverse-proxy hops sit in front of Express, i.e. how many trailing
// X-Forwarded-For entries Express may trust when resolving req.ip (the per-IP
// rate-limit + audit key when CF-Connecting-IP is absent). This MUST match the
// actual chain — trusting MORE hops than exist lets a client forge req.ip via
// a spoofed XFF prefix and get a fresh bucket on every limiter.
//   - Shipped compose (nginx → backend): 1 hop. This is the default.
//   - Hosted prod (Cloudflare → Traefik → nginx → backend): set TRUST_PROXY_HOPS=2
//     so req.ip resolves to the Cloudflare edge IP and getClientIp() can trust
//     CF-Connecting-IP. Without it, req.ip collapses to Traefik's internal IP and
//     every per-IP limiter shares one bucket. See utils/clientIp.js.
// The shipped compose hands an EMPTY TRUST_PROXY_HOPS through, and
// Number('') is 0 — `trust proxy 0` would make every per-IP limiter share one
// bucket. So empty means unset; anything that is not a whole non-negative
// number is refused loudly rather than silently becoming 0 or 1.
const rawHops = process.env.TRUST_PROXY_HOPS;
const trustProxyHops = rawHops === undefined || String(rawHops).trim() === '' ? 1 : Number(rawHops);
if (!Number.isInteger(trustProxyHops) || trustProxyHops < 0) {
  throw new Error(`TRUST_PROXY_HOPS must be a whole number of proxy hops (got "${rawHops}")`);
}
app.set('trust proxy', trustProxyHops);

// Security headers — explicit config for production SaaS
app.use(helmet({
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
  frameguard: { action: 'deny' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'none'"],
    },
  }
}));

// Middleware
// During a graceful shutdown (services/shutdown) every response closes its
// connection, so keep-alive clients reconnect to the next process.
app.use(drainingConnectionClose);
app.use(compression());
app.use(cookieParser()); // lgtm[js/missing-token-validation] — auth uses JWT Bearer tokens, not cookies; CSRF does not apply
// Stripe webhook needs the raw body for signature verification — must be before express.json()
app.use('/api/stripe/webhook', express.raw({ type: 'application/json' }));
// Routes that accept base64 images need a larger body limit
app.use('/api/images/remove-bg-preview', express.json({ limit: '5mb' }));
app.use('/api/wine-requests', express.json({ limit: '5mb' }));
app.use('/api/admin/wine-requests', express.json({ limit: '5mb' }));
// Admin → a wine's official image: image_base64 carries a whole photo, so this
// one path gets the budget of its MCP twin admin_add_registry_wine
// (mcp/tools/adminRegistry.js MAX_BASE64_CHARS, 1.5M characters, + JSON
// overhead). The rest of /api/admin/wines keeps the 10 kb default.
app.use(/^\/api\/admin\/wines\/[^/]+\/image$/, express.json({ limit: '2mb' }));
// The back-label rescue scan carries TWO frames — the back photo plus the front
// one it is filling the gaps from — so it gets double the front route's budget.
// Same 800px JPEG captures from the camera hook. Order relative to the sibling
// mount below is irrelevant: Express `use` matches whole path segments, so
// '/api/wines/scan-label' never claims '/api/wines/scan-label-back'.
app.use('/api/wines/scan-label-back', express.json({ limit: '600kb' }));
app.use('/api/wines/scan-label', express.json({ limit: '300kb' }));
app.use('/api/wines/find-or-create', express.json({ limit: '5mb' }));
// What a phone read off a label (utils/labelRanking LIMITS): 40 lines of 120
// letters pass 10 kB where a script takes three bytes for each, and one that
// is escaped takes six.
app.use('/api/wines/check', express.json({ limit: '32kb' }));
app.use('/api/wines/check-list', express.json({ limit: '128kb' }));
// A wine that is told may bring one photo of its label, a JPEG of 1280 px on the
// long side: at most 600 kB, which is 800 in base64, beside the description.
app.use('/api/wines/tell', express.json({ limit: '900kb' }));
app.use('/api/bottles/import/sessions', express.json({ limit: '5mb' }));
// /confirm posts the whole selected batch in one request (rack placement is
// coordinated batch-wide), so the limit must hold a large import — up to
// MAX_IMPORT_SIZE (2000) items with notes. 8mb leaves comfortable headroom.
app.use('/api/bottles/import', express.json({ limit: '8mb' }));
// A program's bulk add carries up to BULK_ADD_MAX (services/apiNewWines)
// bottles: that many worst-case bottles (the 10kb case below) fit in 1mb.
app.use('/api/bottles/bulk-add', express.json({ limit: '1mb' }));
// Mint-at-commit: POST /api/bottles may carry a `newWine` object (name/
// producer/taxonomy strings, all capped at 200 chars) alongside the bottle
// fields — a worst-case legitimate payload (5000-char notes + 20 grapes)
// passes the 10kb default. No images ever ride here. AFTER the /import rules
// (first express.json to parse wins), so the import limits keep applying.
app.use('/api/bottles', express.json({ limit: '64kb' }));
// A wish within the limits of its fields (2,000-character notes, a shop link,
// a described wine) passes 10 kB once its letters take two or three bytes each.
app.use('/api/wishlist', express.json({ limit: '32kb' }));
// A question to Cellar Chat brings the conversation so far: the last turns at
// 2,000 characters each and 6,000 of the wines they were about (routes/chat),
// up to three bytes a character. The page sends no more than that.
app.use('/api/chat', express.json({ limit: '256kb' }));
app.use('/api/blog/admin/posts', express.json({ limit: '2mb' }));
app.use('/api/wine-lists', express.json({ limit: '1mb' }));
// The write-up of a tasting: 4,000 characters pass the 10 kb default where a
// script takes two or three bytes for each.
app.use('/api/tastings/:id/writeup', express.json({ limit: '32kb' }));
// Pick lists: up to 500 bottle ids per request (~14 kB of JSON) — past the
// 10 kb default.
app.use('/api/pick-lists', express.json({ limit: '32kb' }));
// A rack's light map: one row for each rack row and a nudge for at most every
// place (routes/rackLightMap). Above the rack rule below: the first parser wins.
app.use('/api/racks/:id/light-map', express.json({ limit: '32kb' }));
// A cellar's light scene names up to 500 bottles (~14 kB of JSON), the rack
// search's finds (routes/cellarLights).
app.use('/api/cellars/:id/lights', express.json({ limit: '32kb' }));
// Racks: a wall's shape (up to 400 boxes), a zone's positions, and an
// arrangement (the old and the new slot of every bottle in the rack, up to
// routes/racks MAX_RACK_SLOTS of each) all pass the 10 kb default long
// before the routes' own limits.
app.use('/api/racks', express.json({ limit: '1200kb' }));
// MCP: the anonymous public surface stays tiny (no image tool) — registered
// BEFORE the personal /api/mcp rule so /api/mcp/public matches it first (the
// first express.json to parse wins). The personal endpoint allows a larger
// body for attach_bottle_image's base64 mode (MAX_BASE64_CHARS ≈ 1.5MB + JSON
// overhead); every personal MCP caller is authenticated and rate-limited.
app.use('/api/mcp/public', express.json({ limit: '10kb' }));
// The OAuth endpoints (dynamic client registration, token, revocation) carry
// small metadata bodies and are reachable ANONYMOUSLY — they must not inherit
// the 2 MB image budget below.
app.use('/api/mcp/oauth', express.json({ limit: '10kb' }));
app.use('/api/mcp', express.json({ limit: '2mb' }));
// Registry Bridge v1: a change check carries up to 5,000 wine ids (~130 kB
// of JSON); everything else on the router is small. Registered above the
// 10 kb default rule below (first express.json to parse wins).
// The same router is the Registry API for apps at /api/registry/v1 (below),
// so each rule names both addresses.
app.use(['/api/bridge/v1/wines/changes', '/api/registry/v1/wines/changes'], express.json({ limit: '256kb' }));
// A forwarded wine request may carry the requester's label photos inline —
// front and back — each up to the same 500,000-character cap a request has
// here (services/accountOps).
app.use(['/api/bridge/v1/requests', '/api/registry/v1/requests'], express.json({ limit: '1200kb' }));
// A contributed wine carries one label photo inline under the same cap, plus
// its identity and up to 30 drink windows (services/registryContributionIntake).
app.use(['/api/bridge/v1/contributions', '/api/registry/v1/contributions'], express.json({ limit: '700kb' }));
// The page of an add-on in every language (services/addOnPage): a text of 2,000
// characters and a sentence of 200 for each, up to three bytes a character.
app.use(/^\/api\/add-ons\/[^/]+\/page$/, express.json({ limit: '96kb' }));
// A climate post may carry 100 readings (routes/climate INGEST_MAX_READINGS):
// with timestamps and long channel names that passes 10 kB.
app.use('/api/climate/ingest', express.json({ limit: '32kb' }));
// A light controller's status report is a few hundred bytes (routes/lightsDevice).
app.use('/api/lights/status', express.json({ limit: '4kb' }));
// SuperAdmin → AI: a prompt save posts the whole prompt, and the longest cap
// (config/constants PROMPT_MAX_LENGTHS, in characters) passes 10 kB once
// accents and dashes take two or three bytes each.
app.use('/api/superadmin/ai', express.json({ limit: '64kb' }));
app.use(express.json({ limit: '10kb' }));
const corsOrigin = process.env.FRONTEND_URL || (process.env.NODE_ENV === 'production' ? false : 'http://localhost:3000');
if (process.env.NODE_ENV === 'production' && !process.env.FRONTEND_URL) {
  console.warn('[security] FRONTEND_URL is not set — CORS will block all cross-origin requests, AND every email unsubscribe / verification / password-reset link will point at http://localhost:3000');
}
app.use(cors({
  origin: corsOrigin,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

// Public wine list PDF — before rate limiter (has its own limiter)
app.use('/api/wine-lists/public', wineListPublicRoute);

// Tastings — before the rate limiters: a table of tasters shares one address,
// so both routers count each member and each guest instead (middleware/
// tastingLimits). A person without an account writes in the guest router, and
// may report a published write-up in the third one, which has limits by address
// of its own. All three are closed while the `tastings` flag is off.
app.use('/api/tastings', tastingsRoute);
app.use('/api/tasting-guest', tastingGuestRoute);
app.use('/api/tasting-writeups', tastingWriteupsRoute);

// Sitemap, OG & IndexNow — before rate limiter so crawlers are never blocked
app.use('/sitemap.xml', sitemapRoute);
app.use('/api/sitemap.xml', sitemapRoute);
app.use('/api/og', ogRoute);

// Where to report a security problem (RFC 9116).
app.use('/.well-known/security.txt', securityTxtRoute);

// OAuth discovery documents (RFC 8414 + RFC 9728) for the MCP connector flow.
// MUST be at the issuer origin root and never rate-limited/blocked, so they are
// mounted here alongside sitemap/OG. ⚠️ PROD nginx must proxy /.well-known/oauth-*
// to the backend — see docs/mcp-oauth.md.
app.use('/.well-known', wellKnownOAuthRoute);

// IndexNow key verification file
const indexNowKey = process.env.INDEXNOW_KEY;
if (indexNowKey) {
  app.get(`/api/${indexNowKey}.txt`, (req, res) => {
    res.type('text/plain').send(indexNowKey);
  });
}

// The Stripe webhook authenticates via signature + idempotency and is delivered
// from Stripe's small IP pool, so per-IP limiting only risks 429-ing legitimate
// billing bursts (or a dashboard "resend all"). Exempt it — same spirit as the
// sitemap/OG/public-wine-list routes that are mounted before the limiters.
const isStripeWebhook = (req) => req.originalUrl.split('?')[0] === '/api/stripe/webhook';

// The MCP endpoint is a single JSON-RPC envelope (POST-only, stateless Streamable
// HTTP). One POST may be a harmless `initialize`/`tools/list` or a `tools/call`
// that writes — the HTTP write limiter can't tell them apart, so limiting it at
// this layer would throttle the read-mostly handshake while providing no real
// write protection. Per-tool authorization (registry scope filter) and, for
// write tools, the write-safety layers govern MCP mutations instead.
//
// The MCP endpoints are ALSO exempt from the global per-IP apiLimiter: hosted
// AI connectors (claude.ai, ChatGPT) egress from a small shared IP pool, so a
// per-IP bucket here would make every hosted user share one 15-minute
// allowance — one chatty agent would starve the rest. The personal endpoint
// carries its own TWO dedicated limiters in routes/mcp.js (a high per-IP
// pre-auth flood guard + a per-USER fair-share ceiling after auth);
// /api/mcp/public keeps its own strict per-IP limiter there (60/15min, far
// below the global cap — anonymous callers have no user to key on).
//
// A JSON-RPC body may be a *batch* (array) of calls, so one HTTP request can
// fan out to many tool invocations — HTTP limiters count requests, not calls.
// That amplification is capped in mcp/server.js at TWO layers: the per-request
// tool-call budget (MAX_CALLS_PER_REQUEST) and, for MUTATING tools, a per-user
// budget sharing the SAME admin-tunable number as this writeLimiter — so an
// agent looping writes hits exactly the wall a looping REST client would.
// Revisit before AI-spending tools ship (enrichment adds cost beyond DB).
//
// The OAuth endpoints under /api/mcp/oauth/ are exempt for the SAME shared-egress
// reason. Access tokens live one hour, so every connected client refreshes at
// least hourly — and a hosted platform's entire user base does that from one
// egress IP, the same bucket-sharing as above. A user whose refresh is 429'd
// is silently disconnected mid-conversation, and the 429 body isn't
// OAuth-shaped either, so clients report it as a broken server. Registration
// and the rest of the authorization server keep their own per-IP limiters in
// routes/mcpOAuth.js (mcp.registerMax and mcp.oauthMax in config/rateLimits).
const isMcp = (req) => {
  const p = req.originalUrl.split('?')[0];
  return p === '/api/mcp' || p === '/api/mcp/' || p === '/api/mcp/public'
    || p.startsWith('/api/mcp/oauth/')
    // Registry Bridge v1 is the same shape of problem: one self-hosted
    // install is ONE address for all its users, so the per-IP budgets here
    // would throttle a household as if it were a scraper. The router carries
    // its own per-address and per-key limiters plus daily quotas
    // (routes/bridgeV1.js); an app's server is one address for all its users
    // in the same way, on the router's second address. Key MANAGEMENT
    // (/api/bridge/keys) stays under the global limiters like every other
    // logged-in route.
    || p === '/api/bridge/v1' || p.startsWith('/api/bridge/v1/')
    || p === '/api/registry/v1' || p.startsWith('/api/registry/v1/');
};

// The light-map set-up (routes/rackLightMap.js) lights one LED or one place
// for every move of its slider and every step of its walk-through: a few
// hundred requests in one sitting, and none of them stores anything. The
// probe has its own limits there, for each address and for each person; the
// guess of the rows changes nothing, a read sent as a POST like
// /analytics/query below, so it counts as a read.
const LIGHT_SET_UP = /^\/api\/racks\/[a-f0-9]{24}\/light-map\/(probe|suggest)$/;
const lightSetUpStep = (req) => {
  if (req.method !== 'POST') return null;
  const m = LIGHT_SET_UP.exec(req.originalUrl.split('?')[0]);
  return m ? m[1] : null;
};
// A cellar's light scene (routes/cellarLights.js) is sent again by the rack
// view on every change of its search or its "Color by", and stores nothing.
// Like the probe, it has its own limits there and is counted by neither of
// these.
const LIGHT_SCENE = /^\/api\/cellars\/[a-f0-9]{24}\/lights\/scene$/;
const isLightScene = (req) => req.method === 'POST' && LIGHT_SCENE.test(req.originalUrl.split('?')[0]);

// Global API rate limiter — default 200 requests per 15 min per IP (admin-configurable),
// or for each member an add-on calls for (services/addOnTraffic trafficKey).
// Reads of the public uploads mount don't count (isPublicUploadRead says why).
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: () => rateLimitsConfig.get().api.max,
  keyGenerator: trafficKey,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => isStripeWebhook(req) || isMcp(req) || isPublicUploadRead(req) || lightSetUpStep(req) === 'probe' || isLightScene(req),
  handler: (req, res) => {
    logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: 'api', limit: rateLimitsConfig.get().api.max });
    res.status(429).json({ error: 'Too many requests, please try again later' });
  }
});
app.use('/api/', apiLimiter);
// What one add-on may ask for all its members together. After the limit above, so that
// what one member is refused there does not use up what the others share. It writes no
// RateLimit headers: those a program reads are the member's.
app.use('/api/', rateLimit({
  ...totalPerAddOn,
  standardHeaders: false,
  legacyHeaders: false,
  handler: (req, res, next, { windowMs }) => {
    logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: 'addon', limit: totalPerAddOn.max });
    const seconds = Math.ceil((req.rateLimit.resetTime ? req.rateLimit.resetTime - Date.now() : windowMs) / 1000);
    res.set('Retry-After', String(Math.max(1, seconds))).status(429).json(errorBody('addon_busy'));
  },
}));

// A session probe with no refresh cookie is not a write: the app sends one on
// every cold start to learn whether a session exists, so every signed-out
// visitor and every crawler that executes the app sends one per page view.
// It cannot guess a token (there is none to guess) and answers 401 before the
// route touches anything, so it never counts here — counted, a crawler
// rendering public pages would hit the write ceiling and leave a 429 and an
// audit row per page.
const isCookielessRefresh = (req) =>
  req.method === 'POST' && req.originalUrl.split('?')[0] === '/api/auth/refresh' && !req.cookies?.refreshToken;

// An add-on that sorts a rack sends one request for each bottle. It has a limit of its own
// for a day (services/addOnUsage `changes`), and each counts as a request (apiLimiter).
const ADD_ON_CHANGE = /^\/add-ons\/bottles\/[a-f0-9]{24}(\/place)?$/i;
const isAddOnChange = (req) => ['PATCH', 'PUT'].includes(req.method) && ADD_ON_CHANGE.test(req.path);

// Stricter limiter for write operations (POST/PUT/DELETE/PATCH) — default 60 per 15 min
const writeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: () => rateLimitsConfig.get().write.max,
  keyGenerator: trafficKey,
  standardHeaders: true,
  legacyHeaders: false,
  // /api/analytics/query and /api/wines/check are READS that use POST for
  // their body: counting them here would let a dashboard's widget fan-out, or
  // an add-on's server asking about wines for all its members, burn the shared
  // write budget until real writes 429. They stay under apiLimiter like every
  // other read, and a check has a daily limit of its own (services/addOnUsage).
  skip: (req) => isStripeWebhook(req) || isMcp(req) || req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS'
    || (req.method === 'POST' && ['/analytics/query', '/wines/check', '/wines/check-list'].includes(req.path))
    || isAddOnChange(req)
    || lightSetUpStep(req) !== null || isLightScene(req)
    || isCookielessRefresh(req),
  handler: (req, res) => {
    logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: 'write', limit: rateLimitsConfig.get().write.max });
    res.status(429).json({ error: 'Too many write requests, please try again later' });
  }
});
app.use('/api/', writeLimiter);

// Serve uploaded images — no auth required (filenames are random UUIDs), but a
// label photo asks for an address made for its viewer (utils/labelPhotoAddress).
// Long cache for a file that EXISTS (setHeaders runs only on a hit); a miss
// stays no-store, so a 404 can never be cached by a CDN — see uploadsStatic.
// Card-size WebP thumbnails of processed photos, rendered on first request
// (services/thumbnails). Mounted first so a thumbnail path never reaches the
// plain static mount. A miss on a photo's pre-WebP address (x.png) is answered
// with its converted file (x.webp) — convertedPhotoFallback, after the static
// mount so it only runs on a miss. Every answer here may be embedded by
// another site (allowCrossOriginEmbedding): installs and apps show these photos.
app.use('/api/uploads', allowCrossOriginEmbedding);
app.use('/api/uploads/thumbs', thumbnailHandler);
app.use('/api/uploads', uploadsGuard, express.static('/app/uploads', { setHeaders: uploadsCacheHeaders }), convertedPhotoFallback);

// Routes
app.use('/api/health', healthRoute);
// The public API contract (openapi/document.js), for /developers and tools,
// and the Registry API's (openapi/registryDocument.js), for /developers/registry.
app.use('/api/openapi.json', openapiRoute);
app.use('/api/registry/openapi.json', openapiRoute.registryDocumentRoute);
app.use('/api/site', siteRoute);
app.use('/api/auth', authRoute);
// SSO / OAuth endpoints (Google) live under the same /api/auth prefix. Mounted
// after authRoute; their subpaths (/google, /sso/providers) don't collide with
// the password-auth routes.
app.use('/api/auth', oauthRoute);
app.use('/api/users', usersRoute);
app.use('/api/wines', winesRoute);
// Before the cellar routes: they authenticate every request they see
// (routes/cellars.js router.use).
app.use('/api/cellars/:id/lights', cellarLightsRoute);
app.use('/api/cellars', cellarsRoute);
app.use('/api/bottles', bottlesRoute);
app.use('/api/wine-requests', wineRequestsRoute);
app.use('/api/wine-drafts', wineDraftsRoute);
app.use('/api/admin/taxonomy', adminTaxonomyRoute);
app.use('/api/admin/search', adminSearchRoute);
// Owner-inquiry CREATE is somm-or-admin, so it cannot live inside the
// admin-gated wines router — mounted first on the same prefix; unmatched
// paths fall through to adminWinesRoute (the /api/auth two-router pattern).
app.use('/api/admin/wines', adminOwnerInquiriesRoute.wineInquiryRouter);
app.use('/api/admin/wines', adminWinesRoute);
app.use('/api/admin/wine-requests', adminWineRequestsRoute);
app.use('/api/admin/images', adminImagesRoute);
app.use('/api/admin/audit', adminAuditRoute);
app.use('/api/admin/security', adminSecurityRoute);
app.use('/api/admin/users', adminUsersRoute);
app.use('/api/admin/settings', adminSettingsRoute);
app.use('/api/admin/import', adminImportRoute);
app.use('/api/admin/cellars', adminCellarsRoute);
app.use('/api/admin/support-tickets', adminSupportTicketsRoute);
app.use('/api/admin/wine-reports', adminWineReportsRoute);
app.use('/api/admin/wine-proposals', adminWineProposalsRoute);
app.use('/api/admin/owner-inquiries', adminOwnerInquiriesRoute);
app.use('/api/owner-inquiries', ownerInquiriesRoute);
app.use('/api/admin/stats', adminStatsRoute);
app.use('/api/admin/mcp', adminMcpRoute);
app.use('/api/admin/bridge', adminBridgeRoute);
app.use('/api/admin/add-ons', adminAddOnsRoute);
app.use('/api/ai-budget', aiBudgetRoute);
app.use('/api/admin/ai-budget-requests', adminAiBudgetRequestsRoute);
app.use('/api/support', supportRoute);
app.use('/api/wine-reports', wineReportsRoute);
// Receipt scan first: its own multipart upload, auth and AI budget (routes/importReceipt).
app.use('/api/bottles/import/receipt', importReceiptRoute);
app.use('/api/bottles/import', importRoute);
app.use('/api/cellar-import', cellarImportRoute);
// Before the rack routes: they authenticate every request they see
// (routes/racks.js router.use).
app.use('/api/racks/:id/light-map', rackLightMapRoute);
app.use('/api/racks', racksRoute);
app.use('/api/offline', offlineRoute);
// The integrations' inventory (Home Assistant): read-only, token-reachable
// with the read scope, database reads only (docs/ha-push-events.md §4).
app.use('/api/inventory', inventoryRoute);
app.use('/api/cellar-layout', cellarLayoutRoute);
app.use('/api/images', imagesRoute);
app.use('/api/somm/maturity', sommMaturityRoute);
app.use('/api/somm/prices',  sommPricesRoute);
app.use('/api/somm/wine-profile', sommWineProfileRoute);
app.use('/api/somm/pending-wines', sommPendingWinesRoute);
app.use('/api/notifications', notificationsRoute);
app.use('/api/personal-data', personalDataRoute);
app.use('/api/wine-proposals', wineProposalsRoute);
app.use('/api/registry-data', registryDataRoute);
app.use('/api/admin/registry-data', adminRegistryDataRoute);
app.use('/api/analytics', analyticsRoute);
app.use('/api/stats', statsRoute);
app.use('/api/superadmin', superAdminRoute);
app.use('/api/chat', chatRoute);
app.use('/api/admin/ai', adminAiRoute);
app.use('/api/settings', settingsRoute);
app.use('/api/reviews', reviewsRoute);
app.use('/api/follows', followsRoute);
app.use('/api/discussions', discussionsRoute);
app.use('/api/forum-languages', forumLanguagesRoute);
app.use('/api/push-subscriptions', pushSubscriptionsRoute);
app.use('/api/blog', blogRoute);
app.use('/api/taxonomy', taxonomyRoute);
// Exchange rates for the price UI — served from the backend's daily snapshot so
// the browser never contacts the upstream provider itself.
app.use('/api/exchange-rates', exchangeRatesRoute);
app.use('/api/wishlist', wishlistRoute);
app.use('/api/recommendations', recommendationsRoute);
app.use('/api/journal', journalRoute);
// The groups people taste in. A tasting itself is mounted above the limiters.
app.use('/api/tasting-groups', tastingGroupsRoute);
app.use('/api/restock-alerts', restockAlertsRoute);
app.use('/api/help', helpRoute);
app.use('/api/wine-lists', wineListsRoute);
app.use('/api/pick-lists', pickListsRoute);
app.use('/api/stripe', stripeRoute);
app.use('/api/tokens', tokensRoute);
app.use('/api/add-ons', addOnsRoute);
app.use('/api/bridge/keys', bridgeKeysRoute);
app.use('/api/bridge/v1', bridgeV1Route);
// The Registry API for other apps: the same protocol, where an app key's
// replies carry the open layer of the Registry Data Terms.
app.use('/api/registry/v1', bridgeV1Route);
// The self-hosted side (status + adopt); mounted AFTER the two hosted-side
// routers so /keys and /v1 keep matching their own mounts first.
app.use('/api/bridge', bridgeLocalRoute);
app.use('/api/events', eventsRoute);
app.use('/api/climate', climateRoute);
// The device routes first: the signed-in routes under the same prefix
// authenticate every request they see (routes/lights.js router.use).
app.use('/api/lights', lightsDeviceRoute);
app.use('/api/lights', lightsRoute);
// OAuth 2.1 authorization server for the MCP connector (DCR + PKCE + token
// exchange). Mounted BEFORE /api/mcp so /api/mcp/oauth/* resolves here and does
// not fall through to the (exact-path) MCP endpoint router.
app.use('/api/mcp/oauth', mcpOAuthRoute);
// Model Context Protocol endpoint — lets an external AI (Claude Desktop, etc.)
// read the connected user's own cellar over a scoped `cel_` token or a JWT.
// Stateless Streamable HTTP; per-tool authorization lives in the MCP registry.
app.use('/api/mcp', mcpRoute);

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// Centralized error handler — catches errors passed via next(err)
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // Log through pino with field discipline: a raw console.error(err) would
  // dump the full error + stack — potentially carrying request PII — onto the
  // un-TTL'd stdout stream that audit.js is careful to keep PII out of. Log
  // only the method/path/status + pino's err serializer (type/message/stack),
  // never req.body/headers.
  //
  // A body that failed to parse IS the request's content (a password at
  // sign-in, a client secret or refresh token at the OAuth token endpoint, the
  // text of a label at the wine check): the body parser hands it back on the
  // error as `body`, and the parse error's message quotes a piece of it.
  // Neither is logged, nor answered: a program may log the errors it gets.
  const unparsed = Boolean(err) && err.type === 'entity.parse.failed';
  const logged = unparsed
    ? { type: err.name, parser: err.type, message: 'request body could not be parsed' }
    : err;
  logger.error({ err: logged, method: req.method, path: req.path, status: err.status || err.statusCode || 500 }, 'Unhandled request error');
  // If the response has already started (e.g. an SSE/stream route threw mid-
  // flight), we can't set a status/body — hand off to Express's default handler
  // which closes the connection.
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  // In production, never leak internal error messages to the client
  const message = process.env.NODE_ENV === 'production' && status >= 500
    ? 'Internal server error'
    : (err.message || 'Internal server error');
  res.status(status).json({ error: unparsed ? 'The request body is not valid JSON' : message });
});

module.exports = app;
