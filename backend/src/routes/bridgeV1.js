const express = require('express');
const { classificationsOut } = require('../services/classificationOps');
const { labelSweetnessOut, sweetnessStyleOut, wineDisplayName } = require('../services/sweetnessOps');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const WineDefinition = require('../models/WineDefinition');
const WineVintageProfile = require('../models/WineVintageProfile');
const RegistryDataValue = require('../models/RegistryDataValue');
const User = require('../models/User');
const searchService = require('../services/search');
const { findVisibleWine } = require('../services/wineVisibility');
const { absoluteImageUrl } = require('../services/photoState');
const { recordRead } = require('../services/registryReadTracker');
const { dataForWine, suggestValue } = require('../services/registryDataOps');
const { createFieldCorrection } = require('../services/wineProposalOps');
const { createWineRequest } = require('../services/accountOps');
const { parseContribution, fileContribution } = require('../services/registryContributionIntake');
const { linkKnownContribution } = require('../services/contributionAutolink');
const { checkContributionGate } = require('../services/contributionGate');
const asyncHandler = require('../utils/asyncHandler');
const { createNotifications } = require('../services/notifications');
const { logAudit } = require('../services/audit');
const { rateLimitKey } = require('../utils/clientIp');
const BridgeKey = require('../models/BridgeKey');
const { requireBridgeKey } = require('../middleware/bridgeKeyAuth');
const { quota, usageFor, capsNow } = require('../services/bridgeQuota');
const rateLimitsConfig = require('../config/rateLimits');
const { CURRENT_REGISTRY_TERMS_VERSION } = require('../config/legal');
const { isAppKey, photosFor, wineUrl, licenceBlock, appIdentity, appWine } = require('../services/registryAppView');
const { checkInboundImage, cleanInboundImage } = require('../services/requestPhoto');

// Registry Bridge, protocol v1 (docs/registry-bridge.md), mounted at
// /api/bridge/v1 and, for other apps, at /api/registry/v1. The KEY decides
// what a reply holds, not the path: an install key gets the wines in full; an
// app key gets the open layer of the Registry Data Terms, photos only when it
// asks, and a licence block in every reply (services/registryAppView).
// What a key holder may do with the shared registry, one wine at a time:
//   GET  /search?q=          up to 10 identities (no profiles)
//   GET  /wines/:id          one wine in full: identity, profile, windows, values
//   POST /wines/changes      which of the ids the install HOLDS changed since a time
//   POST /requests           a wine request into the hosted intake (a label photo may ride along)
//   GET  /requests?ids=      what became of the requests this install filed
//   POST /contributions      a wine the install created, with its identity, photo and
//                            drink windows, into the same intake (answered via GET /requests)
//   POST /corrections        a field-correction proposal into the admin queue
//   POST /values             a public-value suggestion into the review queue
//   GET  /me                 the key, its quotas and today's spend
// No bulk listing, no snapshot, no global change feed, no embeddings — the
// registry never leaves cellarion.app as a whole. Bridge keys are counted by
// the same distinct-wines counter as every other reader (kind 'key') and a
// canary wine fetched through a key names the key in the readers report.

const SEARCH_LIMIT = 10;                 // == USER_SEARCH_LIMIT in routes/wines.js
const CANARY_ALERT_THROTTLE_MS = 24 * 60 * 60 * 1000;
const QUERY_MIN = 2;
const QUERY_MAX = 120;
const CHANGES_MAX_IDS = 5000;
const VISIBLE = { nonWine: { $ne: true }, pendingIdentity: { $ne: true } };
// Search never returns a canary (a customer must not be able to find a wine
// that does not exist); a direct fetch still serves one — that is the path a
// copier walks, and the fetch is what gets reported.
const SEARCH_VISIBLE = { ...VISIBLE, canary: { $ne: true } };
const IDENTITY_SELECT = 'name producer slug country region appellation classification classifications labelSweetness sweetnessInName sweetnessStyle grapes type colour image imageCredit';
// Every identity read populates the same taxonomy rows.
const BRIDGE_POPULATE = ['country', 'region', 'grapes', { path: 'classifications', select: 'name kind' }, { path: 'labelSweetness', select: 'name band scale regulated -_id' }, { path: 'sweetnessStyle.term', select: 'name band scale regulated' }];

// Protocol version, negotiated by request header (`X-Cellarion-Bridge-Protocol`).
// v1 — no header, every install before label sweetness — gets the name AS THE
// LABEL READS IT (name + term, services/sweetnessOps.wineDisplayName) and no
// `labelSweetness` key: byte for byte what it always received, so its own
// keys and names never move. v2 gets the bare name and the term as its own
// field, by WORD and scale (never an id: ids differ per server).
// An app key always speaks the current protocol: there is no older app to
// keep byte for byte, and its documentation describes one shape.
const PROTOCOL = 2;
const bridgeProtocol = (req) => {
  if (isAppKey(req)) return PROTOCOL;
  const v = parseInt(String(req.get('x-cellarion-bridge-protocol') || '1'), 10);
  return Number.isInteger(v) && v >= 2 ? 2 : 1;
};
// The profile fields that are registry content. Never the hold/suspect
// bookkeeping, the model name, the input snapshot or the producer note.
const PROFILE_FIELDS = ['body', 'tannin', 'acidity', 'sweetness', 'bodyLevel', 'tanninLevel', 'acidityLevel', 'sweetnessLevel', 'flavors', 'foodPairings', 'description', 'servingTempMin', 'servingTempMax', 'needsAir', 'source', 'generatedAt', 'verifiedAt'];

// Strict: mongoose.isValidObjectId() also accepts any 12-character string, so
// a nested value could reach $in and raise a CastError 500.
const isValidId = (id) => /^[a-f0-9]{24}$/i.test(String(id));

// Pre-auth per-address limiter: bounds key guessing and probing. A
// self-hosted install is one address for all its users, so this is loose;
// the real budget is the per-key limiter after auth.
const ipLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  keyGenerator: (req) => rateLimitKey(req),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: 'bridge_ip', limit: 600 });
    res.status(429).json({ error: 'Too many bridge requests from this network — try again in a few minutes.', code: 'rate_limited' });
  },
});
// Per-key burst limiter (60 per minute by default). Tunable at
// runtime together with the daily quotas (config/rateLimits.js `bridge`
// group); read per request so a change needs no restart.
const BURST_PER_MINUTE = 60;
function burstPerMinute() {
  const v = rateLimitsConfig.get().bridge?.burstPerMinute;
  return Number.isInteger(v) && v > 0 ? v : BURST_PER_MINUTE;
}
const keyLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: () => burstPerMinute(),
  keyGenerator: (req) => (req.bridge?.key?.id ? `k:${req.bridge.key.id}` : rateLimitKey(req)),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    const limit = burstPerMinute();
    logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: 'bridge_key', limit, key: req.bridge?.key?.id });
    res.status(429).json({ error: `This bridge key made more than ${limit} requests in a minute — slow down.`, code: 'burst' });
  },
});

// Kill switch: `bridge.enabled = 0` closes the whole protocol with a clear
// 503, the lever routes/mcp.js has had since it shipped and this surface
// lacked. Read from the in-memory config, so it takes
// effect on the next request without a restart.
function bridgeOpen(req, res, next) {
  if ((rateLimitsConfig.get().bridge || {}).enabled === 0) {
    return res.status(503).json({ error: 'The Registry Bridge is closed on this instance right now.', code: 'closed' });
  }
  next();
}

router.use(bridgeOpen, ipLimiter, requireBridgeKey, keyLimiter);

function nameOf(ref) {
  if (!ref) return null;
  if (typeof ref === 'object' && ref.name) return ref.name;
  return null;
}

function identity(w, protocol = 1) {
  const term = labelSweetnessOut(w);
  return {
    id: String(w._id),
    slug: w.slug || null,
    // v2 only, like the label sweetness below, so a v1 peer keeps the wire it
    // always had: the wine's public page, the link an app shows beside it.
    ...(protocol >= 2 ? { url: wineUrl(w) } : {}),
    producer: w.producer || null,
    name: protocol >= 2 ? w.name : wineDisplayName(w),
    // v2 only, and only the shape: { name, band, scale, regulated } or null.
    // The sweetness style beside it, v2 only too: { name, band, scale,
    // regulated, source, sourceUrl } or null — descriptive, by word and
    // scale like the term, never part of the identity a copy is keyed on.
    ...(protocol >= 2 ? { labelSweetness: term, sweetnessStyle: sweetnessStyleOut(w) } : {}),
    type: w.type || null,
    // Additive (v1 clients ignore unknown keys): the colour of a sparkling,
    // dessert or fortified wine, null for the rest.
    colour: w.colour || null,
    appellation: w.appellation || null,
    classification: w.classification || null,
    // Additive: the classification as taxonomy rows [{ name, kind }].
    classifications: classificationsOut(w),
    region: nameOf(w.region),
    country: nameOf(w.country),
    grapes: Array.isArray(w.grapes) ? w.grapes.map((g) => (g && g.name) || null).filter(Boolean) : [],
    // A URL, never bytes: the picture stays under the hosted site's rules.
    image: w.image ? absoluteImageUrl(w.image) : null,
    imageCredit: w.imageCredit || null,
  };
}

function profileOf(ap) {
  if (!ap || typeof ap !== 'object') return null;
  const hasText = typeof ap.description === 'string' && ap.description.trim();
  const hasStructure = ap.body || ap.tannin || ap.acidity || ap.sweetness;
  if (!hasText && !hasStructure) return null;
  const out = {};
  for (const f of PROFILE_FIELDS) if (ap[f] !== undefined) out[f] = ap[f];
  out.source = ap.source === 'curator' ? 'curator' : 'ai';
  return out;
}

function windowOf(p) {
  const phase = (from, until) => ({ from: from ?? null, until: until ?? null });
  return {
    vintage: p.vintage,
    // NV rows hold year-OFFSETS from purchase, not calendar years.
    relative: !!p.relative,
    early: phase(p.earlyFrom, p.earlyUntil),
    peak: phase(p.peakFrom, p.peakUntil),
    late: phase(p.lateFrom, p.lateUntil),
  };
}

const CODE_STATUS = { invalid: 400, banned: 403, limit: 429, not_found: 404, conflict: 409 };
function sendResult(res, r, ok) {
  if (r && r.ok === false) {
    return res.status(CODE_STATUS[r.code] || 400).json({ error: r.message, code: r.code });
  }
  return ok(r);
}

/**
 * A canary fetched through a key: audit + tell the admins now, not tomorrow.
 *
 * The AUDIT row is written for every hit; the notification is throttled to one
 * per key per day. Canary ids are discoverable from public pages, so an
 * unthrottled notify would be a way to bury admins in their own alarm.
 */
async function reportCanaryFetch(req, wine) {
  try {
    logAudit(req, 'bridge.canary_hit', { type: 'wine', id: wine._id }, { key: req.bridge.key.id, keyName: req.bridge.key.name, instanceHost: req.bridge.key.instanceHost });
    const alerted = await BridgeKey.findOneAndUpdate(
      { _id: req.bridge.keyDoc._id, $or: [{ canaryAlertAt: null }, { canaryAlertAt: { $lt: new Date(Date.now() - CANARY_ALERT_THROTTLE_MS) } }] },
      { $set: { canaryAlertAt: new Date() } },
      { returnDocument: 'before' }
    ).select('_id').lean();
    if (!alerted) return;   // already told today; the audit row still records the hit
    const admins = await User.find({ roles: 'admin' }).select('_id').lean();
    await createNotifications(admins.map((a) => ({
      userId: a._id,
      type: 'registry_read_alert',
      title: 'Registry bridge key fetched a canary wine',
      message: `Key "${req.bridge.key.name}" (${req.bridge.key.prefix}…, ${req.bridge.key.instanceHost || 'unknown host'}) fetched a canary wine by id. That path is walked by copiers, not by add-bottle. Review the key in Admin.`,
      link: null,
    })));
  } catch (err) {
    console.error('[bridge] canary report failed:', err.message);
  }
}

// GET /v1/me
router.get('/me', async (req, res) => {
  try {
    const usage = await usageFor(req.bridge.keyDoc);
    const app = isAppKey(req);
    res.json({
      key: {
        id: req.bridge.key.id, name: req.bridge.key.name, prefix: req.bridge.key.prefix, instanceHost: req.bridge.key.instanceHost, createdAt: req.bridge.keyDoc.createdAt,
        // Additive: which kind of key this is, and an app key's website.
        kind: app ? 'app' : 'install',
        ...(app ? { appUrl: req.bridge.keyDoc.appUrl || null } : {}),
      },
      ...(app ? { licence: licenceBlock() } : {}),
      terms: { version: req.bridge.keyDoc.termsVersion, current: CURRENT_REGISTRY_TERMS_VERSION },
      quotas: capsNow(),
      burstPerMinute: burstPerMinute(),
      usage,
      // The protocol THIS reply speaks (negotiated by header, see bridgeProtocol).
      // A v1 peer gets exactly the reply it always got; a v2 peer also learns
      // every version the server accepts.
      protocol: `v${bridgeProtocol(req)}`,
      ...(bridgeProtocol(req) >= 2 ? { accepts: ['v1', `v${PROTOCOL}`] } : {}),
    });
  } catch (error) {
    console.error('Bridge /me error:', error);
    res.status(500).json({ error: 'Failed to read the key' });
  }
});

// GET /v1/search?q=  — identities only, capped like the web UI's add-bottle search.
// Validation runs BEFORE the quota is spent: with one change check a day, a
// malformed call that cost a unit would let a single typo silence the weekly
// refresh until UTC midnight.
function validSearch(req, res, next) {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < QUERY_MIN || q.length > QUERY_MAX) {
    return res.status(400).json({ error: `q must be ${QUERY_MIN}–${QUERY_MAX} characters`, code: 'invalid' });
  }
  req.bridgeQuery = q;
  next();
}

function validChanges(req, res, next) {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : null;
  if (!ids || ids.length === 0 || ids.length > CHANGES_MAX_IDS || !ids.every(isValidId)) {
    return res.status(400).json({ error: `ids must be 1–${CHANGES_MAX_IDS} wine ids`, code: 'invalid' });
  }
  const since = req.body?.since ? new Date(req.body.since) : new Date(0);
  if (Number.isNaN(since.getTime())) return res.status(400).json({ error: 'since must be an ISO date', code: 'invalid' });
  req.bridgeIds = ids;
  req.bridgeSince = since;
  next();
}

router.get('/search', validSearch, quota('searches'), async (req, res) => {
  const q = req.bridgeQuery;
  try {
    let wines = null;
    if (searchService.getIsAvailable()) {
      try {
        const { ids } = await searchService.searchTyped(q, { limit: SEARCH_LIMIT });
        const found = await WineDefinition.find({ _id: { $in: ids }, ...SEARCH_VISIBLE })
          .select(IDENTITY_SELECT).populate(BRIDGE_POPULATE).lean();
        const order = new Map(ids.map((id, i) => [String(id), i]));
        found.sort((a, b) => order.get(String(a._id)) - order.get(String(b._id)));
        wines = found;
      } catch (err) {
        console.warn('[bridge] Meilisearch query failed, falling back to MongoDB:', err.message);
      }
    }
    if (!wines) {
      wines = await WineDefinition.find({ ...SEARCH_VISIBLE, $text: { $search: q } })
        .select({ ...Object.fromEntries(IDENTITY_SELECT.split(' ').map((f) => [f, 1])), score: { $meta: 'textScore' } })
        .sort({ score: { $meta: 'textScore' } })
        .limit(SEARCH_LIMIT)
        .populate(BRIDGE_POPULATE)
        .lean();
    }
    // A search is a read of the registry too — ten identities a call, hundreds
    // of calls a day. Counting only single fetches would leave the copy
    // detector blind to this path. Detection counts on the owner.
    if (wines.length) {
      recordRead({ key: `user:${req.user.id}`, kind: 'user' }, wines.map((w) => w._id)).catch(() => {});
    }
    const protocol = bridgeProtocol(req);
    if (isAppKey(req)) {
      const photos = await photosFor(req, wines);
      return res.json({
        query: q, count: wines.length, wines: wines.map((w) => appIdentity(identity(w, protocol), w, { photos })), licence: licenceBlock(),
      });
    }
    res.json({ query: q, count: wines.length, wines: wines.map((w) => identity(w, protocol)) });
  } catch (error) {
    console.error('Bridge search error:', error);
    res.status(500).json({ error: 'Search failed' });
  }
});

// GET /v1/wines/:id — one wine in full. Counted as a distinct-wine read under
// the key, so keys sit in the same readers report as every other reader.
router.get('/wines/:id', quota('fetches'), async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid wine id', code: 'invalid' });
  try {
    const wine = await findVisibleWine(req.params.id, {
      userId: null, roles: [], lean: true, noDrafts: true,
      select: `${IDENTITY_SELECT} aiProfile canary lwin communityRating updatedAt nonWine`,
      populate: BRIDGE_POPULATE,
    });
    if (!wine || wine.nonWine) return res.status(404).json({ error: 'Wine not found', code: 'not_found' });

    // Detection counts on the OWNER: keys are re-mintable, so a per-key row
    // would let one account stay under the alert level by cycling keys. The
    // per-key row stays for attribution on the admin page.
    await recordRead({ key: `user:${req.user.id}`, kind: 'user' }, wine._id);
    recordRead({ key: `key:${req.bridge.key.id}`, kind: 'key' }, wine._id).catch(() => {});
    if (wine.canary) await reportCanaryFetch(req, wine);

    // An app key never gets drink windows, so their query is not even run.
    const app = isAppKey(req);
    const [windows, data] = await Promise.all([
      app ? [] : WineVintageProfile.find({ wineDefinition: wine._id, status: 'reviewed' })
        .select('vintage relative earlyFrom earlyUntil peakFrom peakUntil lateFrom lateUntil').lean(),
      dataForWine(String(wine._id), null, { roles: [] }).catch(() => ({ ok: false })),
    ]);
    // Published registry values only; who contributed them stays on the
    // hosted page.
    // A field whose figures exist only per vintage has a null wine-wide
    // value; dropping it would take its overrides with it.
    const values = data && data.ok
      ? data.fields.filter((f) => f.value !== null && f.value !== undefined || f.wineValue !== null && f.wineValue !== undefined || (f.overrides || []).length > 0)
        .map((f) => ({ key: f.key, value: f.value, wineValue: f.wineValue ?? null, overrides: f.overrides || [] }))
      : [];

    if (app) {
      return res.json({
        wine: appWine(identity(wine, bridgeProtocol(req)), wine, values, { photos: await photosFor(req, [wine]) }),
        licence: licenceBlock(),
      });
    }
    res.json({
      wine: {
        ...identity(wine, bridgeProtocol(req)),
        lwin: wine.lwin || null,
        communityRating: wine.communityRating ?? null,
        updatedAt: wine.updatedAt || null,
        profile: profileOf(wine.aiProfile),
        windows: windows.map(windowOf),
        values,
      },
    });
  } catch (error) {
    console.error('Bridge wine fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch the wine' });
  }
});

// Windows and values count from this date on. An install whose watermark
// is older was never told about the ones reviewed between its copy and its
// last check, and comparing them to that watermark would leave them missing
// for good. So until its watermark passes this date it is told about every
// window/value change. Its own "already have this version" skip
// (registrySyncedAt >= updatedAt) fetches only the copies actually behind,
// and a run cut short by the fetch quota keeps its watermark, so the
// catch-up resumes next week.
const ATTACHED_COUNTED_FROM = new Date('2026-10-14T00:00:00Z');

/**
 * The latest change to what a fetch carries BESIDES the wine record: its
 * reviewed drink windows and its published values. Neither touches the wine's
 * own updatedAt, so a check on that alone would miss a window reviewed after
 * an install copied the wine (it would keep "awaiting staff review" while the
 * hosted wine has its window). A row's setAt / decidedAt counts as well as its
 * updatedAt: $set updates skip the pre-save hook that stamps updatedAt.
 *
 * A window withdrawn back to pending, or a value taken down, leaves nothing
 * here to report, and the install keeps what it copied: a fetch only adds and
 * replaces (services/registryBridge applyWindows / applyValues).
 *
 * An app key never receives windows, so for it they are left out: a reviewed
 * window would otherwise show as a change it cannot see, and tell it when a
 * wine's window was reviewed.
 *
 * @param {Array} wineIds
 * @param {{ windows?: boolean }} [opts]  windows: false for an app key
 * @returns {Promise<Map<string, Date>>}
 */
async function latestAttachedChange(wineIds, { windows: withWindows = true } = {}) {
  const latest = new Map();
  if (!wineIds.length) return latest;
  const lastOf = (stamps) => ({ $max: { $max: stamps } });
  const [windows, values] = await Promise.all([
    !withWindows ? [] : WineVintageProfile.aggregate([
      { $match: { wineDefinition: { $in: wineIds }, status: 'reviewed' } },
      { $group: { _id: '$wineDefinition', at: lastOf(['$updatedAt', '$setAt']) } },
    ]),
    RegistryDataValue.aggregate([
      { $match: { wineDefinition: { $in: wineIds }, status: 'published' } },
      { $group: { _id: '$wineDefinition', at: lastOf(['$updatedAt', '$decidedAt']) } },
    ]),
  ]);
  for (const row of [...windows, ...values]) {
    if (!row.at) continue;
    const id = String(row._id);
    const prev = latest.get(id);
    if (!prev || row.at > prev) latest.set(id, row.at);
  }
  return latest;
}

// POST /v1/wines/changes — { ids: [...], since: ISO } → which of THOSE changed.
// Never a global feed: an install can only ask about wines it already holds.
// "Changed" covers the wine record, its reviewed windows and its published
// values: everything GET /wines/:id carries that an install copies.
router.post('/wines/changes', validChanges, quota('changeChecks'), async (req, res) => {
  const ids = req.bridgeIds;
  const since = req.bridgeSince;
  try {
    const checkedAt = new Date();
    // The same visibility the single-wine fetch applies: a hidden row must
    // report as removed, not as changed, or the change check is an existence
    // oracle for wines /wines/:id would 404.
    const found = await WineDefinition.find({ _id: { $in: ids }, ...VISIBLE, canary: { $ne: true } })
      .select('_id updatedAt nonWine').lean();
    const present = new Map(found.map((w) => [String(w._id), w]));
    const latest = await latestAttachedChange(found.filter((w) => !w.nonWine).map((w) => w._id), { windows: !isAppKey(req) });
    // Before the cutover every window/value change counts (see
    // ATTACHED_COUNTED_FROM); the wine record itself always compares to since.
    const attachedSince = since < ATTACHED_COUNTED_FROM ? new Date(0) : since;
    const changed = [];
    const removed = [];
    for (const id of ids) {
      const w = present.get(String(id));
      if (!w || w.nonWine) { removed.push(String(id)); continue; }
      const recordAt = w.updatedAt ? new Date(w.updatedAt) : null;
      const attachedAt = latest.get(String(id)) || null;
      const recordChanged = !!recordAt && recordAt > since;
      const attachedChanged = !!attachedAt && attachedAt > attachedSince;
      if (!recordChanged && !attachedChanged) continue;
      // The latest of the two: what the install compares its own sync stamp
      // to, so a copy already newer than every change is not fetched again.
      const updatedAt = !attachedAt || (recordAt && recordAt > attachedAt) ? recordAt : attachedAt;
      changed.push({ id: String(id), updatedAt });
    }
    res.json({ since, checkedAt, checked: ids.length, changed, removed });
  } catch (error) {
    console.error('Bridge changes error:', error);
    res.status(500).json({ error: 'Change check failed' });
  }
});

// A photo that arrives inline is re-encoded before it is stored, so no camera
// data (GPS included) is kept from a key holder who did not strip it first
// (services/requestPhoto). In two steps: the cheap check (text, size, the
// first bytes) before the quota, so a photo that is plainly not one costs
// nothing; the decode after it, so a key that is out of quota cannot make
// the server decode images at all.
const PHOTO_UNREADABLE = { error: 'The photo could not be read: send a PNG, JPEG or WebP image under 500,000 characters', code: 'invalid' };
const REQUEST_PHOTO_FIELDS = ['image', 'backImage'];
function checkRequestPhotos(req, res, next) {
  for (const field of REQUEST_PHOTO_FIELDS) {
    if (!req.body || req.body[field] == null) continue;
    const r = checkInboundImage(req.body[field]);
    if (!r.ok) return res.status(400).json(PHOTO_UNREADABLE);
    req.body[field] = r.image;
  }
  next();
}
const cleanRequestPhotos = asyncHandler(async (req, res, next) => {
  for (const field of REQUEST_PHOTO_FIELDS) {
    if (!req.body || !checkInboundImage(req.body[field]).inline) continue;
    const clean = await cleanInboundImage(req.body[field]);
    if (!clean) return res.status(400).json(PHOTO_UNREADABLE);
    req.body[field] = clean;
  }
  next();
});

// POST /v1/requests — { wineName, sourceUrl, sourceUrls?, image?, backImage?, follow? }
// → the hosted wine-request queue. sourceUrls (up to three links, sourceUrl
// first) and backImage are optional; an older install sends neither.
router.post('/requests', checkRequestPhotos, quota('contributions'), cleanRequestPhotos, async (req, res) => {
  try {
    const r = await createWineRequest(req.user.id, {
      wineName: req.body?.wineName, sourceUrl: req.body?.sourceUrl, sourceUrls: req.body?.sourceUrls,
      image: req.body?.image, backImage: req.body?.backImage,
    }, { via: 'bridge', req });
    if (r.error) return res.status(r.error.status || 400).json({ error: r.error.message, code: 'invalid' });
    // An install that will follow the request says so (follow: true): it asks
    // for the outcome and tells its own requester, so the decision here stays
    // silent for the key owner (models/WineRequest installFollowsAt). One that
    // sends nothing is marked on its first GET /requests.
    if (req.body?.follow === true) {
      const WineRequest = require('../models/WineRequest');
      await WineRequest.updateOne({ _id: r.wineRequest._id }, { $set: { installFollowsAt: new Date() } })
        .catch((err) => console.warn('[bridge] request follow mark failed:', err.message));
    }
    logAudit(req, 'bridge.request.forwarded', { type: 'wineRequest', id: r.wineRequest._id },
      { key: req.bridge.key.id, instanceHost: req.bridge.key.instanceHost });
    res.status(201).json({ request: { id: r.wineRequest._id, status: r.wineRequest.status, wineName: r.wineRequest.wineName } });
  } catch (error) {
    console.error('Bridge request error:', error);
    res.status(500).json({ error: 'Failed to file the request' });
  }
});

// GET /v1/requests?ids=a,b,… — what became of requests this install filed.
// Without it a request answered here would stay "pending" on the install
// for good. Only the key owner's own bridge-filed requests answer (any of
// their keys, so a rotated key still learns the outcome); any other id is
// simply absent from the answer, never confirmed to exist. A resolved
// request carries its wine's identity when that wine is visible — what the
// install then copies (adopt) and links its waiting bottles to.
const REQUEST_STATUS_MAX = 50;
router.get('/requests', async (req, res) => {
  try {
    const ids = [...new Set(String(req.query.ids || '').split(',').map((s) => s.trim()).filter(isValidId))].slice(0, REQUEST_STATUS_MAX);
    if (!ids.length) {
      return res.status(400).json({ error: `ids must be up to ${REQUEST_STATUS_MAX} comma-separated request ids`, code: 'invalid' });
    }
    const WineRequest = require('../models/WineRequest');
    const rows = await WineRequest.find({ _id: { $in: ids }, user: req.user.id, via: 'bridge' })
      .select('status linkedWineDefinition adminNotes resolvedAt installFollowsAt').lean();
    // Asking about a pending request shows this install follows it: it will
    // finish the request and tell its own requester (installFollowsAt).
    const nowFollowed = rows.filter((r) => r.status === 'pending' && !r.installFollowsAt).map((r) => r._id);
    if (nowFollowed.length) {
      await WineRequest.updateMany({ _id: { $in: nowFollowed }, installFollowsAt: null }, { $set: { installFollowsAt: new Date() } })
        .catch((err) => console.warn('[bridge] request follow mark failed:', err.message));
    }
    const wineIds = rows.filter((r) => r.status === 'resolved' && r.linkedWineDefinition).map((r) => r.linkedWineDefinition);
    const wines = wineIds.length
      ? await WineDefinition.find({ _id: { $in: wineIds }, ...VISIBLE }).select(IDENTITY_SELECT).populate('country region grapes', 'name').populate('classifications', 'name kind').populate('labelSweetness', 'name band scale regulated -_id').populate('sweetnessStyle.term', 'name band scale regulated').lean()
      : [];
    const protocol = bridgeProtocol(req);
    const app = isAppKey(req);
    const photos = app ? await photosFor(req, wines) : null;
    const byId = new Map(wines.map((w) => [String(w._id), w]));
    const wineOut = (w) => (app ? appIdentity(identity(w, protocol), w, { photos }) : identity(w, protocol));
    res.json({
      requests: rows.map((r) => {
        const wine = r.linkedWineDefinition ? byId.get(String(r.linkedWineDefinition)) : null;
        return {
          id: String(r._id),
          status: r.status,
          resolvedAt: r.resolvedAt || null,
          // The admin's note to the requester — the reason, for a decline.
          notes: r.adminNotes || null,
          wine: wine ? wineOut(wine) : null,
        };
      }),
      ...(app ? { licence: licenceBlock() } : {}),
    });
  } catch (error) {
    console.error('Bridge request status error:', error);
    res.status(500).json({ error: 'Failed to read the requests' });
  }
});

// POST /v1/contributions — { ref, name, producer, country?, region?,
// appellation?, type?, classification?, colour?, sweetness?, lwin?, grapes?,
// image?, windows? } → the hosted wine-request queue as a pending new_wine
// request (services/registryContributionIntake). ref is the install's own id
// for the wine; image is inline only; windows use the shape GET /wines/:id
// serves: [{ vintage, early, peak, late }], each phase { from, until }.
// Nothing is published: an admin resolves the request and the windows wait in
// the maturity queue as suggestions. A wine the registry already has, written the
// same, is linked at once and answers resolved (services/contributionAutolink). The
// install reads the outcome with GET /requests. Checked before the quota is spent.
function validContribution(req, res, next) {
  const parsed = parseContribution(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error, code: 'invalid' });
  req.contribution = parsed.contribution;
  next();
}

// An account banned from contributing (services/contributionGate) files
// nothing, and is told so before the quota is spent. The tier budget is not
// applied: the daily bridge quota already bounds what an install sends.
const contributorAllowed = asyncHandler(async (req, res, next) => {
  const gate = await checkContributionGate(req.user.id, { budget: false });
  if (!gate.ok) return res.status(gate.code === 'banned' ? 403 : 400).json({ error: gate.message, code: gate.code });
  next();
});

// The contributed wine's photo goes through the same two steps as a
// request's (checkRequestPhotos, then cleanRequestPhotos after the quota).
function checkContributionPhoto(req, res, next) {
  if (!req.contribution.image) return next();
  const r = checkInboundImage(req.contribution.image);
  if (!r.ok) return res.status(400).json(PHOTO_UNREADABLE);
  req.contribution.image = r.image;
  next();
}
const cleanContributionPhoto = asyncHandler(async (req, res, next) => {
  if (!req.contribution.image || !checkInboundImage(req.contribution.image).inline) return next();
  const clean = await cleanInboundImage(req.contribution.image);
  if (!clean) return res.status(400).json(PHOTO_UNREADABLE);
  req.contribution.image = clean;
  next();
});

router.post('/contributions', validContribution, checkContributionPhoto, contributorAllowed, quota('contributions'), cleanContributionPhoto, asyncHandler(async (req, res) => {
  const { wineRequest, reused } = await fileContribution(req.user.id, req.contribution, { via: 'bridge', req });
  if (!reused) {
    logAudit(req, 'bridge.contribution.forwarded', { type: 'wineRequest', id: wineRequest._id },
      { key: req.bridge.key.id, instanceHost: req.bridge.key.instanceHost, windows: wineRequest.proposedWindows?.length || 0 });
  }
  await linkKnownContribution(wineRequest, { req });
  res.status(reused ? 200 : 201).json({ request: { id: wineRequest._id, status: wineRequest.status, wineName: wineRequest.wineName, reused } });
}));

// POST /v1/corrections — { wineId, fields, reason, evidenceUrl } → admin-reviewed proposal.
router.post('/corrections', quota('contributions'), async (req, res) => {
  try {
    const r = await createFieldCorrection(req.user.id, {
      wineId: req.body?.wineId, fields: req.body?.fields, reason: req.body?.reason, evidenceUrl: req.body?.evidenceUrl,
    }, { via: 'bridge', req });
    return sendResult(res, r, (out) => {
      logAudit(req, 'bridge.correction.forwarded', { type: 'wineCorrectionProposal', id: out.proposal?._id },
        { key: req.bridge.key.id, instanceHost: req.bridge.key.instanceHost, wine: req.body?.wineId });
      // 200 + amended when the key owner's own pending proposal absorbed the
      // fields — the install forwards each of its
      // user's filings, so an amendment there is an amendment here.
      res.status(out.amended ? 200 : 201).json({
        proposal: { id: out.proposal?._id, status: out.proposal?.status || 'pending', applied: !!out.applied, amended: !!out.amended },
      });
    });
  } catch (error) {
    console.error('Bridge correction error:', error);
    res.status(500).json({ error: 'Failed to file the correction' });
  }
});

// POST /v1/values — { wineId, keyName | keyId, value, reason, evidenceUrl, vintage } → value review queue.
router.post('/values', quota('contributions'), async (req, res) => {
  try {
    const b = req.body || {};
    const r = await suggestValue(req.user.id, {
      wineId: b.wineId, keyId: b.keyId, keyName: b.keyName, value: b.value, reason: b.reason, evidenceUrl: b.evidenceUrl, vintage: b.vintage,
    }, { via: 'bridge', req });
    return sendResult(res, r, (out) => {
      logAudit(req, 'bridge.value.forwarded', { type: 'registryDataValue', id: out.value?._id || out.id },
        { key: req.bridge.key.id, instanceHost: req.bridge.key.instanceHost, wine: b.wineId });
      res.status(201).json({ suggestion: { id: out.value?._id || out.id || null, status: out.status || out.value?.status || 'suggested' } });
    });
  } catch (error) {
    console.error('Bridge value error:', error);
    res.status(500).json({ error: 'Failed to file the value' });
  }
});

module.exports = router;
module.exports.SEARCH_VISIBLE = SEARCH_VISIBLE;
