const express = require('express');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const { version } = require('../../package.json');
const { requireAuth, requireNonDemo } = require('../middleware/auth');
const { requireFeatureOpen } = require('../middleware/featureOpen');
const { addOnCall } = require('../middleware/addOnKey');
const { passwordConfirmLimiter } = require('../middleware/passwordConfirmLimiter');
const liveWindowLimiter = require('../middleware/liveWindowLimiter');
const { PAGE_LIMITS } = require('../models/addOnPageSchema');
const { ADDON_LIMITS } = require('../config/addOnRights');
const { errorBody } = require('../config/errorCodes');
const rateLimitsConfig = require('../config/rateLimits');
const { logAudit } = require('../services/audit');
const { buildOpenApiDocument } = require('../openapi/document');
const { sendApiAnswer } = require('../utils/apiAnswer');
const asyncHandler = require('../utils/asyncHandler');
const { siteBaseUrl } = require('../utils/siteUrl');
const { coerceStringQuery } = require('../utils/validation');
const { registerAddOn, updateAddOn, replaceSecret, removeAddOn } = require('../services/addOnOps');
const { savePage, addPicture, askForCheck, takeBackQuestion, listForBuilder } = require('../services/addOnPage');
const { listDirectory, directoryPage } = require('../services/addOnDirectory');
const { consentView, listConnected, disconnect } = require('../services/addOnConnections');
const { describeMember, listEditableCellars } = require('../services/addOnMember');
const { changeBottle, placeBottle } = require('../services/addOnChange');
const { drinkBottle } = require('../services/addOnDrink');
const { inventoryFor, inventoryTagFor, wishlistFor } = require('../services/addOnReads');
const { tasteOf } = require('../services/addOnTaste');
const { parseInclude } = require('../services/integrationInventory');

// Add-ons, from four sides. The list everybody can look through (services/
// addOnDirectory). The add-ons a member builds: registering one and looking after it
// (services/addOnOps), its page and asking for the check (services/addOnPage). The
// add-ons a member connects to their
// account: what the approve screen shows, the list in Settings, removing one
// (services/addOnConnections; allowing one is /api/mcp/oauth/approve). And what
// a connected add-on itself asks first: whom it acts for, and which cellars it
// can add to (services/addOnMember). Each route is a thin wrapper over its
// service, which holds every rule.
//
// Those two calls are for an add-on's key alone; all other routes but the list are
// for signed-in sessions only. None of these is in the API-token allowlist
// (middleware/apiTokenAuth.js), so no token, an add-on's own key included, can
// read or change an add-on or a connection. Building and connecting are not for
// the public demo: its accounts are thrown away, and an add-on outlives the
// session that made it.
//
// Never behind middleware/idempotency: it stores the answers it repeats, and
// two of these hold a secret.

const router = express.Router();

const send = (res, result, okStatus = 200) => {
  if (!result.error) return res.status(okStatus).json(result);
  const { status, message, ...rest } = result.error;
  return res.status(status).json({ error: message, ...rest });
};

// ── Open whatever the state of the feature ──────────────────────────────────
// A member can always see what they connected, and take it back.

// GET /api/add-ons/connected → { connected }
router.get('/connected', requireAuth, asyncHandler(async (req, res) => {
  send(res, await listConnected(req.user.id));
}));

// DELETE /api/add-ons/connected/:clientId → { message }
router.delete('/connected/:clientId', requireAuth, asyncHandler(async (req, res) => {
  send(res, await disconnect({ req }, req.user.id, req.params.clientId));
}));

// ── For an add-on's key ─────────────────────────────────────────────────────

// GET /api/add-ons/me → { id, username, language, currency, ratingScale, rights }
router.get('/me', addOnCall, asyncHandler(async (req, res) => {
  const { scopes: rights, addOn: { clientId } } = req.apiToken;
  res.json(await describeMember(req.user.id, { clientId, rights }));
}));

// GET /api/add-ons/cellars → { cellars: [{ _id, name, userRole }] }
router.get('/cellars', addOnCall, asyncHandler(async (req, res) => {
  res.json(await listEditableCellars(req.user.id));
}));

// Reading is the heaviest an add-on can ask for, so it is slower than the rest: counted
// for each member and add-on, a 304 too.
const readLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: ADDON_LIMITS.readsPerWindow,
  keyGenerator: (req) => `${req.user.id}:${req.apiToken.addOn.clientId}`,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json(errorBody('addon_busy')),
});

// GET /api/add-ons/inventory?include=consumed → { schema, generatedAt, cellars, racks, wines, bottles, … }, 304 for its ETag
router.get('/inventory', addOnCall, readLimiter, asyncHandler(async (req, res) => {
  const { include, error } = parseInclude(req.query.include);
  if (error) return res.status(400).json({ error });
  // Read before the answer is built: a change that lands meanwhile moves the tag on.
  const tag = await inventoryTagFor(req, include);
  res.set('ETag', tag);
  if (req.get('If-None-Match') === tag) return res.status(304).end();
  return res.json(await inventoryFor(req, include));
}));

// GET /api/add-ons/wishlist → { total, wishes: [{ id, wine, vintage, priority, notes, shopUrl, addedAt }] }
router.get('/wishlist', addOnCall, readLimiter, asyncHandler(async (req, res) => {
  res.json(await wishlistFor(req));
}));

// GET /api/add-ons/taste → { wines, ratedWines, ratingScale, types, countries, regions, grapes, producers, style }
router.get('/taste', addOnCall, readLimiter, asyncHandler(async (req, res) => {
  res.json(await tasteOf(req.user.id));
}));

// POST /api/add-ons/bottles/:id/drink { rating?, ratingScale?, note?, drunkAt? } → { bottle }
router.post('/bottles/:id/drink', addOnCall, asyncHandler(async (req, res) => {
  sendApiAnswer(req, res, await drinkBottle(req, req.params.id, req.body || {}));
}));

// PATCH /api/add-ons/bottles/:id { vintage?, price?, notes?, … } → { bottle, changed }
router.patch('/bottles/:id', addOnCall, asyncHandler(async (req, res) => {
  sendApiAnswer(req, res, await changeBottle(req, req.params.id, req.body || {}));
}));

// PUT /api/add-ons/bottles/:id/place { cellar?, rack?, position? } → { bottle, location }
router.put('/bottles/:id/place', addOnCall, asyncHandler(async (req, res) => {
  sendApiAnswer(req, res, await placeBottle(req, req.params.id, req.body || {}));
}));

// ── Closed while the feature is off ─────────────────────────────────────────
router.use(requireFeatureOpen('addOns'));

// GET /api/add-ons/directory → { addOns }: for anybody, signed in or not
router.get('/directory', asyncHandler(async (req, res) => {
  send(res, await listDirectory());
}));

// GET /api/add-ons/directory/:slug → { addOn }
router.get('/directory/:slug', asyncHandler(async (req, res) => {
  send(res, await directoryPage(req.params.slug));
}));

router.use(requireAuth, requireNonDemo);

// The two answers that can hold a secret stay out of every cache, and so does the guide.
const noStore = (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); };

// GET /api/add-ons/guide → the API document with everything about add-ons in it. The public
// one (routes/openapi) is the same for everybody, so it has none of that while only the
// super admin has the feature, and /developers shows them this one.
router.get('/guide', noStore, (req, res) => {
  res.json(buildOpenApiDocument({ version, serverUrl: siteBaseUrl(), addOns: 'everyone' }));
});

// GET /api/add-ons/consent?client_id=&redirect_uri=&scope= → { addOn, version, rights, held, returnTo, blocked }
router.get('/consent', asyncHandler(async (req, res) => {
  send(res, await consentView(req.user.id, {
    clientId: coerceStringQuery(req.query.client_id),
    redirectUri: coerceStringQuery(req.query.redirect_uri),
    scope: coerceStringQuery(req.query.scope),
  }));
}));

// GET /api/add-ons → { addOns, max, rules: { version } }
router.get('/', asyncHandler(async (req, res) => {
  send(res, await listForBuilder(req.user.id));
}));

// POST /api/add-ons { password, acceptRules, runsOn, …fields } → 201 { addOn, clientSecret? }
router.post('/', passwordConfirmLimiter, noStore, asyncHandler(async (req, res) => {
  send(res, await registerAddOn({ req }, req.user.id, req.body || {}), 201);
}));

// PATCH /api/add-ons/:id { password, …any of the fields } → { addOn }
router.patch('/:id', passwordConfirmLimiter, asyncHandler(async (req, res) => {
  send(res, await updateAddOn({ req }, req.user.id, req.params.id, req.body || {}));
}));

// PUT /api/add-ons/:id/page { …any of about, texts, languages, platforms, isFree, getUrl, pictures } → { addOn }
router.put('/:id/page', asyncHandler(async (req, res) => {
  send(res, await savePage({ req }, req.user.id, req.params.id, req.body || {}));
}));

// A picture is held in memory until it is made anew (services/addOnPictures), so the
// file a builder sent never reaches the disk.
const { pictureMb } = PAGE_LIMITS;
const readPicture = multer({ storage: multer.memoryStorage(), limits: { fileSize: pictureMb * 1024 * 1024, files: 1, fields: 0, parts: 1 } }).single('picture');
const pictureInvalid = (res) => res.status(400).json(errorBody('addon_picture_invalid', { max: pictureMb }));
const onePicture = (req, res, next) => readPicture(req, res, (err) => (err ? pictureInvalid(res) : next()));

// What one member can put on the disk in a sitting: the window of the photo uploads.
const pictureLimiter = liveWindowLimiter({
  windowMs: () => rateLimitsConfig.get().imageUploadBurst.windowMs,
  max: () => rateLimitsConfig.get().imageUploadBurst.max,
  keyGenerator: (req) => String(req.user?.id || ''),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: 'add-on-picture', userId: req.user?.id });
    res.status(429).json({ error: 'Too many pictures. Please wait and try again later.' });
  },
});

// POST /api/add-ons/:id/pictures?kind=logo|picture, multipart field `picture` → 201 { addOn }
router.post('/:id/pictures', pictureLimiter, onePicture, asyncHandler(async (req, res) => {
  const kind = req.query.kind === 'logo' ? 'logo' : 'picture';
  if (!req.file) return pictureInvalid(res);
  return send(res, await addPicture({ req }, req.user.id, req.params.id, kind, req.file.buffer), 201);
}));

// POST /api/add-ons/:id/check → { addOn }: ask Cellarion to check it
router.post('/:id/check', asyncHandler(async (req, res) => {
  send(res, await askForCheck({ req }, req.user.id, req.params.id));
}));

// DELETE /api/add-ons/:id/check → { addOn }: take the question back
router.delete('/:id/check', asyncHandler(async (req, res) => {
  send(res, await takeBackQuestion({ req }, req.user.id, req.params.id));
}));

// POST /api/add-ons/:id/secret { password } → { addOn, clientSecret }
router.post('/:id/secret', passwordConfirmLimiter, noStore, asyncHandler(async (req, res) => {
  send(res, await replaceSecret({ req }, req.user.id, req.params.id, req.body || {}));
}));

// DELETE /api/add-ons/:id { password } → { message }
router.delete('/:id', passwordConfirmLimiter, asyncHandler(async (req, res) => {
  send(res, await removeAddOn({ req }, req.user.id, req.params.id, req.body || {}));
}));

module.exports = router;
