const express = require('express');
const router = express.Router();
const BridgeKey = require('../models/BridgeKey');
const User = require('../models/User');
const { requireAuth, requireNonDemo } = require('../middleware/auth');
const { logAudit } = require('../services/audit');
const { passwordConfirmLimiter } = require('../middleware/passwordConfirmLimiter');
const { CURRENT_REGISTRY_TERMS_VERSION } = require('../config/legal');
const { usageFor, openImportWindow } = require('../services/bridgeQuota');
const { siteBaseUrl } = require('../utils/siteUrl');
const { noPasswordError } = require('../utils/staffAccount');

// Registry Bridge keys, for installs and for apps — management is a
// logged-in-session (JWT) capability only, exactly like personal tokens: a
// key can never mint, list or revoke keys (the protocol router has no such
// routes). Settings → "Connect a self-hosted Cellarion"; app keys come from
// their own Settings card. Each kind has its own cap of MAX_ACTIVE_PER_USER.

const { MAX_ACTIVE_PER_USER, NAME_MAX, KINDS, APP_URL_MAX } = BridgeKey;

const isValidId = (id) => /^[a-f0-9]{24}$/i.test(String(id));

// The active keys of one kind: a key without a kind is an install key.
const kindFilter = (kind) => (kind === 'app' ? { kind: 'app' } : { kind: { $ne: 'app' } });

/**
 * An app's website as given at creation: an http or https address without
 * credentials, at most APP_URL_MAX characters. Null for anything else.
 */
function cleanAppUrl(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > APP_URL_MAX) return null;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return null;
  const out = u.toString();
  return out.length <= APP_URL_MAX ? out : null;
}

function termsState(user) {
  const accepted = user?.registryTerms?.accepted === true && user?.registryTerms?.version === CURRENT_REGISTRY_TERMS_VERSION;
  return {
    version: CURRENT_REGISTRY_TERMS_VERSION,
    accepted,
    acceptedAt: accepted ? user.registryTerms.acceptedAt : null,
    url: '/terms',
  };
}

async function presentKey(key) {
  const usage = await usageFor(key);
  return {
    id: key._id,
    name: key.name,
    prefix: key.prefix,
    kind: BridgeKey.kindOf(key),
    appUrl: key.appUrl || null,
    instanceHost: key.instanceHost || null,
    termsVersion: key.termsVersion,
    createdAt: key.createdAt,
    lastUsedAt: key.lastUsedAt,
    usage,
  };
}

// How long an admin revocation stays visible to the owner in Settings.
const REVOKED_NOTICE_DAYS = 30;
// Key minting is bounded per account per day — see the churn guard below.
const KEY_CHURN_MAX = 5;
const KEY_CHURN_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Keys an ADMIN revoked recently, with the reason — the owner's only way to
 * learn why their install lost access. Best effort: a failure here must not
 * take the key list down with it.
 */
async function recentAdminRevocations(userId) {
  try {
    const since = new Date(Date.now() - REVOKED_NOTICE_DAYS * 86400e3);
    const rows = await BridgeKey.find(
      { user: userId, revokedBy: { $ne: null }, revokedAt: { $gte: since } },
      'name prefix revokedAt revokedReason'
    ).sort({ revokedAt: -1 });
    return (rows || [])
      .filter((k) => k.revokedAt)
      .map((k) => ({ id: k._id, name: k.name, prefix: k.prefix, revokedAt: k.revokedAt, reason: k.revokedReason || null }));
  } catch (error) {
    console.error('Bridge key revocation notice error:', error);
    return [];
  }
}

// GET /api/bridge/keys — the owner's active keys with today's usage, the
// terms state the UI needs to decide whether to show the acceptance step,
// and any recent admin revocation with its reason.
router.get('/', requireAuth, async (req, res) => {
  try {
    const [keys, user, revoked] = await Promise.all([
      BridgeKey.find({ user: req.user.id, revokedAt: null }).sort({ createdAt: 1 }),
      User.findById(req.user.id).select('registryTerms').lean(),
      recentAdminRevocations(req.user.id),
    ]);
    res.json({
      keys: await Promise.all(keys.map(presentKey)),
      revoked,
      maxActive: MAX_ACTIVE_PER_USER,
      terms: termsState(user),
    });
  } catch (error) {
    console.error('List bridge keys error:', error);
    res.status(500).json({ error: 'Failed to list bridge keys' });
  }
});

// POST /api/bridge/keys — issue a key (plaintext shown ONCE). Requires a fresh
// password confirmation and an accepted current Registry Data Terms version:
// the terms are the second lock on the registry, and the acceptance is what
// makes the key's quotas and revocation addressable to a person.
// `kind` is 'install' (the default: a self-hosted Cellarion) or 'app' (another
// app on the Registry API, which also gives its website as `appUrl`).
router.post('/', requireAuth, requireNonDemo, passwordConfirmLimiter, async (req, res) => {
  const { name, password, acceptTerms } = req.body || {};
  const kind = req.body?.kind === undefined || req.body?.kind === null ? 'install' : req.body.kind;
  if (!KINDS.includes(kind)) {
    return res.status(400).json({ error: `kind must be one of ${KINDS.join(', ')}`, code: 'invalid_kind' });
  }
  const label = kind === 'app' ? 'app' : 'install';
  if (!name || typeof name !== 'string' || !name.trim() || name.trim().length > NAME_MAX) {
    return res.status(400).json({ error: `Give the ${label} a name (max ${NAME_MAX} characters)` });
  }
  const appUrl = kind === 'app' ? cleanAppUrl(req.body?.appUrl) : null;
  if (kind === 'app' && !appUrl) {
    return res.status(400).json({ error: `Give the app's website as an http or https address (max ${APP_URL_MAX} characters)`, code: 'invalid_app_url' });
  }
  if (!password || typeof password !== 'string') {
    return res.status(400).json({ error: 'Password confirmation is required' });
  }
  try {
    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!user.password) {
      logAudit(req, 'bridge.key.create_failed', { type: 'user', id: user._id }, { reason: 'no_password' });
      return res.status(403).json({
        error: noPasswordError(user, 'This account signs in with Google and has no password yet. Set one first (Settings → Set a password), then create the key.'),
        code: 'no_password',
      });
    }
    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      logAudit(req, 'bridge.key.create_failed', { type: 'user', id: user._id }, { reason: 'incorrect_password' });
      // 403, NOT 401 — the session is fine; apiFetch treats 401 as expiry.
      return res.status(403).json({ error: 'Password is incorrect' });
    }

    const terms = termsState(user);
    if (!terms.accepted) {
      if (acceptTerms !== true) {
        return res.status(400).json({ error: 'Accept the Registry Data Terms to issue a bridge key', code: 'terms_required', terms });
      }
      const now = new Date();
      user.set('registryTerms.accepted', true);
      user.set('registryTerms.acceptedAt', now);
      user.set('registryTerms.version', CURRENT_REGISTRY_TERMS_VERSION);
      await user.save();
      logAudit(req, 'user.registry_terms.accepted', { type: 'user', id: user._id }, { version: CURRENT_REGISTRY_TERMS_VERSION });
    }

    const activeCount = await BridgeKey.countDocuments({ user: req.user.id, revokedAt: null, ...kindFilter(kind) });
    if (activeCount >= MAX_ACTIVE_PER_USER) {
      return res.status(400).json({ error: `Maximum of ${MAX_ACTIVE_PER_USER} active ${kind === 'app' ? 'app' : 'bridge'} keys reached — revoke one first`, code: 'key_cap' });
    }
    // Churn guard: the active-key cap alone is no cap at all, because revoking
    // frees the slot immediately. Quotas and the import window count per
    // account, so re-minting does not multiply an allowance — this bounds the
    // remaining nuisance (a fresh prefix per request to muddy attribution) and
    // keeps a scripted loop out of the logs.
    const mintedToday = await BridgeKey.countDocuments({
      user: req.user.id,
      createdAt: { $gte: new Date(Date.now() - KEY_CHURN_WINDOW_MS) },
    });
    if (mintedToday >= KEY_CHURN_MAX) {
      logAudit(req, 'bridge.key.create_failed', { type: 'user', id: req.user.id }, { reason: 'churn', mintedToday });
      return res.status(429).json({
        error: `Too many bridge keys created today (${KEY_CHURN_MAX}). Existing keys keep working; try again tomorrow.`,
        code: 'key_churn',
      });
    }

    const rawKey = BridgeKey.generateKey();
    const key = await BridgeKey.create({
      user: req.user.id,
      name: name.trim(),
      kind,
      ...(kind === 'app' ? { appUrl } : {}),
      keyHash: BridgeKey.hashKey(rawKey),
      prefix: BridgeKey.displayPrefix(rawKey),
      termsVersion: CURRENT_REGISTRY_TERMS_VERSION,
      termsAcceptedAt: user.registryTerms?.acceptedAt || new Date(),
    });

    // Audit the key id and label — NEVER the key or its hash.
    logAudit(req, 'bridge.key.created', { type: 'bridgeKey', id: key._id }, { name: key.name, kind, termsVersion: key.termsVersion });

    const site = siteBaseUrl();
    res.status(201).json({
      key: rawKey, // shown once; only the SHA-256 is stored
      id: key._id,
      name: key.name,
      kind,
      ...(kind === 'app' ? { appUrl } : {}),
      prefix: key.prefix,
      createdAt: key.createdAt,
      termsVersion: key.termsVersion,
      // What to do with the key: an install puts two lines in its .env; an
      // app calls the Registry API with it as a bearer token.
      ...(kind === 'app'
        ? { api: { baseUrl: `${site}/api/registry/v1`, docs: `${site}/developers/registry` } }
        : { env: { REGISTRY_BRIDGE_URL: site, REGISTRY_BRIDGE_KEY: rawKey } }),
    });
  } catch (error) {
    console.error('Create bridge key error:', error);
    res.status(500).json({ error: 'Failed to create bridge key' });
  }
});

// DELETE /api/bridge/keys/:id — revoke (owner-scoped; takes effect on the
// key's next request).
router.delete('/:id', requireAuth, async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid key id' });
  try {
    const key = await BridgeKey.findOne({ _id: req.params.id, user: req.user.id, revokedAt: null });
    if (!key) return res.status(404).json({ error: 'Bridge key not found' });
    key.revokedAt = new Date();
    await key.save();
    logAudit(req, 'bridge.key.revoked', { type: 'bridgeKey', id: key._id }, { name: key.name });
    res.json({ message: 'Bridge key revoked', id: key._id });
  } catch (error) {
    console.error('Revoke bridge key error:', error);
    res.status(500).json({ error: 'Failed to revoke bridge key' });
  }
});

// POST /api/bridge/keys/:id/import-window — raise the key's quotas ×5 for
// 24 hours, once per 30 days. For importing a whole cellar.
router.post('/:id/import-window', requireAuth, requireNonDemo, async (req, res) => {
  if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid key id' });
  try {
    const key = await BridgeKey.findOne({ _id: req.params.id, user: req.user.id, revokedAt: null });
    if (!key) return res.status(404).json({ error: 'Bridge key not found' });
    const r = await openImportWindow(key);
    if (!r.ok) {
      return res.status(409).json({ error: 'An import window was opened for this key less than 30 days ago', code: 'import_window_cooldown', nextAvailableAt: r.nextAvailableAt });
    }
    logAudit(req, 'bridge.key.import_window', { type: 'bridgeKey', id: key._id }, { name: key.name, until: r.until });
    res.json({ message: 'Import window open for 24 hours', until: r.until });
  } catch (error) {
    console.error('Open bridge import window error:', error);
    res.status(500).json({ error: 'Failed to open the import window' });
  }
});

module.exports = router;
